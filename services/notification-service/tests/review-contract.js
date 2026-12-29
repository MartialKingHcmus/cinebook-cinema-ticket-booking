// Draft only. Keep out of runtime routes until provider and consumer approval.
import { isValidRequestId } from '@cinebook/contracts/request-context';
import { z } from 'zod';
import {
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';

const id = z.uuid();
const baseStatus = z.strictObject({
  notificationId: id,
  attemptCount: z.int().nonnegative(),
});
const data = z.discriminatedUnion('status', [
  baseStatus.extend({ status: z.literal('QUEUED'), sentAt: z.null() }),
  baseStatus.extend({ status: z.literal('SENT'), sentAt: z.iso.datetime() }),
  baseStatus.extend({ status: z.literal('FAILED'), sentAt: z.null() }),
]);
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
  method: 'get',
  path: '/internal/notifications/{id}',
  operationId: 'getNotificationStatus',
  summary: 'Read the current delivery status after enqueue',
  description:
    'Draft. Ed25519 token from core-service for notification-service. Scope notifications:read, lifetime at most 60 seconds.',
  security: [{ serviceBearer: [] }],
  request: { headers: z.object({ 'X-Request-Id': traceId }), params: z.object({ id }) },
  responses: {
    200: { description: 'Current status without payload or recipient', content: json(success) },
    400: { description: 'Malformed request', content: json(validationErrorResponseSchema) },
    401: failure('Invalid service token'),
    404: failure('Notification not found'),
    429: failure('Rate limited'),
    503: failure('Service unavailable'),
  },
});
export const draft = new OpenApiGeneratorV31(registry.definitions).generateDocument({
  openapi: '3.1.0',
  info: {
    title: 'Cinebook notification review only',
    description:
      'Historical draft. Generated Notification OpenAPI supersedes these operation IDs and schemas.',
    version: '0.1.0-draft',
  },
  servers: [{ url: '/' }],
});
