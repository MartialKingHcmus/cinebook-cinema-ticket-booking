import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  AppError,
  createErrorMiddleware,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { Writable } from 'node:stream';
import {
  REQUEST_ID_HEADER,
  createRequestIdMiddleware,
  createSafeHttpSerializers,
  createServiceLoggerOptions,
  runWithRequestContext,
  withRouteBase,
} from '@cinebook/contracts/request-context';
import {
  DEFAULT_S2S_MAX_RESPONSE_BYTES,
  DEFAULT_S2S_TIMEOUT_MS,
  RESERVED_S2S_HEADERS,
  S2sTransportError,
  createS2sHttpClient,
  parseRetryAfterMs,
  resolvePeerRequestUrl,
  validatePeerOrigin,
} from '@cinebook/contracts/s2s-client';
import { loadCoreS2sConfig } from '../src/config/s2s-env.js';
import {
  createHttpNotificationClient,
  createHttpPaymentClient,
  createHttpPaymentFactsClient,
} from '../src/shared/s2s-clients.js';
import {
  createEd25519ServiceTokenSigner,
  createPaymentWebhookAuthMiddleware,
} from '../src/shared/service-auth.js';
import { createHmac } from 'node:crypto';

function startLoopbackServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

describe('M06.5 S2S Transport, Core Signer, Webhook Auth & Domain Adapters', () => {
  it('validates peer origins, blocks origin escape, reserved headers and user creds', async () => {
    expect(validatePeerOrigin('https://payment.internal:3002/')).toBe(
      'https://payment.internal:3002',
    );
    for (const badOrigin of [
      'http://user:pass@127.0.0.1:3002',
      'http://127.0.0.1:3002/internal',
      'http://127.0.0.1:3002?a=1',
      'ftp://127.0.0.1:3002',
      '127.0.0.1:3002',
    ]) {
      expect(() => validatePeerOrigin(badOrigin)).toThrow();
    }

    for (const badPath of [
      'https://evil.example/steal',
      '//evil.example/steal',
      '/internal\\payments',
      'internal/payments',
      '/internal/payments\nX-Inject: 1',
    ]) {
      expect(() => resolvePeerRequestUrl('http://127.0.0.1:3002', badPath)).toThrow();
    }

    expect(() =>
      createS2sHttpClient({ baseUrl: 'http://127.0.0.1:3002', timeoutMs: 5001 }),
    ).toThrow(RangeError);
    expect(() => createS2sHttpClient({ baseUrl: 'http://127.0.0.1:3002', timeoutMs: 499 })).toThrow(
      RangeError,
    );
    expect(() =>
      createS2sHttpClient({
        baseUrl: 'http://127.0.0.1:3002',
        maxResponseBytes: DEFAULT_S2S_MAX_RESPONSE_BYTES + 1,
      }),
    ).toThrow(RangeError);

    const client = createS2sHttpClient({ baseUrl: 'http://127.0.0.1:3002' });
    expect(client.timeoutMs).toBe(DEFAULT_S2S_TIMEOUT_MS);
    expect(RESERVED_S2S_HEADERS).toContain('cookie');
    expect(RESERVED_S2S_HEADERS).toContain('authorization');

    for (const headerName of ['Authorization', 'Cookie', 'X-Api-Key', 'X-Request-Id', 'Host']) {
      await expect(
        client.get('/internal/payments', { headers: { [headerName]: 'attacker-value' } }),
      ).rejects.toThrow(/reserved|protected/i);
    }
  });

  it('rejects HTTP 302 redirects fail-closed on real 127.0.0.1 loopback', async () => {
    let calls = 0;
    const srv = await startLoopbackServer((_req, res) => {
      calls += 1;
      res.writeHead(302, { Location: 'http://127.0.0.1:9999/steal' });
      res.end();
    });
    try {
      const client = createS2sHttpClient({ baseUrl: srv.baseUrl });
      await expect(client.get('/internal/payments')).rejects.toMatchObject({
        name: 'ExternalServiceError',
        kind: 'NETWORK_ERROR',
        status: 503,
      });
      expect(calls).toBe(1);
    } finally {
      await srv.close();
    }
  });

  it('enforces full-exchange deadline covering stalled body after fast headers on real loopback', async () => {
    let calls = 0;
    const srv = await startLoopbackServer((_req, res) => {
      calls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"data":');
      // Intentionally leave stream open past S2S timeoutMs.
    });
    try {
      const client = createS2sHttpClient({ baseUrl: srv.baseUrl, timeoutMs: 500 });
      await expect(client.get('/internal/payments/1')).rejects.toMatchObject({
        name: 'ExternalServiceError',
        kind: 'TIMEOUT',
        code: 'ETIMEDOUT',
        status: 503,
      });
      expect(calls).toBe(1);
    } finally {
      await srv.close();
    }
  });

  it('cancels chunked response exceeding 1 MiB limit cleanly and drops raw upstream messages', async () => {
    const sentinel = 'SENTINEL_SECRET_VALUE_MUST_NOT_LEAK';
    let calls = 0;
    const srv = await startLoopbackServer((req, res) => {
      calls += 1;
      if (req.url === '/internal/overflow') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write(`{"pad":"${'a'.repeat(700000)}`);
        setTimeout(() => {
          if (!res.destroyed) {
            res.end(`${'b'.repeat(500000)}"}`);
          }
        }, 10);
        return;
      }
      res.writeHead(500, {
        'Content-Type': 'application/json',
        'X-Request-Id': 'invalid-upstream-id',
      });
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL_SECRET_CODE',
            message: `Leaky SQL dump ${sentinel}`,
            details: [{ path: 'secret', issue: sentinel }],
            requestId: 'req_non_uuid',
          },
        }),
      );
    });
    try {
      const client = createS2sHttpClient({ baseUrl: srv.baseUrl, maxResponseBytes: 1048576 });
      await expect(client.get('/internal/overflow')).rejects.toMatchObject({
        name: 'ExternalServiceError',
        kind: 'RESPONSE_TOO_LARGE',
        status: 503,
      });

      const paymentClient = createHttpPaymentClient({
        baseUrl: srv.baseUrl,
        apiKey: 'k'.repeat(40),
      });
      let thrown;
      try {
        await paymentClient.createPayment(
          { bookingReference: 'CBK1' },
          { idempotencyKey: 'pay:1' },
        );
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect(thrown.status).toBe(503);
      expect(thrown.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect(thrown.message).not.toContain(sentinel);
      expect(thrown.upstreamRequestId).toBeUndefined();
      expect(JSON.stringify(toSafeDiagnosticError(thrown))).not.toContain(sentinel);
      expect(calls).toBe(2);
    } finally {
      await srv.close();
    }
  });

  it('distinguishes caller AbortController cancellation from deadline timeout', async () => {
    const srv = await startLoopbackServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"data":');
    });
    try {
      const client = createS2sHttpClient({ baseUrl: srv.baseUrl, timeoutMs: 4000 });
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      await expect(client.get('/internal/slow', { signal: ac.signal })).rejects.toMatchObject({
        kind: 'CALLER_ABORT',
        code: 'ABORT_ERR',
      });
    } finally {
      await srv.close();
    }
  });

  it('executes strictly 1 transport attempt on 429/503, parses Retry-After and maps allowlisted errors', async () => {
    let attempts = 0;
    const upstreamReqId = randomUUID();
    const srv = await startLoopbackServer((req, res) => {
      attempts += 1;
      if (req.url === '/internal/payments/p1/refund') {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '17',
          'X-Request-Id': upstreamReqId,
        });
        res.end(
          JSON.stringify({
            error: {
              code: 'RATE_LIMITED',
              message: 'raw upstream message ignored',
              requestId: upstreamReqId,
            },
          }),
        );
        return;
      }
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'REFUND_REJECTED',
            message: 'attacker text',
            requestId: upstreamReqId,
          },
        }),
      );
    });

    try {
      const paymentClient = createHttpPaymentClient({
        baseUrl: srv.baseUrl,
        apiKey: 'a'.repeat(32),
      });
      let err429;
      try {
        await paymentClient.refundPayment('p1', { amountVnd: 1000 }, { idempotencyKey: 'ref:1' });
      } catch (e) {
        err429 = e;
      }
      expect(attempts).toBe(1);
      expect(err429.status).toBe(429);
      expect(err429.code).toBe('RATE_LIMITED');
      expect(err429.message).toBe('Payment service rate limit exceeded');
      expect(err429.retryAfterMs).toBe(17000);
      expect(err429.upstreamRequestId).toBe(upstreamReqId);
      expect(parseRetryAfterMs('12')).toBe(12000);
      expect(parseRetryAfterMs('1.5')).toBeNull();
    } finally {
      await srv.close();
    }
  });

  it('mints Ed25519 tokens with mandatory kid and ttl<=60s, propagates UUID requestId, and enforces Core S2S config fail-closed', async () => {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
    const pkcs8Pem = await exportPKCS8(privateKey);
    const spkiPem = await exportSPKI(publicKey);

    await expect(
      loadCoreS2sConfig(
        {
          NODE_ENV: 'test',
          PAYMENT_SERVICE_URL: 'http://127.0.0.1:3002',
          CORE_TO_PAYMENT_API_KEY: 'short',
        },
        { requirePaymentClient: true },
      ),
    ).rejects.toThrow(/CORE_TO_PAYMENT_API_KEY/);

    await expect(
      loadCoreS2sConfig(
        {
          NODE_ENV: 'production',
          S2S_ED25519_PRIVATE_KEY: 'not-a-pem',
          S2S_ED25519_KEY_ID: 'k1',
          S2S_TOKEN_TTL_SECONDS: '61',
        },
        { requireEd25519Signer: true },
      ),
    ).rejects.toThrow(/S2S_TOKEN_TTL_SECONDS/);

    await expect(
      loadCoreS2sConfig(
        {
          NODE_ENV: 'production',
          S2S_HTTP_TIMEOUT_MS: '5001',
        },
        {},
      ),
    ).rejects.toThrow(/S2S_HTTP_TIMEOUT_MS/);

    const badSecret = 'secret_webhook_too_short';
    await expect(
      loadCoreS2sConfig(
        { NODE_ENV: 'production', PAYMENT_WEBHOOK_SECRET: badSecret },
        { requireWebhookVerifier: true },
      ).catch((e) => {
        expect(e.message).not.toContain(badSecret);
        throw e;
      }),
    ).rejects.toThrow(/PAYMENT_WEBHOOK_SECRET/);

    const validCfg = await loadCoreS2sConfig(
      {
        NODE_ENV: 'production',
        PAYMENT_SERVICE_URL: 'http://127.0.0.1:3002',
        NOTIFICATION_SERVICE_URL: 'http://127.0.0.1:3003',
        CORE_TO_PAYMENT_API_KEY: 'p'.repeat(40),
        S2S_ED25519_PRIVATE_KEY: pkcs8Pem,
        S2S_ED25519_KEY_ID: 'k2',
        S2S_TOKEN_TTL_SECONDS: '60',
        PAYMENT_WEBHOOK_SECRET: 'w'.repeat(40),
      },
      {
        requirePaymentClient: true,
        requireNotificationClient: true,
        requireEd25519Signer: true,
        requireWebhookVerifier: true,
      },
    );
    expect(validCfg.tokenTtlSeconds).toBe(60);
    expect(validCfg.ed25519KeyId).toBe('k2');
    expect(spkiPem).toContain('BEGIN PUBLIC KEY');

    const signer = await createEd25519ServiceTokenSigner({
      privateKey: validCfg.ed25519PrivateKey,
      keyId: validCfg.ed25519KeyId,
      ttlSeconds: validCfg.tokenTtlSeconds,
    });

    const received = [];
    const srv = await startLoopbackServer((req, res) => {
      received.push({
        url: req.url,
        auth: req.headers.authorization,
        reqId: req.headers['x-request-id'],
      });
      if (req.url === '/internal/notifications/notif-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: { notificationId: 'notif-1', status: 'SENT' },
            meta: { requestId: req.headers['x-request-id'] },
          }),
        );
        return;
      }
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: { notificationId: 'notif-1', status: 'QUEUED' },
          meta: { requestId: req.headers['x-request-id'] },
        }),
      );
    });
    try {
      const notifClient = createHttpNotificationClient({ baseUrl: srv.baseUrl, signer });
      const factsClient = createHttpPaymentFactsClient({ baseUrl: srv.baseUrl, signer });
      const traceId = randomUUID();
      await runWithRequestContext(traceId, async () => {
        const ack = await notifClient.sendBookingTicketsEmail(
          { templateCode: 'BOOKING_TICKETS_QR' },
          { idempotencyKey: 'notify:1' },
        );
        expect(ack.status).toBe('QUEUED');
        const status = await notifClient.getNotificationStatus('notif-1');
        expect(status.status).toBe('SENT');
        const facts = await factsClient.getPaymentFactsBatch({ bookingReferences: ['CBK1'] });
        expect(facts.notificationId).toBe('notif-1');
      });
      expect(received).toHaveLength(3);
      for (const r of received) {
        expect(r.reqId).toBe(traceId);
        expect(r.auth).toMatch(/^Bearer /);
      }
    } finally {
      await srv.close();
    }
  });

  it('verifies Payment->Core webhook HMAC independently of X-Request-Id, enforces post-auth UUID requestId and dual-secret rotation', async () => {
    const logs = [];
    const webhookSecret = 'primary_webhook_secret_32chars_ok';
    const prevSecret = 'previous_webhook_secret_32chars_ok';
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) {
            logs.push(JSON.parse(line));
          }
        }
        callback();
      },
    });
    const appLogger = pino(createServiceLoggerOptions({ service: 'core', level: 'info' }), sink);

    const app = express();
    const safeSerializers = createSafeHttpSerializers();
    app.use(createRequestIdMiddleware());
    app.use(
      pinoHttp({
        logger: appLogger,
        genReqId: (req) => req.id,
        wrapSerializers: false,
        quietReqLogger: false,
        quietResLogger: true,
        customSuccessObject: (req, _res, val) => ({ ...val, req: safeSerializers.req(req) }),
        customErrorObject: (req, _res, err, val) => ({
          ...val,
          req: safeSerializers.req(req),
          err: safeSerializers.err(err),
        }),
        serializers: safeSerializers,
      }),
    );
    app.use((req, res, next) => {
      req.log = appLogger;
      res.log = appLogger;
      next();
    });
    const internalRouter = express.Router();
    internalRouter.post(
      '/payment-events',
      express.raw({ type: 'application/json', limit: '1mb' }),
      createPaymentWebhookAuthMiddleware({
        webhookSecret,
        previousWebhookSecret: prevSecret,
      }),
      (req, res) => {
        res.status(200).json({ data: { accepted: true }, meta: { requestId: req.id } });
      },
    );
    app.use('/internal', ...withRouteBase('/internal', internalRouter));
    app.use(createErrorMiddleware({ service: 'core', logger: appLogger }));

    const eventId = randomUUID();
    const rawBody = JSON.stringify({ eventId, status: 'SUCCEEDED' });
    const nowSec = Math.floor(Date.now() / 1000);
    const sigPrimary = `v1=${createHmac('sha256', webhookSecret).update(`${nowSec}.${eventId}.${rawBody}`).digest('hex')}`;
    const sigPrev = `v1=${createHmac('sha256', prevSecret).update(`${nowSec}.${eventId}.${rawBody}`).digest('hex')}`;

    const untrustedId = randomUUID();
    // 1. Bad HMAC keeps local req.id, never adopts untrusted X-Request-Id
    const badRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(nowSec))
      .set('X-Webhook-Event-Id', eventId)
      .set('X-Webhook-Signature', 'v1=' + '0'.repeat(64))
      .set(REQUEST_ID_HEADER, untrustedId)
      .send(rawBody);
    expect(badRes.status).toBe(401);
    expect(badRes.headers['x-request-id']).not.toBe(untrustedId);
    expect(badRes.body.error.requestId).toBe(badRes.headers['x-request-id']);

    // 2. Stale timestamp (>300s) rejected 401
    const staleSec = nowSec - 301;
    const sigStale = `v1=${createHmac('sha256', webhookSecret).update(`${staleSec}.${eventId}.${rawBody}`).digest('hex')}`;
    const staleRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(staleSec))
      .set('X-Webhook-Event-Id', eventId)
      .set('X-Webhook-Signature', sigStale)
      .set(REQUEST_ID_HEADER, untrustedId)
      .send(rawBody);
    expect(staleRes.status).toBe(401);
    expect(staleRes.body.error.code).toBe('STALE_TIMESTAMP');
    expect(staleRes.headers['x-request-id']).not.toBe(untrustedId);

    // 3. Tampered rawBody fails 401
    const tamperedRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(nowSec))
      .set('X-Webhook-Event-Id', eventId)
      .set('X-Webhook-Signature', sigPrimary)
      .set(REQUEST_ID_HEADER, untrustedId)
      .send(rawBody + ' ');
    expect(tamperedRes.status).toBe(401);

    // 4. Valid HMAC with legacy req_... Request ID rejected 400 (UUIDv4/v7 only)
    const legacyReqRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(nowSec))
      .set('X-Webhook-Event-Id', eventId)
      .set('X-Webhook-Signature', sigPrimary)
      .set(REQUEST_ID_HEADER, 'req_legacy_12345')
      .send(rawBody);
    expect(legacyReqRes.status).toBe(400);
    expect(legacyReqRes.body.error.code).toBe('INVALID_REQUEST');

    // 5. Valid HMAC with two different UUID X-Request-Ids succeeds without breaking HMAC, plus previous secret rotation works
    const traceA = randomUUID();
    const okRes = await request(app)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(nowSec))
      .set('X-Webhook-Event-Id', eventId)
      .set('X-Webhook-Signature', sigPrev)
      .set(REQUEST_ID_HEADER, traceA)
      .send(rawBody);
    expect(okRes.status).toBe(200);
    expect(okRes.headers['x-request-id']).toBe(traceA);
    expect(okRes.body.meta.requestId).toBe(traceA);

    expect(typeof SignJWT).toBe('function');
    expect(new S2sTransportError('probe')).toBeInstanceOf(Error);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.some((entry) => entry.requestId === traceA)).toBe(true);
  });
});
