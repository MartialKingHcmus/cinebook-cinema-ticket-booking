import { z } from 'zod';
import { isValidRequestId } from '@cinebook/contracts/request-context';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { matchesKey } from './notification-key.js';
import {
  templateCodes,
  refundPayloadSchema,
  refundRejectedPayloadSchema,
  cancellationReceivedPayloadSchema,
  qrTokenSchema,
  actionUrlSchema,
  hasSafeActionUrl,
} from '../templates/template-renderer.js';

const MAX_PG_INT = 2_147_483_647;
const nonEmptyTextSchema = z.string().trim().min(1);
const isoUtcSchema = z.iso.datetime().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);

export const traceIdSchema = z
  .string()
  .refine((id) => isValidRequestId(id, { allowLegacyFormat: false }))
  .openapi({
    format: 'uuid',
    description: 'UUIDv4 or UUIDv7 request correlation ID (M06.2).',
  });

const uuidPattern = z.regexes.uuid().source.slice(1, -1);
export const idempotencyKeySchema = z
  .string()
  .refine((key) => templateCodes.some((code) => matchesKey(code, key)))
  .openapi({
    pattern: `^notify:(?:(?:verify-email|password-reset|booking-confirmed|booking-cancelled|late-refund|refund-rejected|cancellation-received):${uuidPattern}|booking-resend:${uuidPattern}:[1-9][0-9]*)$`,
    description:
      'A valid UUID is required. Match verify-email to VERIFY_EMAIL, password-reset to PASSWORD_RESET and booking-confirmed or booking-resend to BOOKING_TICKETS_QR. Use booking-cancelled, late-refund, refund-rejected or cancellation-received with the refund UUID for the respective refund templates. Only resend includes a positive sequence without leading zeros.',
  });

export const authPayloadSchema = z.strictObject({
  actionUrl: actionUrlSchema.refine(hasSafeActionUrl).openapi({
    pattern: '^https?://[^\\s\\\\]+$',
    description:
      'Must match WEB_ORIGIN. Credentials, whitespace, controls and backslashes are forbidden.',
  }),
  expiresAt: isoUtcSchema,
});

export const bookingTicketsPayloadSchema = z.strictObject({
  bookingCode: nonEmptyTextSchema,
  movieTitle: nonEmptyTextSchema,
  posterUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  backdropUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  cinemaName: nonEmptyTextSchema,
  roomName: nonEmptyTextSchema,
  showtimeStartIso: isoUtcSchema,
  showtimeEndIso: isoUtcSchema.optional(),
  seats: z.array(nonEmptyTextSchema).min(1),
  combos: z.array(
    z.strictObject({
      name: nonEmptyTextSchema,
      quantity: z.int().min(1).max(MAX_PG_INT),
    }),
  ),
  totalVnd: z.int().min(1).max(MAX_PG_INT),
  tickets: z
    .array(
      z.strictObject({
        ticketCode: nonEmptyTextSchema,
        seatCode: nonEmptyTextSchema,
        qrToken: qrTokenSchema,
        qrImagePath: z
          .string()
          .trim()
          .regex(/^\/api\/v1\/tickets\/email-qr\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{32,128}$/i)
          .optional(),
      }),
    )
    .min(1),
});

export const enqueueEmailRequestSchema = z.discriminatedUnion('templateCode', [
  ...['BOOKING_CANCELLED', 'LATE_PAYMENT_REFUNDED'].map((code) =>
    z.strictObject({
      templateCode: z.literal(code),
      recipientEmail: z.email(),
      recipientName: nonEmptyTextSchema,
      payload: refundPayloadSchema,
    }),
  ),
  z.strictObject({
    templateCode: z.literal('REFUND_REJECTED'),
    recipientEmail: z.email(),
    recipientName: nonEmptyTextSchema,
    payload: refundRejectedPayloadSchema,
  }),
  z.strictObject({
    templateCode: z.literal('CANCELLATION_RECEIVED'),
    recipientEmail: z.email(),
    recipientName: nonEmptyTextSchema,
    payload: cancellationReceivedPayloadSchema,
  }),
  z.strictObject({
    templateCode: z.literal('VERIFY_EMAIL'),
    recipientEmail: z.email(),
    recipientName: nonEmptyTextSchema,
    payload: authPayloadSchema,
  }),
  z.strictObject({
    templateCode: z.literal('PASSWORD_RESET'),
    recipientEmail: z.email(),
    recipientName: nonEmptyTextSchema,
    payload: authPayloadSchema,
  }),
  z.strictObject({
    templateCode: z.literal('BOOKING_TICKETS_QR'),
    recipientEmail: z.email(),
    recipientName: nonEmptyTextSchema,
    payload: bookingTicketsPayloadSchema,
  }),
]);

export const notificationEnqueueDataSchema = z.strictObject({
  notificationId: z.uuid(),
  status: z.literal('QUEUED'),
  idempotencyKey: idempotencyKeySchema,
});

const baseStatusSchema = z.strictObject({
  notificationId: z.uuid(),
  attemptCount: z.int().nonnegative(),
});

export const notificationStatusDataSchema = z.discriminatedUnion('status', [
  baseStatusSchema.extend({ status: z.literal('QUEUED'), sentAt: z.null() }),
  baseStatusSchema.extend({ status: z.literal('SENT'), sentAt: z.iso.datetime() }),
  baseStatusSchema.extend({ status: z.literal('FAILED'), sentAt: z.null() }),
]);

function json(schema) {
  return { 'application/json': { schema } };
}

export function okEnvelope(dataSchema) {
  return createSuccessResponseSchema(dataSchema)
    .strict()
    .extend({ meta: z.strictObject({ requestId: traceIdSchema }) });
}

export function registerNotificationsOpenApi(registry, { error } = {}) {
  const errorSchema = error ?? registry.register('ErrorResponse', errorResponseSchema);
  const validationErrorSchema = registry.register(
    'ValidationErrorResponse',
    validationErrorResponseSchema,
  );
  const enqueueRequest = registry.register('EnqueueEmailRequest', enqueueEmailRequestSchema);
  const enqueueData = registry.register('NotificationEnqueueData', notificationEnqueueDataSchema);
  const statusData = registry.register('NotificationStatusData', notificationStatusDataSchema);

  const failure = (description) => ({ description, content: json(errorSchema) });
  const validationFailure = (description) => ({
    description,
    content: json(validationErrorSchema),
  });

  registry.registerComponent('securitySchemes', 'serviceBearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'Short-lived Ed25519 JWT (<= 60s) from core-service for audience notification-service with scope notifications:send or notifications:read.',
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/notifications/email',
    operationId: 'enqueueNotificationEmail',
    tags: ['Notifications'],
    summary: 'Enqueue an encrypted transactional email notification',
    description:
      'Core-only internal endpoint requiring Ed25519 JWT (<= 60s) with scope notifications:send and a template-matching Idempotency-Key.',
    security: [{ serviceBearer: [] }],
    request: {
      headers: z.object({
        'X-Request-Id': traceIdSchema,
        'Idempotency-Key': idempotencyKeySchema,
      }),
      body: { required: true, content: json(enqueueRequest) },
    },
    responses: {
      202: {
        description: 'Notification accepted and queued (or idempotent replay)',
        content: json(okEnvelope(enqueueData)),
      },
      400: validationFailure('Missing or invalid Idempotency-Key or X-Request-Id'),
      401: failure('Missing, expired, or invalid service token'),
      403: failure('Service token scope or endpoint not authorized'),
      409: failure('Idempotency key already used with different payload'),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Invalid email payload, expired action link, or template mismatch'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Notification queue temporarily unavailable'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/internal/notifications/{id}',
    operationId: 'getNotificationStatus',
    tags: ['Notifications'],
    summary: 'Read notification delivery status without PII or payload',
    description:
      'Core-only internal endpoint requiring Ed25519 JWT (<= 60s) with scope notifications:read.',
    security: [{ serviceBearer: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      params: z.strictObject({ id: z.uuid() }),
    },
    responses: {
      200: {
        description: 'Current delivery status without recipient or payload',
        content: json(okEnvelope(statusData)),
      },
      400: validationFailure('Invalid notification id parameter or X-Request-Id'),
      401: failure('Missing, expired, or invalid service token'),
      403: failure('Service token scope or endpoint not authorized'),
      404: failure('Notification not found'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Notification service temporarily unavailable'),
    },
  });
}
