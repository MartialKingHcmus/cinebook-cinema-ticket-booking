import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER } from '@cinebook/contracts/request-context';
import { createApp as createPaymentApp } from '../src/app.js';
import { loadPaymentS2sConfig, parseEd25519PublicKeysJson } from '../src/config/s2s-env.js';
import {
  acceptsServiceToken,
  createRequireApiKeyMiddleware,
  createRequireServiceTokenMiddleware,
} from '../src/shared/service-auth.js';
import { createHttpWebhookDispatcher } from '../src/shared/webhook-dispatcher.js';
import { planDelivery } from '../src/modules/webhooks/delivery.js';

function createMockDb() {
  return { raw: async () => ({ rows: [{ '?column?': 1 }] }) };
}

describe('M06.5 Payment Service S2S Auth, Rotation, Config & Webhook Dispatcher', () => {
  it('enforces kid-indexed Ed25519 public keys, rotation, TTL<=60 and fail-closed env config regardless of NODE_ENV', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const k2 = await generateKeyPair('EdDSA', { extractable: true });
    const userKp = await generateKeyPair('EdDSA');
    const spki1 = await exportSPKI(k1.publicKey);
    const spki2 = await exportSPKI(k2.publicKey);

    await expect(
      loadPaymentS2sConfig(
        { NODE_ENV: 'test', CORE_TO_PAYMENT_API_KEY: 'too-short' },
        { requireApiKey: true },
      ),
    ).rejects.toThrow();
    await expect(parseEd25519PublicKeysJson('{}')).rejects.toThrow();
    await expect(parseEd25519PublicKeysJson(JSON.stringify({ bad: 'not-pem' }))).rejects.toThrow();

    const cfg = await loadPaymentS2sConfig(
      {
        NODE_ENV: 'test',
        CORE_TO_PAYMENT_API_KEY: 'primary_api_key_at_least_32_characters',
        CORE_TO_PAYMENT_API_KEY_PREVIOUS: 'previous_api_key_at_least_32_characters',
        S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1, k2: spki2 }),
      },
      { requireApiKey: true, requireTokenVerifier: true },
    );

    const now = Math.floor(Date.now() / 1000);
    const signWith = (priv, kid, overrides = {}) =>
      new SignJWT({
        iss: 'core-service',
        aud: 'payment-service',
        scope: 'payments:facts:read',
        iat: now,
        exp: now + 60,
        ...overrides,
      })
        .setProtectedHeader(kid ? { alg: 'EdDSA', typ: 'JWT', kid } : { alg: 'EdDSA', typ: 'JWT' })
        .sign(priv);

    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(true);
    expect(
      await acceptsServiceToken({
        token: await signWith(k2.privateKey, 'k2'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(true);
    // Missing or unknown kid rejected fail-closed
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, null),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k99'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    // User JWT / wrong aud / wrong scope rejected
    expect(
      await acceptsServiceToken({
        token: await signWith(userKp.privateKey, 'k1'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { iss: 'cinebook-web' }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { aud: 'notification-service' }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { exp: now + 61 }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);

    // Express middleware matrix: API-key endpoints vs Ed25519 facts endpoint + post-auth Request ID
    const apiPrimary = cfg.coreToPaymentApiKey;
    const apiPrev = cfg.coreToPaymentApiKeyPrevious;
    const router = express.Router();
    router.post(
      '/payments',
      createRequireApiKeyMiddleware({ apiKey: apiPrimary, previousApiKey: apiPrev }),
      (req, res) =>
        res.status(200).json({ data: { auth: req.internalAuth }, meta: { requestId: req.id } }),
    );
    router.get(
      '/payments/:paymentId',
      createRequireApiKeyMiddleware({ apiKey: apiPrimary, previousApiKey: apiPrev }),
      (req, res) =>
        res.status(200).json({
          data: { paymentId: req.params.paymentId, auth: req.internalAuth },
          meta: { requestId: req.id },
        }),
    );
    router.post(
      '/payments/facts/batch',
      createRequireServiceTokenMiddleware({ publicKeys: cfg.ed25519PublicKeys }),
      (req, res) =>
        res.status(200).json({ data: { auth: req.serviceAuth }, meta: { requestId: req.id } }),
    );
    router.post(
      '/other',
      createRequireServiceTokenMiddleware({ publicKeys: cfg.ed25519PublicKeys }),
      (req, res) => res.status(200).json({ data: { ok: true }, meta: { requestId: req.id } }),
    );

    const app = createPaymentApp({
      database: createMockDb(),
      settings: { webOrigin: 'http://localhost:5173' },
      internalRouter: router,
    });
    const reqUuid = randomUUID();

    // Missing API key -> 401 with local reqId
    const resNoKey = await request(app)
      .post('/internal/payments')
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resNoKey.status).toBe(401);
    expect(resNoKey.headers['x-request-id']).not.toBe(reqUuid);

    // Wrong / cookie-only -> 401
    const resCookieOnly = await request(app)
      .post('/internal/payments')
      .set('Cookie', 'cbk_guest_sid=abc')
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resCookieOnly.status).toBe(401);

    // Valid rotated previous API key + missing X-Request-Id -> 400
    const resNoTrace = await request(app)
      .post('/internal/payments')
      .set('X-Api-Key', apiPrev)
      .send({});
    expect(resNoTrace.status).toBe(400);

    // Valid API key + valid UUID -> 200 & adopted trace ID
    const resOkKey = await request(app)
      .post('/internal/payments')
      .set('X-Api-Key', apiPrev)
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resOkKey.status).toBe(200);
    expect(resOkKey.headers['x-request-id']).toBe(reqUuid);

    // Facts endpoint rejects API key, accepts valid Ed25519 JWT
    const factsToken = await signWith(k2.privateKey, 'k2');
    const resFactsOk = await request(app)
      .post('/internal/payments/facts/batch')
      .set('Authorization', `Bearer ${factsToken}`)
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resFactsOk.status).toBe(200);
    expect(resFactsOk.headers['x-request-id']).toBe(reqUuid);

    // Unauthorized endpoint with valid payment token -> 403 FORBIDDEN
    const resForbidden = await request(app)
      .post('/internal/other')
      .set('Authorization', `Bearer ${factsToken}`)
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resForbidden.status).toBe(403);
    expect(resForbidden.body.error.code).toBe('FORBIDDEN');

    // Stage 3 retirement removes k1 cleanly
    const retiredMap = await parseEd25519PublicKeysJson(JSON.stringify({ k2: spki2 }));
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1'),
        publicKeys: retiredMap,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(typeof (await exportPKCS8(k1.privateKey))).toBe('string');

    // A3-L01.4: JWT algorithm, malformed PEM, array aud/scope, future iat, TTL boundaries
    const wrongAlgToken = await new SignJWT({
      iss: 'core-service',
      aud: 'payment-service',
      scope: 'payments:facts:read',
      iat: now,
      exp: now + 30,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: 'k1' })
      .sign(new TextEncoder().encode('h'.repeat(32)));
    expect(
      await acceptsServiceToken({
        token: wrongAlgToken,
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);

    const rsaPair = await generateKeyPair('RS256', { extractable: true });
    await expect(
      parseEd25519PublicKeysJson(JSON.stringify({ k1: await exportSPKI(rsaPair.publicKey) })),
    ).rejects.toThrow(/S2S_ED25519_PUBLIC_KEYS_JSON/);

    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { aud: ['payment-service'] }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { scope: ['payments:facts:read'] }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { iat: now + 10, exp: now + 40 }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { iat: now, exp: now + 61 }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signWith(k1.privateKey, 'k1', { iat: now, exp: now }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'payments:facts:read',
      }),
    ).toBe(false);

    // A3-L01.2 / L01.3 / L01.6 / L01.7: duplicate mixed-case headers, traversal, empty allowlists, wrong auth type, retired API key
    expect(() =>
      createRequireApiKeyMiddleware({
        apiKey: 'primary_api_key_at_least_32_characters',
        allowedEndpoints: [],
      }),
    ).toThrow(/non-empty endpoint allowlist/);
    expect(() =>
      createRequireServiceTokenMiddleware({
        publicKeys: cfg.ed25519PublicKeys,
        allowedEndpoints: [],
      }),
    ).toThrow(/non-empty endpoint allowlist/);

    const dupApiKeyRes = await request(app)
      .post('/internal/payments')
      .set('X-Api-Key', [
        'primary_api_key_at_least_32_characters',
        'primary_api_key_at_least_32_characters',
      ])
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(dupApiKeyRes.status).toBe(401);

    const dupAuthRes = await request(app)
      .post('/internal/payments/facts/batch')
      .set('Authorization', [`Bearer ${factsToken}`, `Bearer ${factsToken}`])
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(dupAuthRes.status).toBe(401);

    // Wrong credential type on facts (API key rejected 401) & on payments (Service JWT rejected 401)
    expect(
      (
        await request(app)
          .post('/internal/payments/facts/batch')
          .set('X-Api-Key', 'primary_api_key_at_least_32_characters')
          .set(REQUEST_ID_HEADER, reqUuid)
          .send({})
      ).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/internal/payments')
          .set('Authorization', `Bearer ${factsToken}`)
          .set(REQUEST_ID_HEADER, reqUuid)
          .send({})
      ).status,
    ).toBe(401);

    // Traversal / encoded separators on API key endpoint -> 403 FORBIDDEN even with valid API key
    for (const unsafeUrl of [
      '/internal/payments/%2e%2e',
      '/internal/payments/a%2fb',
      '/internal/payments/a%5cb',
    ]) {
      const travRes = await request(app)
        .get(unsafeUrl)
        .set('X-Api-Key', 'primary_api_key_at_least_32_characters')
        .set(REQUEST_ID_HEADER, reqUuid);
      expect(travRes.status).toBe(403);
    }
    let rawTravStatus;
    const rawMw = createRequireApiKeyMiddleware({
      apiKey: 'primary_api_key_at_least_32_characters',
      adoptRequestId: false,
    });
    rawMw(
      {
        method: 'GET',
        originalUrl: '/internal/payments/../other',
        rawHeaders: ['X-Api-Key', 'primary_api_key_at_least_32_characters'],
      },
      {
        locals: {},
        setHeader() {},
        status(code) {
          rawTravStatus = code;
          return { json() {} };
        },
      },
      () => {},
    );
    expect(rawTravStatus).toBe(403);

    // Retired previousApiKey rejected when omitted
    const retiredRouter = express.Router();
    retiredRouter.post(
      '/payments',
      createRequireApiKeyMiddleware({ apiKey: 'primary_api_key_at_least_32_characters' }),
      (_req, res) => res.status(200).json({ data: {}, meta: { requestId: reqUuid } }),
    );
    const retiredApp = createPaymentApp({
      database: createMockDb(),
      settings: { webOrigin: 'http://localhost:5173' },
      internalRouter: retiredRouter,
    });
    expect(
      (
        await request(retiredApp)
          .post('/internal/payments')
          .set('X-Api-Key', 'previous_api_key_at_least_32_characters')
          .set(REQUEST_ID_HEADER, reqUuid)
          .send({})
      ).status,
    ).toBe(401);
  });

  it('dispatches outbound webhooks with signed rawBody, 1 attempt only, and Retry-After extraction', async () => {
    let calls = 0;
    let mode = '429';
    const server = http.createServer((req, res) => {
      calls += 1;
      if (mode === '200') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: { received: true, bookingStatus: 'CONFIRMED' },
            meta: { requestId: req.headers['x-request-id'] },
          }),
        );
        return;
      }
      if (mode === 'hang') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return;
      }
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '9' });
      res.end(
        JSON.stringify({
          error: {
            code: 'RATE_LIMITED',
            message: 'slow down',
            requestId: req.headers['x-request-id'],
          },
        }),
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      const dispatcher = createHttpWebhookDispatcher({
        coreBaseUrl: `http://127.0.0.1:${port}`,
        webhookSecret: 'webhook_secret_at_least_16_chars',
        timeoutMs: 500,
      });
      const result = await dispatcher.dispatchPaymentEvent({
        rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
        requestId: randomUUID(),
      });
      expect(calls).toBe(1);
      expect(result.status).toBe(429);
      expect(result.retryAfterMs).toBe(9000);

      // A3-L01.8: 2xx, TIMEOUT, caller abort & network error branches + requireWebhookSender config
      mode = '200';
      const okRes = await dispatcher.dispatchPaymentEvent({
        rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
        requestId: randomUUID(),
      });
      expect(okRes).toMatchObject({
        status: 200,
        code: null,
        retryAfter: null,
        data: { received: true, bookingStatus: 'CONFIRMED' },
      });

      mode = 'hang';
      const timeoutRes = await dispatcher.dispatchPaymentEvent({
        rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
        requestId: randomUUID(),
      });
      expect(timeoutRes).toMatchObject({ status: null, code: 'TIMEOUT', data: null });

      const abortedDispatcher = createHttpWebhookDispatcher({
        coreBaseUrl: `http://127.0.0.1:${port}`,
        webhookSecret: 'webhook_secret_at_least_16_chars',
        fetchImpl: async () => {
          const { S2sTransportError } = await import('@cinebook/contracts/s2s-client');
          throw new S2sTransportError('cancelled', {
            kind: 'CALLER_ABORT',
            code: 'ABORT_ERR',
            status: 499,
          });
        },
      });
      await expect(
        abortedDispatcher.dispatchPaymentEvent({
          rawBody: JSON.stringify({ eventId: randomUUID() }),
          requestId: randomUUID(),
        }),
      ).rejects.toMatchObject({ kind: 'CALLER_ABORT' });

      const netFailDispatcher = createHttpWebhookDispatcher({
        coreBaseUrl: `http://127.0.0.1:${port}`,
        webhookSecret: 'webhook_secret_at_least_16_chars',
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
      });
      expect(
        await netFailDispatcher.dispatchPaymentEvent({
          rawBody: JSON.stringify({ eventId: randomUUID() }),
          requestId: randomUUID(),
        }),
      ).toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE', data: null });

      // Config validation for requireWebhookSender (lines 85-98 of s2s-env.js)
      await expect(
        loadPaymentS2sConfig(
          {
            NODE_ENV: 'production',
            CORE_SERVICE_URL: 'http://127.0.0.1:3001',
            PAYMENT_WEBHOOK_SECRET: 'short',
          },
          { requireWebhookSender: true },
        ),
      ).rejects.toThrow(/PAYMENT_WEBHOOK_SECRET/);
      const whCfg = await loadPaymentS2sConfig(
        {
          NODE_ENV: 'production',
          CORE_SERVICE_URL: 'http://127.0.0.1:3001/',
          PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
        },
        { requireWebhookSender: true },
      );
      expect(whCfg.coreServiceUrl).toBe('http://127.0.0.1:3001');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('propagates structured Retry-After across loopback -> webhook dispatcher -> planDelivery without truncation or premature retry', async () => {
    let responseSpec = { status: 429, headers: {}, code: 'RATE_LIMITED' };
    const server = http.createServer((req, res) => {
      res.writeHead(responseSpec.status, {
        'Content-Type': 'application/json',
        ...responseSpec.headers,
      });
      res.end(
        JSON.stringify({
          error: {
            code: responseSpec.code,
            message: 'upstream rate limit',
            requestId: req.headers['x-request-id'],
          },
        }),
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();

    try {
      const dispatcher = createHttpWebhookDispatcher({
        coreBaseUrl: `http://127.0.0.1:${port}`,
        webhookSecret: 'webhook_secret_at_least_16_chars',
      });
      const dispatch = () =>
        dispatcher.dispatchPaymentEvent({
          rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
          requestId: randomUUID(),
        });

      const baseNow = Date.now();
      const budget = {
        now: baseNow,
        backoffMs: [5000, 10000],
        attemptCount: 1,
        deadlineMs: baseNow + 60_000,
      };

      // 1. Missing Retry-After -> backoff delay
      responseSpec = { status: 429, headers: {}, code: 'RATE_LIMITED' };
      const missingRes = await dispatch();
      expect(missingRes.retryAfterInfo).toEqual({ kind: 'missing', delayMs: null });
      expect(missingRes.retryAfter).toBeNull();
      expect(planDelivery({ ...budget, ...missingRes })).toEqual({
        status: 'PENDING',
        nextRetryAt: new Date(baseNow + 5000),
      });

      // 2. Malformed Retry-After -> backoff delay
      for (const bad of ['oops', '-5', '1.5']) {
        responseSpec = { status: 429, headers: { 'Retry-After': bad }, code: 'RATE_LIMITED' };
        const badRes = await dispatch();
        expect(badRes.retryAfterInfo).toEqual({ kind: 'invalid', delayMs: null });
        expect(badRes.retryAfter).toBeNull();
        expect(planDelivery({ ...budget, ...badRes })).toEqual({
          status: 'PENDING',
          nextRetryAt: new Date(baseNow + 5000),
        });
      }

      // 3. Valid finite delay shorter than deadline, never shortened below Retry-After
      responseSpec = { status: 429, headers: { 'Retry-After': '30' }, code: 'RATE_LIMITED' };
      const validRes = await dispatch();
      expect(validRes.retryAfterInfo).toEqual({ kind: 'valid', delayMs: 30_000 });
      expect(validRes.retryAfterMs).toBe(30_000);
      expect(planDelivery({ ...budget, ...validRes })).toEqual({
        status: 'PENDING',
        nextRetryAt: new Date(baseNow + 30_000),
      });

      // 4. Retry-After beyond delivery deadline -> FAILED
      responseSpec = { status: 429, headers: { 'Retry-After': '61' }, code: 'RATE_LIMITED' };
      const pastDeadlineRes = await dispatch();
      expect(pastDeadlineRes.retryAfterInfo).toEqual({ kind: 'valid', delayMs: 61_000 });
      expect(planDelivery({ ...budget, ...pastDeadlineRes })).toEqual({ status: 'FAILED' });

      // 5. Large representable delay (10 days) stays unclamped and becomes FAILED
      responseSpec = { status: 429, headers: { 'Retry-After': '864000' }, code: 'RATE_LIMITED' };
      const largeRes = await dispatch();
      expect(largeRes.retryAfterInfo).toEqual({ kind: 'valid', delayMs: 864_000_000 });
      expect(largeRes.retryAfter).toBe('864000');
      expect(planDelivery({ ...budget, ...largeRes })).toEqual({ status: 'FAILED' });

      // 6. Unrepresentable decimal seconds (including 4096, 4097, and leading zeros + overflow) -> FAILED without premature retry
      for (const hugeDecimal of [
        '9007199254741',
        '9'.repeat(400),
        '9'.repeat(4096),
        '9'.repeat(4097),
      ]) {
        responseSpec = {
          status: 429,
          headers: { 'Retry-After': hugeDecimal },
          code: 'RATE_LIMITED',
        };
        const overflowRes = await dispatch();
        expect(overflowRes.retryAfterInfo).toEqual({ kind: 'unrepresentable', delayMs: null });
        expect(overflowRes.retryAfterMs).toBeNull();
        expect(overflowRes.retryAfter).toBe(hugeDecimal);
        expect(planDelivery({ ...budget, ...overflowRes })).toEqual({ status: 'FAILED' });
      }

      // 6b. Excessive leading zeros resolve cleanly to exact canonical numerical seconds (not misclassified)
      responseSpec = {
        status: 429,
        headers: { 'Retry-After': `${'0'.repeat(4100)}15` },
        code: 'RATE_LIMITED',
      };
      const leadingZeroValidRes = await dispatch();
      expect(leadingZeroValidRes.retryAfterInfo).toEqual({ kind: 'valid', delayMs: 15_000 });
      expect(leadingZeroValidRes.retryAfterMs).toBe(15_000);
      expect(leadingZeroValidRes.retryAfter).toBe('15');
      expect(planDelivery({ ...budget, ...leadingZeroValidRes })).toEqual({
        status: 'PENDING',
        nextRetryAt: new Date(baseNow + 15_000),
      });

      responseSpec = {
        status: 429,
        headers: { 'Retry-After': `${'0'.repeat(4100)}9007199254741` },
        code: 'RATE_LIMITED',
      };
      const leadingZeroOverflowRes = await dispatch();
      expect(leadingZeroOverflowRes.retryAfterInfo).toEqual({
        kind: 'unrepresentable',
        delayMs: null,
      });
      expect(leadingZeroOverflowRes.retryAfter).toBe('9007199254741');
      expect(planDelivery({ ...budget, ...leadingZeroOverflowRes })).toEqual({ status: 'FAILED' });

      // 6c. Unrepresentable classification without a preserved dispatch value (synthetic transport error)
      const { S2sTransportError } = await import('@cinebook/contracts/s2s-client');
      const noDispatchDispatcher = createHttpWebhookDispatcher({
        coreBaseUrl: `http://127.0.0.1:${port}`,
        webhookSecret: 'webhook_secret_at_least_16_chars',
        fetchImpl: async () => {
          throw new S2sTransportError('upstream 429 without preserved dispatch string', {
            kind: 'HTTP_ERROR',
            status: 429,
            upstreamCode: 'RATE_LIMITED',
            retryAfterInfo: { kind: 'unrepresentable', delayMs: null },
          });
        },
      });
      const noDispatchRes = await noDispatchDispatcher.dispatchPaymentEvent({
        rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
        requestId: randomUUID(),
      });
      expect(noDispatchRes.retryAfterInfo).toEqual({ kind: 'unrepresentable', delayMs: null });
      expect(noDispatchRes.retryAfterMs).toBeNull();
      expect(noDispatchRes.retryAfter).toBeNull();

      // 7. HTTP-date handling (within deadline -> exact instant; beyond deadline -> FAILED)
      const targetOk = new Date(Math.ceil((baseNow + 25_000) / 1000) * 1000);
      responseSpec = {
        status: 429,
        headers: { 'Retry-After': targetOk.toUTCString() },
        code: 'RATE_LIMITED',
      };
      const dateOkRes = await dispatch();
      expect(dateOkRes.retryAfterInfo.kind).toBe('valid');
      expect(planDelivery({ ...budget, ...dateOkRes })).toEqual({
        status: 'PENDING',
        nextRetryAt: targetOk,
      });

      const targetTooLate = new Date(Math.ceil((baseNow + 90_000) / 1000) * 1000);
      responseSpec = {
        status: 429,
        headers: { 'Retry-After': targetTooLate.toUTCString() },
        code: 'RATE_LIMITED',
      };
      const dateLateRes = await dispatch();
      expect(planDelivery({ ...budget, ...dateLateRes })).toEqual({ status: 'FAILED' });

      // 8. Date addition overflow at actual consumer clock
      const edgeSeconds = String(Math.floor((8_640_000_000_000_000 - Date.now()) / 1000) - 5);
      responseSpec = {
        status: 429,
        headers: { 'Retry-After': edgeSeconds },
        code: 'RATE_LIMITED',
      };
      const edgeRes = await dispatch();
      expect(edgeRes.retryAfterInfo.kind).toBe('valid');
      const laterClock = Date.now() + 30_000;
      expect(
        planDelivery({
          ...budget,
          now: laterClock,
          deadlineMs: laterClock + 60_000,
          ...edgeRes,
        }),
      ).toEqual({ status: 'FAILED' });

      // 9. Preserve existing 503 behavior (Retry-After parsed cleanly, planDelivery keeps backoff for 503)
      responseSpec = {
        status: 503,
        headers: { 'Retry-After': '30' },
        code: 'SERVICE_UNAVAILABLE',
      };
      const res503 = await dispatch();
      expect(res503.retryAfterInfo).toEqual({ kind: 'valid', delayMs: 30_000 });
      expect(planDelivery({ ...budget, ...res503 })).toEqual({
        status: 'PENDING',
        nextRetryAt: new Date(baseNow + 5000),
      });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
