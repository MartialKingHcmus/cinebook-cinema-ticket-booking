import { isIP } from 'node:net';
import { z } from 'zod';
// Install OpenAPI support before creating schemas, even when Core imports payment routes first.
import '@cinebook/contracts';

export const reference = z.string().min(1).max(16).regex(/^\S+$/);
const amount = z.int().positive().max(2147483647);
const id = z.uuid().toLowerCase();
export const creation = z
  .strictObject({
    bookingReference: reference,
    bookingId: id,
    amountVnd: amount,
    currency: z.literal('VND'),
    expiresAt: z.iso.datetime().transform((value) => new Date(value).toISOString()),
    description: z.string().optional(),
    provider: z.literal('VNPAY').optional(),
    customerIp: z
      .string()
      .min(3)
      .max(45)
      .refine((value) => isIP(value) !== 0)
      .optional(),
  })
  .refine((value) => Boolean(value.provider) === Boolean(value.customerIp), {
    path: ['customerIp'],
    message: 'Supply client IP for VNPAY only',
  });
export const lookup = z.union([
  z.strictObject({ paymentId: id }),
  z.strictObject({ bookingReference: reference }),
]);
export const refund = z.strictObject({
  paymentId: id,
  bookingReference: reference,
  amountVnd: amount,
  reason: z.enum(['CUSTOMER_CANCELLED_BEFORE_CUTOFF', 'LATE_PAYMENT_AFTER_HOLD_EXPIRY']),
});
export const createIdempotencyKeySchema = z
  .string()
  .regex(/^payment:booking:[a-f0-9-]{36}$/)
  .refine((value) => z.uuid().safeParse(value.slice('payment:booking:'.length)).success);
export const attemptKey = z
  .string()
  .regex(/^refund:booking:[a-f0-9-]{36}:attempt-[1-9]\d{0,9}$/)
  .transform((value) => value.split(':'))
  .pipe(
    z.tuple([
      z.literal('refund'),
      z.literal('booking'),
      id,
      z
        .string()
        .transform((v) => Number(v.slice(8)))
        .pipe(z.int().positive().max(2147483647)),
    ]),
  );
export const batch = z.strictObject({
  bookingReferences: z
    .array(reference)
    .min(1)
    .max(100)
    .refine((refs) => new Set(refs).size === refs.length),
});
