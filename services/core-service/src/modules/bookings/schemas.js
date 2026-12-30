import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { z } from 'zod';

extendZodWithOpenApi(z);

export const PG_INT32_MAX = 2147483647;

export const idempotencyKeyHeaderSchema = z.uuid({
  version: 'v4',
  error: 'Idempotency-Key header must be a valid UUID v4',
});

export const bookingCodeParamSchema = z.object({
  bookingCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{6,16}$/, 'Invalid bookingCode'),
});

const comboItemInputSchema = z
  .object({
    comboId: z.uuid('comboId must be a valid UUID'),
    quantity: z.number().int().min(1).max(20),
  })
  .strict();

const guestContactSchema = z
  .object({
    guestName: z.string().trim().min(2).max(120),
    guestEmail: z.string().trim().email().max(255),
    guestPhone: z.string().trim().min(9).max(20),
  })
  .strict();

export const paymentProviderSchema = z.enum(['MOCK', 'VNPAY']);

export const paymentOptionsDtoSchema = z.object({
  providers: z.array(paymentProviderSchema),
  defaultProvider: paymentProviderSchema.nullable(),
});

export const createBookingBodySchema = z
  .object({
    holdId: z.uuid('holdId must be a valid UUID'),
    acceptedTotalVnd: z
      .number()
      .int('acceptedTotalVnd must be an integer')
      .min(0, 'acceptedTotalVnd must be >= 0')
      .max(PG_INT32_MAX, `acceptedTotalVnd must be <= ${PG_INT32_MAX}`),
    comboItems: z
      .array(comboItemInputSchema)
      .max(20)
      .default([])
      .refine(
        (items) => new Set(items.map((item) => item.comboId)).size === items.length,
        'comboItems must not contain duplicate comboId entries',
      ),
    contact: guestContactSchema.optional(),
    paymentProvider: paymentProviderSchema.optional(),
  })
  .strict();

export const cancelBookingBodySchema = z
  .object({
    email: z.string().trim().email().max(255).optional(),
  })
  .strict()
  .default({});

export const resendBookingEmailBodySchema = z
  .object({
    email: z.string().trim().email().max(255).optional(),
  })
  .strict()
  .default({});

export const resendBookingEmailResultDtoSchema = z.object({
  bookingCode: z.string(),
  notificationStatus: z.literal('QUEUED'),
});

export const mockPaymentBodySchema = z
  .object({
    status: z.enum(['SUCCEEDED', 'FAILED']),
    email: z.string().trim().email().max(255).optional(),
  })
  .strict();

export const mockPaymentResultDtoSchema = z.object({
  bookingCode: z.string(),
  bookingStatus: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']),
  paymentId: z.uuid().nullable(),
  outcome: z.enum(['SUCCEEDED', 'FAILED']),
  alreadyRecorded: z.boolean(),
});

export const paymentWebhookBodySchema = z
  .object({
    eventId: z.uuid('eventId must be a valid UUID'),
    eventType: z.enum(['PAYMENT_SUCCEEDED', 'PAYMENT_FAILED']),
    occurredAt: z.string().datetime({ offset: true }),
    bookingReference: z.string().trim().min(1).max(16),
    paymentId: z.uuid('paymentId must be a valid UUID'),
    status: z.enum(['SUCCEEDED', 'FAILED']),
    amountVnd: z.number().int().min(1).max(PG_INT32_MAX),
    providerReference: z.string().trim().min(1).max(128).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const expectedStatus = data.eventType === 'PAYMENT_SUCCEEDED' ? 'SUCCEEDED' : 'FAILED';
    if (data.status !== expectedStatus) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'status must match eventType',
      });
    }
  });

export const bookingSeatLineDtoSchema = z
  .object({
    seatId: z.uuid(),
    seatCode: z.string(),
    seatType: z.string(),
    priceVnd: z.number().int().nonnegative(),
  })
  .strict();

export const bookingComboLineDtoSchema = z
  .object({
    comboId: z.uuid(),
    name: z.string(),
    quantity: z.number().int().positive(),
    unitPriceVnd: z.number().int().nonnegative(),
  })
  .strict();

export const bookingCheckoutDtoSchema = z.object({
  bookingId: z.uuid(),
  bookingCode: z.string(),
  status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']),
  showtimeId: z.uuid(),
  seats: z.array(bookingSeatLineDtoSchema),
  combos: z.array(bookingComboLineDtoSchema),
  subtotalVnd: z.number().int().nonnegative(),
  totalVnd: z.number().int().positive(),
  expiresAt: z.string(),
  payment: z
    .object({
      paymentId: z.uuid(),
      paymentUrl: z.string(),
    })
    .nullable(),
});

export const cancelBookingSucceededDtoSchema = z.object({
  bookingCode: z.string(),
  status: z.literal('CANCELLED'),
  refundStatus: z.literal('SUCCEEDED'),
  refundedAmountVnd: z.number().int().positive(),
  cancelledAt: z.string(),
});

export const cancelBookingPendingDtoSchema = z.object({
  bookingCode: z.string(),
  status: z.literal('CONFIRMED'),
  refundStatus: z.enum(['PENDING', 'MANUAL_REVIEW']),
  message: z.string(),
});

export const cancelBookingResultDtoSchema = z.union([
  cancelBookingSucceededDtoSchema,
  cancelBookingPendingDtoSchema,
]);

export const webhookAckDtoSchema = z.object({
  received: z.literal(true),
  eventId: z.uuid(),
  bookingStatus: z.string(),
  duplicate: z.boolean(),
});

export function registerMockPaymentOpenApi(registry) {
  registry.registerPath({
    method: 'post',
    path: '/api/v1/bookings/{bookingCode}/mock-payment',
    operationId: 'submitMockBookingPayment',
    tags: ['Bookings'],
    summary:
      'Demo-only proxy simulating mock payment outcome (requires non-production demo mode and actor ownership)',
    security: [{}, { bearerAuth: [] }],
    request: {
      params: bookingCodeParamSchema,
      body: {
        required: true,
        content: {
          'application/json': { schema: mockPaymentBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Mock payment result accepted or idempotently confirmed',
        content: {
          'application/json': { schema: createSuccessResponseSchema(mockPaymentResultDtoSchema) },
        },
      },
      400: {
        description: 'Invalid bookingCode parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Invalid bearer authorization credentials',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Mock payment disabled, booking not found, or actor ownership mismatch',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Booking or payment expired, not ready, or recorded conflicting outcome',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error on request body',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description: 'Payment service temporarily unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}

export function registerBookingsOpenApi(registry) {
  registry.registerComponent('securitySchemes', 'webhookHmacSignature', {
    type: 'apiKey',
    in: 'header',
    name: 'X-Webhook-Signature',
    description:
      'HMAC-SHA256 signature over timestamp.rawBody verified with PAYMENT_WEBHOOK_SECRET',
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/bookings/payment-options',
    operationId: 'getBookingPaymentOptions',
    tags: ['Bookings'],
    summary: 'List enabled payment providers for booking checkout',
    security: [],
    responses: {
      200: {
        description: 'Available checkout payment providers and default choice',
        content: {
          'application/json': { schema: createSuccessResponseSchema(paymentOptionsDtoSchema) },
        },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/bookings',
    operationId: 'createBooking',
    tags: ['Bookings'],
    summary: 'Create booking from ACTIVE seat hold and initiate payment',
    security: [{}, { bearerAuth: [] }],
    request: {
      headers: z.object({
        'Idempotency-Key': idempotencyKeyHeaderSchema,
        'X-Hold-Token': z.string().optional(),
      }),
      body: {
        required: true,
        content: {
          'application/json': { schema: createBookingBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Idempotent replay returning existing booking',
        content: {
          'application/json': { schema: createSuccessResponseSchema(bookingCheckoutDtoSchema) },
        },
      },
      201: {
        description: 'Booking created in PENDING_PAYMENT and payment URL returned',
        content: {
          'application/json': { schema: createSuccessResponseSchema(bookingCheckoutDtoSchema) },
        },
      },
      400: {
        description: 'Missing or invalid Idempotency-Key header',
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
        description: 'Hold expired, price changed, seat conflict, or idempotency payload conflict',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Validation error or zero checkout total',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description:
          'Payment service unavailable after booking creation; retry with same Idempotency-Key',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/bookings/{bookingCode}/cancel',
    operationId: 'cancelBooking',
    tags: ['Bookings'],
    summary: 'Request booking cancellation and full refund at least 2 hours before showtime',
    security: [{}, { bearerAuth: [] }],
    request: {
      params: bookingCodeParamSchema,
      body: {
        required: false,
        content: {
          'application/json': { schema: cancelBookingBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Booking cancelled and refunded (or already cancelled)',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(cancelBookingSucceededDtoSchema),
          },
        },
      },
      202: {
        description:
          'Refund queued (PENDING) or escalated for manual reconciliation (MANUAL_REVIEW)',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(cancelBookingPendingDtoSchema),
          },
        },
      },
      400: {
        description: 'Invalid bookingCode parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      401: {
        description: 'Invalid bearer authorization credentials',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      404: {
        description: 'Booking not found or guest email mismatch',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description:
          'Cutoff passed, ticket checked in, refund rejected/in progress, or REFUND_STATE_CONFLICT (refresh booking state without replaying cancel)',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      429: {
        description: 'Rate limit exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/bookings/{bookingCode}/resend-email',
    operationId: 'resendBookingTicketsEmail',
    tags: ['Bookings'],
    summary: 'Resend QR ticket email for a confirmed booking',
    security: [{}, { bearerAuth: [] }],
    request: {
      params: bookingCodeParamSchema,
      body: {
        required: false,
        content: {
          'application/json': { schema: resendBookingEmailBodySchema },
        },
      },
    },
    responses: {
      202: {
        description: 'Ticket email queued for resend',
        content: {
          'application/json': {
            schema: createSuccessResponseSchema(resendBookingEmailResultDtoSchema),
          },
        },
      },
      400: {
        description: 'Invalid bookingCode parameter',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      404: {
        description: 'Booking not found or ownership mismatch',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      409: {
        description: 'Booking is not confirmed or PII has been redacted',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Invalid request body',
        content: { 'application/json': { schema: validationErrorResponseSchema } },
      },
      429: {
        description: 'Rate limit or maximum resend count exceeded',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      503: {
        description: 'Notification service temporarily unavailable',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/payment-events',
    operationId: 'handlePaymentWebhookEvent',
    tags: ['Webhooks'],
    security: [{ webhookHmacSignature: [] }],
    summary: 'Process signed Payment Service webhook events',
    request: {
      headers: z.object({
        'X-Webhook-Timestamp': z.string(),
        'X-Webhook-Event-Id': z.uuid(),
        'X-Webhook-Signature': z.string(),
      }),
      body: {
        required: true,
        content: {
          'application/json': { schema: paymentWebhookBodySchema },
        },
      },
    },
    responses: {
      200: {
        description: 'Webhook event processed or deduplicated idempotently',
        content: {
          'application/json': { schema: createSuccessResponseSchema(webhookAckDtoSchema) },
        },
      },
      401: {
        description: 'Invalid or stale webhook signature',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
      422: {
        description: 'Payload mismatch or payment anomaly flagged for manual review',
        content: { 'application/json': { schema: errorResponseSchema } },
      },
    },
  });
}
