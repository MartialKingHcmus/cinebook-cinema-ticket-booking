import { randomUUID } from 'node:crypto';
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { REQUEST_ID_HEADER } from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';
import { planDelivery } from '../src/modules/webhooks/delivery.js';
import { startServer } from '../src/server.js';
import {
  createPaymentInternalRouter,
  loadPaymentRuntimeEntrypointOptions,
} from '../src/shared/runtime-assembly.js';

describe('Payment runtime integration preparation & M065-PAY-01 (TASK 2)', () => {
  it('mounts /internal/payments via M06.5 rotation middlewares and syncs X-Request-Id via sendSuccess', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const spki1 = await exportSPKI(k1.publicKey);
    const primaryKey = 'a'.repeat(32);
    const prevKey = 'b'.repeat(32);
    const db = Object.assign(
      () => {
        const chain = {
          leftJoin: () => chain,
          whereIn: () => chain,
          where: () => chain,
          select: async () => [],
        };
        return chain;
      },
      { raw: async () => ({ rows: [{ '?column?': 1 }] }) },
    );

    const runtimeOptions = await loadPaymentRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_PAYMENT_INTERNAL_API: 'true',
      CORE_TO_PAYMENT_API_KEY: primaryKey,
      CORE_TO_PAYMENT_API_KEY_PREVIOUS: prevKey,
      S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
    });

    const settings = { webOrigin: 'http://localhost:5173' };
    const app = createApp({
      database: db,
      settings,
      internalRouter: createPaymentInternalRouter({
        database: db,
        settings,
        internalConfig: runtimeOptions.internalConfig,
      }),
    });

    const reqId = randomUUID();
    const token = await new SignJWT({ scope: 'payments:facts:read' })
      .setIssuer('core-service')
      .setAudience('payment-service')
      .setIssuedAt()
      .setExpirationTime('45s')
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: 'k1' })
      .sign(k1.privateKey);

    // Facts batch with rotated kid + valid UUID sets canonical X-Request-Id header & Cache-Control
    const factsRes = await request(app)
      .post('/internal/payments/facts/batch')
      .set('Authorization', `Bearer ${token}`)
      .set(REQUEST_ID_HEADER, reqId)
      .send({ bookingReferences: ['CBK9F4K2M8'] });
    expect(factsRes.status).toBe(200);
    expect(factsRes.headers['x-request-id']).toBe(reqId);
    expect(factsRes.headers['cache-control']).toBe('no-store');
    expect(factsRes.body.meta.requestId).toBe(reqId);

    // Rotated previous API key reaches Zod query validation (400 INVALID_REQUEST)
    const lookupRes = await request(app)
      .get('/internal/payments')
      .set('X-Api-Key', prevKey)
      .set(REQUEST_ID_HEADER, reqId);
    expect(lookupRes.status).toBe(400);
    expect(lookupRes.headers['x-request-id']).toBe(reqId);

    // Missing API key fails closed 401 INVALID_API_KEY with local requestId
    const badRes = await request(app).get('/internal/payments').set(REQUEST_ID_HEADER, reqId);
    expect(badRes.status).toBe(401);
    expect(badRes.body.error.code).toBe('INVALID_API_KEY');
    expect(badRes.headers['x-request-id']).not.toBe(reqId);
  });

  it('closes M065-PAY-01 by failing closed on unrepresentable Retry-After without raw header fallback', () => {
    const now = Date.now();
    const budget = {
      status: 429,
      code: 'RATE_LIMITED',
      attemptCount: 1,
      backoffMs: [5000, 15000],
      deadlineMs: now + 60_000,
      now,
    };

    expect(
      planDelivery({
        ...budget,
        retryAfter: null,
        retryAfterInfo: { kind: 'unrepresentable', delayMs: null },
      }),
    ).toEqual({ status: 'FAILED' });

    expect(
      planDelivery({
        ...budget,
        retryAfter: null,
        retryAfterInfo: { kind: 'valid', delayMs: 25_000 },
      }),
    ).toEqual({
      status: 'PENDING',
      nextRetryAt: new Date(now + 25_000),
    });
  });

  it('starts and gracefully stops payment webhook worker loop on server stop', async () => {
    const destroy = vi.fn(async () => {});
    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        ENABLE_PAYMENT_WEBHOOK_WORKER: 'true',
        PAYMENT_WEBHOOK_POLL_INTERVAL_MS: '150',
        CORE_SERVICE_URL: 'http://127.0.0.1:3001',
        PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
      },
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => ({ raw: async () => ({ rows: [] }), destroy }),
      attachSignalHandlers: false,
    });
    const res = await request(started.server).get('/ready');
    expect(res.status).toBe(200);
    const stopRes = await started.stop('SIGTERM');
    expect(stopRes.timedOut).toBe(false);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('guards PR #68 mock-result receiver against production env and mounts behind requireCore + demoGrant in test/dev', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const spki1 = await exportSPKI(k1.publicKey);
    const primaryKey = 'a'.repeat(32);
    const grantSecret = 'd'.repeat(32);

    await expect(
      loadPaymentRuntimeEntrypointOptions({
        NODE_ENV: 'production',
        ENABLE_PAYMENT_INTERNAL_API: 'true',
        ENABLE_PAYMENT_DEMO_MODE: 'true',
        PAYMENT_DEMO_GRANT_SECRET: grantSecret,
        CORE_TO_PAYMENT_API_KEY: primaryKey,
        S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
      }),
    ).rejects.toThrow(/forbidden outside development and test/i);

    const runtimeOptions = await loadPaymentRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_PAYMENT_INTERNAL_API: 'true',
      ENABLE_PAYMENT_DEMO_MODE: 'true',
      PAYMENT_DEMO_GRANT_SECRET: grantSecret,
      CORE_TO_PAYMENT_API_KEY: primaryKey,
      S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
    });
    const db = Object.assign(() => ({}), { raw: async () => ({ rows: [{ '?column?': 1 }] }) });
    const app = createApp({
      database: db,
      settings: { webOrigin: 'http://localhost:5173' },
      internalRouter: createPaymentInternalRouter({
        database: db,
        settings: { webOrigin: 'http://localhost:5173' },
        internalConfig: runtimeOptions.internalConfig,
      }),
    });

    // Missing grant fails closed 401 before touching DB
    const noGrantRes = await request(app)
      .post(`/internal/payments/${randomUUID()}/mock-result`)
      .set('X-Api-Key', primaryKey)
      .set(REQUEST_ID_HEADER, randomUUID())
      .send({ status: 'SUCCEEDED' });
    expect(noGrantRes.status).toBe(401);

    // Demo grant endpoint is wired via #74 demoSecret/apiKey/previousApiKey (reaches DB/404 cleanly)
    const missingGrantRes = await request(app)
      .post(`/internal/payments/${randomUUID()}/demo-grant`)
      .set('X-Api-Key', primaryKey)
      .set(REQUEST_ID_HEADER, randomUUID())
      .send({});
    expect(missingGrantRes.status).not.toBe(401);
    expect(missingGrantRes.status).not.toBe(403);
  });

  it('rejects missing/non-dev NODE_ENV and reused demo grant secrets fail-closed', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const spki1 = await exportSPKI(k1.publicKey);
    const priv1 = await exportPKCS8(k1.privateKey);
    const primaryKey = 'a'.repeat(32);
    const prevKey = 'b'.repeat(32);
    const webhookSecret = 'w'.repeat(32);

    for (const badNodeEnv of [undefined, 'staging', 'production']) {
      await expect(
        loadPaymentRuntimeEntrypointOptions({
          ...(badNodeEnv !== undefined ? { NODE_ENV: badNodeEnv } : {}),
          ENABLE_PAYMENT_INTERNAL_API: 'true',
          ENABLE_PAYMENT_DEMO_MODE: 'true',
          PAYMENT_DEMO_GRANT_SECRET: 'd'.repeat(32),
          CORE_TO_PAYMENT_API_KEY: primaryKey,
          S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
        }),
      ).rejects.toThrow(/forbidden outside development and test/i);
    }

    for (const reused of [primaryKey, prevKey, webhookSecret, priv1]) {
      await expect(
        loadPaymentRuntimeEntrypointOptions({
          NODE_ENV: 'test',
          ENABLE_PAYMENT_INTERNAL_API: 'true',
          ENABLE_PAYMENT_DEMO_MODE: 'true',
          PAYMENT_DEMO_GRANT_SECRET: reused,
          CORE_TO_PAYMENT_API_KEY: primaryKey,
          CORE_TO_PAYMENT_API_KEY_PREVIOUS: prevKey,
          PAYMENT_WEBHOOK_SECRET: webhookSecret,
          S2S_ED25519_PRIVATE_KEY: priv1,
          S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
        }),
      ).rejects.toThrow(/distinct/i);
    }

    // Compose default: demo disabled with empty PAYMENT_DEMO_GRANT_SECRET boots cleanly
    const disabledDemoOptions = await loadPaymentRuntimeEntrypointOptions({
      NODE_ENV: 'development',
      ENABLE_PAYMENT_INTERNAL_API: 'true',
      ENABLE_PAYMENT_DEMO_MODE: 'false',
      PAYMENT_DEMO_GRANT_SECRET: '',
      CORE_TO_PAYMENT_API_KEY: primaryKey,
      S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
    });
    expect(disabledDemoOptions.internalConfig.demo).toBeUndefined();
  });
});
