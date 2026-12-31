import { ReportLimitExceeded, ReportDeadlineExceeded } from './reports.errors.js';
import { PaymentFactsUnavailable } from './payment-facts.client.js';
import { withCancellation } from './with-cancellation.js';
import { z } from 'zod';
import { netRevenueVnd, showtimeKpis } from './kpi.js';
export const filters = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  movieId: z.uuid().optional(),
  cinemaId: z.uuid().optional(),
  clusterId: z.uuid().toLowerCase().optional(),
});
export const principal = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  roles: z.array(z.string()),
  clusterIdsByRole: z.record(z.string(), z.array(z.uuid().toLowerCase())).optional(),
});
// Supplied by the composition root, never by request filters. No implicit production defaults.
export const budget = z.strictObject({
  maxDays: z.int().positive(),
  maxBookings: z.int().positive().max(2147483646),
  maxBatches: z.int().positive().max(21474836),
  timeoutMs: z.int().positive().max(2147483647),
});
// Accept only TV1's resolved scope, never the legacy principal.clusterIds union.
export const reportScope = z.discriminatedUnion('isAdmin', [
  z.object({
    authorized: z.literal(true),
    isAdmin: z.literal(true),
    effectiveRoles: z.array(z.string()).refine((roles) => roles.includes('admin')),
    clusterIds: z.null(),
  }),
  z.object({
    authorized: z.literal(true),
    isAdmin: z.literal(false),
    effectiveRoles: z.tuple([z.literal('manager')]),
    clusterIds: z.array(z.uuid().toLowerCase()),
  }),
]);
// The caller unwraps the Payment envelope. A null or missing list is not zero.
const factsBatch = z
  .array(
    z.object({
      bookingReference: z.string().min(1),
      facts: z.array(z.unknown()).nullable(),
    }),
  )
  .max(100);
const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function bucket(map, key, label) {
  if (!map.has(key)) map.set(key, { id: key, label, sold: 0, capacity: 0, revenueVnd: 0 });
  return map.get(key);
}
function complete(row) {
  const { capacity, ...result } = row;
  return { ...result, occupancyPercent: capacity ? (100 * row.sold) / capacity : null };
}

// Fail even if a future transport ignores cancellation. The adapter must also
// forward the signal to cancel I/O rather than only discarding its result.
async function readBatch(readFacts, bookingReferences, signal, deadline) {
  signal.throwIfAborted();
  if (performance.now() >= deadline) throw new ReportDeadlineExceeded();
  return withCancellation(signal, () => readFacts({ bookingReferences }, { signal }));
}

// Scope comes from authenticated Core middleware, never from the filter query.
export async function buildReport({ repository, readFacts, limits }, resolvedScope, input) {
  const scope = reportScope.parse(resolvedScope);
  const allowed = scope.isAdmin
    ? { role: 'admin' }
    : { role: 'manager', clusterIds: scope.clusterIds };
  const filter = filters.parse(input);
  if (
    allowed.role === 'manager' &&
    filter.clusterId &&
    !allowed.clusterIds.includes(filter.clusterId)
  )
    throw new RangeError('Cluster outside assigned scope');
  const from = new Date(filter.from + 'T00:00:00+07:00');
  const to = new Date(Date.parse(filter.to + 'T00:00:00+07:00') + 86400000);
  if (from >= to) throw new RangeError('Invalid reporting interval');
  const policy = budget.parse(limits);
  if ((to - from) / 86400000 > policy.maxDays) throw new RangeError('Report date range exceeded');
  const maxBookings = Math.min(policy.maxBookings, policy.maxBatches * 100);
  const signal = AbortSignal.timeout(policy.timeoutMs);
  const args = { scope: allowed, filters: filter, from, to };
  const deadline = performance.now() + policy.timeoutMs;
  const { showtimes, bookings, coreReadAt } = await repository.snapshot(
    args,
    maxBookings,
    deadline,
  );
  signal.throwIfAborted();
  if (bookings.length > maxBookings) throw new ReportLimitExceeded();
  const movies = new Map(),
    cinemas = new Map(),
    days = new Map();
  let simulatedRefundVnd = 0;
  const totals = { sold: 0, capacity: 0, revenueVnd: 0 };
  const groups = (row) => [
    totals,
    bucket(movies, row.movieId, row.movieTitle),
    bucket(cinemas, row.cinemaId, row.cinemaName),
  ];
  for (const show of showtimes) {
    const { sold, occupancyPercent } = showtimeKpis(show.capacity, show.tickets);
    const day = dateFormat.format(new Date(show.startAt));
    for (const item of [...groups(show), bucket(days, day, day)]) {
      item.sold += sold;
      item.capacity =
        occupancyPercent === null || item.capacity === null ? null : item.capacity + show.capacity;
    }
  }
  const seen = new Map();
  for (let offset = 0; offset < bookings.length; offset += 100) {
    signal.throwIfAborted();
    const rows = bookings.slice(offset, offset + 100);
    const refs = rows.map((r) => r.reference);
    const batch = factsBatch.safeParse(await readBatch(readFacts, refs, signal, deadline));
    signal.throwIfAborted();
    if (!batch.success || batch.data.length !== refs.length)
      throw new Error('Incomplete reconciliation');
    const index = new Map(batch.data.map((r) => [r.bookingReference, r.facts]));
    if (index.size !== refs.length) throw new Error('Incomplete reconciliation');
    for (const row of rows) {
      const facts = index.get(row.reference);
      // Only an explicit unknown reference from Payment can clear an unpaid expiry.
      if (facts === null) {
        if (row.allowMissingPayment === true) continue;
        throw new PaymentFactsUnavailable();
      }
      if (netRevenueVnd(facts, from, to) === null) throw new Error('Incomplete reconciliation');
      for (const fact of facts) {
        const id = fact.kind + ':' + fact.factId.toLowerCase();
        if (seen.has(id)) {
          if (seen.get(id) !== row.reference) throw new Error('Conflicting payment reference');
          continue;
        }
        seen.set(id, row.reference);
        const time = new Date(fact.occurredAt);
        if (time < from || time >= to) continue;
        if (fact.kind === 'REFUND' && fact.simulated) simulatedRefundVnd += fact.amountVnd;
        const day = dateFormat.format(time);
        for (const item of [...groups(row), bucket(days, day, day)]) {
          item.revenueVnd += fact.kind === 'CAPTURE' ? fact.amountVnd : -fact.amountVnd;
          if (!Number.isSafeInteger(item.revenueVnd)) throw new RangeError('Unsafe revenue total');
        }
      }
    }
  }
  if (performance.now() >= deadline) throw new ReportDeadlineExceeded();
  const sorted = (map) =>
    Array.from(map.values(), complete).sort((a, b) => a.id.localeCompare(b.id));
  return {
    metadata: {
      coreReadAt,
      ...(simulatedRefundVnd && { simulatedRefundVnd }),
      paymentConsistency: 'eventual',
      timeZone: 'Asia/Ho_Chi_Minh',
      revenueTime: 'occurredAt',
      attendanceTime: 'startAt',
    },
    totals: complete(totals),
    byMovie: sorted(movies),
    byCinema: sorted(cinemas),
    daily: sorted(days).map(({ id, sold, occupancyPercent, revenueVnd }) => ({
      day: id,
      sold,
      occupancyPercent,
      revenueVnd,
    })),
  };
}
