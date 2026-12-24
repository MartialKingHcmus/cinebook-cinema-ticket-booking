import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { buildReport } from '../src/modules/reports/reports.service.js';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import knex from 'knex';
import { payment as fixture } from '../../../docs/api-contracts/examples/tv5-review.json';
const labels = { movieId: randomUUID(), cinemaId: randomUUID(), movieTitle: 'A', cinemaName: 'B' };
const manager = { role: 'manager', clusterIds: [randomUUID()] };
const dates = { from: '2026-12-20', to: '2026-12-20' };
const row = { ...labels, reference: 'BOOK' };
const fact = {
  kind: 'REFUND',
  amountVnd: 95000,
  occurredAt: '2026-12-19T17:00:00Z',
  factId: randomUUID(),
};
const execute = (facts, shows = []) =>
  buildReport(
    {
      repository: { showtimes: async () => shows, bookings: async () => [row] },
      readFacts: async () => [{ bookingReference: 'BOOK', facts }],
    },
    manager,
    dates,
  );
it('uses local midnight, retains an older sale refund and removes duplicates', async () => {
  const report = await execute([
    fact,
    fact,
    { ...fact, kind: 'CAPTURE', occurredAt: '2026-12-19T16:59:59Z' },
    { ...fact, factId: randomUUID(), occurredAt: '2026-12-20T17:00:00Z' },
  ]);
  expect(report.daily).toEqual([{ day: '2026-12-20', revenueVnd: -95000 }]);
  expect(report.byMovie[0].revenueVnd).toBe(-95000);
  expect(report.byCinema[0].revenueVnd).toBe(-95000);
});
it('weights occupancy by historical capacity', async () => {
  const report = await execute(
    [],
    [
      { ...labels, capacity: 2, tickets: ['VALID', 'CHECKED_IN'] },
      { ...labels, capacity: 8, tickets: ['CANCELLED'] },
    ],
  );
  expect(report.totals).toEqual({ sold: 2, occupancyPercent: 20, revenueVnd: 0 });
});
it('does not silently report zero for missing facts', async () => {
  await expect(execute(null)).rejects.toThrow('Incomplete');
});
it('reconciles the shared M08 fixture before and after a successful refund replay', async () => {
  const { success, rejectedRefund } = fixture;
  const [paid, empty, unknown] = success.data;
  const days = { from: '2026-12-13', to: '2026-12-13' };
  const repository = {
    showtimes: async () => [],
    bookings: async () => [{ ...row, reference: paid.bookingReference }],
  };
  const report = (readFacts) => buildReport({ repository, readFacts }, manager, days);
  const before = await report(async () => rejectedRefund.data);
  expect(before.totals.revenueVnd).toBe(295000);
  const after = await report(async () => [{ ...paid, facts: [...paid.facts, paid.facts[1]] }]);
  expect(after.daily).toEqual([{ day: days.from, revenueVnd: 0 }]);
  expect((await execute(empty.facts)).totals.revenueVnd).toBe(0);
  await expect(execute(unknown.facts)).rejects.toThrow('Incomplete');
  await expect(
    report(async () => {
      throw new Error('Payment timeout');
    }),
  ).rejects.toThrow('Payment timeout');
});
it('rejects duplicate, missing, unrelated or cross-booking movement data', async () => {
  const repository = {
    showtimes: async () => [],
    bookings: async () => [row, { ...row, reference: 'OTHER' }],
  };
  const first = { bookingReference: row.reference, facts: [fact] };
  for (const batch of [
    [first],
    [first, null],
    [first, first],
    [first, { bookingReference: 'UNKNOWN', facts: [] }],
    [first, { bookingReference: 'OTHER', facts: [fact] }],
  ]) {
    await expect(
      buildReport({ repository, readFacts: async () => batch }, manager, dates),
    ).rejects.toThrow(/Incomplete|Conflicting/);
  }
});
it('rejects untrusted scope fields and unrelated clusters before loading rows', async () => {
  for (const extra of [{ role: 'admin' }, { clusterId: randomUUID() }])
    await expect(buildReport({}, manager, { ...dates, ...extra })).rejects.toThrow();
});
it('paginates requests without mixing references', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...row, reference: 'B' + i }));
  const readFacts = vi.fn(async ({ bookingReferences }) =>
    bookingReferences.map((bookingReference) => ({ bookingReference, facts: [] })).reverse(),
  );
  await buildReport(
    {
      repository: {
        showtimes: async () => [],
        bookings: async (_, after) => (after ? rows.slice(100) : rows.slice(0, 100)),
      },
      readFacts,
    },
    manager,
    dates,
  );
  expect(readFacts.mock.calls.map(([arg]) => arg.bookingReferences.length)).toEqual([100, 1]);
});
it('applies manager scope on both queries including empty assignments', async () => {
  const db = knex({ client: 'pg' });
  const sql = [];
  db.client.runner = (builder) => ({
    run: async () => {
      sql.push(builder.toSQL());
      return [];
    },
  });
  try {
    for (const scope of [manager, { role: 'manager', clusterIds: [] }]) {
      await buildReport({ repository: reportRepository(db) }, scope, dates);
    }
    expect(sql.slice(0, 2).every((q) => q.bindings.includes(manager.clusterIds[0]))).toBe(true);
    expect(sql.slice(2).every((q) => q.sql.includes('1 = ?') && q.bindings.includes(0))).toBe(true);
  } finally {
    await db.destroy();
  }
});
