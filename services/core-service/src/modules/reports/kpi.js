import { z } from 'zod';

// Pure calculations over scoped inputs. The caller must resolve the historical
// snapshot and fetch all payment movements (including refunds of older sales).
export function showtimeKpis(sellableSeatCount, ticketStatuses) {
  const capacity = z.int().nonnegative().nullable().parse(sellableSeatCount);
  const tickets = z.array(z.enum(['VALID', 'CHECKED_IN', 'CANCELLED'])).parse(ticketStatuses);
  const sold = tickets.filter((status) => status !== 'CANCELLED').length;
  return { sold, occupancyPercent: capacity && sold <= capacity ? (sold * 100) / capacity : null };
}

export const movement = z.object({
  simulated: z.boolean().optional(),
  kind: z.enum(['CAPTURE', 'REFUND']),
  factId: z.uuid(),
  occurredAt: z.iso.datetime(),
  amountVnd: z.int().positive().max(2147483647),
});

// Null indicates incomplete reconciliation. Zero is a verified result.
export function netRevenueVnd(movements, fromInclusive, toExclusive) {
  const start = z.date().parse(fromInclusive).getTime();
  const end = z.date().parse(toExclusive).getTime();
  if (start >= end) throw new RangeError('Invalid reporting interval');
  if (!Array.isArray(movements)) return null;
  const seen = new Map();
  let total = 0;
  for (const raw of movements) {
    const parsed = movement.safeParse(raw);
    if (!parsed.success) return null;
    const fact = parsed.data;
    const time = Date.parse(fact.occurredAt);
    const key = fact.kind + ':' + fact.factId.toLowerCase();
    const previous = seen.get(key);
    if (previous) {
      if (previous.time !== time || previous.amount !== fact.amountVnd) return null;
      continue;
    }
    seen.set(key, { time, amount: fact.amountVnd });
    if (time >= start && time < end) {
      total += fact.kind === 'CAPTURE' ? fact.amountVnd : -fact.amountVnd;
      if (!Number.isSafeInteger(total)) return null;
    }
  }
  return total;
}
