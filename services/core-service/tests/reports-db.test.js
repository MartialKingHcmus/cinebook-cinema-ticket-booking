import { createHash, randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { buildReport } from '../src/modules/reports/reports.service.js';

async function seedScreening(db, label, { user, movie, type, price }) {
  const cluster = randomUUID(),
    cinema = randomUUID(),
    room = randomUUID();
  const show = randomUUID(),
    seat = randomUUID(),
    hold = randomUUID(),
    booking = randomUUID(),
    line = randomUUID();
  const reference = 'CBKTEST' + label;
  const start = '2026-12-20T10:00:00Z',
    end = '2026-12-20T12:00:00Z';
  const created = '2026-12-19T17:00:00Z',
    expires = '2026-12-19T17:07:00Z';
  await db('cinema_clusters').insert({
    id: cluster,
    code: 'CLU' + label,
    name: 'Cluster ' + label,
  });
  await db('cinemas').insert({
    id: cinema,
    cluster_id: cluster,
    name: 'Cinema ' + label,
    address: 'Test',
  });
  await db('rooms').insert({
    id: room,
    cinema_id: cinema,
    name: 'Room',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 1,
    total_cols: 2,
  });
  await db('seats').insert({
    id: seat,
    room_id: room,
    seat_type_id: type,
    row_label: 'A',
    seat_number: 1,
    seat_code: 'A01',
    display_order: 1,
    position_x: 0,
    position_y: 0,
    status: 'ACTIVE',
  });
  const screening = {
    movie_id: movie,
    cinema_id: cinema,
    room_id: room,
    format: '2D',
    buffer_minutes: 15,
    created_by: user,
  };
  await db('showtimes').insert([
    {
      ...screening,
      id: show,
      start_at: start,
      end_at: end,
      occupied_until_at: '2026-12-20T12:15:00Z',
      sellable_seat_count: 2,
      status: 'on_sale',
    },
    {
      ...screening,
      id: randomUUID(),
      start_at: '2026-12-20T13:00:00Z',
      end_at: '2026-12-20T15:00:00Z',
      occupied_until_at: '2026-12-20T15:15:00Z',
      sellable_seat_count: null,
      status: 'draft',
    },
  ]);
  await db('showtime_seats').insert({ showtime_id: show, seat_id: seat, status: 'AVAILABLE' });
  await db('seat_holds').insert({
    id: hold,
    showtime_id: show,
    actor_type: 'CUSTOMER',
    user_id: user,
    status: 'CONVERTED',
    created_at: created,
    expires_at: expires,
  });
  await db('bookings').insert({
    id: booking,
    booking_code: reference,
    hold_id: hold,
    user_id: user,
    showtime_id: show,
    showtime_start_at: start,
    showtime_end_at: end,
    status: 'CONFIRMED',
    notification_status: 'SENT',
    subtotal_vnd: 95000,
    total_vnd: 95000,
    created_at: created,
    expires_at: expires,
    confirmed_at: created,
  });
  await db('showtime_seats')
    .where({ showtime_id: show, seat_id: seat })
    .update({ status: 'BOOKED', current_booking_id: booking });
  await db('booking_seats').insert({
    id: line,
    booking_id: booking,
    showtime_id: show,
    seat_id: seat,
    seat_code_snapshot: 'A01',
    seat_type_snapshot: 'VIP',
    price_vnd: 95000,
    pricing_rule_id: price,
  });
  await db('tickets').insert({
    id: randomUUID(),
    booking_id: booking,
    booking_seat_id: line,
    showtime_id: show,
    ticket_code: 'TKTEST' + label,
    qr_token_hash: createHash('sha256').update(randomUUID()).digest('hex'),
    qr_key_version: 1,
    status: 'VALID',
  });
  return { cluster, cinema, seat, booking, reference };
}

it.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'executes the scoped report joins against the migrated Core schema',
  async () => {
    const migrations = import.meta.glob('../src/db/migrations/2026121400[0-9][0-9]_*.js', {
      eager: true,
    });
    const context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv5_reports_',
      requiredExtension: 'btree_gist',
    });
    try {
      const { db, name } = await context.createSchema();
      await db.migrate.latest({
        schemaName: name,
        migrationSource: {
          getMigrations: () => Object.keys(migrations).sort(),
          getMigrationName: (path) => path.split('/').at(-1),
          getMigration: (path) => migrations[path],
        },
      });
      const readFacts = vi.fn();
      const user = (role, clusterIds = []) => ({
        id: randomUUID(),
        sessionId: randomUUID(),
        roles: [role],
        clusterIds,
      });
      const deps = {
        repository: reportRepository(db),
        readFacts,
        limits: { maxDays: 31, maxBookings: 100, maxBatches: 1, timeoutMs: 5000 },
      };
      for (const scope of [user('manager', [randomUUID()]), user('admin')]) {
        const result = await buildReport(deps, scope, {
          from: '2026-12-19',
          to: '2026-12-21',
          movieId: randomUUID(),
        });
        expect(result.totals).toEqual({ sold: 0, occupancyPercent: null, revenueVnd: 0 });
        expect(result.byCinema).toEqual([]);
      }
      expect(readFacts).not.toHaveBeenCalled();
      const ids = {
        user: randomUUID(),
        movie: randomUUID(),
        type: randomUUID(),
        price: randomUUID(),
      };
      await db('users').insert({
        id: ids.user,
        email: 'report@example.test',
        password_hash: 'fixture',
        full_name: 'Report Test',
        status: 'ACTIVE',
      });
      await db('movies').insert({
        id: ids.movie,
        title: 'Test',
        slug: 'report-test',
        duration_minutes: 120,
        status: 'now_showing',
      });
      await db('seat_types').insert({ id: ids.type, code: 'VIP', name: 'VIP' });
      await db('pricing_rules').insert({
        id: ids.price,
        name: 'Test',
        scope_type: 'GLOBAL',
        seat_type_id: ids.type,
        price_vnd: 95000,
        status: 'ACTIVE',
      });
      const a = await seedScreening(db, 'A', ids);
      const b = await seedScreening(db, 'B', ids);
      await db('seats').where({ id: a.seat }).update({ status: 'INACTIVE' });
      await db('tickets').where({ booking_id: a.booking }).update({
        status: 'CHECKED_IN',
        checked_in_at: '2026-12-20T09:55:00Z',
        checked_in_by: ids.user,
      });
      await db('tickets').where({ booking_id: b.booking }).update({ status: 'CANCELLED' });
      const capture = {
        kind: 'CAPTURE',
        factId: randomUUID(),
        amountVnd: 95000,
        occurredAt: '2026-12-19T17:00:00Z',
      };
      const refund = {
        ...capture,
        kind: 'REFUND',
        factId: randomUUID(),
        occurredAt: '2026-12-20T01:00:00Z',
      };
      readFacts.mockImplementation(async ({ bookingReferences }) =>
        bookingReferences.map((bookingReference) => ({
          bookingReference,
          facts:
            bookingReference === a.reference
              ? [capture, capture]
              : [{ ...capture, factId: randomUUID() }, refund, refund],
        })),
      );
      const run = (scope) =>
        buildReport(deps, scope, {
          from: '2026-12-20',
          to: '2026-12-20',
        });
      expect((await run(user('manager'))).byCinema).toEqual([]);
      await expect(
        buildReport({ ...deps, limits: { ...deps.limits, maxBookings: 1 } }, user('admin'), {
          from: '2026-12-20',
          to: '2026-12-20',
        }),
      ).rejects.toThrow('budget');
      expect(readFacts).not.toHaveBeenCalled();
      const restricted = await run(user('manager', [a.cluster.toUpperCase()]));
      expect(readFacts).toHaveBeenCalledExactlyOnceWith(
        { bookingReferences: [a.reference] },
        { signal: expect.any(AbortSignal) },
      );
      expect(restricted.totals).toEqual({ sold: 1, occupancyPercent: 50, revenueVnd: 95000 });
      expect(restricted.byCinema.map((c) => c.id)).toEqual([a.cinema]);
      const all = await run(user('admin'));
      expect(all.byCinema.map((c) => c.id)).toEqual([a.cinema, b.cinema].sort());
      expect(all.metadata.coreReadAt).toMatch(/Z$/);
      expect(all.totals).toEqual({ sold: 1, occupancyPercent: 25, revenueVnd: 95000 });
      expect(all.byCinema.find((c) => c.id === b.cinema)).toMatchObject({
        sold: 0,
        occupancyPercent: 0,
        revenueVnd: 0,
      });
      expect(all.daily).toEqual([
        { day: '2026-12-20', sold: 1, occupancyPercent: 25, revenueVnd: 95000 },
      ]);

      // The repository resets the statement budget after fetching references.
      // Commit changes on a second connection at that boundary, before the
      // real attendance query starts. No scheduling or sleep assumptions.
      const updatedReference = 'CBKUPDATEDA';
      let committed = false;
      const reader = {
        transaction(callback, options) {
          return db.transaction(async (trx) => {
            const raw = trx.raw.bind(trx);
            let budgets = 0;
            const spy = vi.spyOn(trx, 'raw').mockImplementation((sql, bindings) => {
              if (!sql.startsWith("select set_config('statement_timeout'") || ++budgets !== 2) {
                return raw(sql, bindings);
              }
              return db
                .transaction(async (writer) => {
                  expect(
                    await writer('bookings').where({ id: a.booking }).update({
                      booking_code: updatedReference,
                    }),
                  ).toBe(1);
                  expect(
                    await writer('tickets').where({ booking_id: a.booking }).update({
                      status: 'CANCELLED',
                      checked_in_at: null,
                      checked_in_by: null,
                    }),
                  ).toBe(1);
                })
                .then(() => {
                  committed = true;
                  return raw(sql, bindings);
                });
            });
            try {
              return await callback(trx);
            } finally {
              spy.mockRestore();
            }
          }, options);
        },
      };
      const snapshotArgs = {
        scope: { role: 'manager', clusterIds: [a.cluster] },
        filters: {},
        from: new Date('2026-12-19T17:00:00Z'),
        to: new Date('2026-12-20T17:00:00Z'),
      };
      const before = await reportRepository(reader).snapshot(
        snapshotArgs,
        100,
        performance.now() + 5000,
      );
      expect(committed).toBe(true);
      expect(before.bookings.map((item) => item.reference)).toEqual([a.reference]);
      expect(before.showtimes.map((show) => show.tickets)).toEqual([['CHECKED_IN']]);
      const after = await deps.repository.snapshot(snapshotArgs, 100, performance.now() + 5000);
      expect(after.bookings.map((item) => item.reference)).toEqual([updatedReference]);
      expect(after.showtimes.map((show) => show.tickets)).toEqual([['CANCELLED']]);
    } finally {
      await context.close();
    }
  },
  30000,
);
