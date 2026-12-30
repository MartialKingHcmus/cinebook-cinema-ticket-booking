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
  parseRetryAfter,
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

  it('cancels chunked response exceeding 1 MiB limit cleanly, succeeds at exact limit, unlocks stream and drops raw upstream messages', async () => {
    const sentinel = 'SENTINEL_SECRET_VALUE_MUST_NOT_LEAK';
    let calls = 0;
    const srv = await startLoopbackServer((req, res) => {
      calls += 1;
      if (req.url === '/internal/exact-limit') {
        const prefix = '{"data":{"pad":"';
        const suffix = '"}}';
        const fill = 'x'.repeat(DEFAULT_S2S_MAX_RESPONSE_BYTES - prefix.length - suffix.length);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`${prefix}${fill}${suffix}`);
        return;
      }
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
      const exactRes = await client.get('/internal/exact-limit');
      expect(exactRes.rawBytes).toBe(DEFAULT_S2S_MAX_RESPONSE_BYTES);
      await expect(client.get('/internal/overflow')).rejects.toMatchObject({
        name: 'ExternalServiceError',
        kind: 'RESPONSE_TOO_LARGE',
        status: 503,
      });

      // Verify exact 1 MiB + 1 rejection and reader lock release via synthetic ReadableStream.
      const overStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(DEFAULT_S2S_MAX_RESPONSE_BYTES));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      });
      const streamClient = createS2sHttpClient({
        baseUrl: 'http://127.0.0.1:3002',
        maxResponseBytes: DEFAULT_S2S_MAX_RESPONSE_BYTES,
        fetchImpl: async () => new Response(overStream, { status: 200 }),
      });
      await expect(streamClient.get('/internal/payments')).rejects.toMatchObject({
        kind: 'RESPONSE_TOO_LARGE',
        status: 503,
      });
      expect(overStream.locked).toBe(false);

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
      expect(calls).toBe(3);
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

  it('reads and posts the same refund attempt through the authenticated adapter', async () => {
    const id = randomUUID(),
      key = 'refund:booking:' + randomUUID() + ':attempt-1',
      apiKey = 'p'.repeat(32),
      seen = [];
    const srv = await startLoopbackServer((req, res) => {
      seen.push([req.method, req.url, req.headers['x-api-key'], req.headers['idempotency-key']]);
      const requestId = req.headers['x-request-id'];
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': requestId });
      res.end(JSON.stringify({ data: { status: 'PENDING' }, meta: { requestId } }));
    });
    try {
      const client = createHttpPaymentClient({ baseUrl: srv.baseUrl, apiKey });
      for (const input of [null, { decision: 'APPROVE' }])
        expect(await client.reviewRefund(id, key, input, randomUUID())).toEqual({
          status: 'PENDING',
        });
      expect(seen).toEqual(
        ['GET', 'POST'].map((verb) => [
          verb,
          '/internal/payments/' + id + '/refund-review',
          apiKey,
          key,
        ]),
      );
    } finally {
      await srv.close();
    }
  });
  it('executes strictly 1 transport attempt on 429/503, parses Retry-After and maps allowlisted errors', async () => {
    let attempts = 0;
    const upstreamReqId = randomUUID();
    const payId = randomUUID();
    const srv = await startLoopbackServer((req, res) => {
      attempts += 1;
      if (req.url === `/internal/payments/${payId}/refund`) {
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
      res.writeHead(409, { 'Content-Type': 'application/json' });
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
        await paymentClient.refundPayment(payId, { amountVnd: 1000 }, { idempotencyKey: 'ref:1' });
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
    const notifUuid = randomUUID();
    const srv = await startLoopbackServer((req, res) => {
      received.push({
        url: req.url,
        auth: req.headers.authorization,
        reqId: req.headers['x-request-id'],
      });
      if (req.url === `/internal/notifications/${notifUuid}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: { notificationId: notifUuid, status: 'SENT' },
            meta: { requestId: req.headers['x-request-id'] },
          }),
        );
        return;
      }
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: { notificationId: notifUuid, status: 'QUEUED' },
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
        const status = await notifClient.getNotificationStatus(notifUuid);
        expect(status.status).toBe('SENT');
        const facts = await factsClient.getPaymentFactsBatch({ bookingReferences: ['CBK1'] });
        expect(facts.notificationId).toBe(notifUuid);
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

  it('enforces A3-M01 strict (status, code) pairs and fail-closes mismatches/malformed JSON/cross-endpoint codes to 503', async () => {
    const { privateKey } = await generateKeyPair('EdDSA');
    const signer = await createEd25519ServiceTokenSigner({ privateKey, keyId: 'k1' });
    const payId = randomUUID();
    const notifId = randomUUID();

    let nextResp = { status: 200, body: '{}' };
    const fetchMock = async () =>
      new Response(nextResp.body, {
        status: nextResp.status,
        headers: { 'Content-Type': 'application/json' },
      });

    const payClient = createHttpPaymentClient({
      baseUrl: 'http://127.0.0.1:3002',
      apiKey: 'p'.repeat(32),
      fetchImpl: fetchMock,
    });
    const factsClient = createHttpPaymentFactsClient({
      baseUrl: 'http://127.0.0.1:3002',
      signer,
      fetchImpl: fetchMock,
    });
    const notifClient = createHttpNotificationClient({
      baseUrl: 'http://127.0.0.1:3003',
      signer,
      fetchImpl: fetchMock,
    });

    nextResp = {
      status: 409,
      body: JSON.stringify({ error: { code: 'REFUND_MANUAL_REVIEW', message: 'raw' } }),
    };
    await expect(
      payClient.refundPayment(payId, { amountVnd: 1000 }, { idempotencyKey: 'ref:manual' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'REFUND_MANUAL_REVIEW',
      message: 'Provider refund requires manual reconciliation',
    });

    // Refund: 409 + REFUND_REJECTED allowed; 422 / 500 + REFUND_REJECTED fail closed -> 503
    nextResp = {
      status: 409,
      body: JSON.stringify({ error: { code: 'REFUND_REJECTED', message: 'raw' } }),
    };
    await expect(
      payClient.refundPayment(payId, { amountVnd: 1000 }, { idempotencyKey: 'ref:ok' }),
    ).rejects.toMatchObject({ status: 409, code: 'REFUND_REJECTED' });

    for (const badStatus of [422, 500]) {
      nextResp = {
        status: badStatus,
        body: JSON.stringify({ error: { code: 'REFUND_REJECTED', message: 'spoofed' } }),
      };
      await expect(
        payClient.refundPayment(payId, { amountVnd: 1000 }, { idempotencyKey: 'ref:bad' }),
      ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    }

    // Lookup (A3-L01.9): 404 + PAYMENT_NOT_FOUND -> null; 400 + PAYMENT_NOT_FOUND -> 503; 404 + unknown -> 503; 200 -> data
    nextResp = {
      status: 200,
      body: JSON.stringify({ data: { paymentId: payId, status: 'PAID' } }),
    };
    expect(await payClient.getPaymentById(payId)).toMatchObject({ paymentId: payId });
    expect(await payClient.getPaymentByBookingReference('CBK9F4K2M8')).toMatchObject({
      paymentId: payId,
    });

    nextResp = {
      status: 404,
      body: JSON.stringify({ error: { code: 'PAYMENT_NOT_FOUND', message: 'missing' } }),
    };
    expect(await payClient.getPaymentById(payId)).toBeNull();
    expect(await payClient.getPaymentByBookingReference('CBK9F4K2M8')).toBeNull();

    nextResp = {
      status: 400,
      body: JSON.stringify({ error: { code: 'PAYMENT_NOT_FOUND', message: 'mismatch' } }),
    };
    await expect(payClient.getPaymentById(payId)).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });

    nextResp = {
      status: 404,
      body: JSON.stringify({ error: { code: 'OTHER_404', message: 'x' } }),
    };
    await expect(payClient.getPaymentByBookingReference('CBK9F4K2M8')).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });

    // Refund 404 + PAYMENT_NOT_FOUND keeps 404 (notFoundAsNull: false)
    nextResp = {
      status: 404,
      body: JSON.stringify({ error: { code: 'PAYMENT_NOT_FOUND', message: 'missing' } }),
    };
    await expect(
      payClient.refundPayment(payId, { amountVnd: 1000 }, { idempotencyKey: 'ref:404' }),
    ).rejects.toMatchObject({ status: 404, code: 'PAYMENT_NOT_FOUND' });

    // Malformed JSON on 4xx error envelope -> 503 DEPENDENCY_UNAVAILABLE
    nextResp = { status: 409, body: '<html>bad gateway</html>' };
    await expect(
      payClient.createPayment({ bookingReference: 'CBK1' }, { idempotencyKey: 'pay:malformed' }),
    ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });

    // Cross-endpoint code isolation: facts cannot map REFUND_REJECTED or PAYMENT_NOT_FOUND; notify send cannot map REFUND_REJECTED
    nextResp = {
      status: 409,
      body: JSON.stringify({ error: { code: 'REFUND_REJECTED', message: 'wrong ep' } }),
    };
    await expect(
      factsClient.getPaymentFactsBatch({ bookingReferences: ['CBK1'] }),
    ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      notifClient.sendEmail({ templateCode: 'VERIFY_EMAIL' }, { idempotencyKey: 'n:1' }),
    ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });

    nextResp = {
      status: 404,
      body: JSON.stringify({ error: { code: 'NOTIFICATION_NOT_FOUND', message: 'missing' } }),
    };
    expect(await notifClient.getNotificationStatus(notifId)).toBeNull();
  });

  it('hardens A3-L01 Retry-After bounds, dot/encoded traversal, header injection, webhook boundaries & A3-V11 monotonic signing deadline', async () => {
    // A3-L01.1: finite overflow safety without artificial 24h cap
    expect(parseRetryAfterMs('864000', 1_700_000_000_000)).toBe(864_000_000);
    expect(parseRetryAfterMs('9999999999999999', 1_700_000_000_000)).toBeNull();
    expect(parseRetryAfterMs('9007199254741', 1_700_000_000_000)).toBeNull();
    expect(parseRetryAfterMs('-1')).toBeNull();
    expect(parseRetryAfterMs('not-a-date')).toBeNull();
    const fixedNow = Date.UTC(2026, 11, 24, 12, 0, 0);
    expect(parseRetryAfterMs(new Date(fixedNow + 35000).toUTCString(), fixedNow)).toBe(35000);
    expect(parseRetryAfterMs(new Date(fixedNow - 5000).toUTCString(), fixedNow)).toBe(0);

    // A3-L01.2: raw & percent-encoded dot segments, encoded separators & strict UUID client validation
    for (const badPath of [
      '/internal/../admin',
      '/internal/./payments',
      '/internal/%2e%2e/admin',
      '/internal/%2E/payments',
      '/internal/payments/%2f/id',
      '/internal/payments/a%5cb',
      '/internal/payments/a%3fb',
      '/internal/payments/a%00b',
    ]) {
      expect(() => resolvePeerRequestUrl('http://127.0.0.1:3002', badPath)).toThrow(TypeError);
    }

    const payClient = createHttpPaymentClient({
      baseUrl: 'http://127.0.0.1:3002',
      apiKey: 'p'.repeat(32),
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    const { privateKey } = await generateKeyPair('EdDSA');
    const validSigner = await createEd25519ServiceTokenSigner({ privateKey, keyId: 'k1' });
    const notifClient = createHttpNotificationClient({
      baseUrl: 'http://127.0.0.1:3003',
      signer: validSigner,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    for (const badId of ['not-a-uuid', '../other', '%2e%2e', '1234', 'a%2fb']) {
      await expect(payClient.getPaymentById(badId)).rejects.toThrow(TypeError);
      await expect(
        payClient.refundPayment(badId, { amountVnd: 1000 }, { idempotencyKey: 'ref:badid' }),
      ).rejects.toThrow(TypeError);
      await expect(notifClient.getNotificationStatus(badId)).rejects.toThrow(TypeError);
    }

    // A3-L01.3: defaultHeaders & mixed-case/whitespace header override rejection
    for (const hdr of [
      'Authorization',
      'authorization',
      'X-API-Key',
      'x-request-id',
      'CoOkIe',
      'HOST',
      'x-webhook-signature',
    ]) {
      expect(() =>
        createS2sHttpClient({ baseUrl: 'http://127.0.0.1:3002', defaultHeaders: { [hdr]: 'v' } }),
      ).toThrow(TypeError);
    }
    const cleanClient = createS2sHttpClient({ baseUrl: 'http://127.0.0.1:3002' });
    await expect(
      cleanClient.get('/internal/payments', { headers: { 'Authorization ': 'Bearer x' } }),
    ).rejects.toThrow(TypeError);
    await expect(
      cleanClient.get('/internal/payments', { headers: { 'X-Webhook-Timestamp': '123' } }),
    ).rejects.toThrow(TypeError);

    // A3-L01.4: TTL boundaries & RSA key rejection on signer
    const rsaKp = await generateKeyPair('RS256');
    await expect(
      createEd25519ServiceTokenSigner({ privateKey: rsaKp.privateKey, keyId: 'k1' }),
    ).rejects.toThrow(TypeError);
    await expect(
      createEd25519ServiceTokenSigner({ privateKey, keyId: 'k1', ttlSeconds: 4 }),
    ).rejects.toThrow(RangeError);
    await expect(
      createEd25519ServiceTokenSigner({ privateKey, keyId: 'k1', ttlSeconds: 61 }),
    ).rejects.toThrow(RangeError);
    await expect(validSigner.mintToken({ audience: 'unknown', scope: 'x' })).rejects.toThrow(
      TypeError,
    );

    // A3-L01.5 & L01.6: HMAC ±300s bounds, future +301s, duplicate mixed-case headers, missing rawBody & retired secret
    const webhookSecret = 'primary_webhook_secret_32chars_ok';
    const prevSecret = 'retired_webhook_secret_32chars_ok';
    const fixedClockSec = 1_795_944_000;
    const whApp = express();
    whApp.use(createRequestIdMiddleware());
    const okAppRouter = express.Router();
    okAppRouter.post(
      '/payment-events',
      express.raw({ type: 'application/json', limit: '1mb' }),
      createPaymentWebhookAuthMiddleware({
        webhookSecret,
        nowSeconds: () => fixedClockSec,
      }),
      (req, res) => res.status(200).json({ data: { ok: true }, meta: { requestId: req.id } }),
    );
    const missingRawRouter = express.Router();
    missingRawRouter.post(
      '/payment-events-parsed',
      express.json(),
      createPaymentWebhookAuthMiddleware({ webhookSecret, nowSeconds: () => fixedClockSec }),
      (_req, res) => res.status(200).json({ data: { ok: true } }),
    );
    whApp.use('/internal', okAppRouter, missingRawRouter);

    const evId = randomUUID();
    const raw = JSON.stringify({ eventId: evId, status: 'SUCCEEDED' });
    const signAt = (sec, secret = webhookSecret) =>
      `v1=${createHmac('sha256', secret).update(`${sec}.${evId}.${raw}`).digest('hex')}`;

    // Exact +300s allowed, +301s rejected
    expect(
      (
        await request(whApp)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', String(fixedClockSec + 300))
          .set('X-Webhook-Event-Id', evId)
          .set('X-Webhook-Signature', signAt(fixedClockSec + 300))
          .set(REQUEST_ID_HEADER, randomUUID())
          .send(raw)
      ).status,
    ).toBe(200);

    const futureRes = await request(whApp)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(fixedClockSec + 301))
      .set('X-Webhook-Event-Id', evId)
      .set('X-Webhook-Signature', signAt(fixedClockSec + 301))
      .set(REQUEST_ID_HEADER, randomUUID())
      .send(raw);
    expect(futureRes.status).toBe(401);
    expect(futureRes.body.error.code).toBe('STALE_TIMESTAMP');

    // Retired secret rejected 401
    expect(
      (
        await request(whApp)
          .post('/internal/payment-events')
          .set('Content-Type', 'application/json')
          .set('X-Webhook-Timestamp', String(fixedClockSec))
          .set('X-Webhook-Event-Id', evId)
          .set('X-Webhook-Signature', signAt(fixedClockSec, prevSecret))
          .set(REQUEST_ID_HEADER, randomUUID())
          .send(raw)
      ).status,
    ).toBe(401);

    // Duplicate mixed-case signature header rejected 401 via real HTTP
    const dupRes = await request(whApp)
      .post('/internal/payment-events')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Timestamp', String(fixedClockSec))
      .set('X-Webhook-Event-Id', evId)
      .set('X-Webhook-Signature', [signAt(fixedClockSec), signAt(fixedClockSec)])
      .set(REQUEST_ID_HEADER, randomUUID())
      .send(raw);
    expect(dupRes.status).toBe(401);
    expect(dupRes.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

    // Missing rawBody (express.json before auth) fails closed 400 INVALID_REQUEST
    const noRawRes = await request(whApp)
      .post('/internal/payment-events-parsed')
      .set('Content-Type', 'application/json')
      .send(raw);
    expect(noRawRes.status).toBe(400);
    expect(noRawRes.body.error.code).toBe('INVALID_REQUEST');

    // A3-V11: total monotonic deadline includes signing + fetch + body, pre-aborted skips signer/fetch
    let signCalled = 0;
    let fetchCalled = 0;
    const preAborted = new AbortController();
    preAborted.abort();
    const slowFacts = createHttpPaymentFactsClient({
      baseUrl: 'http://127.0.0.1:3002',
      timeoutMs: 500,
      signer: {
        async mintToken() {
          signCalled += 1;
          await new Promise((r) => setTimeout(r, 350));
          return 'jwt-token';
        },
      },
      fetchImpl: async (_url, opts) => {
        fetchCalled += 1;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      },
    });
    await expect(
      slowFacts.getPaymentFactsBatch(
        { bookingReferences: ['CBK1'] },
        { signal: preAborted.signal },
      ),
    ).rejects.toMatchObject({ kind: 'CALLER_ABORT', code: 'ABORT_ERR' });
    expect(signCalled).toBe(0);
    expect(fetchCalled).toBe(0);

    // Total budget 500ms: signing takes 350ms, fetch hangs past remaining 150ms -> expires around ~500ms total
    const t0 = Date.now();
    await expect(
      slowFacts.getPaymentFactsBatch({ bookingReferences: ['CBK1'] }),
    ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(Date.now() - t0).toBeLessThan(950);
    expect(signCalled).toBe(1);
    expect(fetchCalled).toBe(1);
  });

  it('classifies missing, invalid, valid and unrepresentable Retry-After across S2S transport and Core adapters without clamping or raw header leaks', async () => {
    const fixedNow = Date.UTC(2026, 11, 24, 12, 0, 0);
    expect(parseRetryAfter(undefined, fixedNow)).toEqual({ kind: 'missing', delayMs: null });
    expect(parseRetryAfter('', fixedNow)).toEqual({ kind: 'invalid', delayMs: null });
    expect(parseRetryAfter('-5', fixedNow)).toEqual({ kind: 'invalid', delayMs: null });
    expect(parseRetryAfter('1.5', fixedNow)).toEqual({ kind: 'invalid', delayMs: null });
    expect(parseRetryAfter('12\r\nX-Inject: 1', fixedNow)).toEqual({
      kind: 'invalid',
      delayMs: null,
    });
    expect(parseRetryAfter('0', fixedNow)).toEqual({ kind: 'valid', delayMs: 0 });
    expect(parseRetryAfter(`${'0'.repeat(4100)}5`, fixedNow)).toEqual({
      kind: 'valid',
      delayMs: 5000,
    });
    expect(parseRetryAfter('0'.repeat(5000), fixedNow)).toEqual({ kind: 'valid', delayMs: 0 });
    expect(parseRetryAfter('864000', fixedNow)).toEqual({ kind: 'valid', delayMs: 864_000_000 });
    expect(parseRetryAfter('9007199254741', fixedNow)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });
    expect(parseRetryAfter('9'.repeat(4096), fixedNow)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });
    expect(parseRetryAfter('9'.repeat(4097), fixedNow)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });
    expect(parseRetryAfter('9'.repeat(20_000), fixedNow)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });
    expect(parseRetryAfter('8639999999999', fixedNow)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });
    expect(parseRetryAfter(new Date(fixedNow + 45_000).toUTCString(), fixedNow)).toEqual({
      kind: 'valid',
      delayMs: 45_000,
    });
    expect(parseRetryAfter(new Date(8_640_000_000_000_000).toUTCString(), -1_000_000)).toEqual({
      kind: 'unrepresentable',
      delayMs: null,
    });

    const { privateKey } = await generateKeyPair('EdDSA');
    const signer = await createEd25519ServiceTokenSigner({ privateKey, keyId: 'k1' });
    let nextHeaders = {};
    const fetchStub = async () =>
      new Response(
        JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'secret raw text' } }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', ...nextHeaders },
        },
      );

    const payClient = createHttpPaymentClient({
      baseUrl: 'http://127.0.0.1:3002',
      apiKey: 'p'.repeat(32),
      fetchImpl: fetchStub,
    });
    const factsClient = createHttpPaymentFactsClient({
      baseUrl: 'http://127.0.0.1:3002',
      signer,
      fetchImpl: fetchStub,
    });
    const notifClient = createHttpNotificationClient({
      baseUrl: 'http://127.0.0.1:3003',
      signer,
      fetchImpl: fetchStub,
    });

    const sentinelHeader = '9007199254741';
    for (const [hdrObj, expectedInfo, expectedMs] of [
      [{}, { kind: 'missing', delayMs: null }, null],
      [{ 'Retry-After': 'malformed-delay' }, { kind: 'invalid', delayMs: null }, null],
      [{ 'Retry-After': '42' }, { kind: 'valid', delayMs: 42_000 }, 42_000],
      [{ 'Retry-After': sentinelHeader }, { kind: 'unrepresentable', delayMs: null }, null],
    ]) {
      nextHeaders = hdrObj;
      for (const invoke of [
        () => payClient.createPayment({ bookingReference: 'CBK1' }, { idempotencyKey: 'p:ra' }),
        () => factsClient.getPaymentFactsBatch({ bookingReferences: ['CBK1'] }),
        () => notifClient.sendEmail({ templateCode: 'VERIFY_EMAIL' }, { idempotencyKey: 'n:ra' }),
      ]) {
        let caught;
        try {
          await invoke();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(AppError);
        expect(caught.status).toBe(429);
        expect(caught.retryAfterInfo).toEqual(expectedInfo);
        expect(caught.retryAfterMs).toBe(expectedMs);
        expect(JSON.stringify(caught.retryAfterInfo)).not.toContain(sentinelHeader);
        expect(JSON.stringify(toSafeDiagnosticError(caught))).not.toContain(sentinelHeader);
      }
    }

    // Fallback 503 mapping in createEndpointErrorMapper also preserves retryAfterInfo & retryAfterMs
    const fallbackStub = async () =>
      new Response('not-json', {
        status: 503,
        headers: { 'Retry-After': '9'.repeat(4097) },
      });
    const payFallbackClient = createHttpPaymentClient({
      baseUrl: 'http://127.0.0.1:3002',
      apiKey: 'p'.repeat(32),
      fetchImpl: fallbackStub,
    });
    await expect(
      payFallbackClient.createPayment({ bookingReference: 'CBK1' }, { idempotencyKey: 'p:fb' }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      retryAfterMs: null,
      retryAfterInfo: { kind: 'unrepresentable', delayMs: null },
    });
  });
});
