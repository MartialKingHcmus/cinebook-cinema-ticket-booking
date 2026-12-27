import {
  createSuccessResponseSchema,
  healthResponseSchema,
  readyResponseSchema,
  errorResponseSchema,
} from '@cinebook/contracts';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';

import { z } from 'zod';
import { creation } from '../modules/payments/ledger.schema.js';
import { vnpayIpnQuery } from '../modules/payments/vnpay.js';
import { vnpayIpnResponse } from '../modules/payments/vnpay.routes.js';

export const paymentCreationContract = creation.openapi({
  description:
    'Omit both provider and customerIp for MOCK. VNPAY Sandbox requires a trusted IPv4 or IPv6 address and at least 5000 VND.',
  dependentRequired: { provider: ['customerIp'], customerIp: ['provider'] },
  if: { properties: { provider: { type: 'string', const: 'VNPAY' } }, required: ['provider'] },
  then: { properties: { amountVnd: { type: 'integer', minimum: 5000 } } },
});

function registerVnpayPaths(registry, error) {
  registry.registerComponent('securitySchemes', 'coreApiKey', {
    type: 'apiKey',
    in: 'header',
    name: 'X-Api-Key',
  });
  const payment = createSuccessResponseSchema(
    z.object({
      paymentId: z.uuid(),
      bookingReference: z.string(),
      amountVnd: z.int().positive(),
      currency: z.literal('VND'),
      status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED']),
      createdAt: z.iso.datetime(),
      paymentUrl: z.url(),
    }),
  );
  const request = { 'application/json': { schema: paymentCreationContract } };
  const response = { 'application/json': { schema: payment } };
  registry.registerPath({
    method: 'post',
    path: '/internal/payments',
    operationId: 'createPayment',
    summary: 'Create a payment or return its idempotent checkout URL',
    description:
      'Core can opt in to VNPAY Sandbox with provider VNPAY and a trusted customerIp. Omit both fields for Mock.',
    security: [{ coreApiKey: [] }],
    request: {
      headers: z.object({ 'X-Request-Id': z.uuid(), 'Idempotency-Key': z.string() }),
      body: { required: true, content: request },
    },
    responses: {
      200: { description: 'Existing payment', content: response },
      201: { description: 'Payment created', content: response },
      ...Object.fromEntries(
        [
          [400, 'Invalid request'],
          [401, 'Invalid API key'],
          [409, 'Conflict or expired payment'],
          [422, 'Validation failed'],
          [429, 'Rate limited'],
          [503, 'Provider unavailable'],
        ].map(([code, description]) => [
          code,
          { description, content: { 'application/json': { schema: error } } },
        ]),
      ),
    },
  });
  registerVnpayIpnOpenApi(registry, error);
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

export function createOpenApi() {
  const registry = new OpenAPIRegistry();
  const health = registry.register('HealthResponse', healthResponseSchema);
  const ready = registry.register('ReadyResponse', readyResponseSchema);
  const error = registry.register('ErrorResponse', errorResponseSchema);
  registry.registerPath({
    method: 'get',
    path: '/health',
    operationId: 'getHealth',
    security: [],
    summary: 'Process health',
    responses: {
      200: { description: 'Process is alive', content: { 'application/json': { schema: health } } },
      429: { description: 'Rate limit', content: { 'application/json': { schema: error } } },
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/ready',
    operationId: 'getReady',
    security: [],
    summary: 'Database readiness',
    responses: {
      200: {
        description: 'Database is reachable',
        content: { 'application/json': { schema: ready } },
      },
      503: {
        description: 'Database unavailable',
        content: { 'application/json': { schema: error } },
      },
      429: { description: 'Rate limit', content: { 'application/json': { schema: error } } },
    },
  });
  registerVnpayPaths(registry, error);
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Cinebook Payment Service',
      version: '0.1.0',
    },
    servers: [{ url: '/' }],
  });
}
