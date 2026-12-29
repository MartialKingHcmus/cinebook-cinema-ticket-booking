import refundSamples from '../../../docs/api-contracts/examples/refund-emails.json';
import {
  okEnvelope,
  notificationEnqueueDataSchema,
} from '../src/modules/notifications/notifications.openapi.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import request from 'supertest';
import { generateKeyPair, SignJWT } from 'jose';
import { it, expect } from 'vitest';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import { createApp } from '../src/app.js';
import { notificationRoutes } from '../src/modules/notifications/notifications.routes.js';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { success } from './review-contract.js';

const { M02 } = createRequire(import.meta.url)(
  '../../../docs/api-contracts/examples/merge-readiness-examples.json',
);
const { privateKey, publicKey } = await generateKeyPair('EdDSA');
const sign = (
  scope,
  { audience = 'notification-service', issuer = 'core-service', expiresIn = '45s' } = {},
) =>
  new SignJWT({ scope })
    .setAudience(audience)
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .setProtectedHeader({ alg: 'EdDSA' })
    .sign(privateKey);

const base = '/internal/notifications';
const send = 'notifications:send';
const read = 'notifications:read';
const requestId = randomUUID();
const webOrigin = 'https://web.example.test';
const ring = () => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });

export function httpCases(getDb) {
  const keys = { payload: ring(), fingerprint: ring() };

  function client(dbOverride) {
    const db = dbOverride ?? getDb();
    const internalRouter = express.Router();
    internalRouter.use('/notifications', notificationRoutes({ db, publicKey, keys, webOrigin }));
    const app = createApp({
      database: db,
      settings: { webOrigin },
      internalRouter,
    });
    return request(app);
  }

  const { body, headers } = M02.ticket.request;
  const post = (token, key = headers['Idempotency-Key']) =>
    client()
      .post(base + '/email')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .set('X-Request-Id', requestId);

  it.each(Object.values(refundSamples))(
    'accepts a refund only with its own key and immutable payload',
    async (sample) => {
      await seed(getDb());
      const token = await sign(send);
      const key = sample.request.headers['Idempotency-Key'];
      const message = sample.request.body;
      await post(token).send(message).expect(400);
      await post(token, key)
        .send({ ...message, payload: { ...message.payload, tickets: [] } })
        .expect(422);
      const first = await post(token, key).send(message).expect(202);
      const replay = await post(token, key).send(message).expect(202);
      expect(replay.body.data).toEqual(first.body.data);
      const conflict = await post(token, key)
        .send({ ...message, payload: { ...message.payload, refundedAmountVnd: 1 } })
        .expect(409);
      expect(conflict.body.error.code).toBe(sample.conflict.body.error.code);
    },
  );
  it('requires send scope and valid audience/lifetime before processing a message', async () => {
    for (const token of [
      await sign(read),
      await sign(send, { audience: 'payment-service' }),
      await sign(send, { expiresIn: '90s' }),
    ]) {
      const res = await post(token).send(body).expect(401);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.error.code).toBe('INVALID_SERVICE_TOKEN');
      expect(res.body.error.requestId).not.toBe(requestId);
      errorResponseSchema.parse(res.body);
    }
  });

  it('does not accept send credentials to read status', async () => {
    const res = await client()
      .get(base + '/' + randomUUID())
      .auth(await sign(send), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.error.code).toBe('INVALID_SERVICE_TOKEN');
    expect(res.body.error.requestId).not.toBe(requestId);
  });

  it('rejects a malformed idempotency key and malformed JSON payloads', async () => {
    const res = await post(await sign(send), 'bad')
      .send(body)
      .expect(400);
    expect(res.headers['cache-control']).toBe('no-store');
    validationErrorResponseSchema.parse(res.body);

    const badJson = await client()
      .post(base + '/email')
      .auth(await sign(send), { type: 'bearer' })
      .set('Idempotency-Key', headers['Idempotency-Key'])
      .set('X-Request-Id', requestId)
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);
    expect(badJson.headers['cache-control']).toBe('no-store');
    errorResponseSchema.parse(badJson.body);
  });

  it('rejects a malformed body without exposing PII or sensitive tokens', async () => {
    const res = await post(await sign(send))
      .send({ ...body, recipientEmail: 'invalid-address' })
      .expect(422);
    expect(res.headers['cache-control']).toBe('no-store');
    validationErrorResponseSchema.parse(res.body);
    expect(res.text.includes('invalid-address')).toBe(false);
  });

  it('never acknowledges unavailable templates', async () => {
    const res = await post(await sign(send))
      .send(body)
      .expect(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.error.code).toBe('TEMPLATE_UNAVAILABLE');
    errorResponseSchema.parse(res.body);
  });

  it('replays the original ack, isolates resend keys, rejects changed recipients, and serves a minimal status', async () => {
    await seed(getDb());
    const token = await sign(send);
    const res = await post(token).send(body).expect(202);
    expect(okEnvelope(notificationEnqueueDataSchema).parse(res.body)).toEqual(res.body);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.meta.requestId).toBe(requestId);
    expect(res.headers['x-request-id']).toBe(requestId);
    expect((await post(token).send(body).expect(202)).body).toEqual(res.body);

    const conflict = await post(token)
      .send({ ...body, recipientName: 'Changed' })
      .expect(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(conflict.headers['cache-control']).toBe('no-store');

    const ids = await getDb()('notification_messages')
      .where({ idempotency_key: headers['Idempotency-Key'] })
      .pluck('id');
    expect(ids).toEqual([res.body.data.notificationId]);

    const replayRequestId = randomUUID();
    const replay = await post(token).set('X-Request-Id', replayRequestId).send(body).expect(202);
    expect(replay.body.data).toEqual(res.body.data);
    expect(replay.body.meta.requestId).toBe(replayRequestId);
    expect(replay.headers['x-request-id']).toBe(replayRequestId);

    const bookingId = headers['Idempotency-Key'].split(':')[2];
    const resendKey = 'notify:booking-resend:' + bookingId + ':1';
    const resend = await post(token, resendKey).send(body).expect(202);
    expect(resend.body.data.notificationId).not.toBe(res.body.data.notificationId);
    expect(resend.body.data.idempotencyKey).toBe(resendKey);

    const result = await client()
      .get(base + '/' + res.body.data.notificationId)
      .auth(await sign(read), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    success.parse(result.body);
    expect(result.body.data).toEqual({
      notificationId: res.body.data.notificationId,
      status: 'QUEUED',
      attemptCount: 0,
      sentAt: null,
    });
  });

  it('enforces origin and expiry rules for Auth emails without leaking secret URLs', async () => {
    await seed(getDb());
    const token = await sign(send);
    const future = new Date(Date.now() + 600_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const verifyId = randomUUID();

    const validVerify = await post(token, 'notify:verify-email:' + verifyId)
      .send({
        templateCode: 'VERIFY_EMAIL',
        recipientEmail: 'customer@example.test',
        recipientName: 'Nguyen Van A',
        payload: {
          actionUrl: webOrigin + '/verify-email?token=verify_secret_token',
          expiresAt: future,
        },
      })
      .expect(202);
    expect(validVerify.body.data.status).toBe('QUEUED');

    const status = await client()
      .get(base + '/' + validVerify.body.data.notificationId)
      .auth(await sign(read), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(200);
    expect(status.text).not.toContain('customer@example.test');
    expect(status.text).not.toContain('verify_secret_token');

    const expiredReset = await post(token, 'notify:password-reset:' + randomUUID())
      .send({
        templateCode: 'PASSWORD_RESET',
        recipientEmail: 'customer@example.test',
        recipientName: 'Nguyen Van A',
        payload: {
          actionUrl: webOrigin + '/reset-password?token=expired_secret_token',
          expiresAt: past,
        },
      })
      .expect(422);
    validationErrorResponseSchema.parse(expiredReset.body);
    expect(expiredReset.text).not.toContain('expired_secret_token');

    const crossOrigin = await post(token, 'notify:verify-email:' + randomUUID())
      .send({
        templateCode: 'VERIFY_EMAIL',
        recipientEmail: 'customer@example.test',
        recipientName: 'Nguyen Van A',
        payload: {
          actionUrl: 'https://evil.example.test/verify-email?token=phish_secret',
          expiresAt: future,
        },
      })
      .expect(422);
    validationErrorResponseSchema.parse(crossOrigin.body);
    expect(crossOrigin.text).not.toContain('phish_secret');
  });

  it('rejects invalid notification IDs with 400 and reports missing IDs with 404', async () => {
    const readToken = await sign(read);

    const invalidParam = await client()
      .get(base + '/not-a-uuid')
      .auth(readToken, { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(400);
    expect(invalidParam.headers['cache-control']).toBe('no-store');
    validationErrorResponseSchema.parse(invalidParam.body);

    const missing = await client()
      .get(base + '/' + randomUUID())
      .auth(readToken, { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(404);
    expect(missing.headers['cache-control']).toBe('no-store');
    expect(missing.body.error.code).toBe('NOTIFICATION_NOT_FOUND');
    errorResponseSchema.parse(missing.body);
  });

  it('requires a fresh trace for trusted callers', async () => {
    const res = await client()
      .get(base + '/' + randomUUID())
      .auth(await sign(read), { type: 'bearer' })
      .expect(400);
    validationErrorResponseSchema.parse(res.body);
  });

  it('maps unexpected status persistence errors to sanitized 503 responses', async () => {
    const failingDb = () => {
      throw new Error('pg://secret_notify:secret_pw@127.0.0.1/notification_db');
    };
    failingDb.raw = async () => {
      throw new Error('pg://secret_notify:secret_pw@127.0.0.1/notification_db');
    };
    const res = await client(failingDb)
      .get(base + '/' + randomUUID())
      .auth(await sign(read), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.text).not.toContain('secret_pw');
    errorResponseSchema.parse(res.body);
  });
}
