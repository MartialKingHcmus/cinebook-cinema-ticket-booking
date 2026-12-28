import knex from 'knex';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CINEMA_IDS,
  ROOM_IDS,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedMovieGenre } from '../src/db/seeds/05_tv3_movie_genre.js';
import { syncShowtimeLifecycle } from '../src/modules/showtimes/showtimes.repository.js';
import { startServer } from '../src/server.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([filePath, mod]) => [filePath.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 16)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

const MOVIE_NOW_SHOWING_1 = '10000000-0000-4000-8000-000000000001'; // 120 min
const ADMIN_USER_ID = '60000000-0000-4000-8000-000000000091';

function migrationOptions(schemaName) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => allMigrations,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

function makeShowtimeRow({ id, cinemaId, roomId, format = '2D', startAt, status }) {
  const start = new Date(startAt);
  const end = new Date(start.getTime() + 120 * 60_000);
  const occupiedUntil = new Date(end.getTime() + 15 * 60_000);
  return {
    id: id ?? randomUUID(),
    movie_id: MOVIE_NOW_SHOWING_1,
    cinema_id: cinemaId ?? CINEMA_IDS.NGUYEN_TRAI,
    room_id: roomId ?? ROOM_IDS.NT_IMAX_01,
    format,
    start_at: start.toISOString(),
    end_at: end.toISOString(),
    buffer_minutes: 15,
    occupied_until_at: occupiedUntil.toISOString(),
    sellable_seat_count: status === 'draft' ? null : 4,
    status,
    created_by: ADMIN_USER_ID,
  };
}

const runDb = Boolean(process.env.CORE_TEST_DATABASE_URL || process.env.CI);

describe.skipIf(!runDb)('B47 Groups B & C — Showtime lifecycle PG17 boundaries & runtime', () => {
  let testDb;
  let schema;
  let db;

  beforeAll(async () => {
    testDb = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv1_b47_life_',
      requiredExtension: 'btree_gist',
    });
    schema = await testDb.createSchema();
    db = schema.db;

    await db.migrate.latest(migrationOptions(schema.name));
    await db('users').insert({
      id: ADMIN_USER_ID,
      email: 'admin-b47@example.test',
      full_name: 'Admin B47',
      password_hash: 'fixture-hash',
      status: 'ACTIVE',
    });
    await seedCinemaRoomSeat(db);
    await seedMovieGenre(db);
  });

  afterAll(async () => {
    await schema?.close();
    await testDb?.close();
  });

  beforeEach(async () => {
    await db('showtimes').del();
  });

  it('Group B: enforces exact start/end/overdue/draft/completed boundaries and idempotency', async () => {
    const tStart = new Date('2029-07-01T10:00:00.000Z');
    const tEnd = new Date(tStart.getTime() + 120 * 60_000); // 12:00:00Z
    const mainId = randomUUID();
    const overdueId = randomUUID();
    const draftId = randomUUID();

    // Non-overlapping windows on distinct rooms so GiST ex_showtimes_room_occupied stays valid.
    await db('showtimes').insert([
      makeShowtimeRow({
        id: mainId,
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: tStart,
        status: 'on_sale',
      }),
      makeShowtimeRow({
        id: overdueId,
        roomId: ROOM_IDS.NT_2D_02,
        startAt: new Date('2029-07-01T06:00:00.000Z'), // ends 08:00:00Z
        status: 'on_sale',
      }),
      makeShowtimeRow({
        id: draftId,
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        startAt: new Date('2029-07-01T05:00:00.000Z'), // ends 07:00:00Z
        status: 'draft',
      }),
    ]);

    const draftBefore = await db('showtimes').where({ id: draftId }).first();

    // 1. Before start (09:59:59.999Z) — main remains on_sale; overdue jumps directly on_sale -> completed; draft untouched
    const rBefore = await syncShowtimeLifecycle(db, { now: '2029-07-01T09:59:59.999Z' });
    expect(rBefore.startedCount).toBe(0);
    expect(rBefore.completedCount).toBe(1);
    expect((await db('showtimes').where({ id: mainId }).first()).status).toBe('on_sale');
    expect((await db('showtimes').where({ id: overdueId }).first()).status).toBe('completed');
    const overdueCompletedAt = (await db('showtimes').where({ id: overdueId }).first()).updated_at;

    // 2. At exact start (10:00:00.000Z) — main transitions on_sale -> started
    const rAtStart = await syncShowtimeLifecycle(db, { now: tStart.toISOString() });
    expect(rAtStart.startedCount).toBe(1);
    expect(rAtStart.completedCount).toBe(0);
    expect((await db('showtimes').where({ id: mainId }).first()).status).toBe('started');

    // 3. During showtime (11:00:00.000Z) — idempotent no-op; draft & completed untouched
    const rDuring = await syncShowtimeLifecycle(db, { now: '2029-07-01T11:00:00.000Z' });
    expect(rDuring.startedCount).toBe(0);
    expect(rDuring.completedCount).toBe(0);
    expect((await db('showtimes').where({ id: mainId }).first()).status).toBe('started');

    // 4. At exact end (12:00:00.000Z) — main transitions started -> completed
    const rAtEnd = await syncShowtimeLifecycle(db, { now: tEnd.toISOString() });
    expect(rAtEnd.startedCount).toBe(0);
    expect(rAtEnd.completedCount).toBe(1);
    expect((await db('showtimes').where({ id: mainId }).first()).status).toBe('completed');

    // 5. After end (12:30:00.000Z) — idempotent no-op; draft & already-completed updated_at preserved
    const rAfter = await syncShowtimeLifecycle(db, { now: '2029-07-01T12:30:00.000Z' });
    expect(rAfter.startedCount).toBe(0);
    expect(rAfter.completedCount).toBe(0);
    const draftAfter = await db('showtimes').where({ id: draftId }).first();
    const overdueAfter = await db('showtimes').where({ id: overdueId }).first();
    expect(draftAfter.status).toBe('draft');
    expect(new Date(draftAfter.updated_at).getTime()).toBe(
      new Date(draftBefore.updated_at).getTime(),
    );
    expect(overdueAfter.status).toBe('completed');
    expect(new Date(overdueAfter.updated_at).getTime()).toBe(
      new Date(overdueCompletedAt).getTime(),
    );
  });

  it('Group B: serializes multi-worker concurrent sync calls cleanly with zero double-counts', async () => {
    const syncAt = '2029-08-01T12:00:00.000Z';
    const rows = [
      makeShowtimeRow({
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: '2029-08-01T11:00:00.000Z', // active -> started
        status: 'on_sale',
      }),
      makeShowtimeRow({
        roomId: ROOM_IDS.NT_2D_02,
        startAt: '2029-08-01T11:30:00.000Z', // active -> started
        status: 'on_sale',
      }),
      makeShowtimeRow({
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        startAt: '2029-08-01T08:00:00.000Z', // ended 10:00 -> completed
        status: 'on_sale',
      }),
      makeShowtimeRow({
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: '2029-08-01T07:00:00.000Z', // ended 09:00 -> completed
        status: 'on_sale',
      }),
    ];
    await db('showtimes').insert(rows);

    const results = await Promise.all([
      syncShowtimeLifecycle(db, { now: syncAt }),
      syncShowtimeLifecycle(db, { now: syncAt }),
      syncShowtimeLifecycle(db, { now: syncAt }),
    ]);

    const totalStarted = results.reduce((sum, r) => sum + r.startedCount, 0);
    const totalCompleted = results.reduce((sum, r) => sum + r.completedCount, 0);
    expect(totalStarted).toBe(2);
    expect(totalCompleted).toBe(2);

    const updated = await db('showtimes').select('id', 'status');
    const byId = new Map(updated.map((r) => [r.id, r.status]));
    expect(byId.get(rows[0].id)).toBe('started');
    expect(byId.get(rows[1].id)).toBe('started');
    expect(byId.get(rows[2].id)).toBe('completed');
    expect(byId.get(rows[3].id)).toBe('completed');
  });

  it('Group C: startServer auto-runs lifecycle worker against DB clock, updates DB/DTO/filters, preserves draft, and stops cleanly', async () => {
    const {
      rows: [{ now: dbNowRaw }],
    } = await db.raw('SELECT now() AS now');
    const dbNowMs = new Date(dbNowRaw).getTime();

    const overdueCompletedId = randomUUID();
    const activeStartedId = randomUUID();
    const futureOnSaleId = randomUUID();
    const overdueDraftId = randomUUID();

    // Disjoint windows anchored strictly to PostgreSQL DB clock (no system clock mutation).
    await db('showtimes').insert([
      makeShowtimeRow({
        id: overdueCompletedId,
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: new Date(dbNowMs - 4 * 3600_000), // ends dbNow - 2h
        status: 'on_sale',
      }),
      makeShowtimeRow({
        id: activeStartedId,
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: new Date(dbNowMs - 10 * 60_000), // ends dbNow + 110m
        status: 'on_sale',
      }),
      makeShowtimeRow({
        id: futureOnSaleId,
        roomId: ROOM_IDS.NT_IMAX_01,
        startAt: new Date(dbNowMs + 6 * 3600_000), // starts in +6h
        status: 'on_sale',
      }),
      makeShowtimeRow({
        id: overdueDraftId,
        roomId: ROOM_IDS.NT_2D_02,
        startAt: new Date(dbNowMs - 5 * 3600_000), // ends dbNow - 3h, stays draft
        status: 'draft',
      }),
    ]);

    // Dedicated knex client for startServer so started.stop() destroys it cleanly without closing verifier db.
    const serverDb = knex({
      client: 'pg',
      connection: {
        connectionString: process.env.CORE_TEST_DATABASE_URL,
        connectionTimeoutMillis: 5000,
      },
      pool: { min: 0, max: 4 },
      searchPath: [schema.name, 'public'],
    });

    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        CORE_PORT: '0',
        DB_GOVERNANCE_MODE: 'fixture',
        DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
        DB_SSL_MODE: 'disable',
        CORE_DATABASE_URL: process.env.CORE_TEST_DATABASE_URL,
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '150',
      },
      loadConfigFn: () => ({
        service: 'core',
        nodeEnv: 'test',
        port: 0,
        databaseUrl: process.env.CORE_TEST_DATABASE_URL,
        webOrigin: 'http://localhost:5173',
      }),
      createDbClientFn: () => serverDb,
      attachSignalHandlers: false,
    });

    try {
      // Wait for worker loop itself (NOT direct syncLifecycle call) to persist DB transitions.
      await vi.waitFor(
        async () => {
          const rows = await db('showtimes').select('id', 'status');
          const byId = new Map(rows.map((r) => [r.id, r.status]));
          expect(byId.get(overdueCompletedId)).toBe('completed');
          expect(byId.get(activeStartedId)).toBe('started');
          expect(byId.get(futureOnSaleId)).toBe('on_sale');
          expect(byId.get(overdueDraftId)).toBe('draft');
        },
        { timeout: 5_000, interval: 50 },
      );

      // Verify public HTTP DTO status & ?status=... filters reflect persisted transitions.
      const baseUrl = `http://127.0.0.1:${started.server.address().port}`;
      const [startedDetail, completedDetail, futureDetail, draftDetail] = await Promise.all([
        request(baseUrl).get(`/api/v1/showtimes/${activeStartedId}`),
        request(baseUrl).get(`/api/v1/showtimes/${overdueCompletedId}`),
        request(baseUrl).get(`/api/v1/showtimes/${futureOnSaleId}`),
        request(baseUrl).get(`/api/v1/showtimes/${overdueDraftId}`),
      ]);
      expect(startedDetail.status).toBe(200);
      expect(startedDetail.body.data.status).toBe('started');
      expect(startedDetail.body.data.isBookable).toBe(false);
      expect(completedDetail.status).toBe(200);
      expect(completedDetail.body.data.status).toBe('completed');
      expect(completedDetail.body.data.isBookable).toBe(false);
      expect(futureDetail.status).toBe(200);
      expect(futureDetail.body.data.status).toBe('on_sale');
      expect(futureDetail.body.data.isBookable).toBe(true);
      expect(draftDetail.status).toBe(404);

      const [listStarted, listCompleted, listOnSale] = await Promise.all([
        request(baseUrl).get('/api/v1/showtimes?status=started&pageSize=20'),
        request(baseUrl).get('/api/v1/showtimes?status=completed&pageSize=20'),
        request(baseUrl).get('/api/v1/showtimes?status=on_sale&pageSize=20'),
      ]);
      expect(listStarted.body.data.map((s) => s.id)).toEqual([activeStartedId]);
      expect(listCompleted.body.data.map((s) => s.id)).toEqual([overdueCompletedId]);
      expect(listOnSale.body.data.map((s) => s.id)).toEqual([futureOnSaleId]);
    } finally {
      await started.stop('b47-runtime-test');
    }

    // Prove polling actually stopped after shutdown by inserting a fresh overdue on_sale row.
    const postStopId = randomUUID();
    await db('showtimes').insert(
      makeShowtimeRow({
        id: postStopId,
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        startAt: new Date(dbNowMs - 6 * 3600_000),
        status: 'on_sale',
      }),
    );
    await new Promise((r) => setTimeout(r, 400));
    expect((await db('showtimes').where({ id: postStopId }).first()).status).toBe('on_sale');
  });
});
