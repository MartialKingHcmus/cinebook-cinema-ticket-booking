import { PaymentFactsUnavailable } from '../src/modules/reports/payment-facts.client.js';
import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { buildReport as generate } from '../src/modules/reports/reports.service.js';

import { payment as fixture } from '../../../docs/api-contracts/examples/tv5-review.json';
const labels = { movieId: randomUUID(), cinemaId: randomUUID(), movieTitle: 'A', cinemaName: 'B' };
const limits = { maxDays: 31, maxBookings: 200, maxBatches: 2, timeoutMs: 5000 };
const manager = {
  authorized: true,
  isAdmin: false,
  effectiveRoles: ['manager'],
  clusterIds: [randomUUID()],
};
const buildReport = (deps, user, input) => generate({ limits, ...deps }, user, input);
function snapshot(bookings, showtimes = []) {
  return { snapshot: async () => ({ coreReadAt: '2026-12-21T00:00:00Z', bookings, showtimes }) };
}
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
      repository: snapshot([row], shows),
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
  expect(report.daily).toEqual([
    { day: '2026-12-20', sold: 0, occupancyPercent: null, revenueVnd: -95000 },
  ]);
  expect(report.byMovie[0].revenueVnd).toBe(-95000);
  expect(report.byCinema[0].revenueVnd).toBe(-95000);
});
it('weights occupancy by historical capacity', async () => {
  const report = await execute(
    [],
    [
      { ...labels, startAt: '2026-12-20T10:00:00Z', capacity: 2, tickets: ['VALID', 'CHECKED_IN'] },
      { ...labels, startAt: '2026-12-20T10:00:00Z', capacity: 8, tickets: ['CANCELLED'] },
    ],
  );
  expect(report.totals).toEqual({ sold: 2, occupancyPercent: 20, revenueVnd: 0 });
});
it('does not silently report zero for missing facts', async () => {
  await expect(execute(null)).rejects.toThrow(PaymentFactsUnavailable);
});
it('reconciles the shared M08 fixture before and after a successful refund replay', async () => {
  const { success, rejectedRefund } = fixture;
  const [paid, empty, unknown] = success.data;
  const days = { from: '2026-12-13', to: '2026-12-13' };
  const repository = snapshot([{ ...row, reference: paid.bookingReference }]);
  const report = (readFacts) => buildReport({ repository, readFacts }, manager, days);
  const before = await report(async () => rejectedRefund.data);
  expect(before.totals.revenueVnd).toBe(295000);
  const after = await report(async () => [{ ...paid, facts: [...paid.facts, paid.facts[1]] }]);
  expect(after.daily).toEqual([{ day: days.from, sold: 0, occupancyPercent: null, revenueVnd: 0 }]);
  expect((await execute(empty.facts)).totals.revenueVnd).toBe(0);
  await expect(execute(unknown.facts)).rejects.toThrow(PaymentFactsUnavailable);
  await expect(
    report(async () => {
      throw new Error('Payment timeout');
    }),
  ).rejects.toThrow('Payment timeout');
});
it('rejects duplicate, missing, unrelated or cross-booking movement data', async () => {
  const repository = snapshot([row, { ...row, reference: 'OTHER' }]);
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
      repository: snapshot(rows),
      readFacts,
    },
    manager,
    dates,
  );
  expect(readFacts.mock.calls.map(([arg]) => arg.bookingReferences.length)).toEqual([100, 1]);
});
it('uses fresh assigned clusters and normalizes both sides of the user filter', async () => {
  const repo = snapshot([]);
  const spy = vi.spyOn(repo, 'snapshot');
  const id = manager.clusterIds[0];
  await buildReport({ repository: repo }, manager, { ...dates, clusterId: id.toUpperCase() });
  expect(spy.mock.calls[0][0].scope).toEqual({ role: 'manager', clusterIds: [id] });
  for (const user of [
    null,
    { ...manager, effectiveRoles: ['staff'] },
    { ...manager, authorized: false },
    { ...manager, clusterIds: undefined },
    { role: 'admin' },
    { id: randomUUID(), sessionId: randomUUID(), roles: ['manager', 'staff'], clusterIds: [id] },
  ]) {
    await expect(buildReport({ repository: repo }, user, dates)).rejects.toThrow();
  }
  expect(spy).toHaveBeenCalledTimes(1);
});
it('rejects large periods or over-budget histories before asking Payment', async () => {
  const readFacts = vi.fn();
  const repository = snapshot(Array.from({ length: 101 }, () => row));
  const spy = vi.spyOn(repository, 'snapshot');
  await expect(
    buildReport({ repository, readFacts }, manager, { ...dates, to: '2027-02-01' }),
  ).rejects.toThrow('range');
  expect(spy).not.toHaveBeenCalled();
  for (const patch of [{ maxBookings: 100 }, { maxBatches: 1 }]) {
    await expect(
      buildReport({ repository, readFacts, limits: { ...limits, ...patch } }, manager, dates),
    ).rejects.toThrow('budget');
  }
  expect(readFacts).not.toHaveBeenCalled();
});
it('groups attendance by local screening day separately from payment movements', async () => {
  const report = await buildReport(
    {
      repository: snapshot(
        [row],
        [
          {
            ...labels,
            startAt: '2026-12-20T17:00:00Z',
            capacity: 4,
            tickets: ['VALID', 'CHECKED_IN', 'CANCELLED'],
          },
        ],
      ),
      readFacts: async () => [{ bookingReference: row.reference, facts: [fact] }],
    },
    manager,
    { ...dates, to: '2026-12-21' },
  );
  expect(report.daily).toEqual([
    { day: '2026-12-20', sold: 0, occupancyPercent: null, revenueVnd: -95000 },
    { day: '2026-12-21', sold: 2, occupancyPercent: 50, revenueVnd: 0 },
  ]);
  expect(report.metadata.paymentConsistency).toBe('eventual');
});
it('stops after deadline instead of requesting another page', async () => {
  const readFacts = vi.fn(async ({ bookingReferences }, { signal }) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    return bookingReferences.map((bookingReference) => ({ bookingReference, facts: [] }));
  });
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...row, reference: 'B' + i }));
  await expect(
    buildReport(
      { repository: snapshot(rows), readFacts, limits: { ...limits, timeoutMs: 20 } },
      manager,
      dates,
    ),
  ).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(readFacts).toHaveBeenCalledTimes(1);
});

it('blocks the next Payment dispatch when the monotonic deadline passes before the abort timer fires', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...row, reference: 'B' + i }));
  let signal;
  const readFacts = vi.fn(async ({ bookingReferences }, options) => {
    signal = options.signal;
    clock.mockReturnValue(limits.timeoutMs);
    return bookingReferences.map((bookingReference) => ({ bookingReference, facts: [] }));
  });
  try {
    await expect(
      buildReport({ repository: snapshot(rows), readFacts }, manager, dates),
    ).rejects.toThrow('Report deadline exceeded');
    expect(signal.aborted).toBe(false);
    expect(readFacts).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});
