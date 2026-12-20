import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

const allDiscoveredMigrations = new Map(
  Object.entries(
    import.meta.glob('../src/db/migrations/2026121400[0-9][0-9]_*.js', { eager: true }),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .sort(([a], [b]) => a.localeCompare(b)),
);

const c01ToC11Slots = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'];
const tv4Slots = ['12', '13', '14', '15', '16'];
const slotOf = (name) => name.slice(10, 12);

const preTv4Migrations = [...allDiscoveredMigrations.keys()].filter((name) =>
  c01ToC11Slots.includes(slotOf(name)),
);
const tv4Migrations = [...allDiscoveredMigrations.keys()].filter((name) =>
  tv4Slots.includes(slotOf(name)),
);
const allRunMigrations = [...preTv4Migrations, ...tv4Migrations];

const FIRST_SHOWTIME_WINDOW = {
  startAt: '2026-12-25T12:00:00.000Z',
  endAt: '2026-12-25T14:00:00.000Z',
  bufferMinutes: 15,
  occupiedUntilAt: '2026-12-25T14:15:00.000Z',
};
const SECOND_SHOWTIME_WINDOW = {
  startAt: '2026-12-25T14:30:00.000Z',
  endAt: '2026-12-25T16:30:00.000Z',
  bufferMinutes: 15,
  occupiedUntilAt: '2026-12-25T16:45:00.000Z',
};
const HOLD_CREATED_AT = '2026-12-20T10:00:00.000Z';
const HOLD_EXPIRES_AT = '2026-12-20T10:07:00.000Z';
const RETRY_AT = '2026-12-20T10:01:00.000Z';
const CHECKED_IN_AT = '2026-12-25T11:45:00.000Z';

let context;

function migrationOptions(schema, names = allRunMigrations) {
  return {
    schemaName: schema,
    migrationSource: {
      getMigrations: () => names,
      getMigrationName: (name) => name,
      getMigration: (name) => allDiscoveredMigrations.get(name),
    },
  };
}

async function withSchema(run) {
  const schema = await context.createSchema();
  try {
    await run(schema);
  } finally {
    await schema.close();
  }
}

async function withRows(db, run) {
  const trx = await db.transaction();
  try {
    await run(trx);
  } finally {
    await trx.rollback();
  }
}

function rejectDb(trx, statement, code, constraint) {
  // Use a savepoint so failed statements do not abort the enclosing test transaction.
  return expect(trx.transaction(statement)).rejects.toMatchObject({ code, constraint });
}

async function runConcurrentUniqueRace(db, insertFirst, insertSecond) {
  let resolveFirstInserted;
  const firstInserted = new Promise((resolve) => {
    resolveFirstInserted = resolve;
  });
  let resolveSecondStarted;
  const secondStarted = new Promise((resolve) => {
    resolveSecondStarted = resolve;
  });
  let resolveAllowFirstCommit;
  const allowFirstCommit = new Promise((resolve) => {
    resolveAllowFirstCommit = resolve;
  });

  let firstPid;
  let secondPid;
  let secondSettled = false;

  const tx1 = db.transaction(async (trx) => {
    const {
      rows: [{ pid }],
    } = await trx.raw('SELECT pg_backend_pid() AS pid');
    firstPid = pid;
    await insertFirst(trx);
    resolveFirstInserted();
    await allowFirstCommit;
  });

  const tx2 = db
    .transaction(async (trx) => {
      await firstInserted;
      const {
        rows: [{ pid }],
      } = await trx.raw('SELECT pg_backend_pid() AS pid');
      secondPid = pid;
      resolveSecondStarted();
      await insertSecond(trx);
    })
    .finally(() => {
      secondSettled = true;
    });

  try {
    await secondStarted;
    expect(secondPid).not.toBe(firstPid);

    // Wait until PostgreSQL lock manager confirms tx2 is blocked by tx1 before tx1 commits.
    const deadline = Date.now() + 5000;
    let blockedByFirst = false;
    while (Date.now() < deadline && !secondSettled) {
      const { rows } = await db.raw(
        `
          SELECT 1
          FROM pg_locks
          WHERE pid = ?
            AND granted = false
            AND ? = ANY(pg_blocking_pids(pid))
          LIMIT 1
        `,
        [secondPid, firstPid],
      );
      if (rows.length > 0) {
        blockedByFirst = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blockedByFirst).toBe(true);
  } finally {
    resolveAllowFirstCommit();
  }

  return Promise.allSettled([tx1, tx2]);
}

async function createBaseFixtures(trx) {
  const userId = randomUUID();
  const secondUserId = randomUUID();
  await trx('users').insert([
    {
      id: userId,
      email: `tv4-user-${userId}@example.test`,
      full_name: 'TV4 Test User',
      password_hash: 'fixture-hash',
    },
    {
      id: secondUserId,
      email: `tv4-user-${secondUserId}@example.test`,
      full_name: 'TV4 Second User',
      password_hash: 'fixture-hash',
    },
  ]);

  const clusterId = randomUUID();
  const cinemaId = randomUUID();
  const roomId = randomUUID();
  const seatTypeId = randomUUID();
  const seatId = randomUUID();
  const secondSeatId = randomUUID();
  const comboId = randomUUID();

  await trx('cinema_clusters').insert({
    id: clusterId,
    code: `CL-${clusterId.slice(0, 8)}`,
    name: 'TV4 Test Cluster',
  });
  await trx('cinemas').insert({
    id: cinemaId,
    cluster_id: clusterId,
    name: 'TV4 Test Cinema',
    address: '123 Test St',
  });
  await trx('rooms').insert({
    id: roomId,
    cinema_id: cinemaId,
    name: 'Room 01',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 2,
    total_cols: 2,
  });
  await trx('seat_types').insert({
    id: seatTypeId,
    code: 'VIP',
    name: 'VIP Seat',
  });
  await trx('seats').insert([
    {
      id: seatId,
      room_id: roomId,
      seat_type_id: seatTypeId,
      row_label: 'A',
      seat_number: 1,
      seat_code: 'A01',
      display_order: 1,
      position_x: 0,
      position_y: 0,
    },
    {
      id: secondSeatId,
      room_id: roomId,
      seat_type_id: seatTypeId,
      row_label: 'A',
      seat_number: 2,
      seat_code: 'A02',
      display_order: 2,
      position_x: 1,
      position_y: 0,
    },
  ]);
  await trx('combos').insert({
    id: comboId,
    name: `Combo-${comboId.slice(0, 8)}`,
    price_vnd: 65000,
  });

  const movieId = randomUUID();
  await trx('movies').insert({
    id: movieId,
    title: 'TV4 Fixture Movie',
    slug: `tv4-fixture-${movieId.slice(0, 8)}`,
    duration_minutes: 120,
    status: 'now_showing',
  });

  const insertShowtime = async (window) => {
    const id = randomUUID();
    await trx('showtimes').insert({
      id,
      movie_id: movieId,
      cinema_id: cinemaId,
      room_id: roomId,
      format: '2D',
      start_at: window.startAt,
      end_at: window.endAt,
      buffer_minutes: window.bufferMinutes,
      occupied_until_at: window.occupiedUntilAt,
      sellable_seat_count: 2,
      status: 'on_sale',
      created_by: userId,
    });
    return id;
  };

  const showtimeId = await insertShowtime(FIRST_SHOWTIME_WINDOW);
  const secondShowtimeId = await insertShowtime(SECOND_SHOWTIME_WINDOW);

  return {
    userId,
    secondUserId,
    seatId,
    secondSeatId,
    comboId,
    pricingRuleId: randomUUID(),
    showtimeId,
    secondShowtimeId,
    showtimeWindows: {
      [showtimeId]: FIRST_SHOWTIME_WINDOW,
      [secondShowtimeId]: SECOND_SHOWTIME_WINDOW,
    },
  };
}

function buildHoldRow(fixtures, overrides = {}) {
  return {
    id: randomUUID(),
    showtime_id: fixtures.showtimeId,
    actor_type: 'CUSTOMER',
    user_id: fixtures.userId,
    client_ip_hash: null,
    status: 'ACTIVE',
    created_at: HOLD_CREATED_AT,
    expires_at: HOLD_EXPIRES_AT,
    ...overrides,
  };
}

function buildBookingRow(fixtures, holdId, overrides = {}) {
  const targetShowtimeId = overrides.showtime_id ?? fixtures.showtimeId;
  const window = fixtures.showtimeWindows?.[targetShowtimeId] ?? FIRST_SHOWTIME_WINDOW;

  return {
    id: randomUUID(),
    booking_code: `CBK${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
    hold_id: holdId,
    user_id: fixtures.userId,
    guest_name: null,
    guest_email: null,
    guest_phone: null,
    showtime_id: targetShowtimeId,
    showtime_start_at: window.startAt,
    showtime_end_at: window.endAt,
    subtotal_vnd: 115000,
    total_vnd: 115000,
    expires_at: HOLD_EXPIRES_AT,
    ...overrides,
  };
}

describe('TV4 booking migrations C12-C16 contract & ledger order (unit)', () => {
  it('discovers C01-C16 in exact slot order with up and down handlers', () => {
    expect(preTv4Migrations.map(slotOf)).toEqual(c01ToC11Slots);
    expect(tv4Migrations.map(slotOf)).toEqual(tv4Slots);
    for (const name of allRunMigrations) {
      const mod = allDiscoveredMigrations.get(name);
      expect(typeof mod.up).toBe('function');
      expect(typeof mod.down).toBe('function');
    }
  });

  it('requires guest_name, guest_email, and guest_phone on guest bookings in C13 migration', async () => {
    const fs = await import('node:fs/promises');
    const c13Source = await fs.readFile(
      new URL(
        '../src/db/migrations/202612140013_tv4_create_seat_hold_items_and_bookings.js',
        import.meta.url,
      ),
      'utf8',
    );
    expect(c13Source).toContain('guest_name IS NOT NULL');
    expect(c13Source).toContain('guest_email IS NOT NULL');
    expect(c13Source).toContain('guest_phone IS NOT NULL');
  });

  it('keeps test showtime fixture windows non-overlapping with 15-minute room buffers', () => {
    for (const window of [FIRST_SHOWTIME_WINDOW, SECOND_SHOWTIME_WINDOW]) {
      const startMs = Date.parse(window.startAt);
      const endMs = Date.parse(window.endAt);
      const occupiedUntilMs = Date.parse(window.occupiedUntilAt);
      expect(endMs).toBeGreaterThan(startMs);
      expect(window.bufferMinutes).toBe(15);
      expect(occupiedUntilMs - endMs).toBe(15 * 60_000);
    }
    expect(Date.parse(SECOND_SHOWTIME_WINDOW.startAt)).toBeGreaterThanOrEqual(
      Date.parse(FIRST_SHOWTIME_WINDOW.occupiedUntilAt),
    );
  });
});

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV4 PostgreSQL 17 booking database',
  () => {
    let schema;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv4_test_',
        requiredExtension: 'btree_gist',
      });
      schema = await context.createSchema();
      await schema.db.migrate.latest(migrationOptions(schema.name, allRunMigrations));
    }, 60000);

    afterAll(async () => {
      await context?.close();
    }, 30000);

    it('migrates C12-C16 tables cleanly and persists the Knex ledger', async () => {
      const ledger = await schema.db('knex_migrations').withSchema(schema.name).orderBy('id');
      expect(ledger.map(({ name }) => slotOf(name))).toEqual([...c01ToC11Slots, ...tv4Slots]);

      for (const table of [
        'showtime_seats',
        'seat_holds',
        'seat_hold_items',
        'bookings',
        'booking_seats',
        'booking_combos',
        'payment_webhook_events',
        'idempotency_keys',
        'tickets',
        'booking_events',
      ]) {
        expect(await schema.db.schema.withSchema(schema.name).hasTable(table)).toBe(true);
      }
    });

    it('migrates full Core chain C01-C16 up, rolls back C16-C01 without dropping btree_gist, and rebuilds', async () => {
      await withSchema(async ({ db, name }) => {
        const [, applied] = await db.migrate.latest(migrationOptions(name, allRunMigrations));
        expect(applied.map(slotOf)).toEqual([...c01ToC11Slots, ...tv4Slots]);
        for (const table of [
          'users',
          'cinemas',
          'rooms',
          'movies',
          'genres',
          'showtimes',
          'showtime_seats',
          'seat_holds',
          'bookings',
          'tickets',
          'booking_events',
        ]) {
          expect(await db.schema.withSchema(name).hasTable(table)).toBe(true);
        }

        const [, reverted] = await db.migrate.rollback(
          migrationOptions(name, allRunMigrations),
          true,
        );
        expect(reverted.map(slotOf)).toEqual([...c01ToC11Slots, ...tv4Slots].reverse());
        for (const table of [
          'booking_events',
          'tickets',
          'bookings',
          'seat_holds',
          'showtime_seats',
          'showtimes',
          'users',
        ]) {
          expect(await db.schema.withSchema(name).hasTable(table)).toBe(false);
        }

        const { rows } = await db.raw("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
        expect(rows).toHaveLength(1);

        const [, rebuilt] = await db.migrate.latest(migrationOptions(name, allRunMigrations));
        expect(rebuilt.map(slotOf)).toEqual([...c01ToC11Slots, ...tv4Slots]);
      });
    });

    it('rolls back C16 -> C12 cleanly including circular showtime_seats FKs and rebuilds', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name, preTv4Migrations));
        const fixtures = await createBaseFixtures(db);

        const [, applied] = await db.migrate.latest(migrationOptions(name, allRunMigrations));
        expect(applied.map(slotOf)).toEqual(tv4Slots);

        const holdRow = buildHoldRow(fixtures);
        await db('seat_holds').insert(holdRow);

        const bookedHoldRow = buildHoldRow(fixtures, {
          status: 'CONVERTED',
          actor_type: 'GUEST',
          user_id: null,
          client_ip_hash: 'guest-ip-hash',
        });
        await db('seat_holds').insert(bookedHoldRow);

        const bookingRow = buildBookingRow(fixtures, bookedHoldRow.id, {
          user_id: null,
          guest_name: 'Nguyen Van A',
          guest_email: 'guest@example.test',
          guest_phone: '0901234567',
          status: 'CONFIRMED',
          confirmed_at: RETRY_AT,
          notification_next_retry_at: RETRY_AT,
        });
        await db('bookings').insert(bookingRow);

        // Link both reverse circular FKs from C16 on showtime_seats before rollback.
        await db('showtime_seats').insert([
          {
            id: randomUUID(),
            showtime_id: fixtures.showtimeId,
            seat_id: fixtures.seatId,
            status: 'HELD',
            current_hold_id: holdRow.id,
            hold_expires_at: HOLD_EXPIRES_AT,
            current_booking_id: null,
          },
          {
            id: randomUUID(),
            showtime_id: fixtures.showtimeId,
            seat_id: fixtures.secondSeatId,
            status: 'BOOKED',
            current_hold_id: null,
            hold_expires_at: null,
            current_booking_id: bookingRow.id,
          },
        ]);

        await db('seat_hold_items').insert({
          id: randomUUID(),
          hold_id: holdRow.id,
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.seatId,
        });

        const bookingSeatId = randomUUID();
        await db('booking_seats').insert({
          id: bookingSeatId,
          booking_id: bookingRow.id,
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.secondSeatId,
          seat_code_snapshot: 'A02',
          seat_type_snapshot: 'VIP',
          price_vnd: 115000,
          pricing_rule_id: fixtures.pricingRuleId,
        });
        await db('booking_combos').insert({
          id: randomUUID(),
          booking_id: bookingRow.id,
          combo_id: fixtures.comboId,
          name_snapshot: 'Bap Nuoc 1',
          quantity: 1,
          unit_price_vnd: 65000,
        });
        await db('payment_webhook_events').insert({
          id: randomUUID(),
          event_id: randomUUID(),
          booking_id: bookingRow.id,
          payment_id: randomUUID(),
          booking_reference: bookingRow.booking_code,
          amount_vnd: 115000,
          event_type: 'PAYMENT_SUCCEEDED',
          payload: { ok: true },
        });
        await db('idempotency_keys').insert({
          id: randomUUID(),
          actor_key: `user:${fixtures.userId}`,
          operation: 'CREATE_HOLD',
          idempotency_key: 'idem-rollback-test',
          request_hash: 'a'.repeat(64),
          resource_id: holdRow.id,
          status_code: 201,
          expires_at: HOLD_EXPIRES_AT,
        });

        const ticketId = randomUUID();
        await db('tickets').insert({
          id: ticketId,
          booking_id: bookingRow.id,
          booking_seat_id: bookingSeatId,
          showtime_id: fixtures.showtimeId,
          ticket_code: 'TCK12345678',
          qr_token_hash: 'b'.repeat(64),
        });
        await db('booking_events').insert({
          id: randomUUID(),
          booking_id: bookingRow.id,
          ticket_id: ticketId,
          event_type: 'BOOKING_CONFIRMED',
          payload: { tickets: 1 },
        });

        const [, reverted] = await db.migrate.rollback(migrationOptions(name, allRunMigrations));
        expect(reverted.map(slotOf)).toEqual([...tv4Slots].reverse());

        for (const table of [
          'booking_events',
          'tickets',
          'idempotency_keys',
          'payment_webhook_events',
          'booking_combos',
          'booking_seats',
          'bookings',
          'seat_hold_items',
          'seat_holds',
          'showtime_seats',
        ]) {
          expect(await db.schema.withSchema(name).hasTable(table)).toBe(false);
        }

        const {
          rows: [enumCount],
        } = await db.raw(
          `
          SELECT count(*)::integer AS total
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = ?
            AND t.typname IN (
              'showtime_seat_status',
              'seat_hold_status',
              'hold_actor_type',
              'booking_status',
              'refund_status',
              'refund_reason',
              'notification_status',
              'ticket_status',
              'idempotency_operation'
            )
        `,
          [name],
        );
        expect(enumCount.total).toBe(0);

        // C01-C11 data stays untouched.
        expect(await db('users').where({ id: fixtures.userId }).first()).toBeDefined();
        expect(await db('showtimes').where({ id: fixtures.showtimeId }).first()).toBeDefined();

        const [, reapplied] = await db.migrate.latest(migrationOptions(name, allRunMigrations));
        expect(reapplied.map(slotOf)).toEqual(tv4Slots);
      });
    });

    it('enforces showtime_seats state machine (chk_showtime_seats_cas_state) and unique pair', async () => {
      await withRows(schema.db, async (trx) => {
        const fixtures = await createBaseFixtures(trx);
        const hold = buildHoldRow(fixtures);
        await trx('seat_holds').insert(hold);
        const booking = buildBookingRow(fixtures, hold.id);
        await trx('bookings').insert(booking);

        const availableId = randomUUID();
        await trx('showtime_seats').insert({
          id: availableId,
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.seatId,
        });
        const availableRow = await trx('showtime_seats').where({ id: availableId }).first();
        expect(availableRow).toMatchObject({
          status: 'AVAILABLE',
          current_hold_id: null,
          hold_expires_at: null,
          current_booking_id: null,
        });

        // Duplicate (showtime_id, seat_id) rejected.
        await rejectDb(
          trx,
          (tx) =>
            tx('showtime_seats').insert({
              id: randomUUID(),
              showtime_id: fixtures.showtimeId,
              seat_id: fixtures.seatId,
            }),
          '23505',
          'uq_showtime_seats_showtime_seat',
        );

        // Invalid AVAILABLE / BLOCKED / HELD / BOOKED states rejected by chk_showtime_seats_cas_state.
        const invalidCases = [
          { status: 'AVAILABLE', current_hold_id: hold.id },
          { status: 'BLOCKED', hold_expires_at: HOLD_EXPIRES_AT },
          { status: 'BLOCKED', current_booking_id: booking.id },
          { status: 'HELD', current_hold_id: hold.id, hold_expires_at: null },
          { status: 'HELD', current_hold_id: null, hold_expires_at: HOLD_EXPIRES_AT },
          {
            status: 'HELD',
            current_hold_id: hold.id,
            hold_expires_at: HOLD_EXPIRES_AT,
            current_booking_id: booking.id,
          },
          { status: 'BOOKED', current_booking_id: null },
          {
            status: 'BOOKED',
            current_booking_id: booking.id,
            current_hold_id: hold.id,
            hold_expires_at: null,
          },
          {
            status: 'BOOKED',
            current_booking_id: booking.id,
            current_hold_id: null,
            hold_expires_at: HOLD_EXPIRES_AT,
          },
        ];
        for (const patch of invalidCases) {
          await rejectDb(
            trx,
            (tx) => tx('showtime_seats').where({ id: availableId }).update(patch),
            '23514',
            'chk_showtime_seats_cas_state',
          );
        }

        // Valid HELD -> BOOKED (must clear both current_hold_id and hold_expires_at) -> BLOCKED.
        await trx('showtime_seats').where({ id: availableId }).update({
          status: 'HELD',
          current_hold_id: hold.id,
          hold_expires_at: HOLD_EXPIRES_AT,
        });
        await trx('showtime_seats').where({ id: availableId }).update({
          status: 'BOOKED',
          current_hold_id: null,
          hold_expires_at: null,
          current_booking_id: booking.id,
        });
        await trx('showtime_seats').where({ id: availableId }).update({
          status: 'BLOCKED',
          current_hold_id: null,
          hold_expires_at: null,
          current_booking_id: null,
        });
      });
    });

    it('enforces seat_holds actor CHECK, 7-minute TTL CHECK, and partial unique active hold', async () => {
      await withRows(schema.db, async (trx) => {
        const fixtures = await createBaseFixtures(trx);

        // chk_seat_holds_actor
        await rejectDb(
          trx,
          (tx) => tx('seat_holds').insert(buildHoldRow(fixtures, { user_id: null })),
          '23514',
          'chk_seat_holds_actor',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('seat_holds').insert(
              buildHoldRow(fixtures, { client_ip_hash: 'unexpected-ip-for-customer' }),
            ),
          '23514',
          'chk_seat_holds_actor',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('seat_holds').insert(
              buildHoldRow(fixtures, {
                actor_type: 'GUEST',
                user_id: null,
                client_ip_hash: null,
              }),
            ),
          '23514',
          'chk_seat_holds_actor',
        );

        // chk_seat_holds_ttl
        await rejectDb(
          trx,
          (tx) =>
            tx('seat_holds').insert(
              buildHoldRow(fixtures, { expires_at: '2026-12-20T10:08:00.000Z' }),
            ),
          '23514',
          'chk_seat_holds_ttl',
        );

        // uq_seat_holds_user_showtime_active
        const activeHold = buildHoldRow(fixtures);
        await trx('seat_holds').insert(activeHold);
        await rejectDb(
          trx,
          (tx) => tx('seat_holds').insert(buildHoldRow(fixtures)),
          '23505',
          'uq_seat_holds_user_showtime_active',
        );

        // Releasing the previous ACTIVE hold permits a new ACTIVE hold for the same (user_id, showtime_id).
        await trx('seat_holds').where({ id: activeHold.id }).update({ status: 'RELEASED' });
        await trx('seat_holds').insert(buildHoldRow(fixtures));

        // Multiple ACTIVE GUEST holds are allowed on the same showtime.
        await trx('seat_holds').insert([
          buildHoldRow(fixtures, {
            actor_type: 'GUEST',
            user_id: null,
            client_ip_hash: 'hash-1',
          }),
          buildHoldRow(fixtures, {
            actor_type: 'GUEST',
            user_id: null,
            client_ip_hash: 'hash-2',
          }),
        ]);
      });
    });

    it('enforces bookings CHECK constraints (incl. guest_phone) and partial unique payment_id', async () => {
      await withRows(schema.db, async (trx) => {
        const fixtures = await createBaseFixtures(trx);
        const holdA = buildHoldRow(fixtures, { status: 'CONVERTED' });
        const holdB = buildHoldRow(fixtures, {
          status: 'CONVERTED',
          user_id: fixtures.secondUserId,
        });
        await trx('seat_holds').insert([holdA, holdB]);

        // Guest booking requires ALL 3: guest_name, guest_email, guest_phone.
        for (const guestPatch of [
          {
            user_id: null,
            guest_name: null,
            guest_email: 'g@example.test',
            guest_phone: '0901234567',
          },
          { user_id: null, guest_name: 'Guest', guest_email: null, guest_phone: '0901234567' },
          { user_id: null, guest_name: 'Guest', guest_email: 'g@example.test', guest_phone: null },
        ]) {
          await rejectDb(
            trx,
            (tx) => tx('bookings').insert(buildBookingRow(fixtures, holdA.id, guestPatch)),
            '23514',
            'chk_bookings_contact',
          );
        }

        // Amount, showtime window, confirmed_at, cancelled_at.
        await rejectDb(
          trx,
          (tx) => tx('bookings').insert(buildBookingRow(fixtures, holdA.id, { subtotal_vnd: -1 })),
          '23514',
          'chk_bookings_amounts',
        );
        await rejectDb(
          trx,
          (tx) => tx('bookings').insert(buildBookingRow(fixtures, holdA.id, { total_vnd: 0 })),
          '23514',
          'chk_bookings_amounts',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                showtime_end_at: FIRST_SHOWTIME_WINDOW.startAt,
              }),
            ),
          '23514',
          'chk_bookings_showtime_window',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                status: 'CONFIRMED',
                confirmed_at: null,
                notification_next_retry_at: RETRY_AT,
              }),
            ),
          '23514',
          'chk_bookings_confirmed_at',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, { status: 'CANCELLED', cancelled_at: null }),
            ),
          '23514',
          'chk_bookings_cancelled_at',
        );

        // Refund CHECKs.
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                refund_status: 'NONE',
                refund_reason: 'AMOUNT_MISMATCH',
              }),
            ),
          '23514',
          'chk_bookings_refund_reason',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                refund_status: 'PENDING',
                refund_reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
                refund_next_retry_at: null,
              }),
            ),
          '23514',
          'chk_bookings_refund_retry_schedule',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                status: 'CONFIRMED',
                confirmed_at: RETRY_AT,
                notification_next_retry_at: RETRY_AT,
                refund_status: 'FAILED',
                refund_reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
                refund_next_retry_at: RETRY_AT,
              }),
            ),
          '23514',
          'chk_bookings_refund_retry_schedule',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(buildBookingRow(fixtures, holdA.id, { refund_amount_vnd: 0 })),
          '23514',
          'chk_bookings_refund_amount',
        );

        // Notification schedule CHECKs.
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                status: 'CONFIRMED',
                confirmed_at: RETRY_AT,
                notification_status: 'NONE',
                notification_next_retry_at: null,
              }),
            ),
          '23514',
          'chk_bookings_notify_retry_schedule',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdA.id, {
                notification_status: 'QUEUED',
                notification_next_retry_at: RETRY_AT,
              }),
            ),
          '23514',
          'chk_bookings_notify_retry_schedule',
        );

        // Valid GUEST booking + valid EXPIRED/FAILED retryable booking + uq_bookings_payment_id.
        const paymentId = randomUUID();
        await trx('bookings').insert(
          buildBookingRow(fixtures, holdA.id, {
            user_id: null,
            guest_name: 'Nguyen Van A',
            guest_email: 'guest@example.test',
            guest_phone: '0901234567',
            payment_id: paymentId,
            status: 'EXPIRED',
            refund_status: 'FAILED',
            refund_reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
            refund_next_retry_at: RETRY_AT,
          }),
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(buildBookingRow(fixtures, holdB.id, { payment_id: paymentId })),
          '23505',
          'uq_bookings_payment_id',
        );

        // NULL payment_id does not conflict.
        await trx('bookings').insert(buildBookingRow(fixtures, holdB.id, { payment_id: null }));
      });
    });

    it('enforces line-item, webhook, idempotency, and ticket CHECK constraints', async () => {
      await withRows(schema.db, async (trx) => {
        const fixtures = await createBaseFixtures(trx);
        const hold = buildHoldRow(fixtures, { status: 'CONVERTED' });
        await trx('seat_holds').insert(hold);
        const booking = buildBookingRow(fixtures, hold.id);
        await trx('bookings').insert(booking);
        await trx('showtime_seats').insert({
          id: randomUUID(),
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.seatId,
          status: 'BOOKED',
          current_booking_id: booking.id,
        });

        await rejectDb(
          trx,
          (tx) =>
            tx('booking_seats').insert({
              id: randomUUID(),
              booking_id: booking.id,
              showtime_id: fixtures.showtimeId,
              seat_id: fixtures.seatId,
              seat_code_snapshot: 'A01',
              seat_type_snapshot: 'VIP',
              price_vnd: -1000,
              pricing_rule_id: fixtures.pricingRuleId,
            }),
          '23514',
          'chk_booking_seats_price',
        );

        const bookingSeatId = randomUUID();
        await trx('booking_seats').insert({
          id: bookingSeatId,
          booking_id: booking.id,
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.seatId,
          seat_code_snapshot: 'A01',
          seat_type_snapshot: 'VIP',
          price_vnd: 115000,
          pricing_rule_id: fixtures.pricingRuleId,
        });

        await rejectDb(
          trx,
          (tx) =>
            tx('booking_combos').insert({
              id: randomUUID(),
              booking_id: booking.id,
              combo_id: fixtures.comboId,
              name_snapshot: 'Combo',
              quantity: 0,
              unit_price_vnd: 65000,
            }),
          '23514',
          'chk_booking_combos_values',
        );

        await rejectDb(
          trx,
          (tx) =>
            tx('payment_webhook_events').insert({
              id: randomUUID(),
              event_id: randomUUID(),
              booking_id: booking.id,
              payment_id: randomUUID(),
              booking_reference: booking.booking_code,
              amount_vnd: 0,
              event_type: 'PAYMENT_SUCCEEDED',
              payload: {},
            }),
          '23514',
          'chk_webhook_amount',
        );

        const idemKey = {
          actor_key: `user:${fixtures.userId}`,
          operation: 'CREATE_BOOKING',
          idempotency_key: 'idem-unique-key',
          request_hash: 'c'.repeat(64),
          resource_id: booking.id,
          status_code: 201,
          expires_at: HOLD_EXPIRES_AT,
        };
        await trx('idempotency_keys').insert({ id: randomUUID(), ...idemKey });
        await rejectDb(
          trx,
          (tx) => tx('idempotency_keys').insert({ id: randomUUID(), ...idemKey }),
          '23505',
          'uq_idempotency_actor_op_key',
        );

        await rejectDb(
          trx,
          (tx) =>
            tx('tickets').insert({
              id: randomUUID(),
              booking_id: booking.id,
              booking_seat_id: bookingSeatId,
              showtime_id: fixtures.showtimeId,
              ticket_code: 'TCKBAD001',
              qr_token_hash: 'd'.repeat(64),
              status: 'CHECKED_IN',
              checked_in_at: CHECKED_IN_AT,
              checked_in_by: null,
            }),
          '23514',
          'chk_tickets_checked_in',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('tickets').insert({
              id: randomUUID(),
              booking_id: booking.id,
              booking_seat_id: bookingSeatId,
              showtime_id: fixtures.showtimeId,
              ticket_code: 'TCKBAD002',
              qr_token_hash: 'e'.repeat(64),
              status: 'VALID',
              checked_in_at: CHECKED_IN_AT,
              checked_in_by: null,
            }),
          '23514',
          'chk_tickets_checked_in',
        );
      });
    });

    it('enforces composite FKs across showtimes and circular ON DELETE RESTRICT on showtime_seats', async () => {
      await withRows(schema.db, async (trx) => {
        const fixtures = await createBaseFixtures(trx);

        const holdShowtime1 = buildHoldRow(fixtures, {
          status: 'CONVERTED',
          showtime_id: fixtures.showtimeId,
        });
        const holdShowtime2 = buildHoldRow(fixtures, {
          status: 'ACTIVE',
          showtime_id: fixtures.secondShowtimeId,
        });
        await trx('seat_holds').insert([holdShowtime1, holdShowtime2]);

        const ssId = randomUUID();
        await trx('showtime_seats').insert({
          id: ssId,
          showtime_id: fixtures.showtimeId,
          seat_id: fixtures.seatId,
          status: 'AVAILABLE',
        });

        // Mismatched (hold_id, showtime_id) on seat_hold_items & bookings is rejected.
        await rejectDb(
          trx,
          (tx) =>
            tx('seat_hold_items').insert({
              id: randomUUID(),
              hold_id: holdShowtime2.id,
              showtime_id: fixtures.showtimeId,
              seat_id: fixtures.seatId,
            }),
          '23503',
          'seat_hold_items_hold_id_showtime_id_foreign',
        );
        await rejectDb(
          trx,
          (tx) =>
            tx('bookings').insert(
              buildBookingRow(fixtures, holdShowtime2.id, { showtime_id: fixtures.showtimeId }),
            ),
          '23503',
          'bookings_hold_id_showtime_id_foreign',
        );

        // Circular composite FKs on showtime_seats reject cross-showtime hold or booking.
        const bookingShowtime1 = buildBookingRow(fixtures, holdShowtime1.id, {
          showtime_id: fixtures.showtimeId,
        });
        await trx('bookings').insert(bookingShowtime1);

        await rejectDb(
          trx,
          (tx) =>
            tx('showtime_seats').where({ id: ssId }).update({
              status: 'HELD',
              current_hold_id: holdShowtime2.id,
              hold_expires_at: HOLD_EXPIRES_AT,
            }),
          '23503',
          'fk_showtime_seats_current_hold',
        );

        await trx('showtime_seats').insert({
          id: randomUUID(),
          showtime_id: fixtures.secondShowtimeId,
          seat_id: fixtures.seatId,
          status: 'AVAILABLE',
        });
        await rejectDb(
          trx,
          (tx) =>
            tx('showtime_seats')
              .where({ showtime_id: fixtures.secondShowtimeId, seat_id: fixtures.seatId })
              .update({
                status: 'BOOKED',
                current_booking_id: bookingShowtime1.id,
              }),
          '23503',
          'fk_showtime_seats_current_booking',
        );

        // ON DELETE RESTRICT prevents deleting a booking referenced by showtime_seats.
        await trx('showtime_seats').where({ id: ssId }).update({
          status: 'BOOKED',
          current_booking_id: bookingShowtime1.id,
        });
        await rejectDb(
          trx,
          (tx) => tx('bookings').where({ id: bookingShowtime1.id }).del(),
          '23503',
          'fk_showtime_seats_current_booking',
        );

        // Valid booking on the second non-overlapping showtime preserves its own window snapshot.
        await trx('seat_holds').where({ id: holdShowtime2.id }).update({ status: 'CONVERTED' });
        const bookingShowtime2 = buildBookingRow(fixtures, holdShowtime2.id, {
          showtime_id: fixtures.secondShowtimeId,
        });
        const [insertedSecondBooking] = await trx('bookings')
          .insert(bookingShowtime2)
          .returning(['showtime_id', 'showtime_start_at', 'showtime_end_at']);
        expect(insertedSecondBooking.showtime_id).toBe(fixtures.secondShowtimeId);
        expect(insertedSecondBooking.showtime_start_at.toISOString()).toBe(
          SECOND_SHOWTIME_WINDOW.startAt,
        );
        expect(insertedSecondBooking.showtime_end_at.toISOString()).toBe(
          SECOND_SHOWTIME_WINDOW.endAt,
        );
      });
    });

    it('enforces uq_seat_holds_user_showtime_active across overlapping concurrent transactions', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name, allRunMigrations));
        const fixtures = await createBaseFixtures(db);

        const holdFirst = buildHoldRow(fixtures, { status: 'ACTIVE' });
        const holdCompeting = buildHoldRow(fixtures, { status: 'ACTIVE' });

        const [firstResult, secondResult] = await runConcurrentUniqueRace(
          db,
          (tx) => tx('seat_holds').insert(holdFirst),
          (tx) => tx('seat_holds').insert(holdCompeting),
        );

        expect(firstResult.status).toBe('fulfilled');
        expect(secondResult.status).toBe('rejected');
        expect(secondResult.reason).toMatchObject({
          code: '23505',
          constraint: 'uq_seat_holds_user_showtime_active',
        });

        const activeHolds = await db('seat_holds').where({
          user_id: fixtures.userId,
          showtime_id: fixtures.showtimeId,
          status: 'ACTIVE',
        });
        expect(activeHolds).toHaveLength(1);
        expect(activeHolds[0].id).toBe(holdFirst.id);
      });
    });

    it('enforces uq_bookings_payment_id across overlapping concurrent transactions', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name, allRunMigrations));
        const fixtures = await createBaseFixtures(db);

        const holdA = buildHoldRow(fixtures, { status: 'CONVERTED' });
        const holdB = buildHoldRow(fixtures, {
          status: 'CONVERTED',
          user_id: fixtures.secondUserId,
        });
        await db('seat_holds').insert([holdA, holdB]);

        const sharedPaymentId = randomUUID();
        const bookingFirst = buildBookingRow(fixtures, holdA.id, {
          user_id: fixtures.userId,
          payment_id: sharedPaymentId,
        });
        const bookingCompeting = buildBookingRow(fixtures, holdB.id, {
          user_id: fixtures.secondUserId,
          payment_id: sharedPaymentId,
        });

        const [firstResult, secondResult] = await runConcurrentUniqueRace(
          db,
          (tx) => tx('bookings').insert(bookingFirst),
          (tx) => tx('bookings').insert(bookingCompeting),
        );

        expect(firstResult.status).toBe('fulfilled');
        expect(secondResult.status).toBe('rejected');
        expect(secondResult.reason).toMatchObject({
          code: '23505',
          constraint: 'uq_bookings_payment_id',
        });

        const paymentBookings = await db('bookings').where({ payment_id: sharedPaymentId });
        expect(paymentBookings).toHaveLength(1);
        expect(paymentBookings[0].id).toBe(bookingFirst.id);
      });
    });
  },
);
