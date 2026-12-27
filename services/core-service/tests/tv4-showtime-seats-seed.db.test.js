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
import * as mC12 from '../src/db/migrations/202612140012_tv4_create_enums_and_showtime_seats_holds.js';
import * as mC13 from '../src/db/migrations/202612140013_tv4_create_seat_hold_items_and_bookings.js';
import * as mC14 from '../src/db/migrations/202612140014_tv4_create_booking_lines_webhook_idempotency.js';
import * as mC15 from '../src/db/migrations/202612140015_tv4_create_tickets.js';
import * as mC16 from '../src/db/migrations/202612140016_tv4_create_booking_events_and_reverse_fks.js';
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';
import { seed as seedRolesAndUsers } from '../src/db/seeds/01_tv1_roles_and_demo_users.js';
import {
  ROOM_IDS,
  seats,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../src/db/seeds/03_tv1_demo_cluster_assignments.js';
import { seed as seedPricingCombo } from '../src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seedMoviesAndGenres } from '../src/db/seeds/05_tv3_movie_genre.js';
import { SHOWTIME_IDS, seed as seedShowtimes, showtimes } from '../src/db/seeds/06_tv3_showtime.js';
import {
  ON_SALE_DEMO_SHOWTIME_IDS,
  ON_SALE_DEMO_SHOWTIMES,
  buildShowtimeSeatSeedRows,
  seed as seedShowtimeSeats,
} from '../src/db/seeds/07_tv4_showtime_seats.js';
import { createPostgresSeatReservationStore } from '../src/modules/seat-reservations/repository.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);
const SEAT_A1 = '50000000-0000-4000-8000-000000000001';
const SEAT_A2 = '50000000-0000-4000-8000-000000000002';
const SEAT_B1 = '50000000-0000-4000-8000-000000000003';
const SEAT_C1 = '50000000-0000-4000-8000-000000000004';
const SEAT_C2 = '50000000-0000-4000-8000-000000000005';

describe('TV4 showtime_seats demo seed invariants (unit)', () => {
  it('targets exactly the 6 on_sale demo showtimes and excludes draft/completed showtimes', () => {
    expect(ON_SALE_DEMO_SHOWTIMES).toHaveLength(6);
    expect(ON_SALE_DEMO_SHOWTIME_IDS).toHaveLength(6);
    expect(ON_SALE_DEMO_SHOWTIME_IDS).not.toContain(SHOWTIME_IDS.NT_2D_DAY2_DRAFT);
    expect(ON_SALE_DEMO_SHOWTIME_IDS).not.toContain(SHOWTIME_IDS.NT_IMAX_PAST_COMPLETED);
    expect(ON_SALE_DEMO_SHOWTIME_IDS).toEqual(
      showtimes.filter((row) => row.status === 'on_sale').map((row) => row.id),
    );
  });

  it('builds 21 unique rows (18 AVAILABLE, 3 BLOCKED) matching sellable_seat_count per showtime', () => {
    const rows = buildShowtimeSeatSeedRows(ON_SALE_DEMO_SHOWTIMES, seats);
    expect(rows).toHaveLength(21);
    expect(rows.filter((row) => row.status === 'AVAILABLE')).toHaveLength(18);
    expect(rows.filter((row) => row.status === 'BLOCKED')).toHaveLength(3);

    const pairs = new Set(rows.map((row) => `${row.showtime_id}:${row.seat_id}`));
    expect(pairs.size).toBe(rows.length);

    for (const showtime of ON_SALE_DEMO_SHOWTIMES) {
      const forShowtime = rows.filter((row) => row.showtime_id === showtime.id);
      const availableCount = forShowtime.filter((row) => row.status === 'AVAILABLE').length;
      expect(availableCount).toBe(showtime.sellable_seat_count);
    }

    const blocked = rows.filter((row) => row.status === 'BLOCKED');
    expect(blocked.every((row) => row.seat_id === SEAT_A2)).toBe(true);
  });

  it('builds rows only for showtimes whose status is on_sale (or omitted in fixture helper calls)', () => {
    const rows = buildShowtimeSeatSeedRows(
      [
        { id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING, room_id: ROOM_IDS.NT_IMAX_01, status: 'on_sale' },
        { id: SHOWTIME_IDS.NT_IMAX_DAY1_LATE, room_id: ROOM_IDS.NT_IMAX_01, status: 'completed' },
        { id: SHOWTIME_IDS.NT_2D_DAY1_EVENING, room_id: ROOM_IDS.NT_2D_02, status: 'started' },
        { id: SHOWTIME_IDS.NT_2D_DAY2_DRAFT, room_id: ROOM_IDS.NT_2D_02, status: 'draft' },
      ],
      seats,
    );
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.showtime_id === SHOWTIME_IDS.NT_IMAX_DAY1_EVENING)).toBe(true);
  });

  it('throws when a target showtime room has no seats', () => {
    expect(() =>
      buildShowtimeSeatSeedRows(
        [{ id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING, room_id: ROOM_IDS.NT_IMAX_01 }],
        [],
      ),
    ).toThrow(/found no seats/);
  });

  it('skips seeding safely when NODE_ENV=production', async () => {
    const fakeKnex = {
      transaction: () => {
        throw new Error('transaction should not run in production');
      },
    };
    await expect(seedShowtimeSeats(fakeKnex, { NODE_ENV: 'production' })).resolves.toBeUndefined();
  });

  it('fails closed when CORE_SEED_DEMO_PASSWORD is missing in development', async () => {
    const fakeKnex = {
      transaction: () => {
        throw new Error('transaction should not run without demo password');
      },
    };
    await expect(seedShowtimeSeats(fakeKnex, { NODE_ENV: 'development' })).rejects.toThrow(
      /CORE_SEED_DEMO_PASSWORD/,
    );
  });
});

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 showtime_seats demo seed (PostgreSQL 17)',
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
        schemaPrefix: 'tv4_st_seats_seed_',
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
        mC12,
        mC13,
        mC14,
        mC15,
        mC16,
      ]) {
        await migration.up(db);
      }

      await seedRolesAndUsers(db);
      await seedCinemaRoomSeat(db);
      await seedAssignments(db);
      await seedPricingCombo(db);
      await seedMoviesAndGenres(db);
      await seedShowtimes(db);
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

    it('seeds all 6 on_sale demo showtimes idempotently and skips draft/completed showtimes', async () => {
      await seedShowtimeSeats(trx);
      await seedShowtimeSeats(trx);

      const allRows = await trx('showtime_seats').select('showtime_id', 'seat_id', 'status');
      expect(allRows).toHaveLength(21);
      expect(allRows.filter((row) => row.status === 'AVAILABLE')).toHaveLength(18);
      expect(allRows.filter((row) => row.status === 'BLOCKED')).toHaveLength(3);

      expect(
        allRows.filter((row) => row.showtime_id === SHOWTIME_IDS.NT_2D_DAY2_DRAFT),
      ).toHaveLength(0);
      expect(
        allRows.filter((row) => row.showtime_id === SHOWTIME_IDS.NT_IMAX_PAST_COMPLETED),
      ).toHaveLength(0);

      for (const showtime of ON_SALE_DEMO_SHOWTIMES) {
        const availableCount = allRows.filter(
          (row) => row.showtime_id === showtime.id && row.status === 'AVAILABLE',
        ).length;
        expect(availableCount).toBe(showtime.sellable_seat_count);
      }
    });

    it('preserves HELD, BOOKED, and manually BLOCKED seats while backfilling missing rows on re-run', async () => {
      await seedShowtimeSeats(trx);

      const showtimeId = SHOWTIME_IDS.NT_IMAX_DAY1_EVENING;
      const targetShowtime = showtimes.find((row) => row.id === showtimeId);
      const createdAt = new Date('2026-12-26T10:00:00.000Z');
      const expiresAt = new Date(createdAt.getTime() + 7 * 60_000);

      const activeHoldId = randomUUID();
      const convertedHoldId = randomUUID();
      const bookingId = randomUUID();

      await trx('seat_holds').insert([
        {
          id: activeHoldId,
          showtime_id: showtimeId,
          actor_type: 'CUSTOMER',
          user_id: DEMO_USERS.customer.id,
          client_ip_hash: null,
          status: 'ACTIVE',
          created_at: createdAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        },
        {
          id: convertedHoldId,
          showtime_id: showtimeId,
          actor_type: 'CUSTOMER',
          user_id: DEMO_USERS.customer.id,
          client_ip_hash: null,
          status: 'CONVERTED',
          created_at: createdAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        },
      ]);

      await trx('bookings').insert({
        id: bookingId,
        booking_code: 'CBKSEEDTEST0001',
        hold_id: convertedHoldId,
        user_id: DEMO_USERS.customer.id,
        showtime_id: showtimeId,
        showtime_start_at: targetShowtime.start_at,
        showtime_end_at: targetShowtime.end_at,
        status: 'CONFIRMED',
        refund_status: 'NONE',
        refund_reason: null,
        notification_status: 'SENT',
        notification_next_retry_at: null,
        subtotal_vnd: 115000,
        total_vnd: 115000,
        expires_at: expiresAt.toISOString(),
        confirmed_at: createdAt.toISOString(),
      });

      await trx('showtime_seats').where({ showtime_id: showtimeId, seat_id: SEAT_A1 }).update({
        status: 'HELD',
        current_hold_id: activeHoldId,
        hold_expires_at: expiresAt.toISOString(),
        current_booking_id: null,
      });

      await trx('showtime_seats').where({ showtime_id: showtimeId, seat_id: SEAT_B1 }).update({
        status: 'BOOKED',
        current_booking_id: bookingId,
        current_hold_id: null,
        hold_expires_at: null,
      });

      await trx('showtime_seats').where({ showtime_id: showtimeId, seat_id: SEAT_C1 }).update({
        status: 'BLOCKED',
        current_hold_id: null,
        hold_expires_at: null,
        current_booking_id: null,
      });

      await trx('showtime_seats').where({ showtime_id: showtimeId, seat_id: SEAT_C2 }).del();

      const beforeRows = await trx('showtime_seats')
        .where({ showtime_id: showtimeId })
        .whereIn('seat_id', [SEAT_A1, SEAT_B1, SEAT_C1])
        .select('seat_id', 'status', 'current_hold_id', 'current_booking_id', 'updated_at');
      const beforeBySeat = new Map(beforeRows.map((row) => [row.seat_id, row]));

      await seedShowtimeSeats(trx);

      const totalCount = await trx('showtime_seats').count('id as count').first();
      expect(Number(totalCount.count)).toBe(21);

      const afterRows = await trx('showtime_seats')
        .where({ showtime_id: showtimeId })
        .select(
          'seat_id',
          'status',
          'current_hold_id',
          'hold_expires_at',
          'current_booking_id',
          'updated_at',
        );
      const afterBySeat = new Map(afterRows.map((row) => [row.seat_id, row]));

      expect(afterBySeat.get(SEAT_A1).status).toBe('HELD');
      expect(afterBySeat.get(SEAT_A1).current_hold_id).toBe(activeHoldId);
      expect(new Date(afterBySeat.get(SEAT_A1).hold_expires_at).getTime()).toBe(
        expiresAt.getTime(),
      );
      expect(new Date(afterBySeat.get(SEAT_A1).updated_at).getTime()).toBe(
        new Date(beforeBySeat.get(SEAT_A1).updated_at).getTime(),
      );

      expect(afterBySeat.get(SEAT_B1).status).toBe('BOOKED');
      expect(afterBySeat.get(SEAT_B1).current_booking_id).toBe(bookingId);
      expect(new Date(afterBySeat.get(SEAT_B1).updated_at).getTime()).toBe(
        new Date(beforeBySeat.get(SEAT_B1).updated_at).getTime(),
      );

      expect(afterBySeat.get(SEAT_C1).status).toBe('BLOCKED');
      expect(new Date(afterBySeat.get(SEAT_C1).updated_at).getTime()).toBe(
        new Date(beforeBySeat.get(SEAT_C1).updated_at).getTime(),
      );

      expect(afterBySeat.get(SEAT_C2).status).toBe('AVAILABLE');
    });

    it('exposes seeded seats cleanly through seat-reservations getSeatMapData', async () => {
      await seedShowtimeSeats(trx);
      const store = createPostgresSeatReservationStore(trx);
      const seatMap = await store.getSeatMapData(SHOWTIME_IDS.NT_IMAX_DAY1_EVENING);

      expect(seatMap).not.toBeNull();
      expect(seatMap.seats).toHaveLength(5);
      expect(seatMap.seats.filter((seat) => seat.status === 'AVAILABLE')).toHaveLength(4);
      expect(seatMap.seats.filter((seat) => seat.status === 'BLOCKED')).toHaveLength(1);
    });

    it('fails closed when a required on_sale demo showtime is missing', async () => {
      await trx('showtimes').where({ id: SHOWTIME_IDS.HK_3D_DAY2_EVENING }).del();

      await expect(seedShowtimeSeats(trx)).rejects.toThrow(
        `TV4 showtime_seats seed missing demo showtime ${SHOWTIME_IDS.HK_3D_DAY2_EVENING}`,
      );
      expect(await trx('showtime_seats')).toHaveLength(0);
    });

    it('skips transitioned completed showtime on re-seed while backfilling still-on_sale showtime', async () => {
      await seedShowtimeSeats(trx);

      const completedId = SHOWTIME_IDS.NT_IMAX_DAY1_EVENING;
      const onSaleId = SHOWTIME_IDS.NT_IMAX_DAY1_LATE;

      await trx('showtimes').where({ id: completedId }).update({ status: 'completed' });
      await trx('showtime_seats').where({ showtime_id: completedId, seat_id: SEAT_C2 }).del();
      const beforeCompletedRows = await trx('showtime_seats')
        .where({ showtime_id: completedId })
        .select('seat_id', 'status', 'updated_at')
        .orderBy('seat_id', 'asc');
      expect(beforeCompletedRows).toHaveLength(4);

      await trx('showtime_seats').where({ showtime_id: onSaleId, seat_id: SEAT_C2 }).del();

      await seedShowtimeSeats(trx);

      const afterCompletedRows = await trx('showtime_seats')
        .where({ showtime_id: completedId })
        .select('seat_id', 'status', 'updated_at')
        .orderBy('seat_id', 'asc');
      expect(afterCompletedRows).toHaveLength(4);
      expect(afterCompletedRows.map((row) => row.seat_id)).not.toContain(SEAT_C2);
      for (let i = 0; i < beforeCompletedRows.length; i += 1) {
        expect(afterCompletedRows[i].seat_id).toBe(beforeCompletedRows[i].seat_id);
        expect(afterCompletedRows[i].status).toBe(beforeCompletedRows[i].status);
        expect(new Date(afterCompletedRows[i].updated_at).getTime()).toBe(
          new Date(beforeCompletedRows[i].updated_at).getTime(),
        );
      }

      const afterOnSaleRows = await trx('showtime_seats')
        .where({ showtime_id: onSaleId })
        .select('seat_id', 'status');
      expect(afterOnSaleRows).toHaveLength(5);
      expect(afterOnSaleRows.find((row) => row.seat_id === SEAT_C2)?.status).toBe('AVAILABLE');

      const totalCount = await trx('showtime_seats').count('id as count').first();
      expect(Number(totalCount.count)).toBe(20);
    });

    it('skips showtimes already completed in DB on fresh seed and no-ops when all are completed', async () => {
      await trx('showtimes')
        .where({ id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING })
        .update({ status: 'completed' });

      await seedShowtimeSeats(trx);

      const completedRows = await trx('showtime_seats').where({
        showtime_id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING,
      });
      expect(completedRows).toHaveLength(0);
      const totalCount = await trx('showtime_seats').count('id as count').first();
      expect(Number(totalCount.count)).toBe(16);

      await trx('showtimes')
        .whereIn('id', ON_SALE_DEMO_SHOWTIME_IDS)
        .update({ status: 'completed' });
      await trx('showtime_seats').del();

      await expect(seedShowtimeSeats(trx)).resolves.toBeUndefined();
      const emptyCount = await trx('showtime_seats').count('id as count').first();
      expect(Number(emptyCount.count)).toBe(0);
    });
  },
);
