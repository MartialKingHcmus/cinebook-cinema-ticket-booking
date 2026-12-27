import {
  paymentCreationContract,
  registerVnpayIpnOpenApi,
} from '../src/modules/payments/payments.openapi.js';
import {
  demoParams,
  demoBody,
  demoGrantBody,
  demoGrantResponse,
} from '../src/modules/payments/demo.routes.js';
// Draft only. Keep out of runtime routes until provider and consumer approval.
import { isValidRequestId } from '@cinebook/contracts/request-context';
import { z } from 'zod';
import { refund } from '../src/modules/payments/ledger.schema.js';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';

const reference = z
  .string()
  .min(1)
  .max(16)
  .regex(/^[^\s]+$/);
const fact = z.strictObject({
  kind: z.enum(['CAPTURE', 'REFUND']),
  factId: z
    .uuid()
    .describe('Payment ID for a capture or refund ID for a refund. Deduplicate by kind and ID.'),
  occurredAt: z.iso.datetime(),
  amountVnd: z.int().positive().max(2147483647),
});
export const batch = z.strictObject({
  bookingReferences: z
    .array(reference)
    .min(1)
    .max(100)
    .refine((refs) => new Set(refs).size === refs.length)
    .openapi({ uniqueItems: true }),
});
const data = z.array(
  z.strictObject({
    bookingReference: reference,
    facts: z
      .array(fact)
      .nullable()
      .describe(
        'Empty for a known payment without a capture. Null for an unknown reference. Do not publish incomplete totals.',
      ),
  }),
);
const traceId = z
  .string()
  .refine((id) => isValidRequestId(id, { allowLegacyFormat: false }))
  .openapi({ format: 'uuid', description: 'UUIDv4 or UUIDv7 (M06.2).' });
export const success = createSuccessResponseSchema(data)
  .strict()
  .extend({ meta: z.strictObject({ requestId: traceId }) });
const json = (schema) => ({ 'application/json': { schema } });
const failure = (description) => ({ description, content: json(errorResponseSchema) });
const registry = new OpenAPIRegistry();
registry.registerComponent('securitySchemes', 'serviceBearer', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});
registry.registerPath({
  method: 'post',
  path: '/internal/payments/facts/batch',
  operationId: 'batchPaymentFacts',
  summary: 'Reconcile captures and refunds by booking reference',
  description:
    'Draft. Ed25519 token from core-service for payment-service. Scope payments:facts:read, lifetime at most 60 seconds.',
  security: [{ serviceBearer: [] }],
  request: {
    headers: z.object({ 'X-Request-Id': traceId }),
    body: { required: true, content: json(batch) },
  },
  responses: {
    200: { description: 'One entry per requested reference', content: json(success) },
    400: { description: 'Malformed request', content: json(validationErrorResponseSchema) },
    401: failure('Invalid service token'),
    422: { description: 'Invalid batch', content: json(validationErrorResponseSchema) },
    429: failure('Rate limited'),
    503: failure('Service unavailable'),
  },
});
registry.registerComponent('securitySchemes', 'coreApiKey', {
  type: 'apiKey',
  in: 'header',
  name: 'X-Api-Key',
});
const id = z.object({ paymentId: z.uuid() });
const view = z.strictObject({
  paymentId: z.uuid(),
  bookingReference: reference,
  amountVnd: z.int().positive().max(2147483647),
  currency: z.literal('VND'),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED']),
  createdAt: z.iso.datetime(),
});
const paid = view.extend({ paymentUrl: z.url() });
const refunded = view
  .pick({ paymentId: true, bookingReference: true, amountVnd: true })
  .extend({ refundId: z.uuid(), status: z.literal('REFUNDED'), refundedAt: z.iso.datetime() });
const entry = '/internal/payments';
const byId = entry + '/{paymentId}';
const inputs = [
  {
    operationId: 'createPayment',
    path: entry,
    body: paymentCreationContract,
    key: '^payment:booking:[a-f0-9-]{36}$',
    output: paid,
  },
  {
    operationId: 'findByBooking',
    path: entry,
    query: z.object({ bookingReference: reference }),
    output: view,
  },
  { operationId: 'findById', path: byId, params: id, output: view },
  {
    operationId: 'refundPayment',
    path: byId + '/refund',
    params: id,
    body: refund.omit({ paymentId: true }),
    key: '^refund:booking:[a-f0-9-]{36}:attempt-[1-9][0-9]{0,9}$',
    output: refunded,
  },
];
for (const { operationId, path, query, params, body, key, output } of inputs) {
  const ok = json(
    createSuccessResponseSchema(output).extend({ meta: z.strictObject({ requestId: traceId }) }),
  );
  registry.registerPath({
    operationId,
    path,
    method: body ? 'post' : 'get',
    summary: 'Draft ' + operationId,
    security: [{ coreApiKey: [] }],
    request: {
      params,
      query,
      headers: z.object({
        'X-Request-Id': traceId,
        ...(key ? { 'Idempotency-Key': z.string().regex(new RegExp(key)) } : {}),
      }),
      ...(body ? { body: { required: true, content: json(body) } } : {}),
    },
    responses: {
      200: { description: 'Result or replay', content: ok },
      ...(output === paid ? { 201: { description: 'Created', content: ok } } : {}),
      400: { description: 'Malformed request', content: json(validationErrorResponseSchema) },
      401: failure('Missing or invalid API key'),
      ...(output !== paid ? { 404: failure('Payment not found') } : {}),
      ...(body ? { 409: failure('Idempotency conflict or durable rejection') } : {}),
      422: { description: 'Validation failure', content: json(validationErrorResponseSchema) },
      429: failure('Rate limited'),
      503: failure('Unavailable'),
    },
  });
}
const demoError = registry.register('DemoError', errorResponseSchema);
const demoFailure = (description) => ({ description, content: json(demoError) });
registry.registerComponent('securitySchemes', 'demoGrant', {
  type: 'http',
  scheme: 'bearer',
  description:
    'Proposed short-lived demo-only credential bound to one payment, never enabled in production.',
});
registry.registerPath({
  method: 'post',
  path: '/internal/payments/{paymentId}/demo-grant',
  operationId: 'issuePaymentDemoGrant',
  summary:
    'Core only. Issue a demo grant for a pending payment until expiry or 15 minutes, whichever comes first.',
  security: [{ coreApiKey: [] }],
  request: {
    params: demoParams,
    headers: z.object({ 'X-Request-Id': traceId }),
    body: { required: false, content: json(demoGrantBody) },
  },
  responses: {
    200: {
      description: 'Payment-bound grant for Core only. Cache-Control: no-store.',
      content: json(
        createSuccessResponseSchema(demoGrantResponse).extend({
          meta: z.strictObject({ requestId: traceId }),
        }),
      ),
    },
    400: demoFailure('Invalid request ID, query or payment ID'),
    401: demoFailure('Invalid Core credentials'),
    403: demoFailure('Endpoint not authorized'),
    404: demoFailure('Missing payment or demo disabled'),
    409: demoFailure('Expired or non-pending payment'),
    422: demoFailure('Unexpected request body fields'),
    500: demoFailure('Unexpected error'),
  },
});
registry.registerPath({
  method: 'post',
  path: '/internal/payments/{paymentId}/mock-result',
  operationId: 'demoPaymentResult',
  summary: 'Core proxy only. Requires Core API key and a payment-bound demo grant.',
  security: [{ coreApiKey: [], demoGrant: [] }],
  request: {
    params: demoParams,
    headers: z.object({ 'X-Request-Id': traceId }),
    body: { required: true, content: json(demoBody) },
  },
  responses: {
    200: {
      description: 'Recorded or replayed result',
      content: json(
        createSuccessResponseSchema(z.strictObject({ outcome: z.enum(['RECORDED', 'REPLAY']) })),
      ),
    },
    400: demoFailure('Invalid parameters'),
    401: demoFailure('Invalid Core credentials or missing or expired grant'),
    403: demoFailure('Wrong payment'),
    404: demoFailure('Missing payment or demo disabled'),
    409: demoFailure('Expired or conflicting payment'),
    422: demoFailure('Invalid result'),
    500: demoFailure('Unexpected error'),
  },
});
registerVnpayIpnOpenApi(registry, errorResponseSchema);
export const draft = new OpenApiGeneratorV31(registry.definitions).generateDocument({
  openapi: '3.1.0',
  info: {
    title: 'Cinebook payment review only',
    description:
      'Historical draft. Use generated Payment OpenAPI for operation IDs and schemas, including lookupPaymentByBookingReference and submitDemoPaymentResult.',
    version: '0.1.0-draft',
  },
  servers: [{ url: '/' }],
});
