import { reviewSnapshot, reviewDecision } from '@cinebook/contracts';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { z } from 'zod';

extendZodWithOpenApi(z);

export const PG_INT32_MAX = 2147483647;

const utcDateTimeZSchema = z
  .string()
  .trim()
  .datetime({ offset: false })
  .regex(/Z$/, 'Timestamp must end with Z (UTC)');

export const bookingIdParamSchema = z.object({
  bookingId: z.uuid('bookingId must be a valid UUID'),
});

export const managerBookingsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(PG_INT32_MAX).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    refundStatus: z.enum(['NONE', 'PENDING', 'MANUAL_REVIEW', 'SUCCEEDED', 'FAILED']).optional(),
    cinemaId: z.uuid('cinemaId must be a valid UUID').optional(),
    showtimeId: z.uuid('showtimeId must be a valid UUID').optional(),
    status: z
      .enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED'])
      .optional(),
    bookingCode: z
      .string()
      .trim()
      .toUpperCase()
      .min(1)
      .max(16)
      .regex(/^[A-Z0-9]+$/, 'Invalid bookingCode')
      .optional(),
    createdFrom: utcDateTimeZSchema.optional(),
    createdTo: utcDateTimeZSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.createdFrom &&
      data.createdTo &&
      Date.parse(data.createdFrom) > Date.parse(data.createdTo)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['createdFrom'],
        message: 'createdFrom must be less than or equal to createdTo',
      });
    }
  });

export const adminCancelBodySchema = z
  .object({
    reason: z.enum(['CUSTOMER_REQUEST', 'OPERATIONAL_ISSUE']),
  })
  .strict();

export const bookingOpsSummaryDtoSchema = z.object({
  id: z.uuid(),
  bookingCode: z.string(),
  cinemaId: z.uuid(),
  showtimeId: z.uuid(),
  startAt: z.string(),
  status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']),
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  refundStatus: z.enum(['NONE', 'PENDING', 'SUCCEEDED', 'FAILED', 'MANUAL_REVIEW']),
  totalVnd: z.number().int().positive(),
  createdAt: z.string(),
});

export const bookingOpsComboDtoSchema = z.object({
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPriceVnd: z.number().int().nonnegative(),
});

export const bookingOpsDetailDtoSchema = bookingOpsSummaryDtoSchema.extend({
  seatCodes: z.array(z.string()).min(1),
  combos: z.array(bookingOpsComboDtoSchema),
});

export const adminCancelSucceededDtoSchema = z.object({
  bookingCode: z.string(),
  status: z.literal('CANCELLED'),
  refundStatus: z.literal('SUCCEEDED'),
  refundedAmountVnd: z.number().int().positive(),
  cancelledAt: z.string(),
});

export const adminCancelPendingDtoSchema = z.object({
  bookingCode: z.string(),
  status: z.literal('CONFIRMED'),
  refundMethod: z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']).optional(),
  refundStatus: z.enum(['PENDING', 'MANUAL_REVIEW']),
  message: z.string(),
});

export const adminCancelResultDtoSchema = z.union([
  adminCancelSucceededDtoSchema,
  adminCancelPendingDtoSchema,
]);

export function registerAdminBookingsOpenApi(registry) {
  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/bookings',
    operationId: 'listManagerBookings',
    tags: ['Operations Bookings'],
    summary: 'List bookings scoped to manager clusters or all clusters for admin',
    security: [{ bearerAuth: [] }],
    request: {
      query: managerBookingsQuerySchema,
    },
    responses: {
      200: {
        description: 'Scoped bookings page (strict operations DTO, PII redacted)',
        content: {
          'application/json': { schema: createPaginatedResponseSchema(bookingOpsSummaryDtoSchema) },
        },
      },
      400: {
        description: 'Invalid query parameters',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Manager or Admin role required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Requested cinema or showtime filter does not exist or is outside scope',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/manager/bookings/{bookingId}',
    operationId: 'getManagerBookingById',
    tags: ['Operations Bookings'],
    summary: 'Get operations booking detail scoped to manager clusters or admin',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamSchema,
    },
    responses: {
      200: {
        description: 'Scoped booking detail (strict operations DTO, PII & QR redacted)',
        content: {
          'application/json': { schema: createSuccessResponseSchema(bookingOpsDetailDtoSchema) },
        },
      },
      400: {
        description: 'Invalid bookingId parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Manager or Admin role required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Booking not found or outside assigned cluster scope',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  for (const method of ['get', 'post']) {
    registry.registerPath({
      method,
      path: '/api/v1/admin/bookings/{bookingId}/refund-review',
      operationId: method + 'BookingRefundReview',
      summary: 'Review full VNPAY refund (Admin)',
      tags: ['Operations Bookings'],
      security: [{ bearerAuth: [] }],
      request: {
        params: bookingIdParamSchema,
        ...(method === 'post' && {
          body: { required: true, content: { 'application/json': { schema: reviewDecision } } },
        }),
      },
      responses: {
        200: {
          description: 'Review state',
          content: {
            'application/json': {
              schema: createSuccessResponseSchema(
                reviewSnapshot.extend({ requestedAt: z.iso.datetime() }),
              ),
            },
          },
        },
        ...Object.fromEntries(
          [400, 401, 403, 404, 409, 422, 503].map((status) => [
            status,
            {
              description: 'Review failed',
              content: { 'application/json': { schema: errorResponseSchema } },
            },
          ]),
        ),
      },
    });
  }
  registry.registerPath({
    method: 'post',
    path: '/api/v1/admin/bookings/{bookingId}/cancel',
    operationId: 'adminCancelBooking',
    tags: ['Operations Bookings'],
    summary: 'Request operational booking cancellation and full refund (Admin only)',
    security: [{ bearerAuth: [] }],
    request: {
      params: bookingIdParamSchema,
      body: {
        required: true,
        content: {
          'application/json': { schema: adminCancelBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Booking cancelled and refunded (or previously cancelled)',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(adminCancelSucceededDtoSchema),
          },
        },
      },
      202: {
        description:
          'Refund queued (PENDING) or escalated for operational reconciliation (MANUAL_REVIEW)',
        content: {
          'application/json': { schema: createSuccessResponseSchema(adminCancelPendingDtoSchema) },
        },
      },
      400: {
        description: 'Invalid bookingId path parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Authentication required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      403: {
        description: 'Admin role required',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Booking not found',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description:
          'Cutoff passed (CANCELLATION_CUTOFF_PASSED), ticket checked in (TICKET_ALREADY_CHECKED_IN), not cancellable (BOOKING_NOT_CANCELLABLE), refund in progress (REFUND_IN_PROGRESS), refund rejected (REFUND_REJECTED), or concurrent/inconsistent refund state (REFUND_STATE_CONFLICT — refresh authoritative booking state without replaying cancel or creating a new attempt)',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Invalid cancellation request body',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
    },
  });
}
