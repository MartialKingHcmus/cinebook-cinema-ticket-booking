import { randomBytes, randomUUID } from 'node:crypto';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { REQUEST_ID_HEADER } from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';
import { sendTemplateEmail } from '../src/modules/templates/index.js';
import { startServer } from '../src/server.js';
import {
  attachNotificationEmailWorker,
  createNotificationInternalRouter,
  loadNotificationRuntimeEntrypointOptions,
} from '../src/shared/runtime-assembly.js';

describe('Notification runtime integration preparation (TASK 2)', () => {
  it('mounts /internal/notifications via M06.5 rotation middleware and canonical sendSuccess', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const k2 = await generateKeyPair('EdDSA', { extractable: true });
    const spki1 = await exportSPKI(k1.publicKey);
    const spki2 = await exportSPKI(k2.publicKey);
    const payloadRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };
    const fpRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };

    const runtimeOptions = await loadNotificationRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_NOTIFICATION_INTERNAL_API: 'true',
      S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1, k2: spki2 }),
      NOTIFICATION_PAYLOAD_KEYS_JSON: JSON.stringify(payloadRing),
      NOTIFICATION_FINGERPRINT_KEYS_JSON: JSON.stringify(fpRing),
    });

    const foundId = randomUUID();
    const db = Object.assign(
      () => ({
        where: (cond) => ({
          first: async () =>
            cond?.id === foundId
              ? {
                  id: foundId,
                  status: 'QUEUED',
                  attempt_count: 0,
                  sent_at: null,
                }
              : null,
        }),
      }),
      { raw: async () => ({ rows: [{ '?column?': 1 }] }) },
    );
    const settings = { webOrigin: 'http://localhost:5173' };
    const app = createApp({
      database: db,
      settings,
      internalRouter: createNotificationInternalRouter({
        database: db,
        settings,
        internalConfig: runtimeOptions.internalConfig,
      }),
    });

    const reqId = randomUUID();
    const readTok = await new SignJWT({ scope: 'notifications:read' })
      .setIssuer('core-service')
      .setAudience('notification-service')
      .setIssuedAt()
      .setExpirationTime('45s')
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: 'k2' })
      .sign(k2.privateKey);

    const statusRes = await request(app)
      .get(`/internal/notifications/${foundId}`)
      .set('Authorization', `Bearer ${readTok}`)
      .set(REQUEST_ID_HEADER, reqId);
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers['x-request-id']).toBe(reqId);
    expect(statusRes.headers['cache-control']).toBe('no-store');
    expect(statusRes.body.data.notificationId).toBe(foundId);
    expect(statusRes.body.meta.requestId).toBe(reqId);

    // Wrong scope rejected fail-closed with 401 INVALID_SERVICE_TOKEN
    const wrongScopeRes = await request(app)
      .post('/internal/notifications/email')
      .set('Authorization', `Bearer ${readTok}`)
      .set(REQUEST_ID_HEADER, reqId)
      .send({});
    expect(wrongScopeRes.status).toBe(401);
    expect(wrongScopeRes.body.error.code).toBe('INVALID_SERVICE_TOKEN');
  });

  it('starts and drains notification email worker cleanly before closing DB pool', async () => {
    const k1 = await generateKeyPair('EdDSA', { extractable: true });
    const spki1 = await exportSPKI(k1.publicKey);
    const payloadRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };
    const fpRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };

    const destroy = vi.fn(async () => {});
    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        ENABLE_NOTIFICATION_INTERNAL_API: 'true',
        ENABLE_NOTIFICATION_EMAIL_WORKER: 'true',
        NOTIFICATION_WORKER_POLL_INTERVAL_MS: '150',
        S2S_ED25519_PUBLIC_KEYS_JSON: JSON.stringify({ k1: spki1 }),
        NOTIFICATION_PAYLOAD_KEYS_JSON: JSON.stringify(payloadRing),
        NOTIFICATION_FINGERPRINT_KEYS_JSON: JSON.stringify(fpRing),
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1025',
        MAIL_FROM: 'no-reply@cinebook.local',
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

  it('enforces Auth email expiresAt deadline prior to SMTP dispatch', async () => {
    const sendMail = vi.fn(async () => ({ accepted: ['user@example.test'] }));
    const res = await sendTemplateEmail({
      transport: { sendMail },
      from: 'no-reply@cinebook.local',
      webOrigin: 'http://localhost:5173',
      template: {
        code: 'VERIFY_EMAIL',
        subject_template: 'Verify {{recipientName}}',
        body_template: 'Open {{actionUrl}}',
      },
      message: {
        templateCode: 'VERIFY_EMAIL',
        recipientName: 'User',
        recipientEmail: 'user@example.test',
        payload: {
          actionUrl: 'http://localhost:5173/verify-email?token=abc',
          expiresAt: '2026-12-25T10:00:00.000Z',
        },
      },
      clock: () => Date.parse('2026-12-25T10:00:01.000Z'),
      deadlineMs: Date.parse('2026-12-25T11:00:00.000Z'),
    });
    expect(res).toEqual({ outcome: 'EXPIRED' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('requires STARTTLS for authenticated SMTP without disabling TLS globally, while preserving unauthenticated local Mailpit', async () => {
    const payloadRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };
    const fpRing = { current: 1, keys: { 1: randomBytes(32).toString('base64') } };
    const makeDb = () => Object.assign(() => ({}), { raw: async () => ({ rows: [] }) });
    const makeLifecycle = () => ({
      isShuttingDown: () => false,
      registerCleanupHook: () => {},
    });

    const inspectTransport = async (smtpOverrides) => {
      const runtimeOptions = await loadNotificationRuntimeEntrypointOptions({
        NODE_ENV: 'test',
        ENABLE_NOTIFICATION_EMAIL_WORKER: 'true',
        NOTIFICATION_PAYLOAD_KEYS_JSON: JSON.stringify(payloadRing),
        NOTIFICATION_FINGERPRINT_KEYS_JSON: JSON.stringify(fpRing),
        MAIL_FROM: 'no-reply@cinebook.local',
        ...smtpOverrides,
      });
      let capturedOptions = null;
      await attachNotificationEmailWorker({
        database: makeDb(),
        settings: { webOrigin: 'http://localhost:5173' },
        lifecycle: makeLifecycle(),
        workerConfig: runtimeOptions.workerConfig,
        createTransportFn: (opts) => {
          capturedOptions = opts;
          return { sendMail: async () => ({ accepted: [] }) };
        },
        createWorkerFn: async () => async () => 'IDLE',
      });
      return capturedOptions;
    };

    // 1. Authenticated SMTP without SMTP_SECURE=true must require STARTTLS (never ignoreTLS)
    const authStartTls = await inspectTransport({
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'mailer',
      SMTP_PASS: 'secret-pass',
    });
    expect(authStartTls.secure).toBe(false);
    expect(authStartTls.requireTLS).toBe(true);
    expect(authStartTls.ignoreTLS).toBeUndefined();

    // 2. Authenticated SMTP with SMTP_SECURE=true uses implicit TLS
    const authImplicitTls = await inspectTransport({
      SMTP_HOST: 'smtp.example.test',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'mailer',
      SMTP_PASS: 'secret-pass',
    });
    expect(authImplicitTls.secure).toBe(true);
    expect(authImplicitTls.ignoreTLS).toBeUndefined();

    // 3. Unauthenticated remote SMTP does not disable STARTTLS by default
    const remoteUnauth = await inspectTransport({
      SMTP_HOST: 'relay.example.test',
      SMTP_PORT: '25',
      SMTP_SECURE: 'false',
    });
    expect(remoteUnauth.ignoreTLS).toBeUndefined();
    expect(remoteUnauth.requireTLS).toBeUndefined();

    // 4. Unauthenticated local Mailpit / loopback preserves ignoreTLS for local E2E
    for (const host of ['mailpit', '127.0.0.1', 'localhost']) {
      const localSink = await inspectTransport({
        SMTP_HOST: host,
        SMTP_PORT: '1025',
        SMTP_SECURE: 'false',
      });
      expect(localSink.ignoreTLS).toBe(true);
      expect(localSink.requireTLS).toBeUndefined();
    }
  });
});
