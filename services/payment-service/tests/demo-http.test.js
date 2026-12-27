import { createRequireApiKeyMiddleware } from '../src/shared/service-auth.js';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { once } from 'node:events';
import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  DEMO_GRANT_PURPOSE,
  MAX_DEMO_GRANT_TTL_MS,
  createDemoGrantToken,
  createDemoGrantVerifier,
} from '../src/modules/payments/demo-grant.js';
import { createDemoRouter } from '../src/modules/payments/demo.routes.js';
import { createPayment } from '../src/modules/payments/ledger.service.js';
import { describePaymentDatabase } from './payment-database.js';

const origin = 'https://web.example.test';
const demoSecret = 'demo_grant_secret_must_be_32_chars_min!';
const otherSecret = 'other_demo_secret_must_be_32_chars_min!';

const apiKey = randomUUID();
const requireCore = createRequireApiKeyMiddleware({
  apiKey,
  allowedEndpoints: [{ method: 'POST', pattern: /^\/internal\/payments\/[^/]+\/mock-result$/ }],
});
function buildApp(options) {
  const internalRouter = Router();
  internalRouter.use('/payments', createDemoRouter({ requireCore, ...options }));
  return createApp({ database: options.db, settings: { webOrigin: origin }, internalRouter });
}

function client(options) {
  return request
    .agent(buildApp(options))
    .set('X-Api-Key', apiKey)
    .set('X-Request-Id', randomUUID());
}

const path = (id) => '/internal/payments/' + id + '/mock-result';

describe('demo-grant helper', () => {
  it('round-trips a valid payment-bound HMAC token and rejects tampering, wrong secrets, and expiry', () => {
    const paymentId = randomUUID().toLowerCase();
    const now = Date.parse('2026-12-25T10:00:00.000Z');
    const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();
    const token = createDemoGrantToken({ paymentId, expiresAt, secret: demoSecret, now });
    const verify = createDemoGrantVerifier({ secret: demoSecret, clock: () => now });
    expect(verify(token)).toEqual({ paymentId, expiresAt });

    // Tampered payload
    const [prefix, payloadB64, sig] = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        purpose: DEMO_GRANT_PURPOSE,
        paymentId: randomUUID().toLowerCase(),
        expiresAt,
      }),
    ).toString('base64url');
    expect(verify(`${prefix}.${tamperedPayload}.${sig}`)).toBeNull();

    // Tampered signature
    const badSig = sig[0] === '0' ? '1' + sig.slice(1) : '0' + sig.slice(1);
    expect(verify(`${prefix}.${payloadB64}.${badSig}`)).toBeNull();

    // Wrong secret
    const wrongVerify = createDemoGrantVerifier({ secret: otherSecret, clock: () => now });
    expect(wrongVerify(token)).toBeNull();

    // Malformed tokens
    for (const bad of ['', null, undefined, 'v2.abc.def', 'v1.notjson.' + sig]) {
      expect(verify(bad)).toBeNull();
    }

    // Expired token
    const expiredVerify = createDemoGrantVerifier({
      secret: demoSecret,
      clock: () => Date.parse(expiresAt),
    });
    expect(expiredVerify(token)).toBeNull();
  });

  it('rejects production environment, weak secrets, and invalid TTLs', () => {
    const paymentId = randomUUID();
    const now = Date.now();
    const validExpiry = new Date(now + 60_000).toISOString();

    for (const secret of ['', 'too-short', ' '.repeat(32), ' ' + demoSecret]) {
      expect(() =>
        createDemoGrantToken({ paymentId, expiresAt: validExpiry, secret, now }),
      ).toThrow();
      expect(() => createDemoGrantVerifier({ secret })).toThrow();
    }
    expect(() =>
      createDemoGrantToken({
        paymentId,
        expiresAt: validExpiry,
        secret: demoSecret,
        nodeEnv: 'production',
        now,
      }),
    ).toThrow();
    expect(() => createDemoGrantVerifier({ secret: demoSecret, nodeEnv: 'production' })).toThrow();
    expect(() =>
      createDemoGrantToken({
        paymentId,
        expiresAt: new Date(now - 1000).toISOString(),
        secret: demoSecret,
        now,
      }),
    ).toThrow();
    expect(() =>
      createDemoGrantToken({
        paymentId,
        expiresAt: new Date(now + MAX_DEMO_GRANT_TTL_MS + 1000).toISOString(),
        secret: demoSecret,
        now,
      }),
    ).toThrow();
  });
});

it('does not expose the simulator by default or in production', async () => {
  for (const options of [{}, { enabled: true, nodeEnv: 'production' }]) {
    await client(options).post(path(randomUUID())).send({}).expect(404);
  }
  expect(() =>
    createDemoRouter({ enabled: true, nodeEnv: 'test', verifyGrant: () => null }),
  ).toThrow('Core authentication');
  expect(() => createDemoRouter({ enabled: true, nodeEnv: 'test' })).toThrow('verifier');
});

describePaymentDatabase('demo grant HTTP endpoint', (getDb) => {
  it('enforces scoped HMAC grants, validation, IDOR protection, and idempotent event recording', async () => {
    const db = getDb();
    const bookingId = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const {
      data: { paymentId },
    } = await createPayment(
      db,
      { bookingId, bookingReference: 'CBKDEMO1', currency: 'VND', amountVnd: 95000, expiresAt },
      'payment:booking:' + bookingId,
      origin,
    );
    const verifyGrant = createDemoGrantVerifier({ secret: demoSecret });
    const token = createDemoGrantToken({ paymentId, expiresAt, secret: demoSecret });
    const api = client({ db, enabled: true, nodeEnv: 'test', verifyGrant });
    const submit = (body, id = paymentId, auth = token) =>
      api.post(path(id)).auth(auth, { type: 'bearer' }).send(body);
    const result = { status: 'SUCCEEDED' };

    for (const value of [null, 'wrong']) {
      const direct = request(buildApp({ db, enabled: true, nodeEnv: 'test', verifyGrant })).post(
        path(paymentId),
      );
      if (value) direct.set('X-Api-Key', value);
      await direct.auth(token, { type: 'bearer' }).send(result).expect(401);
    }
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(0);

    await request(buildApp({ db, enabled: true, nodeEnv: 'test', verifyGrant }))
      .post(path(paymentId))
      .set('X-Api-Key', apiKey)
      .auth(token, { type: 'bearer' })
      .send(result)
      .expect(400);
    // Missing / malformed Authorization -> 401 no-store
    const noAuth = await api.post(path(paymentId)).send(result).expect(401);
    expect(noAuth.headers['cache-control']).toBe('no-store');
    await submit(result, paymentId, 'not-a-valid-token').expect(401);

    // Cross-payment IDOR -> 403
    await submit(result, randomUUID()).expect(403);

    // Invalid path param and unexpected query param -> 400
    await submit(result, 'not-a-uuid').expect(400);
    await api
      .post(path(paymentId))
      .query({ foo: 'bar' })
      .auth(token, { type: 'bearer' })
      .send(result)
      .expect(400);

    // Invalid body fields -> 422
    await submit({ ...result, amountVnd: 1 }).expect(422);
    await submit({ status: 'REFUNDED' }).expect(422);

    // Record once, replay returns REPLAY, conflicting status returns 409
    const ok = await submit(result).expect(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body.data).toEqual({ outcome: 'RECORDED' });
    expect((await submit(result).expect(200)).body.data).toEqual({ outcome: 'REPLAY' });
    await submit({ status: 'FAILED' }).expect(409);
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(1);
  });

  it('rejects duplicate Authorization headers and fails closed when verifier throws', async () => {
    const db = getDb();
    const paymentId = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const token = createDemoGrantToken({ paymentId, expiresAt, secret: demoSecret });
    const app = buildApp({
      db,
      enabled: true,
      nodeEnv: 'test',
      verifyGrant: createDemoGrantVerifier({ secret: demoSecret }),
    });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const payload = JSON.stringify({ status: 'SUCCEEDED' });
      const rawResponse = await new Promise((resolve, reject) => {
        const socket = net.connect(server.address().port, '127.0.0.1');
        const chunks = [];
        socket.on('error', reject);
        socket.on('data', (chunk) => chunks.push(chunk));
        socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        socket.on('connect', () => {
          socket.write(
            [
              `POST ${path(paymentId)} HTTP/1.1`,
              'Host: 127.0.0.1',
              'X-Api-Key: ' + apiKey,
              'X-Request-Id: ' + randomUUID(),
              'Content-Type: application/json',
              `Content-Length: ${Buffer.byteLength(payload)}`,
              `Authorization: Bearer ${token}`,
              `Authorization: Bearer ${token}`,
              'Connection: close',
              '',
              payload,
            ].join('\r\n'),
          );
        });
      });
      const statusLine = rawResponse.split('\r\n', 1)[0];
      expect(statusLine).toMatch(/^HTTP\/1\.1 401 /);
      expect(rawResponse.toLowerCase()).toContain('cache-control: no-store');
    } finally {
      server.close();
      server.closeAllConnections();
    }

    const throwingApi = client({
      db,
      enabled: true,
      nodeEnv: 'test',
      verifyGrant: async () => {
        throw new Error('verifier_secret_failure');
      },
    });
    const thrownRes = await throwingApi
      .post(path(paymentId))
      .auth(token, { type: 'bearer' })
      .send({ status: 'SUCCEEDED' })
      .expect(401);
    expect(thrownRes.text).not.toContain('verifier_secret_failure');
    expect(thrownRes.headers['cache-control']).toBe('no-store');
  });

  it('returns 404 for unknown payment and 409 PAYMENT_EXPIRED without emitting events', async () => {
    const db = getDb();
    const verifyGrant = createDemoGrantVerifier({ secret: demoSecret });
    const api = client({ db, enabled: true, nodeEnv: 'test', verifyGrant });
    const unknownId = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const unknownToken = createDemoGrantToken({
      paymentId: unknownId,
      expiresAt,
      secret: demoSecret,
    });
    const notFoundRes = await api
      .post(path(unknownId))
      .auth(unknownToken, { type: 'bearer' })
      .send({ status: 'SUCCEEDED' })
      .expect(404);
    expect(notFoundRes.body.error.code).toBe('PAYMENT_NOT_FOUND');

    const bookingId = randomUUID();
    const {
      data: { paymentId },
    } = await createPayment(
      db,
      {
        bookingId,
        bookingReference: 'CBKEXP01',
        currency: 'VND',
        amountVnd: 95000,
        expiresAt,
      },
      'payment:booking:' + bookingId,
      origin,
    );
    await db('payment_transactions')
      .where({ id: paymentId })
      .update({ expires_at: new Date(Date.now() - 5000) });
    const token = createDemoGrantToken({ paymentId, expiresAt, secret: demoSecret });
    const expiredRes = await api
      .post(path(paymentId))
      .auth(token, { type: 'bearer' })
      .send({ status: 'SUCCEEDED' })
      .expect(409);
    expect(expiredRes.body.error.code).toBe('PAYMENT_EXPIRED');
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(0);
  });
});

const grantPath = (id) => '/internal/payments/' + id + '/demo-grant';
const grantOptions = { enabled: true, nodeEnv: 'test', apiKey, demoSecret };

it('disables issuance unless explicitly configured in development or test', async () => {
  for (const options of [
    { ...grantOptions, enabled: false },
    { ...grantOptions, nodeEnv: 'production' },
    { ...grantOptions, nodeEnv: 'staging' },
    { enabled: true, verifyGrant: () => null },
  ]) {
    await client(options).post(grantPath(randomUUID())).expect(404);
  }
  expect(() => buildApp({ ...grantOptions, demoSecret: 'short' })).toThrow();
  expect(() => buildApp({ ...grantOptions, apiKey: undefined })).toThrow();
  expect(() => buildApp({ ...grantOptions, demoSecret: apiKey })).toThrow();
  expect(() => buildApp({ ...grantOptions, previousApiKey: demoSecret })).toThrow();
});

it('checks canonical Core identity, request ID and server-owned fields before reading payment', async () => {
  const route = grantPath(randomUUID());
  const raw = () => request(buildApp(grantOptions)).post(route);
  await raw().set('X-Request-Id', randomUUID()).expect(401);
  await raw().set('X-Api-Key', 'wrong').expect(401);
  await raw().set('X-Api-Key', apiKey).expect(400);
  await raw().set('X-Api-Key', apiKey).set('X-Request-Id', 'invalid').expect(400);
  const api = client(grantOptions);
  await api.post(grantPath('bad')).expect(400);
  await api.post(route + '?ttl=900').expect(400);
  await api.post(route).send({ expiresAt: new Date().toISOString() }).expect(422);
});

describePaymentDatabase('Core demo-grant issuance', (getDb) => {
  async function pending(expiresAt) {
    const bookingId = randomUUID();
    const { data } = await createPayment(
      getDb(),
      {
        bookingId,
        bookingReference: 'CBK' + bookingId.slice(0, 8).toUpperCase(),
        currency: 'VND',
        amountVnd: 95000,
        expiresAt,
      },
      'payment:booking:' + bookingId,
      origin,
    );
    return data.paymentId;
  }
  it('issues a bound grant with no side effects, consumed by mock-result only for that payment', async () => {
    const db = getDb();
    const api = client({ ...grantOptions, db });
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const paymentId = await pending(expiresAt);
    const requestId = randomUUID();
    const response = await api
      .post(grantPath(paymentId))
      .set('X-Request-Id', requestId)
      .send({})
      .expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.meta.requestId).toBe(requestId);
    const { demoGrant } = response.body.data;
    expect(response.body.data).toEqual({ paymentId, expiresAt, demoGrant: expect.any(String) });
    expect(createDemoGrantVerifier({ secret: demoSecret })(demoGrant)).toEqual({
      paymentId,
      expiresAt,
    });
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(0);
    const deliveriesBefore = await db('webhook_deliveries');
    expect(deliveriesBefore).toHaveLength(0);
    const submit = (id) =>
      api.post(path(id)).auth(demoGrant, { type: 'bearer' }).send({ status: 'SUCCEEDED' });
    await submit(randomUUID()).expect(403);
    await submit(paymentId).expect(200);
    await submit(paymentId).expect(200);
    expect(await db('payment_events').where({ transaction_id: paymentId })).toHaveLength(1);
    expect(await db('webhook_deliveries')).toHaveLength(1);
    const terminal = await api.post(grantPath(paymentId)).expect(409);
    expect(terminal.body.error.code).toBe('PAYMENT_CONFLICT');
  });
  it('caps grant lifetime and rejects absent or expired payments', async () => {
    const db = getDb();
    const api = client({ ...grantOptions, db });
    await api.post(grantPath(randomUUID())).expect(404);
    const paymentId = await pending(new Date(Date.now() + 60000).toISOString());
    // Normal holds are shorter than the grant limit. Seed a longer window only to test the cap.
    await db('payment_transactions')
      .where({ id: paymentId })
      .update({ expires_at: new Date(Date.now() + 3600000) });
    const now = async () => (await db.raw('select clock_timestamp() as now')).rows[0].now.getTime();
    const before = await now();
    const { body } = await api.post(grantPath(paymentId)).expect(200);
    const limit = Date.parse(body.data.expiresAt);
    expect(limit).toBeGreaterThanOrEqual(before + MAX_DEMO_GRANT_TTL_MS);
    expect(limit).toBeLessThanOrEqual((await now()) + MAX_DEMO_GRANT_TTL_MS);
    await db('payment_transactions')
      .where({ id: paymentId })
      .update({ expires_at: new Date(0) });
    const expired = await api.post(grantPath(paymentId)).expect(409);
    expect(expired.body.error.code).toBe('PAYMENT_EXPIRED');
  });
});
