import { randomUUID } from 'node:crypto';
import { resolveRoleScopedClusterIds } from '../../middlewares/auth.js';
import {
  computeShowtimeWindow,
  deriveBookability,
  validateActiveCouplePairs,
  vietnamDateRangeToUtc,
} from './schedule-conflict.js';
import { MVP_BUFFER_MINUTES, PUBLIC_MOVIE_STATUSES } from './showtimes.constants.js';
import { ShowtimeHttpError } from './showtimes.http.js';
import * as defaultRepo from './showtimes.repository.js';

function formatUtcTimestamp(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function resolveManagerClusters(actor) {
  return resolveRoleScopedClusterIds(actor, ['manager', 'admin']);
}

function hasClusterAccess(actor, clusterId) {
  const scoped = resolveManagerClusters(actor);
  if (!scoped.authorized) return false;
  if (scoped.isAdmin) return true;
  return scoped.clusterIds.includes(clusterId);
}

function notFoundError() {
  return new ShowtimeHttpError({
    status: 404,
    code: 'RESOURCE_NOT_FOUND',
    message: 'Không tìm thấy tài nguyên.',
  });
}

function mapShowtimeDbError(error) {
  if (error?.code === '23P01' && error.constraint === 'ex_showtimes_room_occupied') {
    return new ShowtimeHttpError({
      status: 409,
      code: 'SHOWTIME_OVERLAP',
      message: 'Phòng đã có lịch chiếu trong khoảng thời gian này.',
    });
  }
  if (error?.code === '23503') {
    if (error.constraint === 'fk_showtimes_room_cinema') {
      return new ShowtimeHttpError({
        status: 422,
        code: 'ROOM_CINEMA_MISMATCH',
        message: 'Phòng không thuộc rạp đã chọn.',
      });
    }
    if (error.constraint === 'fk_showtimes_movie') {
      return new ShowtimeHttpError({
        status: 422,
        code: 'REFERENCE_INVALID',
        message: 'Phim tham chiếu không tồn tại.',
        details: [{ path: 'movieId', issue: 'Phim không tồn tại.' }],
      });
    }
  }
  return error;
}

export function toShowtimePublicDto(row, now) {
  const { isBookable, unavailableReason } = deriveBookability({
    movieStatus: row.movie_status,
    showtimeStatus: row.status,
    startAt: row.start_at,
    endAt: row.end_at,
    now,
  });

  return {
    id: row.id,
    movieId: row.movie_id,
    movieTitle: row.movie_title,
    cinemaId: row.cinema_id,
    roomId: row.room_id,
    format: row.format,
    startAt: formatUtcTimestamp(row.start_at),
    endAt: formatUtcTimestamp(row.end_at),
    status: row.status,
    isBookable,
    unavailableReason,
  };
}

export function toShowtimeAdminDto(row, now) {
  return {
    ...toShowtimePublicDto(row, now),
    bufferMinutes: row.buffer_minutes,
    occupiedUntilAt: formatUtcTimestamp(row.occupied_until_at),
    createdBy: row.created_by,
    createdAt: formatUtcTimestamp(row.created_at),
    updatedAt: formatUtcTimestamp(row.updated_at),
  };
}

function missingAdapter() {
  throw new ShowtimeHttpError({
    status: 503,
    code: 'DEPENDENCY_UNAVAILABLE',
    message: 'Showtime integration adapter is not configured.',
  });
}

const defaultBookingReferenceAdapter = { hasShowtimeReferences: missingAdapter };
const defaultSeatSetAdapter = { initializeShowtimeSeats: missingAdapter };

export function createShowtimesService({
  database,
  repository = defaultRepo,
  bookingReferenceAdapter = defaultBookingReferenceAdapter,
  seatSetAdapter = defaultSeatSetAdapter,
  hooks = {},
} = {}) {
  async function writeTransaction(operation, callback) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await database.transaction(
          async (trx) => {
            await hooks.transactionStarted?.({ operation, attempt, trx });
            return callback(trx);
          },
          { isolationLevel: 'read committed' },
        );
      } catch (error) {
        if (
          !(error instanceof defaultRepo.ShowtimeLockSetChanged) &&
          !['40001', '40P01'].includes(error?.code)
        )
          throw error;
        await hooks.retry?.({ operation, attempt });
      }
    }
    throw new ShowtimeHttpError({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Showtime resources changed concurrently. Retry the request.',
    });
  }

  async function lockResources(trx, operation, resources) {
    await hooks.beforeResourceLocks?.({ operation, trx, ...resources });
    const locked = await repository.lockScheduleResources(trx, resources, async () => {
      await hooks.beforeRoomLock?.({ operation, roomIds: resources.roomIds, trx });
    });
    await hooks.afterRoomLock?.({ operation, roomIds: resources.roomIds, trx });
    return locked;
  }

  const readLockedMovie = (locked, id) =>
    locked.movies.find((row) => row.id === id.toLowerCase()) ?? null;
  const readLockedCinema = (trx, locked, id) =>
    locked.cinemaIds.includes(id.toLowerCase()) ? repository.findCinemaWithCluster(trx, id) : null;
  const readLockedRoom = (trx, locked, id) =>
    locked.roomIds.includes(id.toLowerCase()) ? repository.findRoomWithCinema(trx, id) : null;

  function assertSameSource(peek, existing) {
    if (['movie_id', 'cinema_id', 'room_id'].some((key) => peek[key] !== existing[key])) {
      throw new defaultRepo.ShowtimeLockSetChanged();
    }
  }

  const MAX_PRICING_LOCK_RECHECKS = 3;

  async function assertValidPricingForActiveSeats(
    trx,
    { cinemaId, clusterId, format, activeSeats, atTime },
  ) {
    const distinctSeatTypeIds = [...new Set(activeSeats.map((seat) => seat.seat_type_id))].sort();
    const selectedRules = [];
    for (const seatTypeId of distinctSeatTypeIds) {
      const rule = await repository.findEffectivePricingRule(trx, {
        cinemaId,
        clusterId,
        format,
        seatTypeId,
        atTime,
      });
      if (!rule) {
        throw new ShowtimeHttpError({
          status: 409,
          code: 'SHOWTIME_NOT_SELLABLE',
          message: 'Suất chiếu không đủ điều kiện mở bán.',
        });
      }
      selectedRules.push(rule);
    }
    return selectedRules;
  }

  return {
    async listPublicShowtimes(query) {
      const dateRange = vietnamDateRangeToUtc(query);
      const now = await repository.getServerNow(database);
      const { items, totalItems } = await repository.listShowtimes(database, {
        ...query,
        ...dateRange,
        publicOnly: true,
      });
      return {
        items: items.map((row) => toShowtimePublicDto(row, now)),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async listMovieShowtimes(movieId, query) {
      const movie = await repository.findPublicMovie(database, movieId);
      if (!movie) throw notFoundError();

      const dateRange = vietnamDateRangeToUtc(query);
      const now = await repository.getServerNow(database);
      const { items, totalItems } = await repository.listShowtimes(database, {
        ...query,
        movieId,
        ...dateRange,
        publicOnly: true,
      });
      return {
        items: items.map((row) => toShowtimePublicDto(row, now)),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async listCinemaShowtimes(cinemaId, query) {
      const cinema = await repository.findPublicCinema(database, cinemaId);
      if (!cinema) throw notFoundError();

      const dateRange = vietnamDateRangeToUtc(query);
      const now = await repository.getServerNow(database);
      const { items, totalItems } = await repository.listShowtimes(database, {
        ...query,
        cinemaId,
        ...dateRange,
        publicOnly: true,
      });
      return {
        items: items.map((row) => toShowtimePublicDto(row, now)),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async getPublicShowtime(showtimeId) {
      const row = await repository.findShowtimeWithContext(database, showtimeId);
      if (!row || row.status === 'draft' || !PUBLIC_MOVIE_STATUSES.includes(row.movie_status)) {
        throw notFoundError();
      }
      const now = await repository.getServerNow(database);
      return toShowtimePublicDto(row, now);
    },

    async listManagerShowtimes(actor, query) {
      const scoped = resolveManagerClusters(actor);
      const adminActor = scoped.isAdmin;
      const clusterIds = adminActor ? undefined : scoped.clusterIds;

      if (query.cinemaId) {
        const cinema = await repository.findCinemaWithCluster(database, query.cinemaId);
        if (!cinema || !hasClusterAccess(actor, cinema.cluster_id)) {
          throw notFoundError();
        }
      }

      if (query.roomId) {
        const room = await repository.findRoomWithCinema(database, query.roomId);
        if (!room || !hasClusterAccess(actor, room.cluster_id)) {
          throw notFoundError();
        }
      }

      if (!scoped.authorized || (!adminActor && clusterIds.length === 0)) {
        return {
          items: [],
          page: query.page,
          pageSize: query.pageSize,
          totalItems: 0,
        };
      }

      const dateRange = vietnamDateRangeToUtc(query);
      const now = await repository.getServerNow(database);
      const { items, totalItems } = await repository.listShowtimes(database, {
        ...query,
        clusterIds,
        ...dateRange,
        publicOnly: false,
      });
      return {
        items: items.map((row) => toShowtimeAdminDto(row, now)),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async getManagerShowtime(actor, showtimeId) {
      const row = await repository.findShowtimeWithContext(database, showtimeId);
      if (!row || !hasClusterAccess(actor, row.cluster_id)) {
        throw notFoundError();
      }
      const now = await repository.getServerNow(database);
      return toShowtimeAdminDto(row, now);
    },

    async createShowtime(actor, input) {
      try {
        return await writeTransaction('create', async (trx) => {
          const locked = await lockResources(trx, 'create', {
            movieIds: [input.movieId],
            cinemaIds: [input.cinemaId],
            roomIds: [input.roomId],
          });

          const targetCinema = await readLockedCinema(trx, locked, input.cinemaId);
          const room = await readLockedRoom(trx, locked, input.roomId);
          const movie = readLockedMovie(locked, input.movieId);
          const serverNow = await repository.getServerNow(trx);

          // Check existence and cluster scope BEFORE revealing room-cinema relationship (anti-IDOR).
          if (!targetCinema || !hasClusterAccess(actor, targetCinema.cluster_id)) {
            throw notFoundError();
          }
          if (!room || !hasClusterAccess(actor, room.cluster_id)) {
            throw notFoundError();
          }

          if (room.cinema_id !== targetCinema.id) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_CINEMA_MISMATCH',
              message: 'Phòng không thuộc rạp đã chọn.',
            });
          }

          if (
            targetCinema.cluster_status !== 'ACTIVE' ||
            targetCinema.cinema_status !== 'ACTIVE' ||
            room.room_status !== 'ACTIVE'
          ) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'REFERENCE_INVALID',
              message: 'Rạp hoặc phòng chiếu hiện không hoạt động.',
            });
          }

          if (
            !Array.isArray(room.supported_formats) ||
            !room.supported_formats.includes(input.format)
          ) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_FORMAT_UNSUPPORTED',
              message: 'Phòng chiếu không hỗ trợ định dạng đã chọn.',
            });
          }

          if (!movie) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'REFERENCE_INVALID',
              message: 'Phim tham chiếu không tồn tại.',
              details: [{ path: 'movieId', issue: 'Phim không tồn tại.' }],
            });
          }

          const window = computeShowtimeWindow(
            input.startAt,
            movie.duration_minutes,
            MVP_BUFFER_MINUTES,
          );
          if (Date.parse(window.startAt) <= serverNow.getTime()) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'VALIDATION_ERROR',
              message: 'Dữ liệu nhập không hợp lệ.',
              details: [{ path: 'startAt', issue: 'Thời điểm bắt đầu phải ở tương lai.' }],
            });
          }

          const overlapping = await repository.findOverlappingShowtime(trx, {
            roomId: room.id,
            startAt: window.startAt,
            occupiedUntilAt: window.occupiedUntilAt,
          });
          if (overlapping) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_OVERLAP',
              message: 'Phòng đã có lịch chiếu trong khoảng thời gian này.',
            });
          }

          const inserted = await repository.insertShowtime(trx, {
            id: randomUUID(),
            movie_id: movie.id,
            cinema_id: targetCinema.id,
            room_id: room.id,
            format: input.format,
            start_at: window.startAt,
            end_at: window.endAt,
            buffer_minutes: MVP_BUFFER_MINUTES,
            occupied_until_at: window.occupiedUntilAt,
            sellable_seat_count: null,
            status: 'draft',
            created_by: actor.id,
          });

          return toShowtimeAdminDto(
            { ...inserted, movie_status: movie.status, cluster_id: targetCinema.cluster_id },
            serverNow,
          );
        });
      } catch (error) {
        throw mapShowtimeDbError(error);
      }
    },

    async patchShowtime(actor, showtimeId, input) {
      try {
        return await writeTransaction('patch', async (trx) => {
          const peek = await repository.findShowtimeScopeRow(trx, showtimeId);
          if (!peek || !hasClusterAccess(actor, peek.cluster_id)) {
            throw notFoundError();
          }

          const locked = await lockResources(trx, 'patch', {
            movieIds: [peek.movie_id, input.movieId],
            cinemaIds: [peek.cinema_id, input.cinemaId],
            roomIds: [peek.room_id, input.roomId ?? peek.room_id],
          });

          const existing = await repository.lockShowtimeById(trx, showtimeId);
          if (!existing) throw notFoundError();
          assertSameSource(peek, existing);

          const sourceCinema = await readLockedCinema(trx, locked, existing.cinema_id);
          if (!sourceCinema || !hasClusterAccess(actor, sourceCinema.cluster_id)) {
            throw notFoundError();
          }

          const targetCinemaId = input.cinemaId ?? existing.cinema_id;
          const targetRoomId = input.roomId ?? existing.room_id;
          const targetMovieId = input.movieId ?? existing.movie_id;
          const targetFormat = input.format ?? existing.format;
          const targetStartAtInput = input.startAt ?? existing.start_at;

          const targetCinema = await readLockedCinema(trx, locked, targetCinemaId);
          const targetRoom = await readLockedRoom(trx, locked, targetRoomId);
          const movie = readLockedMovie(locked, targetMovieId);
          const serverNow = await repository.getServerNow(trx);

          if (!targetCinema || !hasClusterAccess(actor, targetCinema.cluster_id)) {
            throw notFoundError();
          }
          if (!targetRoom || !hasClusterAccess(actor, targetRoom.cluster_id)) {
            throw notFoundError();
          }

          if (existing.status !== 'draft') {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_LOCKED',
              message: 'Suất chiếu không còn được phép chỉnh sửa.',
            });
          }

          if (typeof bookingReferenceAdapter?.hasShowtimeReferences !== 'function')
            missingAdapter();
          const hasReferences = await bookingReferenceAdapter.hasShowtimeReferences(
            trx,
            showtimeId,
          );
          if (hasReferences) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_LOCKED',
              message: 'Suất chiếu không còn được phép chỉnh sửa.',
            });
          }

          if (targetRoom.cinema_id !== targetCinema.id) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_CINEMA_MISMATCH',
              message: 'Phòng không thuộc rạp đã chọn.',
            });
          }

          if (
            targetCinema.cluster_status !== 'ACTIVE' ||
            targetCinema.cinema_status !== 'ACTIVE' ||
            targetRoom.room_status !== 'ACTIVE'
          ) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'REFERENCE_INVALID',
              message: 'Rạp hoặc phòng chiếu hiện không hoạt động.',
            });
          }

          if (
            !Array.isArray(targetRoom.supported_formats) ||
            !targetRoom.supported_formats.includes(targetFormat)
          ) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_FORMAT_UNSUPPORTED',
              message: 'Phòng chiếu không hỗ trợ định dạng đã chọn.',
            });
          }

          if (!movie) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'REFERENCE_INVALID',
              message: 'Phim tham chiếu không tồn tại.',
              details: [{ path: 'movieId', issue: 'Phim không tồn tại.' }],
            });
          }

          const window = computeShowtimeWindow(
            targetStartAtInput,
            movie.duration_minutes,
            MVP_BUFFER_MINUTES,
          );
          if (Date.parse(window.startAt) <= serverNow.getTime()) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'VALIDATION_ERROR',
              message: 'Dữ liệu nhập không hợp lệ.',
              details: [{ path: 'startAt', issue: 'Thời điểm bắt đầu phải ở tương lai.' }],
            });
          }

          const overlapping = await repository.findOverlappingShowtime(trx, {
            roomId: targetRoom.id,
            startAt: window.startAt,
            occupiedUntilAt: window.occupiedUntilAt,
            excludeShowtimeId: showtimeId,
          });
          if (overlapping) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_OVERLAP',
              message: 'Phòng đã có lịch chiếu trong khoảng thời gian này.',
            });
          }

          const updated = await repository.updateShowtime(trx, showtimeId, {
            movie_id: movie.id,
            cinema_id: targetCinema.id,
            room_id: targetRoom.id,
            format: targetFormat,
            start_at: window.startAt,
            end_at: window.endAt,
            buffer_minutes: MVP_BUFFER_MINUTES,
            occupied_until_at: window.occupiedUntilAt,
          });

          return toShowtimeAdminDto(
            { ...updated, movie_status: movie.status, cluster_id: targetCinema.cluster_id },
            serverNow,
          );
        });
      } catch (error) {
        throw mapShowtimeDbError(error);
      }
    },

    async publishShowtime(actor, showtimeId) {
      try {
        return await writeTransaction('publish', async (trx) => {
          const peek = await repository.findShowtimeScopeRow(trx, showtimeId);
          if (!peek || !hasClusterAccess(actor, peek.cluster_id)) {
            throw notFoundError();
          }

          const locked = await lockResources(trx, 'publish', {
            movieIds: [peek.movie_id],
            cinemaIds: [peek.cinema_id],
            roomIds: [peek.room_id],
          });

          const existing = await repository.lockShowtimeById(trx, showtimeId);
          if (!existing) throw notFoundError();
          assertSameSource(peek, existing);

          const cinema = await readLockedCinema(trx, locked, existing.cinema_id);
          const room = await readLockedRoom(trx, locked, existing.room_id);
          const movie = readLockedMovie(locked, existing.movie_id);
          const serverNow = await repository.getServerNow(trx);

          // Scope check MUST run before format/relationship errors (see tv3-examples.json OP-21 outsideScope).
          if (!cinema || !room || !hasClusterAccess(actor, cinema.cluster_id)) {
            throw notFoundError();
          }

          if (room.cinema_id !== existing.cinema_id) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_CINEMA_MISMATCH',
              message: 'Phòng không thuộc rạp của suất.',
            });
          }

          if (
            !Array.isArray(room.supported_formats) ||
            !room.supported_formats.includes(existing.format)
          ) {
            throw new ShowtimeHttpError({
              status: 422,
              code: 'ROOM_FORMAT_UNSUPPORTED',
              message: 'Phòng không còn hỗ trợ format của suất.',
            });
          }

          if (!movie || !PUBLIC_MOVIE_STATUSES.includes(movie.status)) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'MOVIE_NOT_PUBLIC',
              message: 'Phim chưa ở trạng thái công khai nên không thể mở bán suất chiếu.',
            });
          }

          const startMs =
            existing.start_at instanceof Date
              ? existing.start_at.getTime()
              : Date.parse(existing.start_at);
          if (
            existing.status === 'started' ||
            existing.status === 'completed' ||
            serverNow.getTime() >= startMs
          ) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          if (
            cinema.cluster_status !== 'ACTIVE' ||
            cinema.cinema_status !== 'ACTIVE' ||
            room.room_status !== 'ACTIVE'
          ) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          // Idempotent repeat publish when already on_sale: keep existing snapshot without side effects.
          if (existing.status === 'on_sale') {
            return toShowtimeAdminDto(
              { ...existing, movie_status: movie.status, cluster_id: cinema.cluster_id },
              serverNow,
            );
          }

          const overlapping = await repository.findOverlappingShowtime(trx, {
            roomId: existing.room_id,
            startAt: existing.start_at,
            occupiedUntilAt: existing.occupied_until_at,
            excludeShowtimeId: showtimeId,
          });
          if (overlapping) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_OVERLAP',
              message: 'Phòng đã có lịch chiếu trong khoảng thời gian này.',
            });
          }

          const activeSeats = await repository.listActiveRoomSeatsWithTypes(trx, existing.room_id);
          if (activeSeats.length === 0 || !validateActiveCouplePairs(activeSeats)) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          await assertValidPricingForActiveSeats(trx, {
            cinemaId: existing.cinema_id,
            clusterId: cinema.cluster_id,
            format: existing.format,
            activeSeats,
            atTime: serverNow,
          });

          if (typeof seatSetAdapter?.initializeShowtimeSeats !== 'function') missingAdapter();
          const seatInitResult = await seatSetAdapter.initializeShowtimeSeats(trx, {
            showtime: existing,
            activeSeats,
          });
          const expectedSellableSeatCount = activeSeats.length;
          const sellableSeatCount = seatInitResult?.sellableSeatCount;
          if (
            !Number.isInteger(sellableSeatCount) ||
            sellableSeatCount !== expectedSellableSeatCount
          ) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          let publishNow = await repository.getServerNow(trx);
          if (publishNow.getTime() >= startMs) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          let previousRuleKey = null;
          let stabilizedRuleIds = [];
          let stabilized = false;
          for (let check = 0; check < MAX_PRICING_LOCK_RECHECKS; check++) {
            const selectedRules = await assertValidPricingForActiveSeats(trx, {
              cinemaId: existing.cinema_id,
              clusterId: cinema.cluster_id,
              format: existing.format,
              activeSeats,
              atTime: publishNow,
            });
            const ruleIds = selectedRules.map((rule) => rule.id);
            const ruleKey = ruleIds.join(',');
            const afterPricingNow = await repository.getServerNow(trx);
            if (afterPricingNow.getTime() >= startMs) {
              throw new ShowtimeHttpError({
                status: 409,
                code: 'SHOWTIME_NOT_SELLABLE',
                message: 'Suất chiếu không đủ điều kiện mở bán.',
              });
            }
            if (previousRuleKey !== null && ruleKey === previousRuleKey) {
              publishNow = afterPricingNow;
              stabilizedRuleIds = ruleIds;
              stabilized = true;
              break;
            }
            previousRuleKey = ruleKey;
            publishNow = afterPricingNow;
          }

          if (!stabilized) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          const published = await repository.publishShowtimeIfSellable(trx, showtimeId, {
            sellableSeatCount,
            pricingRuleIds: stabilizedRuleIds,
          });
          if (!published) {
            throw new ShowtimeHttpError({
              status: 409,
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Suất chiếu không đủ điều kiện mở bán.',
            });
          }

          return toShowtimeAdminDto(
            { ...published, movie_status: movie.status, cluster_id: cinema.cluster_id },
            publishNow,
          );
        });
      } catch (error) {
        throw mapShowtimeDbError(error);
      }
    },

    async syncLifecycle({ now } = {}) {
      return repository.syncShowtimeLifecycle(database, { now });
    },
  };
}
