import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC01 from '../src/db/migrations/202612140001_tv1_create_users_and_roles.js';
import * as mC02 from '../src/db/migrations/202612140002_tv1_create_user_roles_and_token_families.js';
import * as mC03 from '../src/db/migrations/202612140003_tv1_create_refresh_tokens.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC05 from '../src/db/migrations/202612140005_tv1_create_user_cluster_assignments.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
import * as mC09 from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as mC10 from '../src/db/migrations/202612140010_create_movie_genres.js';
import * as mC11 from '../src/db/migrations/202612140011_create_showtimes.js';
import * as mMovieBackdrops from '../src/db/migrations/202612280002_add_movie_backdrops.js';
import * as genresRepo from '../src/modules/genres/genres.repository.js';
import * as moviesRepo from '../src/modules/movies/movies.repository.js';
import * as showtimesRepo from '../src/modules/showtimes/showtimes.repository.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

const DATASET_SCALE = {
  clusters: 3,
  cinemasPerCluster: 2,
  roomsPerCinema: 4,
  genres: 13,
  movies: 2000,
  daysPast: 95,
  daysFuture: 29,
  slotsPerRoomPerDay: 4,
};

const CANDIDATE_INDEXES = [
  {
    name: 'idx_movies_status_release_id',
    table: 'movies',
    ddl: 'CREATE INDEX idx_movies_status_release_id ON movies (status, release_date DESC NULLS LAST, id DESC)',
  },
  {
    name: 'idx_movie_genres_genre_movie',
    table: 'movie_genres',
    ddl: 'CREATE INDEX idx_movie_genres_genre_movie ON movie_genres (genre_id, movie_id)',
  },
  {
    name: 'idx_showtimes_movie_start_id',
    table: 'showtimes',
    ddl: 'CREATE INDEX idx_showtimes_movie_start_id ON showtimes (movie_id, start_at, id)',
  },
  {
    name: 'idx_showtimes_cinema_start_id',
    table: 'showtimes',
    ddl: 'CREATE INDEX idx_showtimes_cinema_start_id ON showtimes (cinema_id, start_at, id)',
  },
  {
    name: 'idx_showtimes_status_start_id',
    table: 'showtimes',
    ddl: 'CREATE INDEX idx_showtimes_status_start_id ON showtimes (status, start_at, id)',
  },
  {
    name: 'idx_showtimes_active_lifecycle_end',
    table: 'showtimes',
    ddl: "CREATE INDEX idx_showtimes_active_lifecycle_end ON showtimes (end_at) WHERE status IN ('on_sale', 'started')",
  },
];

function deterministicUuid(groupHex, index) {
  return `${groupHex}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function buildSyntheticDataset(anchorDate = new Date()) {
  const anchorUtcMs = Date.UTC(
    anchorDate.getUTCFullYear(),
    anchorDate.getUTCMonth(),
    anchorDate.getUTCDate(),
    0,
    0,
    0,
  );
  const managerUserId = deterministicUuid('a1000001', 1);

  const users = [
    {
      id: managerUserId,
      email: 'tv3-perf-manager@cinebook.test',
      password_hash: '$2b$10$tv3PerformanceBenchmarkPlaceholderHashValue00000000000',
      full_name: 'TV3 Benchmark Manager',
      status: 'ACTIVE',
    },
  ];

  const clusters = [];
  const cinemas = [];
  const rooms = [];
  const roomFormatsByIndex = [
    { screen_type: '2D', supported_formats: ['2D'] },
    { screen_type: '2D', supported_formats: ['2D', '3D'] },
    { screen_type: '3D', supported_formats: ['2D', '3D'] },
    { screen_type: 'IMAX', supported_formats: ['2D', '3D', 'IMAX'] },
  ];

  let cinemaSeq = 1;
  let roomSeq = 1;
  for (let c = 1; c <= DATASET_SCALE.clusters; c += 1) {
    const clusterId = deterministicUuid('a1000002', c);
    clusters.push({
      id: clusterId,
      code: `perf-cluster-${c}`,
      name: `Performance Cluster ${c}`,
      address: `Cluster ${c} HQ`,
      status: 'ACTIVE',
    });

    for (let ci = 1; ci <= DATASET_SCALE.cinemasPerCluster; ci += 1) {
      const cinemaId = deterministicUuid('a1000003', cinemaSeq);
      cinemas.push({
        id: cinemaId,
        cluster_id: clusterId,
        name: `Performance Cinema ${cinemaSeq}`,
        address: `District ${cinemaSeq}, HCMC`,
        status: 'ACTIVE',
      });

      for (let r = 0; r < DATASET_SCALE.roomsPerCinema; r += 1) {
        const roomId = deterministicUuid('a1000004', roomSeq);
        const fmt = roomFormatsByIndex[r % roomFormatsByIndex.length];
        rooms.push({
          id: roomId,
          cinema_id: cinemaId,
          name: `Room ${String(r + 1).padStart(2, '0')}`,
          screen_type: fmt.screen_type,
          supported_formats: fmt.supported_formats,
          total_rows: 8,
          total_cols: 10,
          layout_version: 1,
          status: 'ACTIVE',
        });
        roomSeq += 1;
      }
      cinemaSeq += 1;
    }
  }

  const genreNames = [
    'Action',
    'Sci-Fi',
    'Drama',
    'Comedy',
    'Horror',
    'Animation',
    'Thriller',
    'Romance',
    'Adventure',
    'Fantasy',
    'Documentary',
    'Crime',
    'Experimental',
  ];
  const genres = genreNames.map((name, idx) => ({
    id: deterministicUuid('a1000005', idx + 1),
    name,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  }));
  const activeGenreCount = genres.length - 1; // Keep 'Experimental' unused to benchmark deletable genre guard

  const movies = [];
  const movieGenres = [];
  const baseReleaseMs = Date.UTC(2022, 0, 1);

  for (let m = 1; m <= DATASET_SCALE.movies; m += 1) {
    const movieId = deterministicUuid('a1000006', m);
    let status = 'hidden';
    if (m <= 350) {
      status = 'now_showing';
    } else if (m <= 800) {
      status = 'coming_soon';
    }

    const isCyberTitle = m <= 15;
    const title = isCyberTitle
      ? `Cyber Odyssey Chapter ${String(m).padStart(2, '0')}`
      : `Cinebook Feature Film ${String(m).padStart(4, '0')}`;
    const releaseDate =
      m % 20 === 0
        ? null
        : new Date(baseReleaseMs + ((m * 17) % 1500) * 86_400_000).toISOString().slice(0, 10);

    movies.push({
      id: movieId,
      title,
      slug: `perf-movie-${String(m).padStart(4, '0')}`,
      synopsis: `Benchmark synthetic synopsis for movie #${m}.`,
      duration_minutes: 100 + (m % 40),
      director: `Director ${(m % 50) + 1}`,
      cast_names: [`Actor ${(m % 100) + 1}`, `Actor ${((m + 7) % 100) + 1}`],
      poster_url: `https://cdn.cinebook.test/posters/movie-${m}.jpg`,
      trailer_url: null,
      age_rating: ['P', 'T13', 'T16', 'T18'][m % 4],
      release_date: releaseDate,
      status,
    });

    const primaryGenreIdx = (m - 1) % activeGenreCount;
    const secondaryGenreIdx = (primaryGenreIdx + 1 + (m % 5)) % activeGenreCount;
    movieGenres.push({ movie_id: movieId, genre_id: genres[primaryGenreIdx].id });
    if (secondaryGenreIdx !== primaryGenreIdx) {
      movieGenres.push({ movie_id: movieId, genre_id: genres[secondaryGenreIdx].id });
    }
  }

  const nowShowingIds = movies.slice(0, 350).map((m) => m.id);
  const targetMovieId = nowShowingIds[0];
  const showtimes = [];
  const slotHoursUtc = [1, 5, 9, 13];
  const totalDays = DATASET_SCALE.daysPast + 1 + DATASET_SCALE.daysFuture;
  let showtimeSeq = 1;

  for (
    let dayOffset = -DATASET_SCALE.daysPast;
    dayOffset <= DATASET_SCALE.daysFuture;
    dayOffset += 1
  ) {
    const dayStartMs = anchorUtcMs + dayOffset * 86_400_000;

    for (let rIdx = 0; rIdx < rooms.length; rIdx += 1) {
      const room = rooms[rIdx];

      for (let sIdx = 0; sIdx < DATASET_SCALE.slotsPerRoomPerDay; sIdx += 1) {
        const startMs = dayStartMs + slotHoursUtc[sIdx] * 3_600_000;
        const durationMin = 120;
        const endMs = startMs + durationMin * 60_000;
        const occupiedMs = endMs + 15 * 60_000;

        // Assign targetMovieId deterministically to ~1% of showtimes across cinemas and dates
        let movieId;
        if ((rIdx * 4 + sIdx) % 24 === 0 && dayOffset >= -10 && dayOffset <= 20) {
          movieId = targetMovieId;
        } else if (dayOffset === 1 && sIdx === 1 && rIdx < 6) {
          movieId = targetMovieId;
        } else {
          movieId = nowShowingIds[(showtimeSeq * 7 + rIdx) % nowShowingIds.length];
        }

        let status;
        let sellableSeatCount;
        if (dayOffset < 0) {
          status = 'completed';
          sellableSeatCount = 80;
        } else if (dayOffset === 0) {
          // Day 0 slots:
          // slot 0 (01:00..03:00Z): 'started' (eligible for completed sweep at 06:00Z)
          // slot 1 (05:00..07:00Z): 'on_sale' (eligible for started sweep at 06:00Z)
          // slot 2 (09:00..11:00Z), slot 3 (13:00..15:00Z): 'on_sale'
          status = sIdx === 0 ? 'started' : 'on_sale';
          sellableSeatCount = 80;
        } else {
          // Future days (+1..+29): ~85% on_sale, ~15% draft (ensure targetMovieId & day+1 remain on_sale)
          const isDraft = dayOffset >= 3 && showtimeSeq % 7 === 0 && movieId !== targetMovieId;
          status = isDraft ? 'draft' : 'on_sale';
          sellableSeatCount = isDraft ? null : 80;
        }

        const format =
          room.supported_formats[(dayOffset + 100 + sIdx) % room.supported_formats.length];

        showtimes.push({
          id: deterministicUuid('a1000007', showtimeSeq),
          movie_id: movieId,
          cinema_id: room.cinema_id,
          room_id: room.id,
          format,
          start_at: new Date(startMs).toISOString(),
          end_at: new Date(endMs).toISOString(),
          buffer_minutes: 15,
          occupied_until_at: new Date(occupiedMs).toISOString(),
          sellable_seat_count: sellableSeatCount,
          status,
          created_by: managerUserId,
        });
        showtimeSeq += 1;
      }
    }
  }

  // Target VN date = tomorrow in Vietnam (+07:00): [anchorUtcMs + 17h, anchorUtcMs + 41h)
  const targetVnDayStartUtc = new Date(anchorUtcMs + 17 * 3_600_000).toISOString();
  const targetVnDayEndUtc = new Date(anchorUtcMs + 41 * 3_600_000).toISOString();
  const targetVnWeekEndUtc = new Date(anchorUtcMs + (17 + 7 * 24) * 3_600_000).toISOString();
  const lifecycleReferenceUtc = new Date(anchorUtcMs + 6 * 3_600_000).toISOString();
  const draftShowtimeIds = showtimes
    .filter((s) => s.status === 'draft')
    .slice(0, 200)
    .map((s) => s.id);

  // Non-overlapping future rows for INSERT write-overhead benchmark (day +45..+55)
  const writeInsertShowtimes = [];
  for (let i = 0; i < 200; i += 1) {
    const room = rooms[i % rooms.length];
    const daySlot = Math.floor(i / rooms.length);
    const startMs = anchorUtcMs + (45 + daySlot) * 86_400_000 + 8 * 3_600_000;
    const endMs = startMs + 120 * 60_000;
    const occupiedMs = endMs + 15 * 60_000;
    writeInsertShowtimes.push({
      id: deterministicUuid('a1000008', i + 1),
      movie_id: nowShowingIds[i % nowShowingIds.length],
      cinema_id: room.cinema_id,
      room_id: room.id,
      format: room.supported_formats[0],
      start_at: new Date(startMs).toISOString(),
      end_at: new Date(endMs).toISOString(),
      buffer_minutes: 15,
      occupied_until_at: new Date(occupiedMs).toISOString(),
      sellable_seat_count: 80,
      status: 'on_sale',
      created_by: managerUserId,
    });
  }

  const writeInsertMovies = [];
  const writeInsertMovieGenres = [];
  for (let i = 1; i <= 100; i += 1) {
    const movieId = deterministicUuid('a1000009', i);
    writeInsertMovies.push({
      id: movieId,
      title: `Write Benchmark Movie ${i}`,
      slug: `write-bench-movie-${i}`,
      synopsis: 'Write overhead measurement row.',
      duration_minutes: 115,
      director: 'Benchmark Director',
      cast_names: ['Actor A'],
      poster_url: null,
      trailer_url: null,
      age_rating: 'T13',
      release_date: '2026-12-30',
      status: 'now_showing',
    });
    writeInsertMovieGenres.push(
      { movie_id: movieId, genre_id: genres[i % genres.length].id },
      { movie_id: movieId, genre_id: genres[(i + 1) % genres.length].id },
    );
  }

  return {
    anchorUtcMs,
    totalDays,
    users,
    clusters,
    cinemas,
    rooms,
    genres,
    movies,
    movieGenres,
    showtimes,
    targets: {
      clusterId: clusters[0].id,
      cinemaId: cinemas[0].id,
      roomId: rooms[0].id,
      genreId: genres[0].id,
      unusedGenreId: genres[genres.length - 1].id,
      movieId: targetMovieId,
      batchMovieIds: nowShowingIds.slice(0, 20),
      vnDayStartUtc: targetVnDayStartUtc,
      vnDayEndUtc: targetVnDayEndUtc,
      vnWeekEndUtc: targetVnWeekEndUtc,
      lifecycleReferenceUtc,
      overlapCheckStartUtc: new Date(anchorUtcMs + 86_400_000 + 5 * 3_600_000).toISOString(),
      overlapCheckOccupiedEndUtc: new Date(
        anchorUtcMs + 86_400_000 + 5 * 3_600_000 + 135 * 60_000,
      ).toISOString(),
      draftShowtimeIds,
      writeInsertShowtimes,
      writeInsertMovies,
      writeInsertMovieGenres,
    },
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function extractPlanNodes(planNode, acc = []) {
  if (!planNode) return acc;
  const label = planNode['Index Name']
    ? `${planNode['Node Type']}(${planNode['Index Name']})`
    : planNode['Node Type'];
  acc.push(label);
  if (Array.isArray(planNode.Plans)) {
    for (const child of planNode.Plans) {
      extractPlanNodes(child, acc);
    }
  }
  return acc;
}

async function captureKnexQueries(db, fn) {
  const captured = [];
  const listener = (queryData) => {
    captured.push({
      sql: queryData.sql,
      bindings: Array.isArray(queryData.bindings) ? [...queryData.bindings] : [],
    });
  };
  db.on('query', listener);
  try {
    const result = await fn();
    return { result, queries: captured };
  } finally {
    db.off('query', listener);
  }
}

function toKnexRawSql(sql, bindings = []) {
  if (bindings.length === 0 || sql.includes('?')) {
    return sql;
  }
  let expectedIndex = 0;
  const converted = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    expectedIndex += 1;
    if (Number(numStr) !== expectedIndex) {
      throw new Error(
        `Unexpected non-sequential parameter placeholder $${numStr} (expected $${expectedIndex})`,
      );
    }
    return '?';
  });
  if (expectedIndex !== bindings.length) {
    throw new Error(
      `Placeholder count mismatch while converting PG SQL: found ${expectedIndex}, bindings=${bindings.length}`,
    );
  }
  return converted;
}

async function explainQuery(db, { sql, bindings = [], rollbackWrite = false, runs = 3 }) {
  const knexSql = toKnexRawSql(sql, bindings);
  const runOnce = async (format) => {
    const stmt = `EXPLAIN (ANALYZE, BUFFERS, FORMAT ${format}) ${knexSql}`;
    if (rollbackWrite) {
      let rows;
      const trx = await db.transaction();
      try {
        ({ rows } = await trx.raw(stmt, bindings));
      } finally {
        await trx.rollback();
      }
      return rows;
    }
    const { rows } = await db.raw(stmt, bindings);
    return rows;
  };

  // Warmup pass so baseline and indexed runs compare consistent warm-cache buffer behavior
  await runOnce('JSON');

  const execTimes = [];
  const planTimes = [];
  let samplePlan = null;

  for (let i = 0; i < runs; i += 1) {
    const rows = await runOnce('JSON');
    const doc = rows[0]['QUERY PLAN'][0];
    execTimes.push(doc['Execution Time']);
    planTimes.push(doc['Planning Time']);
    if (i === runs - 1) {
      samplePlan = doc;
    }
  }

  const textRows = await runOnce('TEXT');
  const textPlan = textRows.map((row) => row['QUERY PLAN']).join('\n');
  const root = samplePlan.Plan;
  const isModify = root['Node Type'] === 'ModifyTable';
  const childScan = isModify ? root.Plans?.[0] : null;
  const affectedRows = isModify ? (childScan?.['Actual Rows'] ?? 0) : (root['Actual Rows'] ?? null);

  return {
    planningTimeMs: round3(median(planTimes)),
    executionTimeMs: round3(median(execTimes)),
    actualRows: root['Actual Rows'] ?? null,
    affectedRows,
    sharedHitBlocks: root['Shared Hit Blocks'] ?? 0,
    sharedReadBlocks: root['Shared Read Blocks'] ?? 0,
    sharedDirtiedBlocks: root['Shared Dirtied Blocks'] ?? 0,
    totalBufferBlocks: (root['Shared Hit Blocks'] ?? 0) + (root['Shared Read Blocks'] ?? 0),
    scanTimeMs: childScan ? round3(childScan['Actual Total Time'] ?? 0) : null,
    scanBufferBlocks: childScan
      ? (childScan['Shared Hit Blocks'] ?? 0) + (childScan['Shared Read Blocks'] ?? 0)
      : null,
    nodes: extractPlanNodes(root),
    textPlan,
  };
}

async function readStorageStats(db) {
  const { rows: tables } = await db.raw(`
    SELECT
      c.relname AS table_name,
      pg_relation_size(c.oid)::bigint AS heap_bytes,
      pg_indexes_size(c.oid)::bigint AS indexes_bytes,
      pg_total_relation_size(c.oid)::bigint AS total_bytes,
      c.reltuples::bigint AS estimated_rows
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relkind = 'r'
      AND c.relname IN ('movies', 'genres', 'movie_genres', 'showtimes')
    ORDER BY c.relname
  `);

  const { rows: indexes } = await db.raw(`
    SELECT
      t.relname AS table_name,
      i.relname AS index_name,
      pg_relation_size(i.oid)::bigint AS size_bytes,
      pg_get_indexdef(i.oid) AS definition
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname IN ('movies', 'genres', 'movie_genres', 'showtimes')
    ORDER BY t.relname, i.relname
  `);

  return {
    tables: tables.map((r) => ({
      tableName: r.table_name,
      heapBytes: Number(r.heap_bytes),
      indexesBytes: Number(r.indexes_bytes),
      totalBytes: Number(r.total_bytes),
      estimatedRows: Number(r.estimated_rows),
    })),
    indexes: indexes.map((r) => ({
      tableName: r.table_name,
      indexName: r.index_name,
      sizeBytes: Number(r.size_bytes),
      definition: r.definition,
    })),
  };
}

async function measureWriteOverhead(db, targets) {
  const insertShowtimesSql = db('showtimes').insert(targets.writeInsertShowtimes).toSQL();
  const updateShowtimesSql = db('showtimes')
    .whereIn('id', targets.draftShowtimeIds)
    .update({
      status: 'on_sale',
      sellable_seat_count: 80,
      updated_at: db.fn.now(),
    })
    .toSQL();
  const deleteShowtimesSql = db('showtimes').whereIn('id', targets.draftShowtimeIds).del().toSQL();
  const insertMoviesSql = db('movies').insert(targets.writeInsertMovies).toSQL();
  const insertMovieGenresSql = db('movie_genres').insert(targets.writeInsertMovieGenres).toSQL();

  const w1 = await explainQuery(db, {
    sql: insertShowtimesSql.sql,
    bindings: insertShowtimesSql.bindings,
    rollbackWrite: true,
    runs: 3,
  });
  const w2 = await explainQuery(db, {
    sql: updateShowtimesSql.sql,
    bindings: updateShowtimesSql.bindings,
    rollbackWrite: true,
    runs: 3,
  });
  const w3 = await explainQuery(db, {
    sql: deleteShowtimesSql.sql,
    bindings: deleteShowtimesSql.bindings,
    rollbackWrite: true,
    runs: 3,
  });

  // Measure combined movie + movie_genres insert inside single rolled-back transaction
  const movieWriteTimes = [];
  for (let i = 0; i < 4; i += 1) {
    const trx = await db.transaction();
    try {
      const t0 = performance.now();
      await trx.raw(insertMoviesSql.sql, insertMoviesSql.bindings);
      await trx.raw(insertMovieGenresSql.sql, insertMovieGenresSql.bindings);
      const elapsed = performance.now() - t0;
      if (i > 0) movieWriteTimes.push(elapsed);
    } finally {
      await trx.rollback();
    }
  }

  return {
    W1_insert_200_showtimes: {
      executionTimeMs: w1.executionTimeMs,
      totalBufferBlocks: w1.totalBufferBlocks,
      sharedDirtiedBlocks: w1.sharedDirtiedBlocks,
    },
    W2_update_200_showtimes_publish: {
      executionTimeMs: w2.executionTimeMs,
      totalBufferBlocks: w2.totalBufferBlocks,
      sharedDirtiedBlocks: w2.sharedDirtiedBlocks,
    },
    W3_delete_200_showtimes: {
      executionTimeMs: w3.executionTimeMs,
      totalBufferBlocks: w3.totalBufferBlocks,
      sharedDirtiedBlocks: w3.sharedDirtiedBlocks,
    },
    W4_insert_100_movies_200_genres: {
      executionTimeMs: round3(median(movieWriteTimes)),
    },
  };
}

describe('TV3 performance benchmark dataset and index invariants (unit)', () => {
  it('builds a valid, deterministic, non-overlapping synthetic dataset matching C09-C11 constraints', () => {
    const dataset = buildSyntheticDataset(new Date('2026-12-26T12:00:00.000Z'));

    expect(dataset.clusters).toHaveLength(3);
    expect(dataset.cinemas).toHaveLength(6);
    expect(dataset.rooms).toHaveLength(24);
    expect(dataset.genres).toHaveLength(13);
    expect(dataset.movies).toHaveLength(2000);
    expect(dataset.movieGenres.length).toBeGreaterThanOrEqual(3800);
    expect(dataset.showtimes).toHaveLength(24 * 125 * 4);
    expect(dataset.targets.draftShowtimeIds).toHaveLength(200);

    const movieGenrePairs = new Set();
    for (const pair of dataset.movieGenres) {
      const key = `${pair.movie_id}:${pair.genre_id}`;
      expect(movieGenrePairs.has(key)).toBe(false);
      movieGenrePairs.add(key);
    }

    const roomMap = new Map(dataset.rooms.map((r) => [r.id, r]));
    const byRoom = new Map();
    for (const st of dataset.showtimes) {
      const room = roomMap.get(st.room_id);
      expect(room).toBeDefined();
      expect(room.cinema_id).toBe(st.cinema_id);
      expect(room.supported_formats).toContain(st.format);
      expect(st.buffer_minutes).toBe(15);
      expect(Date.parse(st.occupied_until_at) - Date.parse(st.end_at)).toBe(15 * 60_000);
      if (st.status === 'draft') {
        expect(st.sellable_seat_count).toBeNull();
      } else {
        expect(st.sellable_seat_count).toBeGreaterThan(0);
      }

      const list = byRoom.get(st.room_id) ?? [];
      list.push(st);
      byRoom.set(st.room_id, list);
    }

    for (const list of byRoom.values()) {
      list.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
      for (let i = 1; i < list.length; i += 1) {
        expect(Date.parse(list[i].start_at)).toBeGreaterThanOrEqual(
          Date.parse(list[i - 1].occupied_until_at),
        );
      }
    }
  });

  it('defines 6 non-redundant candidate indexes on TV3-owned tables only', () => {
    const ownedTables = new Set(['movies', 'genres', 'movie_genres', 'showtimes']);
    expect(CANDIDATE_INDEXES).toHaveLength(6);
    const names = new Set();
    for (const idx of CANDIDATE_INDEXES) {
      expect(ownedTables.has(idx.table)).toBe(true);
      expect(names.has(idx.name)).toBe(false);
      names.add(idx.name);
      expect(idx.ddl).toContain(`CREATE INDEX ${idx.name} ON ${idx.table}`);
    }
  });

  it('converts pg-positioned $1..$N SQL from Knex query events back to raw bindings cleanly', () => {
    const dryDb = knex({ client: 'pg' });
    const capturedStyleSql =
      'select "movies"."id" from "movies" where "movies"."status" in ($1, $2) and movies.title ILIKE $3 ESCAPE \'\\\' limit $4';
    const bindings = ['now_showing', 'coming_soon', '%Cyber Odyssey%', 8];
    const normalized = toKnexRawSql(capturedStyleSql, bindings);
    const compiled = dryDb
      .raw(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${normalized}`, bindings)
      .toSQL()
      .toNative();

    expect(compiled.sql).toContain('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)');
    expect(compiled.sql).toContain('$4');
    expect(compiled.bindings).toEqual(bindings);

    // Already-Knex ? placeholders remain untouched
    const rawQ = 'select "id" from "showtimes" where "room_id" = ? limit ?';
    expect(toKnexRawSql(rawQ, ['r1', 1])).toBe(rawQ);
  });
});

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV3 Movies & Showtimes EXPLAIN (ANALYZE, BUFFERS) benchmark (PostgreSQL 17)',
  () => {
    let context;
    let db;
    let dataset;
    let serverVersion;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv3_perf_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());

      for (const migration of [
        mC01,
        mC02,
        mC03,
        mC04,
        mC05,
        mC06,
        mC07,
        mC08,
        mC09,
        mC10,
        mC11,
        mMovieBackdrops,
      ]) {
        await migration.up(db);
      }

      const {
        rows: [ver],
      } = await db.raw('SHOW server_version');
      serverVersion = ver.server_version;

      dataset = buildSyntheticDataset(new Date());

      await db.transaction(async (trx) => {
        await trx('users').insert(dataset.users);
        await trx('cinema_clusters').insert(dataset.clusters);
        await trx('cinemas').insert(dataset.cinemas);
        await trx('rooms').insert(dataset.rooms);
        await trx('genres').insert(dataset.genres);
        await trx.batchInsert('movies', dataset.movies, 500);
        await trx.batchInsert('movie_genres', dataset.movieGenres, 1000);
        await trx.batchInsert('showtimes', dataset.showtimes, 500);
      });

      await db.raw(
        'VACUUM ANALYZE users, cinema_clusters, cinemas, rooms, genres, movies, movie_genres, showtimes',
      );
    }, 180000);

    afterAll(async () => {
      await context?.close();
    }, 30000);

    it('proves O(1) query count (zero N+1) on listMovies and listShowtimes across page sizes', async () => {
      const { targets } = dataset;

      const movies12 = await captureKnexQueries(db, () =>
        moviesRepo.listMovies(db, {
          statuses: ['now_showing', 'coming_soon'],
          page: 1,
          pageSize: 12,
          sort: 'releaseDate',
          order: 'desc',
        }),
      );
      const movies50 = await captureKnexQueries(db, () =>
        moviesRepo.listMovies(db, {
          statuses: ['now_showing', 'coming_soon'],
          page: 1,
          pageSize: 50,
          sort: 'releaseDate',
          order: 'desc',
        }),
      );

      expect(movies12.result.items).toHaveLength(12);
      expect(movies50.result.items).toHaveLength(50);
      expect(movies12.queries).toHaveLength(3);
      expect(movies50.queries).toHaveLength(3);

      const showtimes20 = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          status: 'on_sale',
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnDayEndUtc,
          publicOnly: true,
          page: 1,
          pageSize: 20,
          sort: 'startAt',
          order: 'asc',
        }),
      );
      const showtimes50 = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          status: 'on_sale',
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnDayEndUtc,
          publicOnly: true,
          page: 1,
          pageSize: 50,
          sort: 'startAt',
          order: 'asc',
        }),
      );

      expect(showtimes20.result.items).toHaveLength(20);
      expect(showtimes50.result.items).toHaveLength(50);
      expect(showtimes20.queries).toHaveLength(2);
      expect(showtimes50.queries).toHaveLength(2);
    });

    it('benchmarks baseline vs. candidate indexes (EXPLAIN ANALYZE BUFFERS, writes, storage, rollback)', async () => {
      const { targets } = dataset;

      // Capture exact production SQL + bindings directly from TV3 repositories
      const q1aCap = await captureKnexQueries(db, () =>
        moviesRepo.listMovies(db, {
          status: 'now_showing',
          page: 1,
          pageSize: 20,
          sort: 'releaseDate',
          order: 'desc',
        }),
      );
      const q1bCap = await captureKnexQueries(db, () =>
        moviesRepo.listMovies(db, {
          statuses: ['now_showing', 'coming_soon'],
          genreId: targets.genreId,
          page: 1,
          pageSize: 20,
          sort: 'releaseDate',
          order: 'desc',
        }),
      );
      const q2Cap = await captureKnexQueries(db, () =>
        moviesRepo.suggestMovies(db, {
          q: 'Cyber Odyssey',
          limit: 8,
          statuses: ['now_showing', 'coming_soon'],
        }),
      );
      const q3Cap = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          status: 'on_sale',
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnDayEndUtc,
          publicOnly: true,
          page: 1,
          pageSize: 20,
          sort: 'startAt',
          order: 'asc',
        }),
      );
      const q4Cap = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          movieId: targets.movieId,
          status: 'on_sale',
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnDayEndUtc,
          publicOnly: true,
          page: 1,
          pageSize: 20,
          sort: 'startAt',
          order: 'asc',
        }),
      );
      const q5Cap = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          cinemaId: targets.cinemaId,
          status: 'on_sale',
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnDayEndUtc,
          publicOnly: true,
          page: 1,
          pageSize: 20,
          sort: 'startAt',
          order: 'asc',
        }),
      );
      const q6Cap = await captureKnexQueries(db, () =>
        showtimesRepo.listShowtimes(db, {
          clusterIds: [targets.clusterId],
          startFromUtc: targets.vnDayStartUtc,
          startToUtc: targets.vnWeekEndUtc,
          publicOnly: false,
          page: 1,
          pageSize: 20,
          sort: 'startAt',
          order: 'asc',
        }),
      );
      const q7cCap = await captureKnexQueries(db, () =>
        moviesRepo.hasFutureActiveShowtimes(db, targets.movieId),
      );
      const q7dCap = await captureKnexQueries(db, () =>
        genresRepo.hasMovieLinks(db, targets.genreId),
      );
      const q7dUnusedCap = await captureKnexQueries(db, () =>
        genresRepo.hasMovieLinks(db, targets.unusedGenreId),
      );
      const q7eCap = await captureKnexQueries(db, () =>
        showtimesRepo.findOverlappingShowtime(db, {
          roomId: targets.roomId,
          startAt: targets.overlapCheckStartUtc,
          occupiedUntilAt: targets.overlapCheckOccupiedEndUtc,
        }),
      );

      expect(q1aCap.result.items).toHaveLength(20);
      expect(q1bCap.result.items.length).toBeGreaterThan(0);
      expect(q2Cap.result).toHaveLength(8);
      expect(q3Cap.result.items).toHaveLength(20);
      expect(q4Cap.result.items.length).toBeGreaterThan(0);
      expect(q5Cap.result.items.length).toBeGreaterThan(0);
      expect(q6Cap.result.items).toHaveLength(20);
      expect(q7cCap.result).toBe(true);
      expect(q7dCap.result).toBe(true);
      expect(q7dUnusedCap.result).toBe(false);
      expect(q7eCap.result).toBeDefined();

      const q7aSql = db('showtimes')
        .whereIn('status', ['on_sale', 'started'])
        .andWhere('end_at', '<=', targets.lifecycleReferenceUtc)
        .update({ status: 'completed', updated_at: db.fn.now() })
        .toSQL();
      const q7bSql = db('showtimes')
        .where('status', 'on_sale')
        .andWhere('start_at', '<=', targets.lifecycleReferenceUtc)
        .andWhere('end_at', '>', targets.lifecycleReferenceUtc)
        .update({ status: 'started', updated_at: db.fn.now() })
        .toSQL();

      const querySuite = [
        { id: 'Q1a_movies_status_count', ...q1aCap.queries[0] },
        { id: 'Q1a_movies_status_list', ...q1aCap.queries[1] },
        { id: 'Q1b_movies_genre_count', ...q1bCap.queries[0] },
        { id: 'Q1b_movies_genre_list', ...q1bCap.queries[1] },
        { id: 'Q1c_movies_batch_genres', ...q1aCap.queries[2] },
        { id: 'Q2_movies_suggestions', ...q2Cap.queries[0] },
        { id: 'Q3_showtimes_public_date_count', ...q3Cap.queries[0] },
        { id: 'Q3_showtimes_public_date_list', ...q3Cap.queries[1] },
        { id: 'Q4_showtimes_by_movie_count', ...q4Cap.queries[0] },
        { id: 'Q4_showtimes_by_movie_list', ...q4Cap.queries[1] },
        { id: 'Q5_showtimes_by_cinema_count', ...q5Cap.queries[0] },
        { id: 'Q5_showtimes_by_cinema_list', ...q5Cap.queries[1] },
        { id: 'Q6_showtimes_manager_cluster_count', ...q6Cap.queries[0] },
        { id: 'Q6_showtimes_manager_cluster_list', ...q6Cap.queries[1] },
        {
          id: 'Q7a_lifecycle_completed_sweep',
          sql: q7aSql.sql,
          bindings: q7aSql.bindings,
          rollbackWrite: true,
        },
        {
          id: 'Q7b_lifecycle_started_sweep',
          sql: q7bSql.sql,
          bindings: q7bSql.bindings,
          rollbackWrite: true,
        },
        { id: 'Q7c_guard_future_showtimes', ...q7cCap.queries[0] },
        { id: 'Q7d_guard_genre_links_popular', ...q7dCap.queries[0] },
        { id: 'Q7d_guard_genre_links_unused', ...q7dUnusedCap.queries[0] },
        { id: 'Q7e_overlap_check_current', ...q7eCap.queries[0] },
        {
          id: 'Q7e_overlap_check_gist_range',
          sql: `select "id" from "showtimes" where "room_id" = ? and tstzrange("start_at", "occupied_until_at", '[)') && tstzrange(?::timestamptz, ?::timestamptz, '[)') limit ?`,
          bindings: [
            targets.roomId,
            targets.overlapCheckStartUtc,
            targets.overlapCheckOccupiedEndUtc,
            1,
          ],
        },
      ];

      // 1. Baseline measurements (current C09-C11 schema)
      const baselineStorage = await readStorageStats(db);
      const baselineIndexNames = baselineStorage.indexes.map((idx) => idx.indexName);
      const baselineReads = {};
      for (const q of querySuite) {
        baselineReads[q.id] = await explainQuery(db, q);
      }
      const baselineWrites = await measureWriteOverhead(db, targets);

      // Reclaim rolled-back write dead tuples & refresh visibility map so baseline vs. indexed
      // phases run on identical heap pages and statistics.
      await db.raw('VACUUM FULL ANALYZE movies, genres, movie_genres, showtimes');

      // 2. Apply candidate secondary indexes in isolated test schema + VACUUM ANALYZE
      for (const idx of CANDIDATE_INDEXES) {
        await db.raw(idx.ddl);
      }
      await db.raw('VACUUM ANALYZE movies, genres, movie_genres, showtimes');

      const indexedStorage = await readStorageStats(db);
      const indexedIndexNames = indexedStorage.indexes.map((idx) => idx.indexName);
      for (const idx of CANDIDATE_INDEXES) {
        expect(indexedIndexNames).toContain(idx.name);
      }

      const indexedReads = {};
      for (const q of querySuite) {
        indexedReads[q.id] = await explainQuery(db, q);
      }
      const indexedWrites = await measureWriteOverhead(db, targets);

      // 3. Verify clean rollback (DROP INDEX restores exact baseline indexes)
      for (const idx of [...CANDIDATE_INDEXES].reverse()) {
        await db.raw(`DROP INDEX ${idx.name}`);
      }
      const rolledBackStorage = await readStorageStats(db);
      expect(rolledBackStorage.indexes.map((idx) => idx.indexName)).toEqual(baselineIndexNames);

      const reportPayload = {
        postgresVersion: serverVersion,
        datasetCounts: {
          clusters: dataset.clusters.length,
          cinemas: dataset.cinemas.length,
          rooms: dataset.rooms.length,
          genres: dataset.genres.length,
          movies: dataset.movies.length,
          movieGenres: dataset.movieGenres.length,
          showtimes: dataset.showtimes.length,
        },
        nPlusOne: {
          listMoviesPage12Queries: 3,
          listMoviesPage50Queries: 3,
          listShowtimesPage20Queries: 2,
          listShowtimesPage50Queries: 2,
        },
        storage: {
          baseline: baselineStorage,
          indexed: indexedStorage,
        },
        reads: Object.fromEntries(
          querySuite.map((q) => [
            q.id,
            {
              baseline: baselineReads[q.id],
              indexed: indexedReads[q.id],
            },
          ]),
        ),
        writes: {
          baseline: baselineWrites,
          indexed: indexedWrites,
        },
      };

      console.log('__TV3_PERF_BENCHMARK_JSON_START__');
      console.log(JSON.stringify(reportPayload));
      console.log('__TV3_PERF_BENCHMARK_JSON_END__');

      // Verify identical actual row counts between baseline and indexed runs
      for (const q of querySuite) {
        expect(indexedReads[q.id].actualRows).toBe(baselineReads[q.id].actualRows);
      }

      // Verify PostgreSQL 17 planner actively selects every candidate index across the suite
      const allIndexedPlans = Object.values(indexedReads)
        .map((r) => r.textPlan)
        .join('\n');
      for (const idx of CANDIDATE_INDEXES) {
        expect(allIndexedPlans).toContain(idx.name);
      }
      expect(indexedReads.Q7d_guard_genre_links_unused.textPlan).toContain(
        'idx_movie_genres_genre_movie',
      );
    }, 120000);
  },
);
