import { z } from 'zod';
const metadata = z.strictObject({
  coreReadAt: z.iso.datetime(),
  paymentConsistency: z.literal('eventual'),
  timeZone: z.literal('Asia/Ho_Chi_Minh'),
  revenueTime: z.literal('occurredAt'),
  attendanceTime: z.literal('startAt'),
});
const metrics = {
  revenueVnd: z.int(),
  sold: z.int().nonnegative(),
  occupancyPercent: z.number().min(0).max(100).nullable(),
};
function series(key) {
  const value = metrics[key];
  return {
    schema: z.strictObject({
      metadata,
      total: value,
      daily: z.array(z.strictObject({ day: z.iso.date(), [key]: value })),
    }),
    select: (r) => ({
      metadata: r.metadata,
      total: r.totals[key],
      daily: r.daily.map((row) => ({ day: row.day, [key]: row[key] })),
    }),
  };
}
function groups(key) {
  return {
    schema: z.strictObject({
      metadata,
      rows: z.array(z.strictObject({ id: z.uuid(), label: z.string(), ...metrics })),
    }),
    select: (r) => ({ metadata: r.metadata, rows: r[key] }),
  };
}
export const views = {
  revenue: series('revenueVnd'),
  tickets: series('sold'),
  occupancy: series('occupancyPercent'),
  'by-movie': groups('byMovie'),
  'by-cinema': groups('byCinema'),
};
