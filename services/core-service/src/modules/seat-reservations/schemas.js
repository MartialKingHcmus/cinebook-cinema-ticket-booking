import { z } from 'zod';

const HOLD_TOKEN_REGEX = /^hld_v\d+\.[A-Za-z0-9_-]{16,128}$/;

export const showtimeIdParamSchema = z.object({
  showtimeId: z.uuid('Invalid showtimeId UUID'),
});

export const holdIdParamSchema = z.object({
  holdId: z.uuid('Invalid holdId UUID'),
});

export const idempotencyKeyHeaderSchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .pipe(z.uuidv4('Idempotency-Key must be a valid UUIDv4'));

export const holdTokenSchema = z.string().regex(HOLD_TOKEN_REGEX, 'Invalid hold token format');

export const createSeatHoldBodySchema = z
  .object({
    seatIds: z
      .array(z.uuid('Each seatId must be a valid UUID'))
      .min(1, 'Select at least 1 seat')
      .max(8, 'Cannot hold more than 8 seats in one request')
      .refine((ids) => new Set(ids).size === ids.length, 'seatIds must not contain duplicates'),
    replaceHoldId: z.uuid('Invalid replaceHoldId UUID').optional(),
    replaceHoldToken: holdTokenSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasId = data.replaceHoldId !== undefined;
    const hasToken = data.replaceHoldToken !== undefined;
    if (hasId !== hasToken) {
      ctx.addIssue({
        code: 'custom',
        path: [hasId ? 'replaceHoldToken' : 'replaceHoldId'],
        message: 'replaceHoldId and replaceHoldToken must be provided together',
      });
    }
  });
