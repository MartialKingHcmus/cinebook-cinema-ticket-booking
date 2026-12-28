import { PUBLIC_MOVIE_STATUSES } from './showtimes.constants.js';

const SORT_COLUMN_MAP = {
  startAt: 'showtimes.start_at',
  createdAt: 'showtimes.created_at',
};

const SHOWTIME_SELECT_COLUMNS = [
  'showtimes.id',
  'showtimes.movie_id',
  'showtimes.cinema_id',
  'showtimes.room_id',
  'showtimes.format',
  'showtimes.start_at',
  'showtimes.end_at',
  'showtimes.buffer_minutes',
  'showtimes.occupied_until_at',
  'showtimes.sellable_seat_count',
  'showtimes.status',
  'showtimes.created_by',
  'showtimes.created_at',
  'showtimes.updated_at',
  'movies.status as movie_status',
  'movies.title as movie_title',
  'cinemas.cluster_id as cluster_id',
];

function applyShowtimeFilters(
  queryBuilder,
  {
    movieId,
    cinemaId,
    roomId,
    clusterIds,
    format,
    status,
    startFromUtc,
    startToUtc,
    publicOnly = false,
  },
) {
  if (movieId) queryBuilder.where('showtimes.movie_id', movieId);
  if (cinemaId) queryBuilder.where('showtimes.cinema_id', cinemaId);
  if (roomId) queryBuilder.where('showtimes.room_id', roomId);
  if (format) queryBuilder.where('showtimes.format', format);
  if (status) queryBuilder.where('showtimes.status', status);

  if (startFromUtc) queryBuilder.where('showtimes.start_at', '>=', startFromUtc);
  if (startToUtc) queryBuilder.where('showtimes.start_at', '<', startToUtc);

  if (publicOnly) {
    queryBuilder.whereIn('movies.status', PUBLIC_MOVIE_STATUSES);
    queryBuilder.whereNot('showtimes.status', 'draft');
  }

  if (Array.isArray(clusterIds)) {
    queryBuilder.whereIn('cinemas.cluster_id', clusterIds);
  }
}

export async function getServerNow(db) {
  const {
    rows: [row],
  } = await db.raw('SELECT clock_timestamp() AS now');
  return row.now instanceof Date ? row.now : new Date(row.now);
}

export async function findPublicMovie(db, movieId) {
  return db('movies')
    .select('id', 'duration_minutes', 'status')
    .where({ id: movieId })
    .whereIn('status', PUBLIC_MOVIE_STATUSES)
    .first();
}

export async function findMovieById(db, movieId) {
  return db('movies').select('id', 'duration_minutes', 'status').where({ id: movieId }).first();
}

export async function findPublicCinema(db, cinemaId) {
  return db('cinemas')
    .join('cinema_clusters', 'cinema_clusters.id', 'cinemas.cluster_id')
    .select('cinemas.id', 'cinemas.cluster_id', 'cinemas.status')
    .where('cinemas.id', cinemaId)
    .andWhere('cinemas.status', 'ACTIVE')
    .andWhere('cinema_clusters.status', 'ACTIVE')
    .first();
}

export async function findCinemaWithCluster(db, cinemaId) {
  return db('cinemas')
    .join('cinema_clusters', 'cinema_clusters.id', 'cinemas.cluster_id')
    .select(
      'cinemas.id',
      'cinemas.cluster_id',
      'cinemas.status as cinema_status',
      'cinema_clusters.status as cluster_status',
    )
    .where('cinemas.id', cinemaId)
    .first();
}

export async function findRoomWithCinema(db, roomId) {
  return db('rooms')
    .join('cinemas', 'cinemas.id', 'rooms.cinema_id')
    .join('cinema_clusters', 'cinema_clusters.id', 'cinemas.cluster_id')
    .select(
      'rooms.id',
      'rooms.cinema_id',
      'rooms.supported_formats',
      'rooms.status as room_status',
      'cinemas.cluster_id',
      'cinemas.status as cinema_status',
      'cinema_clusters.status as cluster_status',
    )
    .where('rooms.id', roomId)
    .first();
}

export async function findShowtimeScopeRow(db, showtimeId) {
  return db('showtimes')
    .join('cinemas', 'cinemas.id', 'showtimes.cinema_id')
    .select(
      'showtimes.id',
      'showtimes.movie_id',
      'showtimes.cinema_id',
      'showtimes.room_id',
      'cinemas.cluster_id',
    )
    .where('showtimes.id', showtimeId)
    .first();
}

export async function listShowtimes(db, filters) {
  const sortColumn = SORT_COLUMN_MAP[filters.sort] ?? 'showtimes.start_at';
  const direction = filters.order === 'desc' ? 'desc' : 'asc';
  const offset = (filters.page - 1) * filters.pageSize;

  const baseCount = db('showtimes')
    .join('movies', 'movies.id', 'showtimes.movie_id')
    .join('cinemas', 'cinemas.id', 'showtimes.cinema_id');
  applyShowtimeFilters(baseCount, filters);

  const [{ count }] = await baseCount.count('* as count');
  const totalItems = Number(count);
  if (totalItems === 0) {
    return { items: [], totalItems: 0 };
  }

  const listQuery = db('showtimes')
    .join('movies', 'movies.id', 'showtimes.movie_id')
    .join('cinemas', 'cinemas.id', 'showtimes.cinema_id')
    .select(SHOWTIME_SELECT_COLUMNS);
  applyShowtimeFilters(listQuery, filters);

  const items = await listQuery
    .orderBy([
      { column: sortColumn, order: direction },
      { column: 'showtimes.id', order: direction },
    ])
    .limit(filters.pageSize)
    .offset(offset);

  return { items, totalItems };
}

export async function findShowtimeWithContext(db, showtimeId) {
  return db('showtimes')
    .join('movies', 'movies.id', 'showtimes.movie_id')
    .join('cinemas', 'cinemas.id', 'showtimes.cinema_id')
    .select(SHOWTIME_SELECT_COLUMNS)
    .where('showtimes.id', showtimeId)
    .first();
}

export async function lockRoomsByIds(trx, roomIds) {
  const uniqueSorted = [...new Set(roomIds.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (uniqueSorted.length === 0) return [];
  return trx('rooms')
    .select('id', 'cinema_id', 'supported_formats', 'status')
    .whereIn('id', uniqueSorted)
    .orderBy('id', 'asc')
    .forUpdate();
}

export class ShowtimeLockSetChanged extends Error {}

const sortedIds = (ids) => [...new Set(ids.filter(Boolean).map((id) => id.toLowerCase()))].sort();

// Cooperative prefix for catalog and TV2 mutations. SHARE blocks updates while
// remaining compatible with FK KEY SHARE checks and other Showtime readers.
export async function lockScheduleResources(trx, { movieIds, cinemaIds, roomIds }, beforeRooms) {
  const roomKeys = sortedIds(roomIds);
  const roomsBefore = await trx('rooms').select('id', 'cinema_id').whereIn('id', roomKeys);
  const cinemaKeys = sortedIds([...cinemaIds, ...roomsBefore.map((row) => row.cinema_id)]);
  const cinemasBefore = await trx('cinemas').select('id', 'cluster_id').whereIn('id', cinemaKeys);
  const movies = await trx('movies')
    .whereIn('id', sortedIds(movieIds))
    .orderBy('id')
    .forShare()
    .select('id', 'duration_minutes', 'status');
  await trx('cinema_clusters')
    .whereIn('id', sortedIds(cinemasBefore.map((row) => row.cluster_id)))
    .orderBy('id')
    .forShare()
    .select('id');
  const cinemas = await trx('cinemas')
    .whereIn('id', cinemaKeys)
    .orderBy('id')
    .forShare()
    .select('id', 'cluster_id');
  const sameParents = (before, after, key) =>
    before.length === after.length &&
    before.every((row) =>
      after.some((current) => current.id === row.id && current[key] === row[key]),
    );
  if (!sameParents(cinemasBefore, cinemas, 'cluster_id')) throw new ShowtimeLockSetChanged();
  await beforeRooms?.();
  const rooms = await lockRoomsByIds(trx, roomKeys);
  if (!sameParents(roomsBefore, rooms, 'cinema_id')) throw new ShowtimeLockSetChanged();
  return { movies, cinemaIds: cinemas.map((row) => row.id), roomIds: rooms.map((row) => row.id) };
}

export async function lockShowtimeById(trx, showtimeId) {
  return trx('showtimes').select('*').where({ id: showtimeId }).forUpdate().first();
}

export async function findOverlappingShowtime(
  trx,
  { roomId, startAt, occupiedUntilAt, excludeShowtimeId },
) {
  const startIso = startAt instanceof Date ? startAt.toISOString() : startAt;
  const occupiedIso =
    occupiedUntilAt instanceof Date ? occupiedUntilAt.toISOString() : occupiedUntilAt;
  const startMs = Date.parse(startIso);
  const occupiedMs = Date.parse(occupiedIso);
  if (Number.isFinite(startMs) && Number.isFinite(occupiedMs) && occupiedMs <= startMs) {
    return undefined;
  }

  // Matches the C11 GiST exclusion expression `ex_showtimes_room_occupied` verbatim so
  // PostgreSQL uses Index Scan instead of Seq Scan on large showtime tables (DB-PERF-01 Q7e).
  const query = trx('showtimes')
    .select('id')
    .where('room_id', roomId)
    .andWhereRaw(
      "tstzrange(start_at, occupied_until_at, '[)') && tstzrange(?::timestamptz, ?::timestamptz, '[)')",
      [startIso, occupiedIso],
    );
  if (excludeShowtimeId) {
    query.whereNot('id', excludeShowtimeId);
  }
  return query.first();
}

export async function insertShowtime(trx, row) {
  const [inserted] = await trx('showtimes').insert(row).returning('*');
  return inserted;
}

export async function updateShowtime(trx, showtimeId, patch) {
  const [updated] = await trx('showtimes')
    .where({ id: showtimeId })
    .update({ ...patch, updated_at: trx.fn.now() })
    .returning('*');
  return updated ?? null;
}

export async function publishShowtimeIfSellable(
  trx,
  showtimeId,
  { sellableSeatCount, pricingRuleIds = [] },
) {
  const query = trx('showtimes')
    .where({ id: showtimeId, status: 'draft' })
    .andWhereRaw('clock_timestamp() < start_at');
  if (pricingRuleIds.length > 0) {
    query.andWhereRaw(
      `NOT EXISTS (
        SELECT 1 FROM pricing_rules
        WHERE id = ANY(?::uuid[])
          AND (
            status <> 'ACTIVE'
            OR (valid_to IS NOT NULL AND clock_timestamp() >= valid_to)
          )
      )`,
      [pricingRuleIds],
    );
  }
  const [updated] = await query
    .update({
      status: 'on_sale',
      sellable_seat_count: sellableSeatCount,
      updated_at: trx.fn.now(),
    })
    .returning('*');
  return updated ?? null;
}

export async function listActiveRoomSeatsWithTypes(trx, roomId) {
  return trx('seats')
    .join('seat_types', 'seat_types.id', 'seats.seat_type_id')
    .select(
      'seats.id',
      'seats.room_id',
      'seats.seat_type_id',
      'seats.seat_code',
      'seats.seat_group_id',
      'seats.status',
      'seat_types.code as seat_type_code',
    )
    .where('seats.room_id', roomId)
    .andWhere('seats.status', 'ACTIVE')
    .orderBy('seats.id', 'asc');
}

export async function findEffectivePricingRule(
  trx,
  { cinemaId, clusterId, format, seatTypeId, atTime },
) {
  const atTimeIso = atTime instanceof Date ? atTime.toISOString() : atTime;
  const { rows } = await trx.raw(
    `
      SELECT id, price_vnd, scope_type, format, priority
      FROM pricing_rules
      WHERE status = 'ACTIVE'
        AND seat_type_id = ?
        AND (
          (scope_type = 'CINEMA' AND scope_id = ?)
          OR (scope_type = 'CLUSTER' AND scope_id = ?)
          OR (scope_type = 'GLOBAL' AND scope_id IS NULL)
        )
        AND (format = ? OR format IS NULL)
        AND (valid_from IS NULL OR valid_from <= ?)
        AND (valid_to IS NULL OR ? < valid_to)
      ORDER BY
        CASE scope_type WHEN 'CINEMA' THEN 3 WHEN 'CLUSTER' THEN 2 ELSE 1 END DESC,
        CASE WHEN format = ? THEN 2 ELSE 1 END DESC,
        priority DESC,
        created_at DESC,
        id ASC
      LIMIT 1
      FOR SHARE
    `,
    [seatTypeId, cinemaId, clusterId, format, atTimeIso, atTimeIso, format],
  );
  return rows[0] ?? null;
}

export async function syncShowtimeLifecycle(db, { now } = {}) {
  const referenceTime = now ? new Date(now).toISOString() : (await getServerNow(db)).toISOString();

  return db.transaction(async (trx) => {
    const completedCount = await trx('showtimes')
      .whereIn('status', ['on_sale', 'started'])
      .andWhere('end_at', '<=', referenceTime)
      .update({ status: 'completed', updated_at: trx.fn.now() });

    const startedCount = await trx('showtimes')
      .where('status', 'on_sale')
      .andWhere('start_at', '<=', referenceTime)
      .andWhere('end_at', '>', referenceTime)
      .update({ status: 'started', updated_at: trx.fn.now() });

    return { startedCount, completedCount, at: referenceTime };
  });
}
