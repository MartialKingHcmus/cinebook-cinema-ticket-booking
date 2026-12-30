import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import { payment as reviewFixture } from '../../../docs/api-contracts/examples/tv5-review.json';
import grantFixture from '../../../docs/api-contracts/examples/tv5-demo-grant.json';
import { createApp } from '../src/app.js';
import { createOpenApi } from '../src/shared/openapi.js';
import { demoGrantResponse } from '../src/modules/payments/demo.routes.js';
import {
  createIdempotencyKeySchema,
  refundIdempotencyKeySchema,
  paymentFactsBatchRequestSchema,
  paymentFactsEntrySchema,
  paymentSnapshotSchema,
} from '../src/modules/payments/payments.openapi.js';

const settings = { webOrigin: 'http://localhost:5173' };

function flattenOperations(doc) {
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );
}

describe('Payment OpenAPI 3.1 contract', () => {
  const doc = createOpenApi();

  it('checks booking UUIDs and PostgreSQL refund attempt limits', () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const invalid = '-'.repeat(36);
    expect(createIdempotencyKeySchema.safeParse('payment:booking:' + id).success).toBe(true);
    expect(createIdempotencyKeySchema.safeParse('payment:booking:' + invalid).success).toBe(false);
    const prefix = 'refund:booking:' + id + ':attempt-';
    expect(refundIdempotencyKeySchema.parse(prefix + '2147483647')).toBe(prefix + '2147483647');
    for (const suffix of ['0', '01', '2147483648']) {
      expect(refundIdempotencyKeySchema.safeParse(prefix + suffix).success).toBe(false);
    }
    expect(
      refundIdempotencyKeySchema.safeParse('refund:booking:' + invalid + ':attempt-1').success,
    ).toBe(false);
  });

  const operations = flattenOperations(doc);

  it('serves the exact generated document from GET /openapi.json', async () => {
    const app = createApp({ database: { raw: async () => {} }, settings });
    const response = await request(app).get('/openapi.json').expect(200);
    expect(response.body).toEqual(JSON.parse(JSON.stringify(doc)));
  });

  it('registers all twelve runtime operations with expected security schemes and headers', () => {
    expect(operations).toHaveLength(12);
    const byId = Object.fromEntries(operations.map((op) => [op.operation.operationId, op]));
    expect(Object.keys(byId).sort()).toEqual(
      [
        'batchPaymentFacts',
        'createPayment',
        'getHealth',
        'getReady',
        'issuePaymentDemoGrant',
        'lookupPaymentByBookingReference',
        'lookupPaymentById',
        'notifyVnpayPayment',
        'refundPayment',
        'getPaymentRefundReview',
        'postPaymentRefundReview',
        'submitDemoPaymentResult',
      ].sort(),
    );

    expect(doc.components.securitySchemes).toMatchObject({
      coreApiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
      serviceBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      demoGrant: { type: 'http', scheme: 'bearer' },
    });

    expect(byId.notifyVnpayPayment).toMatchObject({
      method: 'get',
      path: '/api/v1/payments/vnpay/ipn',
      operation: { security: [] },
    });
    expect(byId.notifyVnpayPayment.operation.parameters).toContainEqual(
      expect.objectContaining({ name: 'vnp_SecureHash', in: 'query', required: true }),
    );
    expect(byId.createPayment.operation.responses[409].description).toContain('PAYMENT_EXPIRED');
    expect(byId.createPayment.operation.security).toEqual([{ coreApiKey: [] }]);
    expect(byId.lookupPaymentByBookingReference.operation.security).toEqual([{ coreApiKey: [] }]);
    expect(byId.lookupPaymentById.operation.security).toEqual([{ coreApiKey: [] }]);
    expect(byId.refundPayment.operation.security).toEqual([{ coreApiKey: [] }]);
    expect(byId.batchPaymentFacts.operation.security).toEqual([{ serviceBearer: [] }]);
    expect(byId.issuePaymentDemoGrant.operation.security).toEqual([{ coreApiKey: [] }]);
    expect(byId.submitDemoPaymentResult.operation.security).toEqual([
      { coreApiKey: [], demoGrant: [] },
    ]);

    for (const opId of [
      'createPayment',
      'lookupPaymentByBookingReference',
      'lookupPaymentById',
      'refundPayment',
      'getPaymentRefundReview',
      'postPaymentRefundReview',
      'batchPaymentFacts',
      'issuePaymentDemoGrant',
      'submitDemoPaymentResult',
    ]) {
      const headers = byId[opId].operation.parameters.filter((p) => p.in === 'header');
      expect(headers).toContainEqual(
        expect.objectContaining({ name: 'X-Request-Id', required: true }),
      );
      if (
        opId === 'createPayment' ||
        opId === 'refundPayment' ||
        opId.endsWith('PaymentRefundReview')
      ) {
        expect(headers).toContainEqual(
          expect.objectContaining({ name: 'Idempotency-Key', required: true }),
        );
      }
    }
  });

  it('declares validation and infrastructure error envelopes on internal endpoints', () => {
    for (const { method, path, operation } of operations) {
      if (!path.startsWith('/internal/')) continue;
      for (const status of [400]) {
        expect(operation.responses[status]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ValidationErrorResponse',
        });
      }
      for (const status of [401, 403, 429, 500]) {
        expect(operation.responses[status]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
      }
      if (method === 'post') {
        expect(operation.responses[413]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
        expect(operation.responses[422]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ValidationErrorResponse',
        });
      }
    }
    expect(doc.paths['/internal/payments/{paymentId}/demo-grant'].post.description).toMatch(
      /disabled in production/i,
    );
    expect(doc.paths['/internal/payments/{paymentId}/mock-result'].post.description).toMatch(
      /disabled in production/i,
    );
  });

  it('validates published Payment review and demo-grant fixtures against OpenAPI schemas', () => {
    const req = paymentFactsBatchRequestSchema.parse(reviewFixture.request);
    expect(req.bookingReferences).toHaveLength(3);
    for (const entry of reviewFixture.success.data) {
      expect(paymentFactsEntrySchema.parse(entry)).toEqual(entry);
    }
    expect(demoGrantResponse.parse(grantFixture.success.data)).toEqual(grantFixture.success.data);
    expect(errorResponseSchema.parse(grantFixture.expired)).toEqual(grantFixture.expired);
    expect(
      paymentSnapshotSchema.safeParse({
        paymentId: grantFixture.success.data.paymentId,
        bookingReference: 'CBK9F4K2M8',
        amountVnd: 115000,
        currency: 'VND',
        status: 'PENDING',
        createdAt: '2026-12-26T10:00:00.000Z',
        extraField: true,
      }).success,
    ).toBe(false);
  });

  it('matches actual malformed JSON (400) and payload-limit (413) runtime envelopes', async () => {
    const app = createApp({ database: { raw: async () => {} }, settings });
    const malformed = await request(app)
      .post('/internal/payments')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(malformed.status).toBe(400);
    expect(validationErrorResponseSchema.parse(malformed.body)).toEqual(malformed.body);

    const oversized = await request(app)
      .post('/internal/payments')
      .send({ description: 'x'.repeat(1024 * 1024 + 1) });
    expect(oversized.status).toBe(413);
    expect(errorResponseSchema.parse(oversized.body)).toEqual(oversized.body);
  });
});
