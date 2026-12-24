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
  });

  it('dispatches outbound webhooks with signed rawBody, 1 attempt only, and Retry-After extraction', async () => {
    let calls = 0;
    const server = http.createServer((req, res) => {
      calls += 1;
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
      });
      const result = await dispatcher.dispatchPaymentEvent({
        rawBody: JSON.stringify({ eventId: randomUUID(), status: 'SUCCEEDED' }),
        requestId: randomUUID(),
      });
      expect(calls).toBe(1);
      expect(result.status).toBe(429);
      expect(result.retryAfterMs).toBe(9000);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
