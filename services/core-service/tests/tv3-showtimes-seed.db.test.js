import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';
import { seed as seedRolesAndUsers } from '../src/db/seeds/01_tv1_roles_and_demo_users.js';
import {
  CINEMA_IDS,
  ROOM_IDS,
  rooms,
  seats,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../src/db/seeds/03_tv1_demo_cluster_assignments.js';
import { seed as seedPricingCombo } from '../src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seedMoviesAndGenres } from '../src/db/seeds/05_tv3_movie_genre.js';
import { SHOWTIME_IDS, seed as seedShowtimes, showtimes } from '../src/db/seeds/06_tv3_showtime.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_FORMATS = new Set(['2D', '3D', 'IMAX']);
const VALID_STATUSES = new Set(['draft', 'on_sale', 'started', 'completed']);
const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

describe('TV3 showtimes demo seed invariants (unit)', () => {
  it('defines unique UUIDs, valid room/cinema/format ownership, and exact 15-minute buffers', () => {
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const activeCountByRoom = new Map();
    for (const s of seats) {
      if (s.status === 'ACTIVE') {
        activeCountByRoom.set(s.room_id, (activeCountByRoom.get(s.room_id) ?? 0) + 1);
      }
    }

    const ids = new Set();
    for (const st of showtimes) {
      expect(st.id).toMatch(UUID_RE);
      expect(ids.has(st.id)).toBe(false);
      ids.add(st.id);

      expect(VALID_FORMATS.has(st.format)).toBe(true);
      expect(VALID_STATUSES.has(st.status)).toBe(true);

      const room = roomById.get(st.room_id);
      expect(room).toBeDefined();
      expect(room.cinema_id).toBe(st.cinema_id);
      expect(room.supported_formats).toContain(st.format);

      const startMs = Date.parse(st.start_at);
      const endMs = Date.parse(st.end_at);
      const occupiedMs = Date.parse(st.occupied_until_at);
      expect(endMs).toBeGreaterThan(startMs);
      expect(st.buffer_minutes).toBe(15);
      expect(occupiedMs - endMs).toBe(15 * 60_000);

      if (st.status === 'draft') {
        expect(st.sellable_seat_count).toBeNull();
      } else {
        expect(st.sellable_seat_count).toBe(activeCountByRoom.get(st.room_id));
      }
    }

    expect(Object.keys(SHOWTIME_IDS)).toHaveLength(showtimes.length);
  });

  it('has zero room-schedule overlaps across [start_at, occupied_until_at) and spans >= 2 cinemas and all 3 formats', () => {
    const byRoom = new Map();
    const cinemasSeen = new Set();
    const formatsSeen = new Set();

    for (const st of showtimes) {
      cinemasSeen.add(st.cinema_id);
      formatsSeen.add(st.format);
      const list = byRoom.get(st.room_id) ?? [];
      list.push(st);
      byRoom.set(st.room_id, list);
    }

    expect(cinemasSeen.size).toBeGreaterThanOrEqual(2);
    expect([...formatsSeen].sort()).toEqual(['2D', '3D', 'IMAX']);
    expect(showtimes.filter((s) => s.status === 'on_sale').length).toBeGreaterThanOrEqual(4);
    expect(showtimes.filter((s) => s.status === 'draft')).toHaveLength(1);
    expect(showtimes.filter((s) => s.status === 'completed')).toHaveLength(1);

    for (const list of byRoom.values()) {
      const sorted = [...list].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
      for (let i = 1; i < sorted.length; i++) {
        expect(Date.parse(sorted[i].start_at)).toBeGreaterThanOrEqual(
          Date.parse(sorted[i - 1].occupied_until_at),
        );
      }
    }
  });

  it('skips seeding safely when NODE_ENV=production', async () => {
    const fakeKnex = {
      transaction: () => {
        throw new Error('transaction should not run in production');
      },
    };
    await expect(seedShowtimes(fakeKnex, { NODE_ENV: 'production' })).resolves.toBeUndefined();
  });
});

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV3 showtimes demo seed (PostgreSQL 17)',
  () => {
    let context;
    let db;
    let trx;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDemoPassword = process.env.CORE_SEED_DEMO_PASSWORD;

    beforeAll(async () => {
      process.env.NODE_ENV = 'test';
      process.env.CORE_SEED_DEMO_PASSWORD = 'demo-seed-password-12345';

      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv3_st_seed_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());

      for (const migration of [mC01, mC02, mC03, mC04, mC05, mC06, mC07, mC08, mC09, mC10, mC11]) {
        await migration.up(db);
      }

      await seedRolesAndUsers(db);
      await seedCinemaRoomSeat(db);
      await seedAssignments(db);
      await seedPricingCombo(db);
      await seedMoviesAndGenres(db);
    }, 180000);

    afterAll(async () => {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevDemoPassword === undefined) {
        delete process.env.CORE_SEED_DEMO_PASSWORD;
      } else {
        process.env.CORE_SEED_DEMO_PASSWORD = prevDemoPassword;
      }
      await context?.close();
    }, 30000);

    beforeEach(async () => {
      trx = await db.transaction();
    });

    afterEach(async () => {
      await trx.rollback();
    });

    it('seeds all demo showtimes idempotently without modifying unrelated rows', async () => {
      const customId = randomUUID();
      await trx('showtimes').insert({
        id: customId,
        movie_id: '10000000-0000-4000-8000-000000000002',
        cinema_id: CINEMA_IDS.NGUYEN_TRAI,
        room_id: ROOM_IDS.NT_2D_02,
        format: '2D',
        start_at: '2028-01-10T10:00:00.000Z',
        end_at: '2028-01-10T11:39:00.000Z',
        buffer_minutes: 15,
        occupied_until_at: '2028-01-10T11:54:00.000Z',
        sellable_seat_count: 2,
        status: 'on_sale',
        created_by: DEMO_USERS.manager.id,
      });

      await seedShowtimes(trx);
      await seedShowtimes(trx);

      const all = await trx('showtimes');
      expect(all).toHaveLength(showtimes.length + 1);
      expect(all.find((r) => r.id === customId)).toBeDefined();

      const seeded = all.filter((r) => r.id !== customId);
      expect(seeded.filter((r) => r.status === 'on_sale')).toHaveLength(6);
      expect(seeded.filter((r) => r.status === 'draft')).toHaveLength(1);
      expect(seeded.filter((r) => r.status === 'completed')).toHaveLength(1);
    });

    it('rolls back on a reused fixture UUID belonging to an unrelated showtime', async () => {
      await trx('showtimes').insert({
        id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING,
        movie_id: '10000000-0000-4000-8000-000000000003',
        cinema_id: CINEMA_IDS.NGUYEN_TRAI,
        room_id: ROOM_IDS.NT_2D_02,
        format: '2D',
        start_at: '2028-02-10T10:00:00.000Z',
        end_at: '2028-02-10T11:35:00.000Z',
        buffer_minutes: 15,
        occupied_until_at: '2028-02-10T11:50:00.000Z',
        sellable_seat_count: 2,
        status: 'on_sale',
        created_by: DEMO_USERS.manager.id,
      });

      await expect(seedShowtimes(trx)).rejects.toThrow(
        `TV3 showtime fixture ID conflict for ${SHOWTIME_IDS.NT_IMAX_DAY1_EVENING}`,
      );
      expect(await trx('showtimes')).toHaveLength(1);
    });
  },
);
