import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { generateKeyPair, SignJWT } from 'jose';
import { it, expect } from 'vitest';
import { createRequestIdMiddleware } from '@cinebook/contracts/request-context';
import { validationErrorResponseSchema } from '@cinebook/contracts';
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
describePaymentDatabase('Payment HTTP contract candidate', (getDb) => {
  function client() {
    const app = express();
    app.use(createRequestIdMiddleware(), express.json());
    app.use(
      base,
      paymentRoutes({ db: getDb(), apiKey, publicKey, webOrigin: 'https://web.example.test' }),
    );
    return request(app);
  }
  it('rejects invalid API keys before validation', async () => {
    await client().post(base).send({}).expect(401);
  });
  it('requires tracing and idempotency headers', async () => {
    await client().post(base).set('X-Api-Key', apiKey).send(body).expect(400);
    await client().post(base).set(headers).send(body).expect(400);
  });
  it('rejects zero and arbitrary browser redirects', async () => {
    for (const patch of [{ amountVnd: 0 }, { returnUrl: 'https://other.example.test' }]) {
      const res = await client()
        .post(base)
        .set(headers)
        .set('Idempotency-Key', key)
        .send({ ...body, ...patch })
        .expect(422);
      validationErrorResponseSchema.parse(res.body);
    }
  });
  it('creates, finds, refunds and replays a single payment', async () => {
    const make = () => client().post(base).set(headers).set('Idempotency-Key', key).send(body);
    const created = await make().expect(201);
    const { paymentId } = created.body.data;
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
    const path = base + '/' + paymentId;
    const found = await client().get(path).set(headers).expect(200);
    const lookup = await client()
      .get(base)
      .set(headers)
      .query({ bookingReference: body.bookingReference })
      .expect(200);
    expect(lookup.body).toEqual(found.body);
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
    expect((await post().expect(200)).body).toEqual(result.body);
  });
  it('rejects API keys alone for facts', async () => {
    await client()
      .post(base + '/facts/batch')
      .set(headers)
      .send({})
      .expect(401);
  });
  it('accepts the scoped Ed25519 credential for facts', async () => {
    const pendingId = randomUUID();
    const pendingRef = 'CBKEMPTY01';
    await client()
      .post(base)
      .set(headers)
      .set('Idempotency-Key', 'payment:booking:' + pendingId)
      .send({ ...body, bookingId: pendingId, bookingReference: pendingRef })
      .expect(201);
    const token = await new SignJWT({ scope: 'payments:facts:read' })
      .setIssuer('core-service')
      .setAudience('payment-service')
      .setIssuedAt()
      .setExpirationTime('45s')
      .setProtectedHeader({ alg: 'EdDSA' })
      .sign(privateKey);
    const res = await client()
      .post(base + '/facts/batch')
      .set('X-Request-Id', requestId)
      .auth(token, { type: 'bearer' })
      .send({ bookingReferences: ['unknown', pendingRef] })
      .expect(200);
    success.parse(res.body);
    expect(res.body.data).toEqual([
      { bookingReference: 'unknown', facts: null },
      { bookingReference: pendingRef, facts: [] },
    ]);
  });
  it('does not expose the simulator', async () => {
    await client()
      .post(base + '/' + randomUUID() + '/mock-result')
      .set(headers)
      .expect(404);
  });
  it('does not permit lookup by id in a query', async () => {
    await client().get(base).query({ paymentId: randomUUID() }).set(headers).expect(400);
  });
});
