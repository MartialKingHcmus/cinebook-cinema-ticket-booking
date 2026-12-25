import { randomUUID } from 'node:crypto';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER } from '@cinebook/contracts/request-context';
import { createApp as createNotificationApp } from '../src/app.js';
import { loadNotificationS2sConfig } from '../src/config/s2s-env.js';
import {
  acceptsServiceToken,
  createRequireServiceTokenMiddleware,
} from '../src/shared/service-auth.js';

function createMockDb() {
  return { raw: async () => ({ rows: [{ '?column?': 1 }] }) };
}

describe('M06.5 Notification Service S2S Token Middleware, Allowlist & Rotation', () => {
  it('enforces kid, audience, scope allowlist, rotation and post-auth UUID requestId', async () => {
    const k1 = await generateKeyPair('EdDSA');
    const k2 = await generateKeyPair('EdDSA');
    const wrongKp = await generateKeyPair('EdDSA');
    const spki1 = await exportSPKI(k1.publicKey);
    const spki2 = await exportSPKI(k2.publicKey);

    await expect(
      loadNotificationS2sConfig({ NODE_ENV: 'production' }, { requireTokenVerifier: true }),
    ).rejects.toThrow(/S2S_ED25519_PUBLIC_KEYS_JSON/);

    const cfg = await loadNotificationS2sConfig(
      { NODE_ENV: 'test', S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1, k2: spki2 }) },
      { requireTokenVerifier: true },
    );

    const now = Math.floor(Date.now() / 1000);
    const signToken = (priv, kid, overrides = {}) =>
      new SignJWT({
        iss: 'core-service',
        aud: 'notification-service',
        scope: 'notifications:send',
        iat: now,
        exp: now + 60,
        ...overrides,
      })
        .setProtectedHeader(kid ? { alg: 'EdDSA', typ: 'JWT', kid } : { alg: 'EdDSA', typ: 'JWT' })
        .sign(priv);

    expect(
      await acceptsServiceToken({
        token: await signToken(k1.privateKey, null),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signToken(k1.privateKey, 'unknown'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signToken(wrongKp.privateKey, 'k1'),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signToken(k2.privateKey, 'k2', {
          aud: 'payment-service',
          scope: 'payments:facts:read',
        }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);

    const router = express.Router();
    const authMw = createRequireServiceTokenMiddleware({ publicKeys: cfg.ed25519PublicKeys });
    router.post('/notifications/email', authMw, (req, res) =>
      res.status(202).json({ data: { scope: req.serviceAuth.scope }, meta: { requestId: req.id } }),
    );
    router.get('/notifications/:id', authMw, (req, res) =>
      res.status(200).json({
        data: { id: req.params.id, scope: req.serviceAuth.scope },
        meta: { requestId: req.id },
      }),
    );
    router.get('/other', authMw, (req, res) =>
      res.status(200).json({ data: {}, meta: { requestId: req.id } }),
    );

    const app = createNotificationApp({
      database: createMockDb(),
      settings: { webOrigin: 'http://localhost:5173' },
      internalRouter: router,
    });
    const reqUuid = randomUUID();

    // Unauthenticated returns 401 with local reqId
    const resUnauth = await request(app)
      .post('/internal/notifications/email')
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resUnauth.status).toBe(401);
    expect(resUnauth.headers['x-request-id']).not.toBe(reqUuid);

    // notifications:read token cannot call POST /notifications/email -> 401
    const readTok = await signToken(k1.privateKey, 'k1', { scope: 'notifications:read' });
    const resWrongScope = await request(app)
      .post('/internal/notifications/email')
      .set('Authorization', `Bearer ${readTok}`)
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resWrongScope.status).toBe(401);

    // notifications:send token cannot call GET /internal/other -> 403
    const sendTok = await signToken(k2.privateKey, 'k2', { scope: 'notifications:send' });
    const resForbidden = await request(app)
      .get('/internal/other')
      .set('Authorization', `Bearer ${sendTok}`)
      .set(REQUEST_ID_HEADER, reqUuid);
    expect(resForbidden.status).toBe(403);
    expect(resForbidden.body.error.code).toBe('FORBIDDEN');

    // Valid legacy req_... rejected post-auth 400
    const resLegacyId = await request(app)
      .post('/internal/notifications/email')
      .set('Authorization', `Bearer ${sendTok}`)
      .set(REQUEST_ID_HEADER, 'req_legacy_not_allowed')
      .send({});
    expect(resLegacyId.status).toBe(400);

    // Valid notifications:send & notifications:read succeed with adopted UUID
    const resSendOk = await request(app)
      .post('/internal/notifications/email')
      .set('Authorization', `Bearer ${sendTok}`)
      .set(REQUEST_ID_HEADER, reqUuid)
      .send({});
    expect(resSendOk.status).toBe(202);
    expect(resSendOk.headers['x-request-id']).toBe(reqUuid);

    const notifId = randomUUID();
    const resGetOk = await request(app)
      .get(`/internal/notifications/${notifId}`)
      .set('Authorization', `Bearer ${readTok}`)
      .set(REQUEST_ID_HEADER, reqUuid);
    expect(resGetOk.status).toBe(200);
    expect(resGetOk.headers['x-request-id']).toBe(reqUuid);

    // A3-L01.2 / L01.3 / L01.4 / L01.7: traversal, duplicate auth headers, wrong auth type, JWT alg/array/iat/ttl bounds, empty allowlist
    expect(() =>
      createRequireServiceTokenMiddleware({
        publicKeys: cfg.ed25519PublicKeys,
        allowedEndpoints: [],
      }),
    ).toThrow(/non-empty endpoint allowlist/);

    const rsaPair = await generateKeyPair('RS256', { extractable: true });
    await expect(
      loadNotificationS2sConfig(
        {
          NODE_ENV: 'production',
          S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: await exportSPKI(rsaPair.publicKey) }),
        },
        { requireTokenVerifier: true },
      ),
    ).rejects.toThrow(/S2S_ED25519_PUBLIC_KEYS_JSON/);

    expect(
      await acceptsServiceToken({
        token: await new SignJWT({
          iss: 'core-service',
          aud: 'notification-service',
          scope: 'notifications:send',
          iat: now,
          exp: now + 30,
        })
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: 'k1' })
          .sign(new TextEncoder().encode('n'.repeat(32))),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);

    expect(
      await acceptsServiceToken({
        token: await signToken(k2.privateKey, 'k2', { aud: ['notification-service'] }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signToken(k2.privateKey, 'k2', { scope: ['notifications:send'] }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);
    expect(
      await acceptsServiceToken({
        token: await signToken(k2.privateKey, 'k2', { iat: now + 10, exp: now + 40 }),
        publicKeys: cfg.ed25519PublicKeys,
        scope: 'notifications:send',
      }),
    ).toBe(false);

    // Duplicate mixed-case Authorization headers rejected 401
    expect(
      (
        await request(app)
          .post('/internal/notifications/email')
          .set('Authorization', [`Bearer ${sendTok}`, `Bearer ${sendTok}`])
          .set(REQUEST_ID_HEADER, reqUuid)
          .send({})
      ).status,
    ).toBe(401);

    // API key rejected fail-closed 401
    expect(
      (
        await request(app)
          .post('/internal/notifications/email')
          .set('X-Api-Key', 'p'.repeat(40))
          .set(REQUEST_ID_HEADER, reqUuid)
          .send({})
      ).status,
    ).toBe(401);

    // Traversal / encoded separators rejected 403
    for (const badPath of [
      '/internal/notifications/%2e%2e',
      '/internal/notifications/a%2fb',
      '/internal/notifications/a%5cb',
    ]) {
      expect(
        (
          await request(app)
            .get(badPath)
            .set('Authorization', `Bearer ${readTok}`)
            .set(REQUEST_ID_HEADER, reqUuid)
        ).status,
      ).toBe(403);
    }
    let rawTravStatus;
    await authMw(
      {
        method: 'GET',
        originalUrl: '/internal/notifications/../other',
        rawHeaders: ['Authorization', `Bearer ${readTok}`, 'X-Request-Id', reqUuid],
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
  });
});
