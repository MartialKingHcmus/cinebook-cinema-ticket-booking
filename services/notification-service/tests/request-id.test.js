import { Writable } from 'node:stream';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  UNMATCHED_ROUTE,
  createServiceLoggerOptions,
  createTraceHeaders,
  createTrustedInternalRequestIdMiddleware,
  getRequestId,
} from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_UUID_V7 = '01937651-8f2a-7c10-9a11-445566778899';
const VALID_LEGACY = 'req_ntf_fixture_01';
const settings = { webOrigin: 'http://localhost:5173' };

function createLogCapture() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  return {
    logger: pino(createServiceLoggerOptions({ service: 'notification', level: 'info' }), stream),
    raw: () => chunks.join(''),
    logs: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

function createFixtureRouter({ allowLegacyFormat } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.headers.authorization !== 'Bearer fixture-svc-token') {
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'Unauthorized', requestId: req.id },
      });
    }
    req.internalAuth = { authenticated: true };
    return next();
  });
  const opts = { requireHeader: true };
  if (allowLegacyFormat !== undefined) {
    opts.allowLegacyFormat = allowLegacyFormat;
  }
  router.use(createTrustedInternalRequestIdMiddleware(opts));
  router.get('/notifications/:notificationId', (req, res) => {
    req.log.info(
      {
        templateCode: 'VERIFY_EMAIL',
        recipientName: 'Ntf Recipient',
        recipientEmail: 'ntf@example.com',
        actionUrl: 'https://cinebook.local/verify?token=ntf-action-tok',
        payloadCiphertext: 'ntf-cipher-secret',
        nested: {
          level2: {
            recipientName: 'Nested Ntf Recipient',
            payloadCiphertext: 'ntf-l2-cipher',
            safeField: 'ntf-ok',
          },
        },
      },
      'notification probe handled',
    );
    return res.json({
      data: {
        contextId: getRequestId(),
        propagated: createTraceHeaders()['X-Request-Id'],
      },
      meta: { requestId: req.id },
    });
  });
  router.get('/boom/:refId', (_req, _res, next) => {
    const err = new Error('smtp failed recipientEmail=ntf-boom@example.com secret=smtp_pw');
    err.code = 'ETIMEDOUT';
    err.status = 504;
    next(err);
  });
  return router;
}

describe('Notification M06.2 request ID, safe logging & trust boundaries', () => {
  it('logs route templates, fallback <unmatched>, and safe error metadata on malformed JSON and /ready failures', async () => {
    const capture = createLogCapture();
    const app = createApp({
      database: {
        raw: async () => {
          const err = new Error('postgres://ntfuser:ntfsecret@127.0.0.1:5432/ntf');
          err.code = '28P01';
          throw err;
        },
      },
      settings,
      logger: capture.logger,
      internalRouter: createFixtureRouter(),
    });

    const health = await request(app)
      .get('/health?token=ntf-health-secret')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', 'untrusted-public-id')
      .expect(200);
    expect(health.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(health.body.meta.requestId).toBe(health.headers['x-request-id']);
    expect(health.headers['access-control-expose-headers']).toContain('X-Request-Id');

    const malformed = await request(app)
      .post('/missing/secret_ntf_path')
      .set('Content-Type', 'application/json')
      .send('{"actionUrl":"https://cinebook.local/reset?t=ntf-malformed-tok", bad')
      .expect(400);
    expect(malformed.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(malformed.body.error.requestId).toBe(malformed.headers['x-request-id']);

    const ready = await request(app).get('/ready').expect(503);
    expect(ready.headers['x-request-id']).toMatch(UUID_V4_REGEX);

    const raw = capture.raw();
    for (const secret of [
      'untrusted-public-id',
      'ntf-health-secret',
      'secret_ntf_path',
      'ntf-malformed-tok',
      'ntfsecret',
    ]) {
      expect(raw).not.toContain(secret);
    }

    const logs = capture.logs();
    const malformedLog = logs.find(
      (l) => l.requestId === malformed.headers['x-request-id'] && l.msg === 'request failed',
    );
    expect(malformedLog.err).toEqual({
      type: 'SyntaxError',
      errorType: 'entity.parse.failed',
      status: 400,
    });
    expect(
      logs.some(
        (l) =>
          l.requestId === malformed.headers['x-request-id'] &&
          l.req?.route === UNMATCHED_ROUTE &&
          l.req?.url === undefined,
      ),
    ).toBe(true);
    expect(
      logs.find(
        (l) => l.requestId === ready.headers['x-request-id'] && l.msg === 'database not ready',
      ).err,
    ).toEqual({ type: 'Error', code: '28P01' });
  });

  it('defaults to UUIDv4/v7 only, redacts sensitive fields, logs safe templates, and opts in to legacy IDs explicitly', async () => {
    const capture = createLogCapture();
    const app = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter: createFixtureRouter(),
    });

    const ok = await request(app)
      .get('/internal/notifications/secret_ntf_id_123')
      .set('Authorization', 'Bearer fixture-svc-token')
      .set('X-Request-Id', VALID_UUID_V7)
      .expect(200);
    expect(ok.headers['x-request-id']).toBe(VALID_UUID_V7);
    expect(ok.body.data).toEqual({ contextId: VALID_UUID_V7, propagated: VALID_UUID_V7 });

    const legacyRejected = await request(app)
      .get('/internal/notifications/secret_ntf_id_123')
      .set('Authorization', 'Bearer fixture-svc-token')
      .set('X-Request-Id', VALID_LEGACY)
      .expect(400);
    expect(legacyRejected.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(legacyRejected.body.error.code).toBe('INVALID_REQUEST');

    await request(app)
      .get('/internal/boom/secret_ntf_ref_999')
      .set('Authorization', 'Bearer fixture-svc-token')
      .set('X-Request-Id', VALID_UUID_V7)
      .expect(500);

    const raw = capture.raw();
    for (const secret of [
      'fixture-svc-token',
      VALID_LEGACY,
      'secret_ntf_id_123',
      'secret_ntf_ref_999',
      'Ntf Recipient',
      'ntf@example.com',
      'ntf-action-tok',
      'ntf-cipher-secret',
      'Nested Ntf Recipient',
      'ntf-l2-cipher',
      'ntf-boom@example.com',
      'smtp_pw',
    ]) {
      expect(raw).not.toContain(secret);
    }

    const logs = capture.logs();
    expect(
      logs.some(
        (l) =>
          l.requestId === VALID_UUID_V7 &&
          l.req?.route === '/internal/notifications/:notificationId' &&
          l.req?.url === undefined,
      ),
    ).toBe(true);
    const handlerLog = logs.find(
      (l) => l.requestId === VALID_UUID_V7 && l.msg === 'notification probe handled',
    );
    expect(handlerLog.templateCode).toBe('VERIFY_EMAIL');
    expect(handlerLog.nested.level2.safeField).toBe('ntf-ok');
    expect(
      logs.find((l) => l.requestId === VALID_UUID_V7 && l.msg === 'request failed').err,
    ).toEqual({ type: 'Error', code: 'ETIMEDOUT', status: 504 });

    const optInApp = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter: createFixtureRouter({ allowLegacyFormat: true }),
    });
    const legacyOk = await request(optInApp)
      .get('/internal/notifications/id_ok')
      .set('Authorization', 'Bearer fixture-svc-token')
      .set('X-Request-Id', VALID_LEGACY)
      .expect(200);
    expect(legacyOk.headers['x-request-id']).toBe(VALID_LEGACY);
  });

  it('emits one canonical Request ID in completion logs without stale reqId for trusted success, error, untrusted, and concurrent requests', async () => {
    const capture = createLogCapture();
    const internalRouter = express.Router();
    internalRouter.use((req, res, next) => {
      if (req.headers.authorization !== 'Bearer fixture-svc-token') {
        return res.status(401).json({
          error: { code: 'UNAUTHENTICATED', message: 'Unauthorized', requestId: req.id },
        });
      }
      req.internalAuth = { authenticated: true };
      return next();
    });
    internalRouter.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));
    internalRouter.get('/canonical-ok', async (req, res) => {
      await new Promise((r) => setTimeout(r, 15));
      return res.json({ data: { ok: true }, meta: { requestId: req.id } });
    });
    internalRouter.get('/canonical-err', async (_req, _res, next) => {
      await new Promise((r) => setTimeout(r, 10));
      const err = new Error('notification boom secret=ntf_canon_secret');
      err.code = 'ETIMEDOUT';
      next(err);
    });

    const app = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter,
    });

    const okId = '11111111-1111-4111-8111-111111111111';
    const errId = '22222222-2222-4222-8222-222222222222';
    const spoofId = '33333333-3333-4333-8333-333333333333';

    const [okRes, errRes, pubRes] = await Promise.all([
      request(app)
        .get('/internal/canonical-ok')
        .set('Authorization', 'Bearer fixture-svc-token')
        .set('Cookie', 'session=ntf_canon_cookie')
        .set('X-Request-Id', okId),
      request(app)
        .get('/internal/canonical-err')
        .set('Authorization', 'Bearer fixture-svc-token')
        .set('X-Api-Key', 'ntf_canon_api_key')
        .set('X-Request-Id', errId),
      request(app)
        .post('/health')
        .set('Content-Type', 'application/json')
        .set('X-Request-Id', spoofId)
        .send({ token: 'ntf_canon_body_token' }),
    ]);

    expect(okRes.status).toBe(200);
    expect(errRes.status).toBe(500);
    expect(okRes.headers['x-request-id']).toBe(okId);
    expect(okRes.body.meta.requestId).toBe(okId);
    expect(errRes.headers['x-request-id']).toBe(errId);
    expect(errRes.body.error.requestId).toBe(errId);
    const pubId = pubRes.headers['x-request-id'];
    expect(pubId).toMatch(UUID_V4_REGEX);
    expect(pubId).not.toBe(spoofId);

    const raw = capture.raw();
    for (const secret of [
      spoofId,
      'fixture-svc-token',
      'ntf_canon_secret',
      'ntf_canon_cookie',
      'ntf_canon_api_key',
      'ntf_canon_body_token',
    ]) {
      expect(raw).not.toContain(secret);
    }

    const logs = capture.logs();
    const okCompletion = logs.find((l) => l.msg === 'request completed' && l.requestId === okId);
    const errCompletion = logs.find((l) => l.msg === 'request errored' && l.requestId === errId);
    const pubCompletion = logs.find((l) => l.msg === 'request completed' && l.requestId === pubId);

    for (const [entry, expectedId] of [
      [okCompletion, okId],
      [errCompletion, errId],
      [pubCompletion, pubId],
    ]) {
      expect(entry).toBeDefined();
      expect(entry.reqId).toBeUndefined();
      expect(entry.requestId).toBe(expectedId);
      expect(entry.req?.id).toBe(expectedId);
      expect(entry.res?.requestId).toBe(expectedId);
    }
  });
});
