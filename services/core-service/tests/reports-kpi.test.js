import { expect, it } from 'vitest';
import { netRevenueVnd, showtimeKpis } from '../src/modules/reports/kpi.js';

const start = new Date('2026-12-12T17:00:00Z');
const midnight = new Date('2026-12-13T17:00:00Z');
const end = new Date('2026-12-14T17:00:00Z');
const capture = {
  kind: 'CAPTURE',
  factId: crypto.randomUUID(),
  amountVnd: 295000,
  occurredAt: start.toISOString(),
};
const refund = {
  kind: 'REFUND',
  factId: crypto.randomUUID(),
  amountVnd: 295000,
  occurredAt: midnight.toISOString(),
};

it('counts checked in and valid tickets against the published snapshot', () => {
  expect(showtimeKpis(10, ['VALID', 'CHECKED_IN', 'CANCELLED', 'VALID'])).toEqual({
    sold: 3,
    occupancyPercent: 30,
  });
  expect(showtimeKpis(10, []).occupancyPercent).toBe(0);
  expect(showtimeKpis(null, []).occupancyPercent).toBeNull();
  expect(showtimeKpis(0, []).occupancyPercent).toBeNull();
  expect(showtimeKpis(1, ['VALID', 'VALID']).occupancyPercent).toBeNull();
});
it('counts successful movements once in the correct Vietnam day, independent of replay order', () => {
  const movements = [refund, capture, { ...refund }, { ...capture }];
  expect(netRevenueVnd(movements, start, midnight)).toBe(295000);
  expect(netRevenueVnd(movements, midnight, end)).toBe(-295000);
  expect(netRevenueVnd(movements, start, end)).toBe(0);
});
it('distinguishes incomplete reconciliation from zero', () => {
  expect(netRevenueVnd(null, start, end)).toBeNull();
  expect(netRevenueVnd([capture, null], start, end)).toBeNull();
  expect(netRevenueVnd([capture, { ...capture, amountVnd: 1 }], start, end)).toBeNull();
  expect(netRevenueVnd([], start, end)).toBe(0);
  expect(() => netRevenueVnd([], end, start)).toThrow(RangeError);
});

it('deduplicates UUID casing without merging a capture with its refund', () => {
  const replay = { ...capture, factId: capture.factId.toUpperCase() };
  expect(netRevenueVnd([capture, replay], start, end)).toBe(295000);
  expect(netRevenueVnd([capture, replay, { ...refund, factId: capture.factId }], start, end)).toBe(
    0,
  );
});
it('does not publish inconsistent replays across a reporting boundary', () => {
  expect(
    netRevenueVnd([capture, { ...capture, occurredAt: midnight.toISOString() }], start, midnight),
  ).toBeNull();
});
it('treats the end instant as exclusive and allows refunds without a capture in the period', () => {
  expect(netRevenueVnd([refund], start, midnight)).toBe(0);
  expect(netRevenueVnd([refund], midnight, end)).toBe(-295000);
});
it.each([-1, 1.5])('rejects invalid snapshot capacity %s', (capacity) => {
  expect(() => showtimeKpis(capacity, [])).toThrow();
});
