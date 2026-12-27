import { okEnvelope, createdPaymentSchema } from '../src/modules/payments/payments.openapi.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { generateKeyPair, SignJWT } from 'jose';
import { it, expect } from 'vitest';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import { createApp } from '../src/app.js';
import { paymentRoutes } from '../src/modules/payments/payments.routes.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { describePaymentDatabase } from './payment-database.js';
import { success } from './review-contract.js';

const { privateKey, publicKey } = await generateKeyPair('EdDSA');
const apiKey = randomUUID();
const requestId = randomUUID();
const headers = { 'X-Request-Id': requestId, 'X-Api-Key': apiKey };
const bookingId = randomUUID();
const body = {
  bookingReference: 'CBK9F4K2M8',
  bookingId,
  amountVnd: 95000,
  currency: 'VND',
  expiresAt: new Date(Date.now() + 420000).toISOString(),
};
const key = 'payment:booking:' + bookingId;
const base = '/internal/payments';
const webOrigin = 'https://web.example.test';

async function signFactsToken({
  scope = 'payments:facts:read',
  audience = 'payment-service',
  issuer = 'core-service',
  expiresIn = '45s',
} = {}) {
  return new SignJWT({ scope })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .setProtectedHeader({ alg: 'EdDSA' })
    .sign(privateKey);
}

describePaymentDatabase('Payment HTTP contract candidate', (getDb) => {
  function client(dbOverride) {
    const db = dbOverride ?? getDb();
    const internalRouter = express.Router();
    internalRouter.use('/payments', paymentRoutes({ db, apiKey, publicKey, webOrigin }));
    const app = createApp({
      database: db,
      settings: { webOrigin },
      internalRouter,
    });
    return request(app);
  }

  it('rejects invalid API keys before validation and does not adopt untrusted requestId', async () => {
    const res = await client().post(base).set('X-Request-Id', requestId).send({}).expect(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.error.code).toBe('INVALID_API_KEY');
    expect(res.body.error.requestId).not.toBe(requestId);
    errorResponseSchema.parse(res.body);
  });

  it('requires valid tracing and idempotency headers before creating payments', async () => {
    const noTrace = await client().post(base).set('X-Api-Key', apiKey).send(body).expect(400);
    validationErrorResponseSchema.parse(noTrace.body);

    const noKey = await client().post(base).set(headers).send(body).expect(400);
    validationErrorResponseSchema.parse(noKey.body);

    const badKey = await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', 'not-a-valid-key')
      .send(body)
      .expect(400);
    validationErrorResponseSchema.parse(badKey.body);

    const mismatchedKey = await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', 'payment:booking:' + randomUUID())
      .send(body)
      .expect(400);
    validationErrorResponseSchema.parse(mismatchedKey.body);
  });

  it('rejects zero, unknown currency, and arbitrary browser redirects with safe 422 details', async () => {
    for (const patch of [
      { amountVnd: 0 },
      { currency: 'USD' },
      { returnUrl: 'https://other.example.test' },
    ]) {
      const res = await client()
        .post(base)
        .set(headers)
        .set('Idempotency-Key', key)
        .send({ ...body, ...patch })
        .expect(422);
      expect(res.headers['cache-control']).toBe('no-store');
      validationErrorResponseSchema.parse(res.body);
      expect(res.text).not.toContain('https://other.example.test');
    }
  });

  it('returns 400 on malformed JSON payloads via canonical error middleware', async () => {
    const res = await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', key)
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);
    expect(res.headers['cache-control']).toBe('no-store');
    errorResponseSchema.parse(res.body);
  });

  it('creates, finds, refunds and replays a single payment', async () => {
    const make = () => client().post(base).set(headers).set('Idempotency-Key', key).send(body);
    const created = await make().expect(201);
    expect(okEnvelope(createdPaymentSchema).parse(created.body)).toEqual(created.body);
    const { paymentId } = created.body.data;
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.body.meta.requestId).toBe(requestId);
    expect(created.headers['x-request-id']).toBe(requestId);
    expect((await make().expect(200)).body).toEqual(created.body);

    const conflict = await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', key)
      .send({ ...body, amountVnd: body.amountVnd + 1 })
      .expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(conflict.headers['cache-control']).toBe('no-store');

    const path = base + '/' + paymentId;
    const found = await client().get(path).set(headers).expect(200);
    const lookup = await client()
      .get(base)
      .set(headers)
      .query({ bookingReference: body.bookingReference })
      .expect(200);
    expect(lookup.body).toEqual(found.body);

    // Refunding a PENDING payment is rejected with conflict
    const pendingRefund = await client()
      .post(path + '/refund')
      .set(headers)
      .set('Idempotency-Key', 'refund:booking:' + bookingId + ':attempt-1')
      .send({
        bookingReference: body.bookingReference,
        amountVnd: 95000,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      })
      .expect(409);
    expect(pendingRefund.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    await simulatePayment(getDb(), { paymentId, status: 'SUCCEEDED' });
    const post = () =>
      client()
        .post(path + '/refund')
        .set(headers)
        .set('Idempotency-Key', 'refund:booking:' + bookingId + ':attempt-1')
        .send({
          bookingReference: body.bookingReference,
          amountVnd: 95000,
          reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
        });
    const result = await post().expect(200);
    expect(result.body.data.status).toBe('REFUNDED');
    expect(result.headers['cache-control']).toBe('no-store');
    expect((await post().expect(200)).body).toEqual(result.body);

    // Replay same refund key with modified payload is rejected
    const refundConflict = await client()
      .post(path + '/refund')
      .set(headers)
      .set('Idempotency-Key', 'refund:booking:' + bookingId + ':attempt-1')
      .send({
        bookingReference: body.bookingReference,
        amountVnd: 95000,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      })
      .expect(409);
    expect(refundConflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('rejects invalid path parameters, query parameters and missing payments properly', async () => {
    const badParam = await client()
      .get(base + '/not-a-uuid')
      .set(headers)
      .expect(400);
    validationErrorResponseSchema.parse(badParam.body);

    const missingById = await client()
      .get(base + '/' + randomUUID())
      .set(headers)
      .expect(404);
    expect(missingById.body.error.code).toBe('PAYMENT_NOT_FOUND');

    const missingByRef = await client()
      .get(base)
      .query({ bookingReference: 'CBKMISSING1' })
      .set(headers)
      .expect(404);
    expect(missingByRef.body.error.code).toBe('PAYMENT_NOT_FOUND');

    const badRefundParam = await client()
      .post(base + '/not-a-uuid/refund')
      .set(headers)
      .set('Idempotency-Key', 'refund:booking:' + bookingId + ':attempt-1')
      .send({
        bookingReference: body.bookingReference,
        amountVnd: 95000,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      })
      .expect(400);
    validationErrorResponseSchema.parse(badRefundParam.body);

    const badRefundBody = await client()
      .post(base + '/' + randomUUID() + '/refund')
      .set(headers)
      .set('Idempotency-Key', 'refund:booking:' + bookingId + ':attempt-1')
      .send({
        bookingReference: body.bookingReference,
        amountVnd: -10,
        reason: 'UNKNOWN_REASON',
      })
      .expect(422);
    validationErrorResponseSchema.parse(badRefundBody.body);
  });

  it('rejects API keys and invalid service tokens for facts batch', async () => {
    await client()
      .post(base + '/facts/batch')
      .set(headers)
      .send({ bookingReferences: ['CBK00001'] })
      .expect(401);

    for (const token of [
      await signFactsToken({ scope: 'notifications:send' }),
      await signFactsToken({ audience: 'notification-service' }),
      await signFactsToken({ expiresIn: '90s' }),
    ]) {
      const res = await client()
        .post(base + '/facts/batch')
        .set('X-Request-Id', requestId)
        .auth(token, { type: 'bearer' })
        .send({ bookingReferences: ['CBK00001'] })
        .expect(401);
      expect(res.body.error.code).toBe('INVALID_SERVICE_TOKEN');
      expect(res.body.error.requestId).not.toBe(requestId);
    }
  });

  it('returns capture and refund facts together and distinguishes pending vs unknown references', async () => {
    const refundedBookingId = randomUUID();
    const refundedRef = 'CBKREF0001';
    const createdRefunded = await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', 'payment:booking:' + refundedBookingId)
      .send({ ...body, bookingId: refundedBookingId, bookingReference: refundedRef })
      .expect(201);
    const refundedPaymentId = createdRefunded.body.data.paymentId;
    await simulatePayment(getDb(), { paymentId: refundedPaymentId, status: 'SUCCEEDED' });
    const refundRes = await client()
      .post(base + '/' + refundedPaymentId + '/refund')
      .set(headers)
      .set('Idempotency-Key', 'refund:booking:' + refundedBookingId + ':attempt-1')
      .send({
        bookingReference: refundedRef,
        amountVnd: body.amountVnd,
        reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      })
      .expect(200);

    const pendingId = randomUUID();
    const pendingRef = 'CBKEMPTY01';
    await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', 'payment:booking:' + pendingId)
      .send({ ...body, bookingId: pendingId, bookingReference: pendingRef })
      .expect(201);

    const token = await signFactsToken();
    const invalidBatch = await client()
      .post(base + '/facts/batch')
      .set('X-Request-Id', requestId)
      .auth(token, { type: 'bearer' })
      .send({ bookingReferences: ['DUP', 'DUP'] })
      .expect(422);
    validationErrorResponseSchema.parse(invalidBatch.body);

    const res = await client()
      .post(base + '/facts/batch')
      .set('X-Request-Id', requestId)
      .auth(token, { type: 'bearer' })
      .send({ bookingReferences: ['unknown', pendingRef, refundedRef] })
      .expect(200);
    success.parse(res.body);
    expect(res.body.data[0]).toEqual({ bookingReference: 'unknown', facts: null });
    expect(res.body.data[1]).toEqual({ bookingReference: pendingRef, facts: [] });
    expect(res.body.data[2].bookingReference).toBe(refundedRef);
    expect(res.body.data[2].facts).toHaveLength(2);
    expect(res.body.data[2].facts[0]).toMatchObject({
      kind: 'CAPTURE',
      factId: refundedPaymentId,
      amountVnd: body.amountVnd,
    });
    expect(res.body.data[2].facts[1]).toEqual({
      kind: 'REFUND',
      factId: refundRes.body.data.refundId,
      amountVnd: body.amountVnd,
      occurredAt: refundRes.body.data.refundedAt,
    });
  });

  it('does not expose the simulator', async () => {
    const res = await client()
      .post(base + '/' + randomUUID() + '/mock-result')
      .set(headers)
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('does not permit lookup by id, empty value, or extra parameters in a query', async () => {
    for (const query of [
      { paymentId: randomUUID() },
      { bookingReference: '' },
      { bookingReference: 'CBK9F4K2M8', extra: '1' },
    ]) {
      const res = await client().get(base).query(query).set(headers).expect(400);
      validationErrorResponseSchema.parse(res.body);
    }
  });

  it('maps unexpected persistence failures to sanitized 503 responses without leaking internals', async () => {
    const failingDb = () => {
      throw new Error('pg://secret_user:secret_pass@127.0.0.1/payment_db');
    };
    failingDb.raw = async () => {
      throw new Error('pg://secret_user:secret_pass@127.0.0.1/payment_db');
    };
    const res = await client(failingDb)
      .get(base + '/' + randomUUID())
      .set(headers)
      .expect(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.text).not.toContain('secret_pass');
    expect(res.text).not.toContain('secret_user');
    errorResponseSchema.parse(res.body);
  });
});
