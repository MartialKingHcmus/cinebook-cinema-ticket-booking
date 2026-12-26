import { ReportResourceNotFound } from '../src/modules/reports/reports.errors.js';
import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { buildReport } from '../src/modules/reports/reports.service.js';
import { seedReportBookings, withReportsDatabase } from './support/reports-fixture.js';

it.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'executes the scoped report joins against the migrated Core schema',
  () =>
    withReportsDatabase(async (db) => {
      const readFacts = vi.fn();
      const user = (role, clusterIds = []) => ({
        authorized: true,
        isAdmin: role === 'admin',
        effectiveRoles: [role],
        clusterIds: role === 'admin' ? null : clusterIds,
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
      const { ids, a, b } = await seedReportBookings(db);
      await expect(
        buildReport(deps, user('manager', [a.cluster]), {
          from: '2026-12-19',
          to: '2026-12-21',
          cinemaId: b.cinema,
        }),
      ).rejects.toThrow(ReportResourceNotFound);
      expect(readFacts).not.toHaveBeenCalled();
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
    }),
  30000,
);
