// Draft only. Keep out of runtime routes until provider and consumer approval.
import { isValidRequestId } from '@cinebook/contracts/request-context';
import { z } from 'zod';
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
export const draft = new OpenApiGeneratorV31(registry.definitions).generateDocument({
  openapi: '3.1.0',
  info: { title: 'Cinebook payment review only', version: '0.1.0-draft' },
  servers: [{ url: '/' }],
});
