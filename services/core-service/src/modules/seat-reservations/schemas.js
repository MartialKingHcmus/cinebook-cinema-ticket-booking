import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { z } from 'zod';

extendZodWithOpenApi(z);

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

export const seatMapShowtimeDtoSchema = z.object({
  id: z.uuid(),
  movieTitle: z.string().nullable(),
  cinemaId: z.uuid(),
  cinemaName: z.string().nullable(),
  roomId: z.uuid(),
  roomName: z.string().nullable(),
  format: z.enum(['2D', '3D', 'IMAX']),
  startAt: z.string(),
  endAt: z.string(),
  status: z.enum(['draft', 'on_sale', 'started', 'completed', 'cancelled']),
});

export const seatMapSeatDtoSchema = z.object({
  seatId: z.uuid(),
  seatCode: z.string(),
  rowLabel: z.string(),
  seatNumber: z.number().int().nonnegative(),
  positionX: z.number().int(),
  positionY: z.number().int(),
  seatType: z.enum(['NORMAL', 'VIP', 'COUPLE']),
  seatGroupId: z.uuid().nullable(),
  physicalStatus: z.enum(['ACTIVE', 'INACTIVE']),
  priceVnd: z.number().int().nonnegative(),
  groupPriceVnd: z.number().int().nonnegative().optional(),
  status: z.enum(['AVAILABLE', 'HELD', 'BOOKED', 'BLOCKED']),
  holdExpiresAt: z.string().nullable(),
});

export const seatMapPayloadDtoSchema = z.object({
  showtime: seatMapShowtimeDtoSchema,
  seatMap: z.object({
    serverTime: z.string(),
    seats: z.array(seatMapSeatDtoSchema),
  }),
});

export const seatHoldDtoSchema = z.object({
  holdId: z.uuid(),
  showtimeId: z.uuid(),
  seatIds: z.array(z.uuid()).min(1).max(8),
  actorType: z.enum(['GUEST', 'CUSTOMER']),
  status: z.enum(['ACTIVE', 'RELEASED', 'EXPIRED', 'CONVERTED']),
  expiresAt: z.string(),
  holdToken: z.string().nullable(),
});

export function registerSeatReservationsOpenApi(registry) {
  const seatMapResponse = registry.register(
    'ShowtimeSeatMapResponse',
    createSuccessResponseSchema(seatMapPayloadDtoSchema),
  );
  const seatHoldResponse = registry.register(
    'SeatHoldResponse',
    createSuccessResponseSchema(seatHoldDtoSchema),
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/showtimes/{showtimeId}/seats',
    operationId: 'getShowtimeSeatMap',
    tags: ['Seat Reservations'],
    security: [{}, { bearerAuth: [] }],
    summary:
      'Get published showtime seat map with server-computed pricing and real-time seat states',
    request: {
      params: showtimeIdParamSchema,
      headers: z.object({
        'If-None-Match': z.string().optional(),
      }),
    },
    responses: {
      200: {
        description:
          'Showtime seat map (bootstraps signed guest cookie cbk_guest_sid for unauthenticated callers without ETag 304)',
        content: {
          'application/json': { schema: seatMapResponse },
        },
      },
      304: {
        description: 'Seat map unchanged (matching ETag after initial guest session bootstrap)',
      },
      400: {
        description: 'Invalid showtimeId parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Invalid bearer authorization credentials',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Showtime not found or not publicly visible',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Showtime is not currently on sale',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Pricing rule missing or invalid couple group configuration',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description: 'Pricing service temporarily unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/showtimes/{showtimeId}/seat-holds',
    operationId: 'createShowtimeSeatHold',
    tags: ['Seat Reservations'],
    security: [{}, { bearerAuth: [] }],
    summary:
      'Atomically hold 1-8 seats for 7 minutes (enforces COUPLE pair atomicity and orphan-seat rule)',
    request: {
      params: showtimeIdParamSchema,
      headers: z.object({
        'Idempotency-Key': idempotencyKeyHeaderSchema,
      }),
      body: {
        required: true,
        content: {
          'application/json': { schema: createSeatHoldBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Idempotent replay returning existing seat hold',
        content: { 'application/json': { schema: seatHoldResponse } },
      },
      201: {
        description: 'Seat hold created (ACTIVE for 7 minutes)',
        content: { 'application/json': { schema: seatHoldResponse } },
      },
      400: {
        description: 'Invalid showtimeId parameter or missing/invalid Idempotency-Key header',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Invalid bearer token or missing/expired cbk_guest_sid guest session cookie',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Showtime or replaceHoldId not found or not owned by caller',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description:
          'Seat conflict, showtime not sellable, hold already converted, or idempotency payload mismatch',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description:
          'Validation failed, seat not in showtime, incomplete COUPLE pair, or orphan seat isolated (ORPHAN_SEAT_NOT_ALLOWED)',
        content: {
          'application/json': {
            schema: z.union([validationErrorResponseSchema, errorResponseSchema]),
          },
        },
      },
      429: {
        description: 'Guest IP hold quota exceeded or rate limit reached',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/seat-holds/{holdId}',
    operationId: 'releaseSeatHold',
    tags: ['Seat Reservations'],
    security: [{}, { bearerAuth: [] }],
    summary: 'Release an active seat hold early (idempotent for already released/expired holds)',
    request: {
      params: holdIdParamSchema,
      headers: z.object({
        'X-Hold-Token': holdTokenSchema.optional(),
      }),
    },
    responses: {
      204: {
        description: 'Seat hold released or already inactive',
      },
      400: {
        description: 'Invalid holdId parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Invalid bearer authorization credentials',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Hold not found or not owned by caller',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Seat hold has already been converted to a booking',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
