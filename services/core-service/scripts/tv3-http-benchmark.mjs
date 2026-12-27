#!/usr/bin/env node
/**
 * EXT-05 — TV3 Movie & Showtime HTTP Benchmark (Autocannon)
 *
 * Reproducible local benchmark harness for TV3 catalog & showtime public read APIs:
 *   1. GET /api/v1/movies?status=now_showing&page=1&pageSize=12&sort=releaseDate&order=desc
 *   2. GET /api/v1/movies?status=now_showing&genreId=<uuid>&page=1&pageSize=12
 *   3. GET /api/v1/movies/suggestions?q=Cyber&limit=8
 *   4. GET /api/v1/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20
 *   5. GET /api/v1/movies/<movieId>/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20
 *
 * Modes:
 *   --mode=isolated (default):
 *     Creates an isolated PostgreSQL 17 schema on loopback CORE_TEST_DATABASE_URL
 *     (/cinebook_core_test), applies C01..C11 migrations, seeds synthetic data
 *     (2,000 movies, 13 genres, ~4,000 movie_genres, 12,000 showtimes), mounts the
 *     exact production TV3 public routers + security/compression middleware on an
 *     ephemeral loopback HTTP server (127.0.0.1:0), runs warm-up + N independent
 *     Autocannon passes per concurrency level, writes raw JSON, and drops the schema.
 *
 *   --mode=compose-ratelimit:
 *     Targets a loopback Docker Compose core-service (--base-url http://127.0.0.1:3001)
 *     without weakening default rate limiting (120 req/min). Verifies 429 RATE_LIMITED
 *     enforcement with 0 5xx responses and captures low-rate latency under the default cap.
 *
 * Safety invariants:
 *   - Loopback hosts ONLY (refuses non-loopback targets; never benchmarks production).
 *   - Does NOT modify app.js, rate-limit defaults, migrations, or package lockfiles.
 *   - Uses npx --yes autocannon@9.0.0 -j so no shared lockfile change is required.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import knex from 'knex';
import { createErrorMiddleware, createNotFoundHandler } from '@cinebook/contracts/http-errors';
import { createRequestIdMiddleware, withRouteBase } from '@cinebook/contracts/request-context';
import { createPublicGenresRouter } from '../src/modules/genres/genres.routes.js';
import { createPublicMoviesRouter } from '../src/modules/movies/movies.routes.js';
import { createPublicShowtimesRouter } from '../src/modules/showtimes/showtimes.routes.js';
import { openIsolatedTestDatabase } from '../tests/support/postgres-test-database.js';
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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const AUTOCANNON_VERSION = '9.0.0';
const AUTOCANNON_PACKAGE = `autocannon@${AUTOCANNON_VERSION}`;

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
  'CREATE INDEX idx_movies_status_release_id ON movies (status, release_date DESC NULLS LAST, id DESC)',
  'CREATE INDEX idx_movie_genres_genre_movie ON movie_genres (genre_id, movie_id)',
  'CREATE INDEX idx_showtimes_movie_start_id ON showtimes (movie_id, start_at, id)',
  'CREATE INDEX idx_showtimes_cinema_start_id ON showtimes (cinema_id, start_at, id)',
  'CREATE INDEX idx_showtimes_status_start_id ON showtimes (status, start_at, id)',
  "CREATE INDEX idx_showtimes_active_lifecycle_end ON showtimes (end_at) WHERE status IN ('on_sale', 'started')",
];

function parseArgs(argv) {
  const opts = {
    mode: 'isolated',
    connections: [1, 10, 30],
    duration: 15,
    runs: 3,
    warmup: 5,
    poolMax: 10,
    withCandidateIndexes: false,
    baseUrl: 'http://127.0.0.1:3001',
    out: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inlineValue] = arg.split('=');
    const nextValue = () => (inlineValue !== undefined ? inlineValue : argv[++i]);

    if (flag === '--mode') opts.mode = nextValue();
    else if (flag === '--connections') {
      opts.connections = nextValue()
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((v) => Number.isInteger(v) && v >= 1);
    } else if (flag === '--duration') opts.duration = Number(nextValue());
    else if (flag === '--runs') opts.runs = Number(nextValue());
    else if (flag === '--warmup') opts.warmup = Number(nextValue());
    else if (flag === '--pool-max') opts.poolMax = Number(nextValue());
    else if (flag === '--with-candidate-indexes') opts.withCandidateIndexes = true;
    else if (flag === '--base-url') opts.baseUrl = nextValue();
    else if (flag === '--out') opts.out = nextValue();
    else if (flag === '--help' || flag === '-h') {
      console.log(
        [
          'Usage: node services/core-service/scripts/tv3-http-benchmark.mjs [options]',
          '  --mode=isolated|compose-ratelimit   Benchmark mode (default: isolated)',
          '  --connections=1,10,30               Comma-separated concurrency levels',
          '  --duration=15                       Seconds per run (default: 15)',
          '  --runs=3                            Measured runs per concurrency (default: 3)',
          '  --warmup=5                          Warm-up seconds per endpoint (default: 5)',
          '  --pool-max=10                       Knex PG pool max size (default: 10)',
          '  --with-candidate-indexes            Apply 6 DB-PERF-01 candidate indexes in isolated schema',
          '  --base-url=http://127.0.0.1:3001    Loopback target for compose-ratelimit mode',
          '  --out=<path.json>                   Output path for raw JSON results',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return opts;
}

function assertLoopbackUrl(urlString) {
  const parsed = new URL(urlString);
  if (!['http:', 'https:'].includes(parsed.protocol) || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-loopback benchmark target: ${urlString}`);
  }
  return parsed;
}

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
  const managerUserId = deterministicUuid('b3000001', 1);
  const users = [
    {
      id: managerUserId,
      email: 'tv3-http-bench-manager@cinebook.test',
      password_hash: '$2b$10$tv3HttpBenchmarkPlaceholderHashValue00000000000000000',
      full_name: 'TV3 HTTP Benchmark Manager',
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
    const clusterId = deterministicUuid('b3000002', c);
    clusters.push({
      id: clusterId,
      code: `http-bench-cluster-${c}`,
      name: `HTTP Bench Cluster ${c}`,
      address: `Cluster ${c} HQ`,
      status: 'ACTIVE',
    });

    for (let ci = 1; ci <= DATASET_SCALE.cinemasPerCluster; ci += 1) {
      const cinemaId = deterministicUuid('b3000003', cinemaSeq);
      cinemas.push({
        id: cinemaId,
        cluster_id: clusterId,
        name: `HTTP Bench Cinema ${cinemaSeq}`,
        address: `District ${cinemaSeq}, HCMC`,
        status: 'ACTIVE',
      });

      for (let r = 0; r < DATASET_SCALE.roomsPerCinema; r += 1) {
        const roomId = deterministicUuid('b3000004', roomSeq);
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
    id: deterministicUuid('b3000005', idx + 1),
    name,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  }));
  const activeGenreCount = genres.length - 1;

  const movies = [];
  const movieGenres = [];
  const baseReleaseMs = Date.UTC(2022, 0, 1);

  for (let m = 1; m <= DATASET_SCALE.movies; m += 1) {
    const movieId = deterministicUuid('b3000006', m);
    let status = 'hidden';
    if (m <= 350) status = 'now_showing';
    else if (m <= 800) status = 'coming_soon';

    const title =
      m <= 15
        ? `Cyber Odyssey Chapter ${String(m).padStart(2, '0')}`
        : `Cinebook Feature Film ${String(m).padStart(4, '0')}`;
    const releaseDate =
      m % 20 === 0
        ? null
        : new Date(baseReleaseMs + ((m * 17) % 1500) * 86_400_000).toISOString().slice(0, 10);

    movies.push({
      id: movieId,
      title,
      slug: `http-bench-movie-${String(m).padStart(4, '0')}`,
      synopsis: `Synthetic HTTP benchmark synopsis for movie #${m}.`,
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
        const endMs = startMs + 120 * 60_000;
        const occupiedMs = endMs + 15 * 60_000;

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
          status = sIdx === 0 ? 'started' : 'on_sale';
          sellableSeatCount = 80;
        } else {
          const isDraft = dayOffset >= 3 && showtimeSeq % 7 === 0 && movieId !== targetMovieId;
          status = isDraft ? 'draft' : 'on_sale';
          sellableSeatCount = isDraft ? null : 80;
        }

        const format =
          room.supported_formats[(dayOffset + 100 + sIdx) % room.supported_formats.length];

        showtimes.push({
          id: deterministicUuid('b3000007', showtimeSeq),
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

  // Target Vietnam calendar date (+07:00) for dayOffset = +1
  const targetVnDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(anchorUtcMs + 24 * 3_600_000));

  return {
    users,
    clusters,
    cinemas,
    rooms,
    genres,
    movies,
    movieGenres,
    showtimes,
    targetMovieId,
    targetGenreId: genres[0].id,
    targetVnDate,
  };
}

async function batchInsert(db, table, rows, chunkSize = 500) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    await db(table).insert(rows.slice(i, i + chunkSize));
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function runAutocannon({ url, connections, duration, amount, overallRate }) {
  return new Promise((resolveRun, rejectRun) => {
    const args = ['--yes', AUTOCANNON_PACKAGE, '-c', String(connections), '-j'];
    if (amount) args.push('-a', String(amount));
    else args.push('-d', String(duration));
    if (overallRate) args.push('-R', String(overallRate));
    args.push(url);

    // On Windows Node 22+, invoke npm's npx-cli.js via node directly so query strings containing '&'
    // are never interpreted by cmd.exe.
    const winNpxCli = resolve(dirname(process.execPath), 'node_modules/npm/bin/npx-cli.js');
    const useWinNodeDirect = process.platform === 'win32' && existsSync(winNpxCli);
    const child = useWinNodeDirect
      ? spawn(process.execPath, [winNpxCli, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      : spawn('npx', args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', rejectRun);
    child.on('close', (code) => {
      if (code !== 0) {
        rejectRun(new Error(`autocannon exited with code ${code}: ${stderr.slice(0, 500)}`));
        return;
      }
      const trimmed = stdout.trim();
      const jsonStart = trimmed.indexOf('{');
      if (jsonStart < 0) {
        rejectRun(new Error(`autocannon did not emit JSON: ${trimmed.slice(0, 300)}`));
        return;
      }
      try {
        resolveRun(JSON.parse(trimmed.slice(jsonStart)));
      } catch (err) {
        rejectRun(new Error(`Failed to parse autocannon JSON: ${err.message}`));
      }
    });
  });
}

function extractMetrics(raw) {
  const total2xx = Number(raw['2xx'] ?? 0);
  const totalNon2xx = Number(raw.non2xx ?? 0);
  const errors = Number(raw.errors ?? 0);
  const timeouts = Number(raw.timeouts ?? 0);
  const totalRequests = Number(raw.requests?.total ?? total2xx + totalNon2xx);
  const failedTotal = totalNon2xx + errors + timeouts;
  const errorRatePct =
    totalRequests + errors + timeouts > 0
      ? Number(((failedTotal / (totalRequests + errors + timeouts)) * 100).toFixed(3))
      : 0;

  return {
    requestsTotal: totalRequests,
    reqPerSec: Number((raw.requests?.average ?? 0).toFixed(1)),
    latencyAvgMs: Number((raw.latency?.average ?? 0).toFixed(2)),
    p50Ms: Number((raw.latency?.p50 ?? 0).toFixed(2)),
    p90Ms: Number((raw.latency?.p90 ?? 0).toFixed(2)),
    p97_5Ms: Number((raw.latency?.p97_5 ?? 0).toFixed(2)),
    p99Ms: Number((raw.latency?.p99 ?? 0).toFixed(2)),
    maxMs: Number((raw.latency?.max ?? 0).toFixed(2)),
    status2xx: total2xx,
    statusNon2xx: totalNon2xx,
    statusCodeStats: raw.statusCodeStats ?? {},
    errors,
    timeouts,
    errorRatePct,
  };
}

function resolveGitContext() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const porcelain = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
    return {
      sourceCommitSha: sha,
      sourceTreeDirty: porcelain.length > 0,
    };
  } catch {
    return {
      sourceCommitSha: 'unknown',
      sourceTreeDirty: null,
    };
  }
}

function summarizeRuns(runs) {
  const medianP97_5Ms = median(runs.map((r) => r.p97_5Ms));
  const medianP99Ms = median(runs.map((r) => r.p99Ms));
  const maxErrorRatePct = Math.max(...runs.map((r) => r.errorRatePct));
  const total2xx = runs.reduce((acc, r) => acc + r.status2xx, 0);
  const totalNon2xx = runs.reduce((acc, r) => acc + r.statusNon2xx, 0);
  const totalErrors = runs.reduce((acc, r) => acc + r.errors + r.timeouts, 0);
  const allRunsSuccessful =
    runs.length > 0 &&
    runs.every(
      (r) => r.status2xx > 0 && r.statusNon2xx === 0 && r.errors === 0 && r.timeouts === 0,
    ) &&
    total2xx > 0 &&
    totalNon2xx === 0 &&
    totalErrors === 0 &&
    maxErrorRatePct === 0;

  return {
    runsCount: runs.length,
    medianReqPerSec: median(runs.map((r) => r.reqPerSec)),
    medianAvgMs: median(runs.map((r) => r.latencyAvgMs)),
    medianP50Ms: median(runs.map((r) => r.p50Ms)),
    medianP90Ms: median(runs.map((r) => r.p90Ms)),
    // Exact Autocannon HDR histogram percentile keys: p50, p90, p97_5, p99 (autocannon JSON does not emit p95).
    medianP97_5Ms,
    medianP99Ms,
    maxErrorRatePct,
    total2xx,
    totalNon2xx,
    totalErrors,
    allRunsSuccessful,
    // Acceptance requires BOTH zero-error successful 2xx responses AND latency under 200 ms.
    passesAcceptanceAtP97_5: allRunsSuccessful && medianP97_5Ms < 200,
    passesAcceptanceAtP99: allRunsSuccessful && medianP99Ms < 200,
    runs,
  };
}

async function runIsolatedBenchmark(opts) {
  const ctx = await openIsolatedTestDatabase({
    envName: 'CORE_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_core_test',
    schemaPrefix: 'tv3_http_bench_',
    requiredExtension: 'btree_gist',
  });

  let schemaHandle = null;
  let benchPool = null;
  let server = null;

  try {
    schemaHandle = await ctx.createSchema();
    const { db, name: schemaName } = schemaHandle;

    console.log(`[EXT-05] Applying migrations C01..C11 on isolated schema ${schemaName}...`);
    const migrations = [mC01, mC02, mC03, mC04, mC05, mC06, mC07, mC08, mC09, mC10, mC11];
    for (const migration of migrations) {
      await migration.up(db);
    }

    const dataset = buildSyntheticDataset(new Date());
    console.log(
      `[EXT-05] Seeding synthetic dataset (${dataset.movies.length} movies, ${dataset.genres.length} genres, ${dataset.movieGenres.length} movie_genres, ${dataset.showtimes.length} showtimes)...`,
    );
    await batchInsert(db, 'users', dataset.users);
    await batchInsert(db, 'cinema_clusters', dataset.clusters);
    await batchInsert(db, 'cinemas', dataset.cinemas);
    await batchInsert(db, 'rooms', dataset.rooms);
    await batchInsert(db, 'genres', dataset.genres);
    await batchInsert(db, 'movies', dataset.movies);
    await batchInsert(db, 'movie_genres', dataset.movieGenres);
    await batchInsert(db, 'showtimes', dataset.showtimes);

    if (opts.withCandidateIndexes) {
      console.log('[EXT-05] Creating 6 DB-PERF-01 candidate indexes...');
      for (const ddl of CANDIDATE_INDEXES) {
        await db.raw(ddl);
      }
    }

    await db.raw('VACUUM ANALYZE movies, genres, movie_genres, showtimes, cinemas, rooms');

    const {
      rows: [pgInfo],
    } = await db.raw('SELECT version() AS version');

    // Dedicated pool matching Core service production pool size
    benchPool = knex({
      client: 'pg',
      connection: {
        connectionString: process.env.CORE_TEST_DATABASE_URL,
        connectionTimeoutMillis: 5000,
      },
      searchPath: [schemaName, 'public'],
      pool: { min: 2, max: opts.poolMax },
    });

    const app = express();
    app.disable('x-powered-by');
    app.use(createRequestIdMiddleware());
    app.use(helmet());
    app.use(cors({ origin: 'http://localhost:5173', credentials: true }));
    app.use(compression());
    app.use(express.json({ limit: '1mb' }));
    app.use(
      '/api/v1/genres',
      ...withRouteBase('/api/v1/genres', createPublicGenresRouter({ database: benchPool })),
    );
    app.use(
      '/api/v1/movies',
      ...withRouteBase('/api/v1/movies', createPublicMoviesRouter({ database: benchPool })),
    );
    app.use(
      '/api/v1',
      ...withRouteBase('/api/v1', createPublicShowtimesRouter({ database: benchPool })),
    );
    app.use(createNotFoundHandler());
    app.use(createErrorMiddleware({ logger: { error() {}, warn() {}, info() {} } }));

    server = await new Promise((resolveServer) => {
      const s = app.listen(0, '127.0.0.1', () => resolveServer(s));
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    console.log(
      `[EXT-05] Isolated TV3 HTTP harness listening on ${baseUrl} (PG pool max=${opts.poolMax})`,
    );

    const endpoints = [
      {
        id: 'movies_list',
        label: 'GET /api/v1/movies (now_showing, page 1, size 12)',
        path: '/api/v1/movies?status=now_showing&page=1&pageSize=12&sort=releaseDate&order=desc',
      },
      {
        id: 'movies_by_genre',
        label: 'GET /api/v1/movies (now_showing + genreId, page 1, size 12)',
        path: `/api/v1/movies?status=now_showing&genreId=${dataset.targetGenreId}&page=1&pageSize=12`,
      },
      {
        id: 'movies_suggestions',
        label: 'GET /api/v1/movies/suggestions (q=Cyber, limit=8)',
        path: '/api/v1/movies/suggestions?q=Cyber&limit=8',
      },
      {
        id: 'showtimes_list',
        label: 'GET /api/v1/showtimes (VN date, on_sale, page 1, size 20)',
        path: `/api/v1/showtimes?date=${dataset.targetVnDate}&status=on_sale&page=1&pageSize=20`,
      },
      {
        id: 'showtimes_by_movie',
        label: 'GET /api/v1/movies/:movieId/showtimes (VN date, on_sale, page 1, size 20)',
        path: `/api/v1/movies/${dataset.targetMovieId}/showtimes?date=${dataset.targetVnDate}&status=on_sale&page=1&pageSize=20`,
      },
    ];

    // Preflight sanity check: verify every endpoint returns HTTP 200 with non-empty data
    const preflight = {};
    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`);
      const body = await res.json();
      if (res.status !== 200 || !Array.isArray(body.data) || body.data.length === 0) {
        throw new Error(
          `Preflight failed for ${ep.id}: status=${res.status}, count=${body?.data?.length}`,
        );
      }
      preflight[ep.id] = {
        status: res.status,
        returnedItems: body.data.length,
        totalItems: body.meta?.totalItems ?? body.data.length,
      };
    }
    console.log('[EXT-05] Preflight 200 OK:', JSON.stringify(preflight));

    const results = {};
    for (const ep of endpoints) {
      const url = `${baseUrl}${ep.path}`;
      results[ep.id] = { label: ep.label, path: ep.path, preflight: preflight[ep.id], levels: {} };

      if (opts.warmup > 0) {
        console.log(`[EXT-05] Warm-up ${ep.id} (${opts.warmup}s @ c=5)...`);
        await runAutocannon({ url, connections: 5, duration: opts.warmup });
      }

      for (const c of opts.connections) {
        const runs = [];
        for (let runIdx = 1; runIdx <= opts.runs; runIdx += 1) {
          console.log(
            `[EXT-05] Measuring ${ep.id} | c=${c} | run ${runIdx}/${opts.runs} (${opts.duration}s)...`,
          );
          const raw = await runAutocannon({ url, connections: c, duration: opts.duration });
          runs.push(extractMetrics(raw));
        }
        const summary = summarizeRuns(runs);
        results[ep.id].levels[`c${c}`] = summary;
        console.log(
          `  -> median req/s=${summary.medianReqPerSec}, p50=${summary.medianP50Ms}ms, p90=${summary.medianP90Ms}ms, p97.5=${summary.medianP97_5Ms}ms, p99=${summary.medianP99Ms}ms, err=${summary.maxErrorRatePct}%`,
        );
      }
    }

    const gitContext = resolveGitContext();

    return {
      benchmark: 'EXT-05-TV3-HTTP',
      mode: 'isolated',
      generatedAt: new Date().toISOString(),
      environment: {
        ...gitContext,
        nodeVersion: process.version,
        autocannonVersion: AUTOCANNON_VERSION,
        platform: `${os.platform()} ${os.release()} (${os.arch()})`,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpuCores: os.cpus().length,
        totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        postgresVersion: pgInfo.version,
        pgPoolMax: opts.poolMax,
        candidateIndexesApplied: opts.withCandidateIndexes,
      },
      dataset: {
        clusters: dataset.clusters.length,
        cinemas: dataset.cinemas.length,
        rooms: dataset.rooms.length,
        genres: dataset.genres.length,
        movies: dataset.movies.length,
        movieGenres: dataset.movieGenres.length,
        showtimes: dataset.showtimes.length,
        targetVnDate: dataset.targetVnDate,
      },
      parameters: {
        connections: opts.connections,
        durationSeconds: opts.duration,
        runsPerLevel: opts.runs,
        warmupSeconds: opts.warmup,
        targetListLatencyMs: 200,
        rateLimitNote:
          'Isolated harness mounts production TV3 routers + helmet/cors/compression/requestId without altering app.js default 120 req/min limiter; see compose-ratelimit mode for default rate-limit verification.',
      },
      results,
    };
  } finally {
    if (server) {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    if (benchPool) {
      await benchPool.destroy();
    }
    if (schemaHandle) {
      await schemaHandle.close();
    }
    await ctx.close();
  }
}

function parseRateLimitDraft8(headerValue) {
  if (!headerValue) return { remaining: null, resetSeconds: null };
  const remMatch = /r=(\d+)/.exec(headerValue);
  const resetMatch = /t=(\d+)/.exec(headerValue);
  return {
    remaining: remMatch ? Number(remMatch[1]) : null,
    resetSeconds: resetMatch ? Number(resetMatch[1]) : null,
  };
}

async function waitForFreshRateLimitWindow(probeUrl) {
  const res = await fetch(probeUrl);
  const rlHeader = res.headers.get('ratelimit') ?? '';
  const retryAfter = Number(res.headers.get('retry-after') ?? 0);
  const { remaining, resetSeconds } = parseRateLimitDraft8(rlHeader);
  const waitSec =
    res.status === 429
      ? Math.max(retryAfter, resetSeconds ?? 60) + 2
      : remaining !== null && remaining < 119
        ? (resetSeconds ?? 60) + 2
        : 0;
  if (waitSec > 0) {
    console.log(
      `[EXT-05] Waiting ${waitSec}s for a fresh 60s express-rate-limit window (probe status=${res.status}, ratelimit="${rlHeader}")...`,
    );
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
}

async function runComposeRateLimitCheck(opts) {
  assertLoopbackUrl(opts.baseUrl);
  const root = opts.baseUrl.replace(/\/$/, '');
  const moviesUrl = `${root}/api/v1/movies?status=now_showing&page=1&pageSize=12`;
  const showtimesUrl = `${root}/api/v1/showtimes?date=2027-06-15&status=on_sale&page=1&pageSize=20`;

  // Phase A: Under-cap HTTP latency against real Docker Compose core-service + core-db (100 reqs <= 120 req/min)
  await waitForFreshRateLimitWindow(moviesUrl);
  console.log(
    `[EXT-05] Phase A — Docker Compose under-cap latency (${AUTOCANNON_PACKAGE}, c=1, 50 reqs each)...`,
  );
  const moviesRaw = await runAutocannon({ url: moviesUrl, connections: 1, amount: 50 });
  const showtimesRaw = await runAutocannon({ url: showtimesUrl, connections: 1, amount: 50 });

  // Phase B: Exact 120 req/min rate-limit boundary verification on a fresh 60s window
  await waitForFreshRateLimitWindow(moviesUrl);
  const probeTotal = 130;
  console.log(
    `[EXT-05] Phase B — Exact rate-limit boundary check (${probeTotal} sequential requests against ${moviesUrl})...`,
  );
  let status200Count = 0;
  let status429Count = 0;
  let status5xxCount = 0;
  let otherStatusCount = 0;
  let first429AtRequest = null;
  let first429ErrorCode = null;
  const sampleHeaders = {};

  for (let i = 1; i <= probeTotal; i += 1) {
    const res = await fetch(moviesUrl);
    const body = await res.json().catch(() => null);
    if (res.status === 200) status200Count += 1;
    else if (res.status === 429) {
      status429Count += 1;
      if (first429AtRequest === null) {
        first429AtRequest = i;
        first429ErrorCode = body?.error?.code ?? null;
      }
    } else if (res.status >= 500) status5xxCount += 1;
    else otherStatusCount += 1;

    if (i === 1 || i === 120 || i === 121 || i === probeTotal) {
      sampleHeaders[`req_${i}`] = {
        status: res.status,
        ratelimit: res.headers.get('ratelimit'),
        ratelimitPolicy: res.headers.get('ratelimit-policy'),
        retryAfter: res.headers.get('retry-after'),
        errorCode: body?.error?.code ?? null,
      };
    }
  }

  const gitContext = resolveGitContext();
  const moviesMetrics = extractMetrics(moviesRaw);
  const showtimesMetrics = extractMetrics(showtimesRaw);
  const evaluateUnderCap = (m, expectedCount) => {
    const allRequestsSuccessful =
      m.status2xx === expectedCount &&
      m.statusNon2xx === 0 &&
      m.errors === 0 &&
      m.timeouts === 0 &&
      m.errorRatePct === 0;
    return {
      ...m,
      allRequestsSuccessful,
      passesAcceptanceAtP97_5: allRequestsSuccessful && m.p97_5Ms < 200,
      passesAcceptanceAtP99: allRequestsSuccessful && m.p99Ms < 200,
    };
  };

  return {
    benchmark: 'EXT-05-TV3-COMPOSE-VERIFICATION',
    mode: 'compose-ratelimit',
    generatedAt: new Date().toISOString(),
    environment: {
      ...gitContext,
      nodeVersion: process.version,
      autocannonVersion: AUTOCANNON_VERSION,
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      targetBaseUrl: root,
    },
    expectedRateLimitPerMinute: 120,
    underCapComposeLatency: {
      note: 'Executed against live Docker Compose core-service + core-db with default 120 req/min rate limiter enabled (100 total requests within 1 window -> 100% HTTP 200).',
      movies_list_c1_a50: {
        url: moviesUrl,
        ...evaluateUnderCap(moviesMetrics, 50),
      },
      showtimes_list_c1_a50: {
        url: showtimesUrl,
        ...evaluateUnderCap(showtimesMetrics, 50),
      },
    },
    exactRateLimitBoundary: {
      url: moviesUrl,
      totalSent: probeTotal,
      status200Count,
      first429AtRequest,
      status429Count,
      status5xxCount,
      otherStatusCount,
      first429ErrorCode,
      sampleHeaders,
      exactThresholdVerified:
        status200Count === 120 &&
        first429AtRequest === 121 &&
        status429Count === probeTotal - 120 &&
        status5xxCount === 0 &&
        first429ErrorCode === 'RATE_LIMITED',
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const output =
    opts.mode === 'compose-ratelimit'
      ? await runComposeRateLimitCheck(opts)
      : await runIsolatedBenchmark(opts);

  if (opts.out) {
    const absOut = resolve(process.cwd(), opts.out);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, JSON.stringify(output, null, 2) + '\n', 'utf8');
    console.log(`[EXT-05] Raw JSON results saved to ${absOut}`);
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
}

main().catch((error) => {
  console.error('[EXT-05] Benchmark failed:', error.message);
  process.exit(1);
});
