import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express from 'express';
import request from 'supertest';
import { generateKeyPair, SignJWT } from 'jose';
import { it, expect } from 'vitest';
import { createRequestIdMiddleware } from '@cinebook/contracts/request-context';
import { validationErrorResponseSchema } from '@cinebook/contracts';
import { notificationRoutes } from '../src/modules/notifications/notifications.routes.js';
import { seed } from '../src/db/seeds/01_tv5_notification_templates.js';
import { success } from './review-contract.js';

const { M02 } = createRequire(import.meta.url)(
  '../../../docs/api-contracts/examples/merge-readiness-examples.json',
);
const { privateKey, publicKey } = await generateKeyPair('EdDSA');
const sign = (scope) =>
  new SignJWT({ scope })
    .setAudience('notification-service')
    .setIssuer('core-service')
    .setIssuedAt()
    .setExpirationTime('45s')
    .setProtectedHeader({ alg: 'EdDSA' })
    .sign(privateKey);
const base = '/internal/notifications';
const send = 'notifications:send';
const read = 'notifications:read';
const requestId = randomUUID();
const ring = () => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });
export function httpCases(getDb) {
  function client() {
    const app = express();
    app.use(createRequestIdMiddleware(), express.json());
    app.use(
      base,
      notificationRoutes({ db: getDb(), publicKey, keys, webOrigin: 'https://web.example.test' }),
    );
    return request(app);
  }
  const keys = { payload: ring(), fingerprint: ring() };
  const { body, headers } = M02.ticket.request;
  const post = (token, key = headers['Idempotency-Key']) =>
    client()
      .post(base + '/email')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .set('X-Request-Id', requestId);
  it('requires send scope before processing a message', async () => {
    const res = await post(await sign(read))
      .send(body)
      .expect(401);
    expect(res.body.error.requestId).not.toBe(requestId);
  });
  it('does not accept send credentials to read status', async () => {
    await client()
      .get(base + '/' + randomUUID())
      .auth(await sign(send), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(401);
  });
  it('rejects a malformed idempotency key', async () => {
    const res = await post(await sign(send), 'bad')
      .send(body)
      .expect(400);
    validationErrorResponseSchema.parse(res.body);
  });
  it('rejects a malformed body without exposing PII', async () => {
    const res = await post(await sign(send))
      .send({ ...body, recipientEmail: 'invalid-address' })
      .expect(422);
    validationErrorResponseSchema.parse(res.body);
    expect(res.text.includes('invalid-address')).toBe(false);
  });
  it('never acknowledges unavailable templates', async () => {
    await post(await sign(send))
      .send(body)
      .expect(503);
  });
  it('replays the original ack, rejects changed recipients, and serves a minimal status', async () => {
    await seed(getDb());
    const token = await sign(send);
    const res = await post(token).send(body).expect(202);
    expect(res.body.meta.requestId).toBe(requestId);
    expect(res.headers['x-request-id']).toBe(requestId);
    expect((await post(token).send(body).expect(202)).body).toEqual(res.body);
    await post(token)
      .send({ ...body, recipientName: 'Changed' })
      .expect(409);
    const ids = await getDb()('notification_messages')
      .where({ idempotency_key: headers['Idempotency-Key'] })
      .pluck('id');
    expect(ids).toEqual([res.body.data.notificationId]);
    const replayRequestId = randomUUID();
    const replay = await post(token).set('X-Request-Id', replayRequestId).send(body).expect(202);
    expect(replay.body.data).toEqual(res.body.data);
    expect(replay.body.meta.requestId).toBe(replayRequestId);
    expect(replay.headers['x-request-id']).toBe(replayRequestId);
    const result = await client()
      .get(base + '/' + res.body.data.notificationId)
      .auth(await sign(read), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(200);
    success.parse(result.body);
    expect(result.body.data).toEqual({
      notificationId: res.body.data.notificationId,
      status: 'QUEUED',
      attemptCount: 0,
      sentAt: null,
    });
  });
  it('reports missing IDs without recipient details', async () => {
    await client()
      .get(base + '/' + randomUUID())
      .auth(await sign(read), { type: 'bearer' })
      .set('X-Request-Id', requestId)
      .expect(404);
  });
  it('requires a fresh trace for trusted callers', async () => {
    await client()
      .get(base + '/' + randomUUID())
      .auth(await sign(read), { type: 'bearer' })
      .expect(400);
  });
}
