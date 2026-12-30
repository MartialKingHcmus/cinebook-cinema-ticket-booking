import { reviewInput, reviewSnapshot } from '@cinebook/contracts';
import { z } from 'zod';
import { isValidRequestId } from '@cinebook/contracts/request-context';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import {
  creation,
  refund,
  reference as referenceSchema,
  createIdempotencyKeySchema as createKey,
  attemptKey,
} from './ledger.schema.js';
import { demoBody, demoGrantBody, demoGrantResponse, demoParams } from './demo.routes.js';

import { vnpayIpnQuery, VNPAY_MIN_VND } from './vnpay.js';
import { vnpayIpnResponse } from './vnpay.routes.js';

export const paymentCreationContract = creation.openapi({
  description:
    'Omit both provider and customerIp for MOCK. VNPAY Sandbox requires a trusted IPv4 or IPv6 address and at least 5000 VND.',
  dependentRequired: { provider: ['customerIp'], customerIp: ['provider'] },
  if: { properties: { provider: { type: 'string', const: 'VNPAY' } }, required: ['provider'] },
  then: { properties: { amountVnd: { type: 'integer', minimum: VNPAY_MIN_VND } } },
});

export { referenceSchema };

export const traceIdSchema = z
  .string()
  .refine((id) => isValidRequestId(id, { allowLegacyFormat: false }))
  .openapi({
    format: 'uuid',
    description: 'UUIDv4 or UUIDv7 request correlation ID (M06.2).',
  });

export const paymentIdParamsSchema = z.strictObject({ paymentId: z.uuid() });
export const bookingReferenceQuerySchema = z.strictObject({
  bookingReference: referenceSchema,
});

export const paymentSnapshotSchema = z.strictObject({
  paymentId: z.uuid(),
  bookingReference: referenceSchema,
  amountVnd: z.int().positive().max(2147483647),
  currency: z.literal('VND'),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED']),
  createdAt: z.iso.datetime(),
});

export const createdPaymentSchema = paymentSnapshotSchema.extend({
  paymentUrl: z.url(),
});

export const refundSnapshotSchema = paymentSnapshotSchema
  .pick({ paymentId: true, bookingReference: true, amountVnd: true })
  .extend({
    refundId: z.uuid(),
    method: z.enum(['MANUAL', 'MANUAL_SIMULATED']).optional(),
    status: z.literal('REFUNDED'),
    refundedAt: z.iso.datetime(),
  });

export const paymentFactSchema = z.strictObject({
  simulated: z.boolean().optional(),
  kind: z.enum(['CAPTURE', 'REFUND']),
  factId: z
    .uuid()
    .describe('Payment ID for a capture or refund ID for a refund. Deduplicate by kind and ID.'),
  occurredAt: z.iso.datetime(),
  amountVnd: z.int().positive().max(2147483647),
});

export const paymentFactsBatchRequestSchema = z.strictObject({
  bookingReferences: z
    .array(referenceSchema)
    .min(1)
    .max(100)
    .refine((refs) => new Set(refs).size === refs.length)
    .openapi({ uniqueItems: true }),
});

export const paymentFactsEntrySchema = z.strictObject({
  bookingReference: referenceSchema,
  facts: z
    .array(paymentFactSchema)
    .nullable()
    .describe('Empty for a known payment without a capture. Null for an unknown reference.'),
});

export const demoResultSchema = z.strictObject({
  outcome: z.enum(['RECORDED', 'REPLAY']),
});

const refundBodySchema = refund.omit({ paymentId: true });
// Embed Zod's UUID grammar without its outer anchors. Payment keys are lowercase.
const bookingUuidPattern = '(?![a-f0-9-]*[A-F])' + z.regexes.uuid().source.slice(1, -1);
export const createIdempotencyKeySchema = createKey.openapi({
  pattern: `^payment:booking:${bookingUuidPattern}$`,
  description:
    'payment:booking:<uuid>. Use the lowercase UUID matching bookingId in the request body.',
});
export const refundIdempotencyKeySchema = z
  .string()
  .refine((key) => attemptKey.safeParse(key).success)
  .openapi({
    pattern: `^refund:booking:${bookingUuidPattern}:attempt-[1-9][0-9]{0,9}$`,
    description:
      'Use the lowercase booking UUID associated with this payment. Attempt must be 1 through 2147483647 without leading zeros.',
  });

function json(schema) {
  return { 'application/json': { schema } };
}

export function okEnvelope(dataSchema) {
  return createSuccessResponseSchema(dataSchema)
    .strict()
    .extend({ meta: z.strictObject({ requestId: traceIdSchema }) });
}

export function registerPaymentsOpenApi(registry, { error } = {}) {
  const errorSchema = error ?? registry.register('ErrorResponse', errorResponseSchema);
  const validationErrorSchema = registry.register(
    'ValidationErrorResponse',
    validationErrorResponseSchema,
  );
  const paymentSnapshot = registry.register('PaymentSnapshot', paymentSnapshotSchema);
  const createdPayment = registry.register('CreatedPaymentSnapshot', createdPaymentSchema);
  const refundSnapshot = registry.register('RefundSnapshot', refundSnapshotSchema);
  const paymentFact = registry.register('PaymentFact', paymentFactSchema);
  const paymentFactsEntry = registry.register(
    'PaymentFactsEntry',
    paymentFactsEntrySchema.extend({
      facts: z
        .array(paymentFact)
        .nullable()
        .describe('Empty for a known payment without a capture. Null for an unknown reference.'),
    }),
  );
  const demoGrantData = registry.register('DemoGrantData', demoGrantResponse);
  const demoResultData = registry.register('DemoResultData', demoResultSchema);

  const failure = (description) => ({ description, content: json(errorSchema) });
  const validationFailure = (description) => ({
    description,
    content: json(validationErrorSchema),
  });

  registry.registerComponent('securitySchemes', 'coreApiKey', {
    type: 'apiKey',
    in: 'header',
    name: 'X-Api-Key',
    description: 'Internal Core-to-Payment API key (supports rotation).',
  });
  registry.registerComponent('securitySchemes', 'serviceBearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'Short-lived Ed25519 JWT (<= 60s) from core-service for audience payment-service with scope payments:facts:read.',
  });
  registry.registerComponent('securitySchemes', 'demoGrant', {
    type: 'http',
    scheme: 'bearer',
    description:
      'Short-lived payment-bound demo grant issued by /internal/payments/{paymentId}/demo-grant (development/test only, disabled in production).',
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/payments',
    operationId: 'createPayment',
    tags: ['Payments'],
    summary: 'Create a payment or replay an idempotent charge',
    description: 'Core-only internal endpoint protected by API key rotation and Idempotency-Key.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({
        'X-Request-Id': traceIdSchema,
        'Idempotency-Key': createIdempotencyKeySchema,
      }),
      body: { required: true, content: json(paymentCreationContract) },
    },
    responses: {
      200: { description: 'Idempotent replay', content: json(okEnvelope(createdPayment)) },
      201: { description: 'Payment created', content: json(okEnvelope(createdPayment)) },
      400: validationFailure('Malformed request, missing or invalid headers'),
      401: failure('Missing or invalid API key'),
      403: failure('Endpoint is not authorized for API-key service access'),
      409: failure(
        'Idempotency key conflict, booking mismatch or expired VNPAY checkout (PAYMENT_EXPIRED)',
      ),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Request body validation failed'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Payment service temporarily unavailable or VNPAY Sandbox disabled'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/internal/payments',
    operationId: 'lookupPaymentByBookingReference',
    tags: ['Payments'],
    summary: 'Look up a payment by booking reference',
    description: 'Core-only internal endpoint protected by API key rotation.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      query: bookingReferenceQuerySchema,
    },
    responses: {
      200: { description: 'Payment found', content: json(okEnvelope(paymentSnapshot)) },
      400: validationFailure('Invalid bookingReference query parameter or X-Request-Id'),
      401: failure('Missing or invalid API key'),
      403: failure('Endpoint is not authorized for API-key service access'),
      404: failure('Payment not found'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Payment service temporarily unavailable'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/internal/payments/{paymentId}',
    operationId: 'lookupPaymentById',
    tags: ['Payments'],
    summary: 'Look up a payment by payment ID',
    description: 'Core-only internal endpoint protected by API key rotation.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      params: paymentIdParamsSchema,
    },
    responses: {
      200: { description: 'Payment found', content: json(okEnvelope(paymentSnapshot)) },
      400: validationFailure('Invalid paymentId parameter or X-Request-Id'),
      401: failure('Missing or invalid API key'),
      403: failure('Endpoint is not authorized for API-key service access'),
      404: failure('Payment not found'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Payment service temporarily unavailable'),
    },
  });

  for (const method of ['get', 'post']) {
    registry.registerPath({
      method,
      path: '/internal/payments/{paymentId}/refund-review',
      operationId: method + 'PaymentRefundReview',
      tags: ['Payments'],
      summary: 'Inspect or resolve a VNPAY refund attempt',
      security: [{ coreApiKey: [] }],
      request: {
        headers: z.object({
          'Idempotency-Key': refundIdempotencyKeySchema,
          'X-Request-Id': traceIdSchema,
        }),
        params: paymentIdParamsSchema,
        ...(method === 'post' && { body: { required: true, content: json(reviewInput) } }),
      },
      responses: {
        200: { description: 'Review state', content: json(okEnvelope(reviewSnapshot)) },
        400: validationFailure('Invalid key'),
        403: failure('Forbidden'),
        429: failure('Rate limit exceeded'),
        500: failure('Internal server error'),
        ...(method === 'post' && { 413: failure('Payload too large') }),
        401: failure('Invalid API key'),
        404: failure('Missing payment'),
        409: failure('Attempt conflict'),
        422: validationFailure('Invalid decision'),
        503: failure('Unavailable'),
      },
    });
  }
  registry.registerPath({
    method: 'post',
    path: '/internal/payments/{paymentId}/refund',
    operationId: 'refundPayment',
    tags: ['Payments'],
    summary: 'Refund a captured payment',
    description: 'Core-only internal endpoint protected by API key rotation and Idempotency-Key.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({
        'X-Request-Id': traceIdSchema,
        'Idempotency-Key': refundIdempotencyKeySchema,
      }),
      params: paymentIdParamsSchema,
      body: { required: true, content: json(refundBodySchema) },
    },
    responses: {
      200: {
        description: 'Refund recorded or replayed',
        content: json(okEnvelope(refundSnapshot)),
      },
      400: validationFailure('Malformed request, missing or invalid headers or params'),
      401: failure('Missing or invalid API key'),
      403: failure('Endpoint is not authorized for API-key service access'),
      404: failure('Payment not found'),
      409: failure(
        'Idempotency conflict, mismatched booking, definite refund rejection or VNPAY refund requires manual review',
      ),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Request body validation failed'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Refund in progress or payment service temporarily unavailable'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/payments/facts/batch',
    operationId: 'batchPaymentFacts',
    tags: ['Payment Facts'],
    summary: 'Reconcile capture and refund facts by booking reference batch',
    description:
      'Core-only internal endpoint requiring Ed25519 JWT (<= 60s) with scope payments:facts:read.',
    security: [{ serviceBearer: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      body: { required: true, content: json(paymentFactsBatchRequestSchema) },
    },
    responses: {
      200: {
        description: 'One facts entry per requested booking reference',
        content: json(okEnvelope(z.array(paymentFactsEntry))),
      },
      400: validationFailure('Malformed request or invalid X-Request-Id'),
      401: failure('Missing, expired, or invalid service token'),
      403: failure('Service token scope or endpoint not authorized'),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Invalid booking reference batch'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
      503: failure('Payment service temporarily unavailable'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/payments/{paymentId}/demo-grant',
    operationId: 'issuePaymentDemoGrant',
    tags: ['Demo Payment'],
    summary: 'Issue a payment-bound demo grant (development/test only)',
    description:
      'Core-only development/test endpoint behind ENABLE_PAYMENT_DEMO_MODE. Disabled in production. Returns Cache-Control: no-store.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      params: demoParams,
      body: { required: false, content: json(demoGrantBody) },
    },
    responses: {
      200: {
        description: 'Payment-bound demo grant issued',
        content: json(okEnvelope(demoGrantData)),
      },
      400: validationFailure('Invalid request ID, query, or paymentId parameter'),
      401: failure('Invalid Core API key or authentication context'),
      403: failure('Endpoint not authorized for API-key service access'),
      404: failure('Payment not found or demo mode disabled'),
      409: failure('Payment expired or no longer pending'),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Unexpected request body fields'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/internal/payments/{paymentId}/mock-result',
    operationId: 'submitDemoPaymentResult',
    tags: ['Demo Payment'],
    summary: 'Simulate a payment outcome with a demo grant (development/test only)',
    description:
      'Core-only development/test endpoint behind ENABLE_PAYMENT_DEMO_MODE. Disabled in production. Requires both Core API key and payment-bound demo grant. Returns Cache-Control: no-store.',
    security: [{ coreApiKey: [], demoGrant: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': traceIdSchema }),
      params: demoParams,
      body: { required: true, content: json(demoBody) },
    },
    responses: {
      200: {
        description: 'Simulated outcome recorded or replayed',
        content: json(okEnvelope(demoResultData)),
      },
      400: validationFailure('Invalid request ID, query, or paymentId parameter'),
      401: failure('Invalid Core API key or missing/expired demo grant'),
      403: failure('Payment ID does not match demo grant or endpoint not authorized'),
      404: failure('Payment not found or demo mode disabled'),
      409: failure('Payment expired or conflicting outcome already recorded'),
      413: failure('Payload exceeds 1mb limit'),
      422: validationFailure('Invalid simulated result payload'),
      429: failure('Rate limit exceeded'),
      500: failure('Internal server error'),
    },
  });

  registerVnpayIpnOpenApi(registry, errorSchema);
}

export function registerVnpayIpnOpenApi(registry, error) {
  registry.registerPath({
    method: 'get',
    path: '/api/v1/payments/vnpay/ipn',
    operationId: 'notifyVnpayPayment',
    summary: 'Receive a signed VNPAY Sandbox notification',
    description:
      'Provider callback. Include every VNPAY-supplied signed field. The response uses the VNPAY protocol.',
    security: [],
    request: { query: vnpayIpnQuery },
    responses: {
      200: {
        description: 'VNPAY acknowledgement',
        content: { 'application/json': { schema: vnpayIpnResponse } },
      },
      404: {
        description: 'VNPAY Sandbox is disabled',
        content: { 'application/json': { schema: error } },
      },
      429: { description: 'Rate limited', content: { 'application/json': { schema: error } } },
    },
  });
}
