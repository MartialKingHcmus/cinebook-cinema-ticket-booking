import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CINEMA_IDS,
  ROOM_IDS,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedMovieGenre } from '../src/db/seeds/05_tv3_movie_genre.js';
import { startServer } from '../src/server.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([filePath, mod]) => [filePath.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 11)
    .sort(([a], [b]) => a.localeCompare(b)),
);

const MOVIE_NOW_SHOWING = '10000000-0000-4000-8000-000000000001';
const CREATOR_USER_ID = '60000000-0000-4000-8000-000000000099';

const hasCoreTestDb = Boolean(process.env.CORE_TEST_DATABASE_URL);

describe.skipIf(!hasCoreTestDb)('Showtime lifecycle runtime worker PG17 integration (TV3)', () => {
  let ctx;
  let schemaHandle;

  beforeAll(async () => {
    ctx = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv3_lifecycle_worker_',
      requiredExtension: 'btree_gist',
    });
    schemaHandle = await ctx.createSchema();
    const { db } = schemaHandle;
    for (const mod of migrations.values()) {
      await mod.up(db);
    }
    await db('users').insert({
      id: CREATOR_USER_ID,
      email: 'tv3-lifecycle-manager@cinebook.test',
      password_hash: '$2b$10$tv3LifecycleWorkerTestPlaceholderHash00000000000000000',
      full_name: 'TV3 Lifecycle Test Manager',
      status: 'ACTIVE',
    });
    await seedCinemaRoomSeat(db);
    await seedMovieGenre(db);
  }, 30_000);

  afterAll(async () => {
    await schemaHandle?.close();
    await ctx?.close();
  });

  it('automatically transitions on_sale -> started/completed via startServer worker without touching draft or future showtimes', async () => {
    const { db } = schemaHandle;
    const {
      rows: [{ now: serverNowRaw }],
    } = await db.raw('SELECT clock_timestamp() AS now');
    const nowMs = new Date(serverNowRaw).getTime();

    const ids = {
      pastCompleted: randomUUID(),
      currentlyStarted: randomUUID(),
      pastDraft: randomUUID(),
      futureOnSale: randomUUID(),
    };

    const makeRow = (id, { roomId, startOffsetMin, durationMin = 120, status }) => {
      const startMs = nowMs + startOffsetMin * 60_000;
      const endMs = startMs + durationMin * 60_000;
      const occupiedMs = endMs + 15 * 60_000;
      return {
        id,
        movie_id: MOVIE_NOW_SHOWING,
        cinema_id: CINEMA_IDS.NGUYEN_TRAI,
        room_id: roomId,
        format: '2D',
        start_at: new Date(startMs).toISOString(),
        end_at: new Date(endMs).toISOString(),
        buffer_minutes: 15,
        occupied_until_at: new Date(occupiedMs).toISOString(),
        sellable_seat_count: status === 'draft' ? null : 20,
        status,
        created_by: CREATOR_USER_ID,
      };
    };

    await db('showtimes').insert([
      makeRow(ids.pastCompleted, {
        roomId: ROOM_IDS.NT_ROOM_1,
        startOffsetMin: -240,
        status: 'on_sale',
      }),
      makeRow(ids.currentlyStarted, {
        roomId: ROOM_IDS.NT_ROOM_1,
        startOffsetMin: -30,
        status: 'on_sale',
      }),
      makeRow(ids.pastDraft, {
        roomId: ROOM_IDS.NT_ROOM_2,
        startOffsetMin: -180,
        status: 'draft',
      }),
      makeRow(ids.futureOnSale, {
        roomId: ROOM_IDS.NT_ROOM_2,
        startOffsetMin: 180,
        status: 'on_sale',
      }),
    ]);

    // Use a non-destroying proxy around the isolated schema handle so startServer shutdown
    // does not close the shared test pool before afterAll drops the schema.
    const serverDbProxy = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'destroy') {
          return async () => {};
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '100',
      },
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => serverDbProxy,
      attachSignalHandlers: false,
    });

    try {
      await vi.waitFor(
        async () => {
          const rows = await db('showtimes')
            .whereIn('id', Object.values(ids))
            .select('id', 'status');
          const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
          expect(byId[ids.pastCompleted]).toBe('completed');
          expect(byId[ids.currentlyStarted]).toBe('started');
          expect(byId[ids.pastDraft]).toBe('draft');
          expect(byId[ids.futureOnSale]).toBe('on_sale');
        },
        { timeout: 5000 },
      );

      // Verify public Showtime API reflects the persisted statuses for status filters and detail DTOs
      const [startedRes, completedRes, onSaleRes] = await Promise.all([
        request(started.server).get('/api/v1/showtimes?status=started&pageSize=20'),
        request(started.server).get('/api/v1/showtimes?status=completed&pageSize=20'),
        request(started.server).get('/api/v1/showtimes?status=on_sale&pageSize=20'),
      ]);

      expect(startedRes.status).toBe(200);
      expect(startedRes.body.data.map((s) => s.id)).toContain(ids.currentlyStarted);
      expect(completedRes.status).toBe(200);
      expect(completedRes.body.data.map((s) => s.id)).toContain(ids.pastCompleted);
      expect(onSaleRes.status).toBe(200);
      expect(onSaleRes.body.data.map((s) => s.id)).toContain(ids.futureOnSale);
      expect(onSaleRes.body.data.map((s) => s.id)).not.toContain(ids.pastCompleted);
      expect(onSaleRes.body.data.map((s) => s.id)).not.toContain(ids.currentlyStarted);
    } finally {
      const shutdownResult = await started.stop('SIGTERM');
      expect(shutdownResult.timedOut).toBe(false);
    }
  }, 20_000);
});
