import { randomUUID } from 'node:crypto';
import { DomainError } from './errors.js';
import {
  computeCustomerAdvisoryLockKey,
  computeGuestAdvisoryLockKey,
  computeGuestSessionAdvisoryLockKey,
  computeShowtimeHoldAdvisoryLockKey,
} from './tokens.js';

const HOLD_TTL_MS = 7 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

function toIso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function createPostgresSeatReservationStore(db) {
  async function initializeShowtimeSeatsForPublish(trx, { showtimeId, roomId, showtime } = {}) {
    const resolvedShowtimeId = showtimeId ?? showtime?.id;
    const resolvedRoomId = roomId ?? showtime?.room_id ?? showtime?.roomId;
    if (!resolvedShowtimeId || !resolvedRoomId) {
      throw new DomainError(
        422,
        'INVALID_REQUEST',
        'showtimeId and roomId are required to initialize showtime seats',
      );
    }

    const seats = await trx('seats')
      .select('id', 'status')
      .where({ room_id: resolvedRoomId })
      .orderBy('id', 'asc')
      .forShare();

    if (seats.length > 0) {
      const rows = seats.map((seat) => ({
        showtime_id: resolvedShowtimeId,
        seat_id: seat.id,
        status: seat.status === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
      }));

      await trx('showtime_seats').insert(rows).onConflict(['showtime_id', 'seat_id']).ignore();
    }

    const counts = await trx('showtime_seats')
      .where({ showtime_id: resolvedShowtimeId })
      .select(
        trx.raw('COUNT(*)::int AS total_seats'),
        trx.raw("COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS sellable_seat_count"),
      )
      .first();

    return {
      totalSeats: Number(counts?.total_seats ?? 0),
      sellableSeatCount: Number(counts?.sellable_seat_count ?? 0),
    };
  }

  async function readShowtimeSummary(runner, showtimeId) {
    const row = await runner('showtimes as st')
      .join('movies as m', 'm.id', 'st.movie_id')
      .join('rooms as r', 'r.id', 'st.room_id')
      .join('cinemas as c', 'c.id', 'st.cinema_id')
      .select(
        'st.id',
        'st.cinema_id as cinemaId',
        'st.room_id as roomId',
        'st.format',
        'st.start_at as startAt',
        'st.end_at as endAt',
        'st.status',
        'm.title as movieTitle',
        'm.status as movieStatus',
        'r.name as roomName',
        'c.name as cinemaName',
        runner.raw('clock_timestamp() AS "serverNow"'),
      )
      .where('st.id', showtimeId)
      .first();

    if (!row) return null;
    return {
      ...row,
      startAt: toIso(row.startAt),
      endAt: toIso(row.endAt),
      serverNow: toIso(row.serverNow),
    };
  }

  async function readShowtimeAccessMetadata(showtimeId, { timeoutMs } = {}) {
    let query = db('showtimes as st')
      .join('movies as m', 'm.id', 'st.movie_id')
      .select(
        'st.id',
        'st.status',
        'st.start_at as startAt',
        'm.status as movieStatus',
        db.raw('clock_timestamp() AS "serverNow"'),
      )
      .where('st.id', showtimeId)
      .first();

    if (Number.isInteger(timeoutMs) && timeoutMs > 0 && typeof query.timeout === 'function') {
      query = query.timeout(timeoutMs, { cancel: true });
    }

    const row = await query;
    if (!row) return null;
    return {
      showtime: {
        id: row.id,
        status: row.status,
        startAt: toIso(row.startAt),
        movieStatus: row.movieStatus,
      },
      serverNow: toIso(row.serverNow),
    };
  }

  async function getSeatMapData(showtimeId) {
    const showtime = await readShowtimeSummary(db, showtimeId);
    if (!showtime) return null;
    const serverNow = new Date(showtime.serverNow);

    const rows = await db('showtime_seats as ss')
      .join('seats as s', 's.id', 'ss.seat_id')
      .join('seat_types as stype', 'stype.id', 's.seat_type_id')
      .select(
        'ss.id as showtimeSeatId',
        'ss.seat_id as seatId',
        's.seat_code as seatCode',
        's.row_label as rowLabel',
        's.seat_number as seatNumber',
        's.display_order as displayOrder',
        's.position_x as positionX',
        's.position_y as positionY',
        'stype.code as seatType',
        's.seat_group_id as seatGroupId',
        's.status as physicalStatus',
        'ss.status as rawStatus',
        'ss.current_hold_id as currentHoldId',
        'ss.hold_expires_at as holdExpiresAt',
      )
      .where('ss.showtime_id', showtimeId)
      .orderBy([
        { column: 's.display_order', order: 'asc' },
        { column: 's.seat_number', order: 'asc' },
        { column: 's.id', order: 'asc' },
      ]);

    const seats = rows.map((row) => {
      const expiresAt = row.holdExpiresAt ? new Date(row.holdExpiresAt) : null;
      const isExpiredHold =
        row.rawStatus === 'HELD' &&
        expiresAt !== null &&
        expiresAt.getTime() <= serverNow.getTime();
      const effectiveStatus = isExpiredHold ? 'AVAILABLE' : row.rawStatus;

      return {
        showtimeSeatId: row.showtimeSeatId,
        seatId: row.seatId,
        seatCode: row.seatCode,
        rowLabel: row.rowLabel,
        seatNumber: row.seatNumber,
        displayOrder: row.displayOrder,
        positionX: row.positionX,
        positionY: row.positionY,
        seatType: row.seatType,
        seatGroupId: row.seatGroupId,
        physicalStatus: row.physicalStatus,
        status: effectiveStatus,
        holdExpiresAt: effectiveStatus === 'HELD' ? toIso(expiresAt) : null,
      };
    });

    return { serverNow: serverNow.toISOString(), showtime, seats };
  }

  function createTxHandle(trx) {
    return {
      async getClock() {
        const res = await trx.raw('SELECT clock_timestamp() AS now');
        return new Date(res.rows[0].now);
      },

      async acquireGuestSessionAdvisoryLock(guestSessionHash) {
        const { namespace, key } = computeGuestSessionAdvisoryLockKey(guestSessionHash);
        await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [namespace, key]);
      },

      async acquireShowtimeHoldAdvisoryLock(showtimeId) {
        const { namespace, key } = computeShowtimeHoldAdvisoryLockKey(showtimeId);
        await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [namespace, key]);
      },

      async acquireGuestIpAdvisoryLock(clientIpHash) {
        const { namespace, key } = computeGuestAdvisoryLockKey(clientIpHash);
        await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [namespace, key]);
      },

      async acquireCustomerShowtimeAdvisoryLock(userId, showtimeId) {
        const { namespace, key } = computeCustomerAdvisoryLockKey(userId, showtimeId);
        await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [namespace, key]);
      },

      async findIdempotencyRecord(actorKey, operation, idempotencyKey) {
        return trx('idempotency_keys')
          .select(
            'request_hash as requestHash',
            'resource_id as resourceId',
            'status_code as statusCode',
          )
          .where({ actor_key: actorKey, operation, idempotency_key: idempotencyKey })
          .first();
      },

      async readHoldSummaryUnlocked(holdId) {
        const hold = await trx('seat_holds').where({ id: holdId }).first();
        if (!hold) return null;
        const items = await trx('seat_hold_items')
          .select('seat_id as seatId')
          .where({ hold_id: hold.id })
          .orderBy('seat_id', 'asc');
        return {
          id: hold.id,
          showtimeId: hold.showtime_id,
          actorType: hold.actor_type,
          userId: hold.user_id,
          clientIpHash: hold.client_ip_hash,
          holdKeyVersion: hold.hold_key_version,
          status: hold.status,
          expiresAt: toIso(hold.expires_at),
          seatIds: items.map((item) => item.seatId),
        };
      },

      async findCustomerActiveHoldUnlocked(userId, showtimeId) {
        const hold = await trx('seat_holds')
          .where({ user_id: userId, showtime_id: showtimeId, status: 'ACTIVE' })
          .first();
        if (!hold) return null;
        const items = await trx('seat_hold_items')
          .select('seat_id as seatId')
          .where({ hold_id: hold.id })
          .orderBy('seat_id', 'asc');
        return {
          id: hold.id,
          showtimeId: hold.showtime_id,
          actorType: hold.actor_type,
          userId: hold.user_id,
          holdKeyVersion: hold.hold_key_version,
          status: hold.status,
          expiresAt: toIso(hold.expires_at),
          seatIds: items.map((item) => item.seatId),
        };
      },

      async lockShowtimeScopeForHold(showtimeId) {
        const peeked = await trx('showtimes')
          .select('id', 'movie_id as movieId', 'room_id as roomId')
          .where({ id: showtimeId })
          .first();
        if (!peeked) return null;

        // Global cross-module locking order: movies -> ... -> rooms -> showtimes
        const lockedMovie = await trx('movies')
          .select('id', 'status')
          .where({ id: peeked.movieId })
          .forShare()
          .first();

        await trx('rooms').select('id').where({ id: peeked.roomId }).forShare().first();

        const lockedShowtime = await trx('showtimes')
          .select(
            'id',
            'movie_id as movieId',
            'room_id as roomId',
            'cinema_id as cinemaId',
            'format',
            'start_at as startAt',
            'status',
          )
          .where({ id: showtimeId })
          .forShare()
          .first();
        if (!lockedShowtime) return null;

        if (lockedShowtime.movieId !== peeked.movieId || lockedShowtime.roomId !== peeked.roomId) {
          return { lockSetChanged: true };
        }

        return {
          ...lockedShowtime,
          movieStatus: lockedMovie?.status ?? null,
          startAt: toIso(lockedShowtime.startAt),
        };
      },

      async lockShowtimeSeats(showtimeId, seatIdsToLock) {
        if (seatIdsToLock.length > 0) {
          await trx('showtime_seats')
            .select('id')
            .where({ showtime_id: showtimeId })
            .whereIn('seat_id', seatIdsToLock)
            .orderBy('id', 'asc')
            .forUpdate();
        }

        const allSeats = await trx('showtime_seats as ss')
          .join('seats as s', 's.id', 'ss.seat_id')
          .join('seat_types as stype', 'stype.id', 's.seat_type_id')
          .select(
            'ss.id',
            'ss.showtime_id as showtimeId',
            'ss.seat_id as seatId',
            'ss.status',
            'ss.current_hold_id as currentHoldId',
            'ss.hold_expires_at as holdExpiresAt',
            'ss.current_booking_id as currentBookingId',
            's.seat_code as seatCode',
            's.row_label as rowLabel',
            's.seat_number as seatNumber',
            's.display_order as displayOrder',
            's.position_x as positionX',
            's.position_y as positionY',
            's.seat_group_id as seatGroupId',
            's.status as physicalStatus',
            'stype.code as seatType',
          )
          .where('ss.showtime_id', showtimeId)
          .orderBy([
            { column: 's.display_order', order: 'asc' },
            { column: 's.seat_number', order: 'asc' },
            { column: 'ss.id', order: 'asc' },
          ]);

        return allSeats.map((row) => ({
          ...row,
          holdExpiresAt: toIso(row.holdExpiresAt),
        }));
      },

      async lockHoldForUpdate(holdId) {
        const hold = await trx('seat_holds').where({ id: holdId }).forUpdate().first();
        if (!hold) return null;
        const items = await trx('seat_hold_items')
          .select('seat_id as seatId')
          .where({ hold_id: hold.id })
          .orderBy('seat_id', 'asc');
        return {
          id: hold.id,
          showtimeId: hold.showtime_id,
          actorType: hold.actor_type,
          userId: hold.user_id,
          clientIpHash: hold.client_ip_hash,
          holdKeyVersion: hold.hold_key_version,
          status: hold.status,
          expiresAt: toIso(hold.expires_at),
          seatIds: items.map((item) => item.seatId),
        };
      },

      async countActiveUnexpiredGuestHolds(clientIpHash, now, excludeHoldId = null) {
        const query = trx('seat_holds')
          .where({ actor_type: 'GUEST', client_ip_hash: clientIpHash, status: 'ACTIVE' })
          .andWhere('expires_at', '>', now);
        if (excludeHoldId) {
          query.whereNot({ id: excludeHoldId });
        }
        const [{ count }] = await query.count('* as count');
        return Number(count);
      },

      async releaseHoldAndSeatsCas({ showtimeId, holdId, releaseSeatIds, nextHoldStatus, now }) {
        await trx('seat_holds')
          .where({ id: holdId, status: 'ACTIVE' })
          .update({ status: nextHoldStatus, updated_at: now });

        if (releaseSeatIds.length > 0) {
          await trx('showtime_seats')
            .where({ showtime_id: showtimeId, status: 'HELD', current_hold_id: holdId })
            .whereIn('seat_id', releaseSeatIds)
            .update({
              status: 'AVAILABLE',
              current_hold_id: null,
              hold_expires_at: null,
              updated_at: now,
            });
        }
      },

      async insertHoldWithSeats({
        showtimeId,
        actorType,
        userId,
        clientIpHash,
        holdKeyVersion,
        seatIds,
        now,
        actorKey,
        idempotencyKey,
        requestHash,
      }) {
        const holdId = randomUUID();
        const expiresAt = new Date(now.getTime() + HOLD_TTL_MS);

        await trx('seat_holds').insert({
          id: holdId,
          showtime_id: showtimeId,
          actor_type: actorType,
          user_id: userId,
          client_ip_hash: clientIpHash,
          hold_key_version: holdKeyVersion,
          status: 'ACTIVE',
          created_at: now,
          expires_at: expiresAt,
          updated_at: now,
        });

        await trx('seat_hold_items').insert(
          seatIds.map((seatId) => ({
            hold_id: holdId,
            showtime_id: showtimeId,
            seat_id: seatId,
          })),
        );

        await trx('showtime_seats')
          .where({ showtime_id: showtimeId })
          .whereIn('seat_id', seatIds)
          .update({
            status: 'HELD',
            current_hold_id: holdId,
            hold_expires_at: expiresAt,
            updated_at: now,
          });

        await trx('idempotency_keys').insert({
          actor_key: actorKey,
          operation: 'CREATE_HOLD',
          idempotency_key: idempotencyKey,
          request_hash: requestHash,
          resource_id: holdId,
          status_code: 201,
          created_at: now,
          expires_at: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
        });

        await trx('booking_events').insert({
          booking_id: null,
          ticket_id: null,
          event_type: 'SEAT_HOLD_CREATED',
          payload: JSON.stringify({
            holdId,
            showtimeId,
            actorType,
            seatCount: seatIds.length,
          }),
          created_at: now,
        });

        return {
          id: holdId,
          showtimeId,
          actorType,
          userId,
          holdKeyVersion,
          status: 'ACTIVE',
          expiresAt: expiresAt.toISOString(),
          seatIds,
        };
      },

      async recordHoldReleasedEvent({ holdId, showtimeId, actorType, now }) {
        await trx('booking_events').insert({
          booking_id: null,
          ticket_id: null,
          event_type: 'SEAT_HOLD_RELEASED',
          payload: JSON.stringify({ holdId, showtimeId, actorType }),
          created_at: now,
        });
      },
    };
  }

  async function getSeatMapSnapshot(showtimeId) {
    // Single MVCC-consistent SQL statement: 1 pool acquisition, 1 wire round-trip,
    // no BEGIN/SET TRANSACTION/COMMIT overhead, no duplicate cinemas SELECT,
    // and compact json_build_array seat rows (avoids repeating 14 JSON keys x 160 seats).
    const result = await db.raw(
      `
      WITH showtime_row AS (
        SELECT
          st.id,
          st.cinema_id AS "cinemaId",
          c.cluster_id AS "clusterId",
          c.status AS "cinemaStatus",
          st.room_id AS "roomId",
          st.format,
          st.start_at AS "startAt",
          st.end_at AS "endAt",
          st.status,
          m.title AS "movieTitle",
          m.status AS "movieStatus",
          r.name AS "roomName",
          c.name AS "cinemaName",
          clock_timestamp() AS "serverNow"
        FROM showtimes st
        JOIN movies m ON m.id = st.movie_id
        JOIN rooms r ON r.id = st.room_id
        JOIN cinemas c ON c.id = st.cinema_id
        WHERE st.id = ?
        LIMIT 1
      )
      SELECT
        row_to_json(sr) AS showtime,
        COALESCE(
          (
            SELECT json_agg(
              json_build_array(
                ss.id,
                ss.seat_id,
                s.seat_code,
                s.row_label,
                s.seat_number,
                s.display_order,
                s.position_x,
                s.position_y,
                stype.code,
                s.seat_group_id,
                s.status,
                ss.status,
                ss.current_hold_id,
                ss.hold_expires_at
              )
              ORDER BY s.display_order ASC, s.seat_number ASC, s.id ASC
            )
            FROM showtime_seats ss
            JOIN seats s ON s.id = ss.seat_id
            JOIN seat_types stype ON stype.id = s.seat_type_id
            WHERE ss.showtime_id = sr.id
              AND sr.status = 'on_sale'
              AND sr."movieStatus" IN ('now_showing', 'coming_soon')
              AND sr."startAt" > sr."serverNow"
          ),
          '[]'::json
        ) AS seats,
        COALESCE(
          (
            SELECT json_agg(row_to_json(rule_rows))
            FROM (
              SELECT
                pr.id,
                pr.name,
                pr.scope_type,
                pr.scope_id,
                st_type.code AS seat_type_code,
                pr.format,
                pr.price_vnd,
                pr.valid_from,
                pr.valid_to,
                pr.priority,
                pr.status,
                pr.created_at,
                pr.updated_at
              FROM pricing_rules pr
              JOIN seat_types st_type ON st_type.id = pr.seat_type_id
              WHERE sr.status = 'on_sale'
                AND sr."movieStatus" IN ('now_showing', 'coming_soon')
                AND sr."startAt" > sr."serverNow"
                AND pr.status = 'ACTIVE'
                AND (pr.format = sr.format OR pr.format IS NULL)
                AND (
                  (pr.scope_type = 'CINEMA' AND pr.scope_id = sr."cinemaId")
                  OR (pr.scope_type = 'CLUSTER' AND pr.scope_id = sr."clusterId")
                  OR (pr.scope_type = 'GLOBAL' AND pr.scope_id IS NULL)
                )
                AND (pr.valid_from IS NULL OR pr.valid_from <= sr."serverNow")
                AND (pr.valid_to IS NULL OR pr.valid_to > sr."serverNow")
            ) rule_rows
          ),
          '[]'::json
        ) AS "candidateRules"
      FROM showtime_row sr
      `,
      [showtimeId],
    );

    const row = result.rows?.[0];
    if (!row?.showtime) return null;
    const serverNow = new Date(row.showtime.serverNow);
    const serverNowMs = serverNow.getTime();
    const serverNowIso = serverNow.toISOString();
    const showtime = {
      ...row.showtime,
      startAt: toIso(row.showtime.startAt),
      endAt: toIso(row.showtime.endAt),
      serverNow: serverNowIso,
    };
    const rawSeats = Array.isArray(row.seats) ? row.seats : [];
    const seats = rawSeats.map((tuple) => {
      const expiresAt = tuple[13] ? new Date(tuple[13]) : null;
      const isExpiredHold =
        tuple[11] === 'HELD' && expiresAt !== null && expiresAt.getTime() <= serverNowMs;
      const effectiveStatus = isExpiredHold ? 'AVAILABLE' : tuple[11];
      return {
        showtimeSeatId: tuple[0],
        seatId: tuple[1],
        seatCode: tuple[2],
        rowLabel: tuple[3],
        seatNumber: tuple[4],
        displayOrder: tuple[5],
        positionX: tuple[6],
        positionY: tuple[7],
        seatType: tuple[8],
        seatGroupId: tuple[9],
        physicalStatus: tuple[10],
        status: effectiveStatus,
        holdExpiresAt: effectiveStatus === 'HELD' ? toIso(expiresAt) : null,
      };
    });
    const candidateRules = Array.isArray(row.candidateRules) ? row.candidateRules : [];
    return {
      serverNow: serverNowIso,
      showtime,
      seats,
      candidateRules,
    };
  }

  return {
    initializeShowtimeSeatsForPublish,
    readShowtimeAccessMetadata,
    getSeatMapData,
    getSeatMapSnapshot,
    withTransaction(callback) {
      return db.transaction((trx) => callback(createTxHandle(trx)));
    },
  };
}
