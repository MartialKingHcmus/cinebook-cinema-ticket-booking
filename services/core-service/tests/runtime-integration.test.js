import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createBookingSweeper } from '../src/modules/bookings/sweeper.js';
import {
  classifyNotificationDeliveryFailure,
  computeBookingNotifyDeadlineMs,
  GOV_D09_RETRY_DELAYS_MS,
} from '../src/modules/bookings/notification-payload.js';
import { startServer } from '../src/server.js';
import { createMockPaymentService } from '../src/modules/bookings/mock-payment-service.js';
import { createBookingsModule } from '../src/modules/bookings/index.js';
import { createBookingsRouter } from '../src/modules/bookings/router.js';
import { createHttpPaymentClient } from '../src/shared/s2s-clients.js';
import {
  DEFERRED_INTEGRATION_BLOCKERS,
  loadCoreRuntimeEntrypointOptions,
  mountCoreProtectedFeatureRouters,
} from '../src/shared/runtime-assembly.js';

function createDbStub() {
  const db = () => {
    const chain = {
      where: () => chain,
      join: () => chain,
      select: () => chain,
      orderBy: async () => [],
      first: async () => null,
      insert: async () => [],
      update: async () => 0,
      del: async () => 0,
    };
    return chain;
  };
  db.raw = async () => ({ rows: [{ '?column?': 1 }] });
  db.destroy = vi.fn(async () => {});
  return db;
}

describe('Core runtime integration preparation (TASK 2)', () => {
  it('rejects VNPAY Sandbox in production or without checkout', async () => {
    for (const env of [
      { NODE_ENV: 'production', ENABLE_TV4_BOOKINGS: 'true' },
      { NODE_ENV: 'test' },
    ]) {
      await expect(
        loadCoreRuntimeEntrypointOptions({ ...env, ENABLE_CORE_VNPAY_CHECKOUT: 'true' }),
      ).rejects.toThrow(/VNPAY Sandbox/);
    }
  });

  it('blocks GOV-D06 PII redaction and sweeper without bookings, and fails closed on missing Auth email config', async () => {
    await expect(
      loadCoreRuntimeEntrypointOptions({ ENABLE_GOV_D06_PII_REDACTION: 'true' }),
    ).rejects.toThrow(/GOV-D06/);

    await expect(
      loadCoreRuntimeEntrypointOptions({ ENABLE_CORE_BOOKING_SWEEPER: 'true' }),
    ).rejects.toThrow(/ENABLE_TV4_BOOKINGS/);

    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    await expect(
      loadCoreRuntimeEntrypointOptions({
        NODE_ENV: 'test',
        ENABLE_CORE_AUTH: 'true',
        ENABLE_CORE_AUTH_EMAIL: 'true',
        JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
        JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
      }),
    ).rejects.toThrow(/NOTIFICATION_SERVICE_URL/);
  });

  it('wires Auth email delivery, Bookings, Reports client, and sweeps cleanly with graceful shutdown', async () => {
    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    const s2sKp = await generateKeyPair('EdDSA', { extractable: true });

    const deliveredRequests = [];
    const notifServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      deliveredRequests.push({
        url: req.url,
        auth: req.headers.authorization,
        requestId: req.headers['x-request-id'],
        idempotencyKey: req.headers['idempotency-key'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      res.writeHead(202, {
        'Content-Type': 'application/json',
        'X-Request-Id': req.headers['x-request-id'],
      });
      res.end(
        JSON.stringify({
          data: { notificationId: randomUUID(), status: 'QUEUED' },
          meta: { requestId: req.headers['x-request-id'] },
        }),
      );
    });
    await new Promise((r) => notifServer.listen(0, '127.0.0.1', r));
    const notifPort = notifServer.address().port;

    try {
      const env = {
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_CORE_AUTH: 'true',
        ENABLE_CORE_AUTH_EMAIL: 'true',
        ENABLE_TV4_BOOKINGS: 'true',
        ENABLE_TV4_ADMIN_BOOKINGS: 'true',
        ENABLE_TV5_REPORTS_CLIENT: 'true',
        ENABLE_CORE_BOOKING_SWEEPER: 'true',
        CORE_SWEEPER_POLL_INTERVAL_MS: '100',
        JWT_ACCESS_KEY_ID: 'auth-k1',
        JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
        JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
        SEAT_HOLD_SECRET: 'h'.repeat(32),
        TICKET_QR_SECRET_V1: 'q'.repeat(32),
        PAYMENT_SERVICE_URL: 'http://127.0.0.1:3002',
        CORE_TO_PAYMENT_API_KEY: 'p'.repeat(32),
        PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
        NOTIFICATION_SERVICE_URL: `http://127.0.0.1:${notifPort}`,
        S2S_ED25519_KEY_ID: 's2s-k1',
        S2S_ED25519_PRIVATE_KEY: await exportPKCS8(s2sKp.privateKey),
      };

      const runtimeOptions = await loadCoreRuntimeEntrypointOptions(env);
      expect(runtimeOptions.notificationClient).toBeDefined();
      expect(runtimeOptions.featureConfig.bookings?.notifyPolicy).toBe('gov-d09');
      expect(runtimeOptions.featureConfig.reportsPaymentFactsClient).toBeDefined();
      expect(runtimeOptions.workerConfig).toEqual({
        enableBookingSweeper: true,
        pollIntervalMs: 100,
      });

      const app = createApp({
        database: createDbStub(),
        settings: { webOrigin: env.WEB_ORIGIN },
        authConfig: runtimeOptions.authConfig,
        notificationClient: runtimeOptions.notificationClient,
        featureConfig: runtimeOptions.featureConfig,
      });
      expect(app.locals.coreFeatureAssembly.mounted).toEqual([
        'tv2-admin',
        'tv2-manager',
        'tv3-protected',
        'tv4-bookings',
        'tv4-admin-bookings',
        'tv5-reports',
      ]);
      expect(app.locals.coreFeatureAssembly.reportsContext).not.toBeNull();

      // Exercise wired Auth notificationClient directly via loopback M06.5 client
      const ack = await runtimeOptions.notificationClient.sendEmail(
        {
          templateCode: 'VERIFY_EMAIL',
          recipientEmail: 'user@example.test',
          recipientName: 'User',
          payload: {
            actionUrl: 'http://localhost:5173/verify-email?token=abc',
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
        },
        { idempotencyKey: `notify:verify-email:${randomUUID()}` },
      );
      expect(ack.status).toBe('QUEUED');
      expect(deliveredRequests[0].url).toBe('/internal/notifications/email');
      expect(deliveredRequests[0].auth).toMatch(/^Bearer /);

      // Mount lifecycle startServer with booking sweeper loop & verify clean shutdown before db.destroy
      const db = createDbStub();
      const started = await startServer({
        env,
        loadConfigFn: () => ({ port: 0, webOrigin: env.WEB_ORIGIN }),
        createDbClientFn: () => db,
        attachSignalHandlers: false,
      });
      const healthRes = await request(started.server).get('/health');
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers['x-request-id']).toBeDefined();
      const shutdownResult = await started.stop('SIGTERM');
      expect(shutdownResult.timedOut).toBe(false);
      expect(db.destroy).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise((r) => notifServer.close(r));
    }
  });

  it('enforces M065-D09-01 GOV-D09 30/60/120/240/420s schedule, 15m deadline, and unrepresentable Retry-After fail-closed', () => {
    const confirmedAt = new Date('2026-12-25T10:00:00.000Z');
    const deadlineMs = computeBookingNotifyDeadlineMs(confirmedAt);
    expect(deadlineMs).toBe(confirmedAt.getTime() + 15 * 60_000);

    for (const [idx, expectedDelay] of GOV_D09_RETRY_DELAYS_MS.entries()) {
      const res = classifyNotificationDeliveryFailure(
        Object.assign(new Error('503'), { status: 503 }),
        {
          retryCount: idx,
          now: confirmedAt,
          retryScheduleMs: GOV_D09_RETRY_DELAYS_MS,
          deadlineMs,
        },
      );
      expect(res.terminal).toBe(false);
      expect(res.delayMs).toBe(expectedDelay);
    }

    // Exceeds fixed 15m deadline -> terminal stop even if retryCount === 0
    const nearDeadline = new Date('2026-12-25T10:14:40.000Z');
    expect(
      classifyNotificationDeliveryFailure(Object.assign(new Error('503'), { status: 503 }), {
        retryCount: 0,
        now: nearDeadline,
        retryScheduleMs: GOV_D09_RETRY_DELAYS_MS,
        deadlineMs,
      }),
    ).toEqual({
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    });

    // Unrepresentable Retry-After never throws Invalid Date and stops cleanly
    expect(
      classifyNotificationDeliveryFailure(
        Object.assign(new Error('429 overflow'), {
          status: 429,
          retryAfterInfo: { kind: 'unrepresentable', delayMs: null },
        }),
        {
          retryCount: 0,
          now: confirmedAt,
          retryScheduleMs: GOV_D09_RETRY_DELAYS_MS,
          deadlineMs,
        },
      ),
    ).toEqual({
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    });

    // Missing confirmedAt fails closed when deadline is required (never resets clock)
    expect(
      classifyNotificationDeliveryFailure(Object.assign(new Error('503'), { status: 503 }), {
        retryCount: 0,
        now: confirmedAt,
        retryScheduleMs: GOV_D09_RETRY_DELAYS_MS,
        confirmedAt: null,
      }),
    ).toEqual({
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    });
  });

  it('rejects legacy notifyPolicy fallback and production secret reuse, and expires restarted bookings past 15m without dispatching', async () => {
    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    const holdSecret = 'h'.repeat(32);

    await expect(
      loadCoreRuntimeEntrypointOptions({
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://cinebook.example.test',
        ENABLE_TV4_SEAT_RESERVATIONS: 'true',
        JWT_ACCESS_KEY_ID: 'auth-k1',
        JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
        JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
        SEAT_HOLD_SECRET: holdSecret,
        SEAT_GUEST_SESSION_SECRET: holdSecret,
        SEAT_IP_HASH_PEPPER: 'p'.repeat(32),
      }),
    ).rejects.toThrow(/SEAT_GUEST_SESSION_SECRET/);

    const app = createApp({
      database: createDbStub(),
      settings: { webOrigin: 'http://localhost:5173' },
    });
    const fakeAuthModule = {
      middlewares: {
        authenticate: () => (_r, _s, n) => n(),
        optionalAuthenticate: () => (_r, _s, n) => n(),
        authorize: () => (_r, _s, n) => n(),
        scopeToCinema: () => (_r, _s, n) => n(),
      },
    };
    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createDbStub(),
        authModule: fakeAuthModule,
        featureConfig: {
          enableTv2Admin: false,
          enableTv3Protected: false,
          bookings: {
            holdSecret,
            webhookSecret: 'w'.repeat(32),
            qrSecrets: { 1: 'q'.repeat(32) },
            paymentClient: { createPayment: async () => null },
            notifyPolicy: 'legacy',
          },
        },
      }),
    ).toThrow(/notifyPolicy 'gov-d09'/);

    // Sweeper restart 16 minutes after confirmedAt must stop terminal without calling notificationClient
    const confirmedAt = new Date('2026-12-25T10:00:00.000Z');
    const restartedNow = new Date('2026-12-25T10:16:00.000Z');
    const updates = [];
    const sendSpy = vi.fn();
    const tx = {
      lockBookingForUpdate: async () => ({
        id: randomUUID(),
        status: 'CONFIRMED',
        confirmedAt: confirmedAt.toISOString(),
        notificationStatus: 'FAILED',
        notificationRetryCount: 1,
        notificationNextRetryAt: new Date('2026-12-25T10:02:00.000Z').toISOString(),
        notificationId: null,
      }),
      getClock: async () => restartedNow,
      updateBookingNotificationState: async (arg) => updates.push(arg),
    };
    const sweeper = createBookingSweeper({
      store: {
        findNotificationRetryCandidateIds: async () => ['booking-1'],
        withTransaction: async (fn) => fn(tx),
      },
      refundService: {},
      notificationClient: { sendBookingTicketsEmail: sendSpy },
      qrSecrets: { 1: 'q'.repeat(32) },
      notifyPolicy: 'gov-d09',
    });

    const processed = await sweeper.processNotificationRetries();
    expect(processed).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      notificationStatus: 'FAILED',
      notificationNextRetryAt: null,
    });
  });

  it('requires notification client when Bookings enabled, captures rawBody on trailing slash, enforces GOV-D09 effective retries, and guards Mock Payment proxy', async () => {
    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    const s2sKp = await generateKeyPair('EdDSA', { extractable: true });

    // Bookings enabled without notification env fails closed even if ENABLE_CORE_AUTH_EMAIL is unset
    await expect(
      loadCoreRuntimeEntrypointOptions({
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_TV4_BOOKINGS: 'true',
        JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
        JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
        SEAT_HOLD_SECRET: 'h'.repeat(32),
        TICKET_QR_SECRET_V1: 'q'.repeat(32),
        PAYMENT_SERVICE_URL: 'http://127.0.0.1:3002',
        CORE_TO_PAYMENT_API_KEY: 'p'.repeat(32),
        PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
      }),
    ).rejects.toThrow(/NOTIFICATION_SERVICE_URL/);

    // Production or non-dev/test env blocks ENABLE_CORE_MOCK_PAYMENT_PROXY
    for (const badEnv of ['production', 'staging', undefined]) {
      await expect(
        loadCoreRuntimeEntrypointOptions({
          ...(badEnv !== undefined ? { NODE_ENV: badEnv } : {}),
          WEB_ORIGIN: 'http://localhost:5173',
          ENABLE_TV4_BOOKINGS: 'true',
          ENABLE_CORE_MOCK_PAYMENT_PROXY: 'true',
          JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
          JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
          SEAT_HOLD_SECRET: 'h'.repeat(32),
          TICKET_QR_SECRET_V1: 'q'.repeat(32),
          PAYMENT_SERVICE_URL: 'http://127.0.0.1:3002',
          CORE_TO_PAYMENT_API_KEY: 'p'.repeat(32),
          PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
          NOTIFICATION_SERVICE_URL: 'http://127.0.0.1:3003',
          S2S_ED25519_KEY_ID: 's2s-k1',
          S2S_ED25519_PRIVATE_KEY: await exportPKCS8(s2sKp.privateKey),
        }),
      ).rejects.toThrow(/ENABLE_CORE_MOCK_PAYMENT_PROXY/);
    }

    expect(DEFERRED_INTEGRATION_BLOCKERS['TV5-REPORTS']).toContain('/api/v1/reports/*');

    // Trailing slash on /internal/payment-events/ captures rawBody in createApp JSON verify hook
    const rawApp = createApp({
      database: createDbStub(),
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKp.privateKey,
        publicKey: authKp.publicKey,
        keyId: 'auth-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
      featureConfig: {
        enableTv2Admin: false,
        enableTv3Protected: false,
        bookings: {
          holdSecret: 'h'.repeat(32),
          webhookSecret: 'w'.repeat(32),
          qrSecrets: { 1: 'q'.repeat(32) },
          paymentClient: { createPayment: async () => null },
          notificationClient: {
            sendBookingTicketsEmail: async () => ({
              notificationId: randomUUID(),
              status: 'QUEUED',
            }),
          },
          notifyPolicy: 'gov-d09',
        },
      },
    });
    const rawPayload = '{"eventId":"1"}';
    const webhookRes = await request(rawApp)
      .post('/internal/payment-events/')
      .set('Content-Type', 'application/json')
      .send(rawPayload);
    // Reaches signature verifier (401) rather than failing 400 "Webhook endpoint requires raw JSON request body"
    expect(webhookRes.status).toBe(401);
    expect(webhookRes.body.error.code).not.toBe('INVALID_REQUEST');

    // GOV-D09 sweeper uses GOV_D09_RETRY_DELAYS_MS.length (5) even when maxNotifyRetries differs
    const updates = [];
    const sendSpy = vi.fn();
    const sweeper = createBookingSweeper({
      store: {
        findNotificationRetryCandidateIds: async () => ['booking-1'],
        withTransaction: async (fn) =>
          fn({
            lockBookingForUpdate: async () => ({
              id: randomUUID(),
              status: 'CONFIRMED',
              confirmedAt: new Date('2026-12-25T10:00:00.000Z').toISOString(),
              notificationStatus: 'FAILED',
              notificationRetryCount: 5,
              notificationNextRetryAt: new Date('2026-12-25T10:05:00.000Z').toISOString(),
              notificationId: null,
            }),
            getClock: async () => new Date('2026-12-25T10:06:00.000Z'),
            updateBookingNotificationState: async (arg) => updates.push(arg),
          }),
      },
      refundService: {},
      notificationClient: { sendBookingTicketsEmail: sendSpy },
      qrSecrets: { 1: 'q'.repeat(32) },
      maxNotifyRetries: 10,
      notifyPolicy: 'gov-d09',
    });
    expect(await sweeper.processNotificationRetries()).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({
      notificationStatus: 'FAILED',
      notificationNextRetryAt: null,
    });

    // S2S requestDemoGrant + Public Mock Payment Proxy ownership, recovery, and non-exposure
    const paymentId = randomUUID();
    const customerId = randomUUID();
    const otherUserId = randomUUID();
    const secretGrant =
      'v1.fakegrant.0000000000000000000000000000000000000000000000000000000000000000';
    let paymentState = 'PENDING';
    let dropMockResultResponse = false;

    const paymentMockServer = http.createServer(async (req, res) => {
      const reqId = req.headers['x-request-id'];
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.url === `/internal/payments/${paymentId}` && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
        res.end(
          JSON.stringify({
            data: { paymentId, status: paymentState },
            meta: { requestId: reqId },
          }),
        );
        return;
      }
      if (req.url === `/internal/payments/${paymentId}/demo-grant` && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
        res.end(
          JSON.stringify({
            data: {
              paymentId,
              demoGrant: secretGrant,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
            meta: { requestId: reqId },
          }),
        );
        return;
      }
      if (req.url === `/internal/payments/${paymentId}/mock-result` && req.method === 'POST') {
        const ackOutcome = paymentState === body.status ? 'REPLAY' : 'RECORDED';
        paymentState = body.status;
        if (dropMockResultResponse) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
        res.end(
          JSON.stringify({
            data: { outcome: ackOutcome },
            meta: { requestId: reqId },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise((r) => paymentMockServer.listen(0, '127.0.0.1', r));
    const payPort = paymentMockServer.address().port;

    try {
      const payClient = createHttpPaymentClient({
        baseUrl: `http://127.0.0.1:${payPort}`,
        apiKey: 'p'.repeat(32),
      });
      const issued = await payClient.requestDemoGrant(paymentId);
      expect(issued).toMatchObject({ paymentId, demoGrant: secretGrant });

      const bookingsByCode = {
        CBKCUSTOMER: {
          id: randomUUID(),
          bookingCode: 'CBKCUSTOMER',
          userId: customerId,
          guestEmail: null,
          status: 'PENDING_PAYMENT',
          paymentId,
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        },
        CBKGUEST1: {
          id: randomUUID(),
          bookingCode: 'CBKGUEST1',
          userId: null,
          guestEmail: 'guest@example.test',
          status: 'PENDING_PAYMENT',
          paymentId,
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        },
      };
      const store = {
        withTransaction: async (fn) =>
          fn({
            findBookingSummaryByCodeUnlocked: async (code) => bookingsByCode[code] ?? null,
          }),
      };

      // Disabled mode -> 404
      const disabledSvc = createMockPaymentService({
        store,
        paymentClient: payClient,
        enabled: false,
        nodeEnv: 'test',
      });
      await expect(
        disabledSvc.submitMockPayment({
          bookingCode: 'CBKCUSTOMER',
          status: 'SUCCEEDED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 404 });

      const enabledSvc = createMockPaymentService({
        store,
        paymentClient: payClient,
        enabled: true,
        nodeEnv: 'test',
      });

      // Ownership isolation: wrong customer or authenticated user on guest booking -> 404
      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKCUSTOMER',
          status: 'SUCCEEDED',
          userId: otherUserId,
        }),
      ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });

      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKGUEST1',
          status: 'SUCCEEDED',
          userId: customerId,
          email: 'guest@example.test',
        }),
      ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });

      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKGUEST1',
          status: 'SUCCEEDED',
          userId: null,
          email: 'wrong@example.test',
        }),
      ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });

      // Guest happy path + dropped HTTP response recovery when Payment already recorded result
      dropMockResultResponse = true;
      const recovered = await enabledSvc.submitMockPayment({
        bookingCode: 'CBKGUEST1',
        status: 'SUCCEEDED',
        userId: null,
        email: 'GUEST@example.test',
      });
      expect(recovered).toEqual({
        bookingCode: 'CBKGUEST1',
        bookingStatus: 'PENDING_PAYMENT',
        paymentId,
        outcome: 'SUCCEEDED',
        alreadyRecorded: true,
      });
      expect(JSON.stringify(recovered)).not.toContain(secretGrant);

      // Idempotent repeat when Payment is already SUCCEEDED; conflict when requesting FAILED
      const replay = await enabledSvc.submitMockPayment({
        bookingCode: 'CBKCUSTOMER',
        status: 'SUCCEEDED',
        userId: customerId,
      });
      expect(replay.alreadyRecorded).toBe(true);
      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKCUSTOMER',
          status: 'FAILED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PAYMENT_CONFLICT' });

      // Already CONFIRMED booking -> duplicate SUCCEEDED returns 200 alreadyRecorded: true; FAILED -> 409
      bookingsByCode.CBKCONFIRMED = {
        id: randomUUID(),
        bookingCode: 'CBKCONFIRMED',
        userId: customerId,
        guestEmail: null,
        status: 'CONFIRMED',
        paymentId,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
      const confirmedReplay = await enabledSvc.submitMockPayment({
        bookingCode: 'CBKCONFIRMED',
        status: 'SUCCEEDED',
        userId: customerId,
      });
      expect(confirmedReplay).toMatchObject({
        bookingCode: 'CBKCONFIRMED',
        bookingStatus: 'CONFIRMED',
        outcome: 'SUCCEEDED',
        alreadyRecorded: true,
      });
      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKCONFIRMED',
          status: 'FAILED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PAYMENT_CONFLICT' });

      // Duplicate-submit when Payment explicitly returns outcome: 'REPLAY'
      const replayPaymentClient = {
        getPaymentById: async () => ({ paymentId, status: 'PENDING' }),
        requestDemoGrant: async () => ({ paymentId, demoGrant: secretGrant }),
        submitDemoPaymentResult: async () => ({ outcome: 'REPLAY' }),
      };
      bookingsByCode.CBKREPLAY = {
        id: randomUUID(),
        bookingCode: 'CBKREPLAY',
        userId: customerId,
        guestEmail: null,
        status: 'PENDING_PAYMENT',
        paymentId,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
      const replaySvc = createMockPaymentService({
        store,
        paymentClient: replayPaymentClient,
        enabled: true,
        nodeEnv: 'test',
      });
      const explicitReplay = await replaySvc.submitMockPayment({
        bookingCode: 'CBKREPLAY',
        status: 'SUCCEEDED',
        userId: customerId,
      });
      expect(explicitReplay).toMatchObject({
        bookingCode: 'CBKREPLAY',
        outcome: 'SUCCEEDED',
        alreadyRecorded: true,
      });

      // Expiry cases: EXPIRED booking -> 409 BOOKING_EXPIRED; past expiresAt -> 409 PAYMENT_EXPIRED; Payment PAYMENT_EXPIRED -> 409
      bookingsByCode.CBKEXPIRED = {
        id: randomUUID(),
        bookingCode: 'CBKEXPIRED',
        userId: customerId,
        guestEmail: null,
        status: 'EXPIRED',
        paymentId,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      };
      await expect(
        enabledSvc.submitMockPayment({
          bookingCode: 'CBKEXPIRED',
          status: 'SUCCEEDED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'BOOKING_EXPIRED' });

      bookingsByCode.CBKWINDOWEXPIRED = {
        id: randomUUID(),
        bookingCode: 'CBKWINDOWEXPIRED',
        userId: customerId,
        guestEmail: null,
        status: 'PENDING_PAYMENT',
        paymentId,
        expiresAt: new Date(Date.now() - 10_000).toISOString(),
      };
      const pendingPayClient = {
        getPaymentById: async () => ({ paymentId, status: 'PENDING' }),
        requestDemoGrant: async () => ({ paymentId, demoGrant: secretGrant }),
        submitDemoPaymentResult: async () => {
          const err = new Error('expired');
          err.code = 'PAYMENT_EXPIRED';
          throw err;
        },
      };
      const expirySvc = createMockPaymentService({
        store,
        paymentClient: pendingPayClient,
        enabled: true,
        nodeEnv: 'test',
      });
      await expect(
        expirySvc.submitMockPayment({
          bookingCode: 'CBKWINDOWEXPIRED',
          status: 'SUCCEEDED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PAYMENT_EXPIRED' });

      bookingsByCode.CBKPAYEXP = {
        id: randomUUID(),
        bookingCode: 'CBKPAYEXP',
        userId: customerId,
        guestEmail: null,
        status: 'PENDING_PAYMENT',
        paymentId,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
      await expect(
        expirySvc.submitMockPayment({
          bookingCode: 'CBKPAYEXP',
          status: 'SUCCEEDED',
          userId: customerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PAYMENT_EXPIRED' });

      // Router HTTP check when disabled vs enabled
      const disabledBookings = createBookingsModule({
        database: Object.assign(() => ({}), { transaction: async () => {} }),
        pricingProvider: { loadQuotes: async () => ({}) },
        paymentClient: payClient,
        notificationClient: { sendBookingTicketsEmail: async () => {} },
        holdSecret: 'h'.repeat(32),
        webhookSecret: 'w'.repeat(32),
        qrSecrets: { 1: 'q'.repeat(32) },
        enableMockPaymentProxy: false,
      });
      const disabledHttpApp = createApp({
        database: createDbStub(),
        settings: { webOrigin: 'http://localhost:5173' },
      });
      disabledHttpApp.use('/api/v1', disabledBookings.router);
      await request(disabledHttpApp)
        .post('/api/v1/bookings/CBKGUEST1/mock-payment')
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(404);
    } finally {
      await new Promise((r) => paymentMockServer.close(r));
    }
  });

  it('validates Payment demo ACK (RECORDED/REPLAY), reconciles 204/empty/invalid ACK safely, isolates mock-payment rate limit, and maps Compose demo env', async () => {
    const paymentId = randomUUID();
    const secretGrant =
      'v1.ackgrant.0000000000000000000000000000000000000000000000000000000000000000';
    let paymentState = 'PENDING';
    let mockMode = 'RECORDED';
    let mockResultCalls = 0;

    const server = http.createServer(async (req, res) => {
      const reqId = req.headers['x-request-id'] || randomUUID();
      if (req.url === `/internal/payments/${paymentId}` && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
        res.end(
          JSON.stringify({
            data: { paymentId, status: paymentState },
            meta: { requestId: reqId },
          }),
        );
        return;
      }
      if (req.url === `/internal/payments/${paymentId}/demo-grant` && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
        res.end(
          JSON.stringify({
            data: {
              paymentId,
              demoGrant: secretGrant,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
            meta: { requestId: reqId },
          }),
        );
        return;
      }
      if (req.url === `/internal/payments/${paymentId}/mock-result` && req.method === 'POST') {
        mockResultCalls += 1;
        if (mockMode === 'RECORDED') {
          paymentState = 'SUCCEEDED';
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
          res.end(JSON.stringify({ data: { outcome: 'RECORDED' }, meta: { requestId: reqId } }));
          return;
        }
        if (mockMode === 'REPLAY') {
          paymentState = 'SUCCEEDED';
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
          res.end(JSON.stringify({ data: { outcome: 'REPLAY' }, meta: { requestId: reqId } }));
          return;
        }
        if (mockMode === 'HTTP_204_PENDING') {
          res.writeHead(204, { 'X-Request-Id': reqId });
          res.end();
          return;
        }
        if (mockMode === 'EMPTY_DATA_PENDING') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
          res.end(JSON.stringify({ data: {}, meta: { requestId: reqId } }));
          return;
        }
        if (mockMode === 'INVALID_ACK_PENDING') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
          res.end(JSON.stringify({ data: { outcome: 'SUCCEEDED' }, meta: { requestId: reqId } }));
          return;
        }
        if (mockMode === 'HTTP_204_TERMINAL_SUCCEEDED') {
          paymentState = 'SUCCEEDED';
          res.writeHead(204, { 'X-Request-Id': reqId });
          res.end();
          return;
        }
        if (mockMode === 'EMPTY_DATA_TERMINAL_FAILED') {
          paymentState = 'FAILED';
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': reqId });
          res.end(JSON.stringify({ data: {}, meta: { requestId: reqId } }));
          return;
        }
      }
      res.writeHead(404).end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    try {
      const payClient = createHttpPaymentClient({
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: 'p'.repeat(32),
      });
      const booking = {
        id: randomUUID(),
        bookingCode: 'CBKACKTEST01',
        userId: null,
        guestEmail: 'guest@example.test',
        status: 'PENDING_PAYMENT',
        paymentId,
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
      const store = {
        withTransaction: async (fn) =>
          fn({
            findBookingSummaryByCodeUnlocked: async (code) =>
              code === booking.bookingCode ? booking : null,
          }),
      };
      const mockPaymentService = createMockPaymentService({
        store,
        paymentClient: payClient,
        enabled: true,
        nodeEnv: 'test',
      });
      const app = express();
      app.use((req, _res, next) => {
        req.id = randomUUID();
        next();
      });
      app.use(express.json());
      const router = createBookingsRouter({
        checkoutService: {},
        refundService: {
          requestCancellation: async () => ({
            statusCode: 200,
            data: { bookingCode: booking.bookingCode, refundStatus: 'NONE' },
          }),
        },
        mockPaymentService,
        mockPaymentEnabled: true,
        rateLimitMiddleware: false,
      });
      app.use('/api/v1', router);

      // 1. Valid RECORDED ACK
      paymentState = 'PENDING';
      mockMode = 'RECORDED';
      mockResultCalls = 0;
      const recordedRes = await request(app)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(200);
      expect(recordedRes.body.data).toMatchObject({
        outcome: 'SUCCEEDED',
        alreadyRecorded: false,
      });
      expect(mockResultCalls).toBe(1);

      // 2. Valid REPLAY ACK
      paymentState = 'PENDING';
      mockMode = 'REPLAY';
      mockResultCalls = 0;
      const replayRes = await request(app)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(200);
      expect(replayRes.body.data).toMatchObject({
        outcome: 'SUCCEEDED',
        alreadyRecorded: true,
      });
      expect(mockResultCalls).toBe(1);

      // 3-5. HTTP 204, empty data {}, invalid outcome while Payment stays PENDING -> 503
      for (const mode of ['HTTP_204_PENDING', 'EMPTY_DATA_PENDING', 'INVALID_ACK_PENDING']) {
        paymentState = 'PENDING';
        mockMode = mode;
        mockResultCalls = 0;
        const res = await request(app)
          .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
          .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
          .expect(503);
        expect(res.body.error.code).toBe('PAYMENT_UNAVAILABLE');
        expect(mockResultCalls).toBe(1);
      }

      // 6. HTTP 204 when Payment actually recorded SUCCEEDED -> reconciles to 200 alreadyRecorded: true
      paymentState = 'PENDING';
      mockMode = 'HTTP_204_TERMINAL_SUCCEEDED';
      mockResultCalls = 0;
      const reconOk = await request(app)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(200);
      expect(reconOk.body.data).toMatchObject({
        outcome: 'SUCCEEDED',
        alreadyRecorded: true,
      });
      expect(mockResultCalls).toBe(1);

      // 7. Empty data {} when Payment actually recorded FAILED (requested SUCCEEDED) -> 409 PAYMENT_CONFLICT
      paymentState = 'PENDING';
      mockMode = 'EMPTY_DATA_TERMINAL_FAILED';
      mockResultCalls = 0;
      const reconConflict = await request(app)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(409);
      expect(reconConflict.body.error.code).toBe('PAYMENT_CONFLICT');
      expect(mockResultCalls).toBe(1);

      // 8. Rate-limiter bucket isolation: exhausting mock-payment (30/min) does NOT throttle cancel
      const bucketApp = express();
      bucketApp.use((req, _res, next) => {
        req.id = randomUUID();
        next();
      });
      bucketApp.use(express.json());
      bucketApp.use(
        '/api/v1',
        createBookingsRouter({
          checkoutService: {},
          refundService: {
            requestCancellation: async () => ({
              statusCode: 200,
              data: { bookingCode: booking.bookingCode, refundStatus: 'NONE' },
            }),
          },
          mockPaymentService: {
            submitMockPayment: async () => ({
              bookingCode: booking.bookingCode,
              bookingStatus: 'PENDING_PAYMENT',
              paymentId,
              outcome: 'SUCCEEDED',
              alreadyRecorded: false,
            }),
          },
          mockPaymentEnabled: true,
        }),
      );
      for (let i = 0; i < 30; i += 1) {
        const okRes = await request(bucketApp)
          .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
          .send({ status: 'SUCCEEDED', email: 'guest@example.test' });
        expect(okRes.status).toBe(200);
      }
      const throttledRes = await request(bucketApp)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .send({ status: 'SUCCEEDED', email: 'guest@example.test' })
        .expect(429);
      expect(throttledRes.body.error.code).toBe('RATE_LIMITED');

      const cancelRes = await request(bucketApp)
        .post(`/api/v1/bookings/${booking.bookingCode}/cancel`)
        .send({ email: 'guest@example.test' })
        .expect(200);
      expect(cancelRes.body.data.bookingCode).toBe(booking.bookingCode);

      // 9. compose.yaml structural & secret-isolation check
      const composePath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../compose.yaml',
      );
      const composeText = fs.readFileSync(composePath, 'utf8');
      const section = (name, nextName) => {
        const start = composeText.indexOf(`\n  ${name}:`);
        const end = nextName
          ? composeText.indexOf(`\n  ${nextName}:`, start + 1)
          : composeText.length;
        expect(start).toBeGreaterThanOrEqual(0);
        return composeText.slice(start, end);
      };
      const webBlock = section('web', 'db-governed-init');
      const initBlock = section('db-governed-init', 'core-service');
      const coreBlock = section('core-service', 'payment-service');
      const paymentBlock = section('payment-service', 'notification-service');
      const notifBlock = section('notification-service', 'core-db');

      expect(webBlock).not.toContain('PAYMENT_DEMO_GRANT_SECRET');
      expect(webBlock).not.toContain('BREVO_API_KEY');
      expect(initBlock).not.toContain('BREVO_API_KEY');
      expect(initBlock).not.toContain('CINEBOOK_DEPLOYMENT_PROFILE');
      expect(coreBlock).toContain(
        'ENABLE_CORE_MOCK_PAYMENT_PROXY: ${ENABLE_CORE_MOCK_PAYMENT_PROXY:-false}',
      );
      expect(coreBlock).toContain('CINEBOOK_DEPLOYMENT_PROFILE: ${CINEBOOK_DEPLOYMENT_PROFILE:-}');
      expect(coreBlock).toContain("ENABLE_GOV_D06_PII_REDACTION: 'false'");
      expect(coreBlock).not.toContain('PAYMENT_DEMO_GRANT_SECRET');
      expect(coreBlock).not.toContain('BREVO_API_KEY');
      expect(paymentBlock).toContain(
        'ENABLE_PAYMENT_DEMO_MODE: ${ENABLE_PAYMENT_DEMO_MODE:-false}',
      );
      expect(paymentBlock).toContain(
        'CINEBOOK_DEPLOYMENT_PROFILE: ${CINEBOOK_DEPLOYMENT_PROFILE:-}',
      );
      expect(paymentBlock).toContain('PAYMENT_DEMO_GRANT_SECRET: ${PAYMENT_DEMO_GRANT_SECRET:-}');
      expect(paymentBlock).not.toContain('BREVO_API_KEY');
      expect(notifBlock).not.toContain('CINEBOOK_DEPLOYMENT_PROFILE');
      expect(notifBlock).toContain('EMAIL_TRANSPORT: ${EMAIL_TRANSPORT:-smtp}');
      expect(notifBlock).toContain('SMTP_HOST: ${COMPOSE_SMTP_HOST:-mailpit}');
      expect(notifBlock).toContain('SMTP_PORT: ${COMPOSE_SMTP_PORT:-1025}');
      expect(notifBlock).toContain('BREVO_API_KEY: ${BREVO_API_KEY:-}');
      expect(notifBlock).toContain('BREVO_SENDER_NAME: ${BREVO_SENDER_NAME:-}');
      expect(notifBlock).toContain(
        'NOTIFICATION_WORKER_TIMEOUT_MS: ${NOTIFICATION_WORKER_TIMEOUT_MS:-5000}',
      );
      expect(notifBlock).toContain(
        'NOTIFICATION_WORKER_LEASE_MS: ${NOTIFICATION_WORKER_LEASE_MS:-30000}',
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('Secure cloud-demo deployment profile (Core security matrix)', () => {
  async function buildValidCloudDemoCoreEnv(overrides = {}) {
    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    const s2sKp = await generateKeyPair('EdDSA', { extractable: true });
    return {
      NODE_ENV: 'production',
      CINEBOOK_DEPLOYMENT_PROFILE: 'cloud-demo',
      WEB_ORIGIN: 'https://cinebook-demo.example.test',
      DB_GOVERNANCE_MODE: 'governed',
      DB_SSL_MODE: 'verify-full',
      DB_SSL_ROOT_CERT: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
      ENABLE_CORE_AUTH: 'true',
      ENABLE_CORE_AUTH_EMAIL: 'true',
      ENABLE_TV4_SEAT_RESERVATIONS: 'true',
      ENABLE_TV4_BOOKINGS: 'true',
      ENABLE_CORE_MOCK_PAYMENT_PROXY: 'true',
      JWT_ACCESS_KEY_ID: 'auth-k1',
      JWT_ACCESS_PRIVATE_KEY: await exportPKCS8(authKp.privateKey),
      JWT_ACCESS_PUBLIC_KEY: await exportSPKI(authKp.publicKey),
      SEAT_HOLD_SECRET: 'h'.repeat(32),
      SEAT_GUEST_SESSION_SECRET: 'g'.repeat(32),
      SEAT_IP_HASH_PEPPER: 'i'.repeat(32),
      TICKET_QR_SECRET_V1: 'q'.repeat(32),
      PAYMENT_SERVICE_URL: 'https://payment-demo.example.test',
      CORE_TO_PAYMENT_API_KEY: 'p'.repeat(32),
      PAYMENT_WEBHOOK_SECRET: 'w'.repeat(32),
      NOTIFICATION_SERVICE_URL: 'https://notif-demo.example.test',
      S2S_ED25519_KEY_ID: 's2s-k1',
      S2S_ED25519_PRIVATE_KEY: await exportPKCS8(s2sKp.privateKey),
      ...overrides,
    };
  }

  it('allows explicit cloud-demo with NODE_ENV=production while keeping all production security invariants', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const env = await buildValidCloudDemoCoreEnv();
      const opts = await loadCoreRuntimeEntrypointOptions(env);
      expect(opts.authConfig.secureCookie).toBe(true);
      expect(opts.authConfig.bcryptCost).toBe(12);
      expect(opts.featureConfig.seatReservations.requireDistinctSecrets).toBe(true);
      expect(opts.featureConfig.bookings.enableMockPaymentProxy).toBe(true);
      expect(opts.featureConfig.bookings.enableVnpay).toBe(false);
      expect(opts.featureConfig.bookings.deploymentProfile).toBe('cloud-demo');
      expect(opts.featureConfig.bookings.nodeEnv).toBe('production');

      // Default-off inside cloud-demo: mock proxy stays disabled unless flag is explicitly true
      const offEnv = await buildValidCloudDemoCoreEnv({
        ENABLE_CORE_MOCK_PAYMENT_PROXY: 'false',
      });
      const offOpts = await loadCoreRuntimeEntrypointOptions(offEnv);
      expect(offOpts.featureConfig.bookings.enableMockPaymentProxy).toBe(false);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('blocks production without cloud-demo, invalid profile, non-HTTPS origin, TLS downgrade, VNPay, and E2E rate-limit override', async () => {
    const cases = [
      [{ CINEBOOK_DEPLOYMENT_PROFILE: undefined }, /ENABLE_CORE_MOCK_PAYMENT_PROXY/],
      [{ CINEBOOK_DEPLOYMENT_PROFILE: '' }, /ENABLE_CORE_MOCK_PAYMENT_PROXY/],
      [{ CINEBOOK_DEPLOYMENT_PROFILE: 'production' }, /ENABLE_CORE_MOCK_PAYMENT_PROXY/],
      [{ CINEBOOK_DEPLOYMENT_PROFILE: 'demo' }, /CINEBOOK_DEPLOYMENT_PROFILE/],
      [{ CINEBOOK_DEPLOYMENT_PROFILE: 'CLOUD-DEMO' }, /CINEBOOK_DEPLOYMENT_PROFILE/],
      [{ CINEBOOK_DEPLOYMENT_PROFILE: 'staging' }, /CINEBOOK_DEPLOYMENT_PROFILE/],
      [{ NODE_ENV: 'development' }, /requires NODE_ENV=production/],
      [{ WEB_ORIGIN: 'http://cinebook-demo.example.test' }, /WEB_ORIGIN/],
      [{ WEB_ORIGIN: 'https://cinebook-demo.example.test/app' }, /WEB_ORIGIN/],
      [{ WEB_ORIGIN: 'https://cinebook-demo.example.test?x=1' }, /WEB_ORIGIN/],
      [{ WEB_ORIGIN: 'https://*.example.test' }, /WEB_ORIGIN/],
      [{ WEB_ORIGIN: 'https://user:pass@cinebook-demo.example.test' }, /WEB_ORIGIN/],
      [{ DB_GOVERNANCE_MODE: 'legacy' }, /DB_GOVERNANCE_MODE=governed/],
      [{ DB_SSL_MODE: 'disable' }, /DB_SSL_MODE=verify-full/],
      [{ DB_SSL_MODE: 'require' }, /DB_SSL_MODE=verify-full/],
      [{ DB_SSL_ROOT_CERT: '' }, /DB_SSL_ROOT_CERT/],
      [{ DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1' }, /plaintext database fixture/i],
      [{ DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT: '1' }, /plaintext database fixture/i],
      [{ PGSSLMODE: 'require' }, /PGSSLMODE/],
      [{ CORE_ALLOW_E2E_RATE_LIMIT_BUDGET: 'true' }, /CORE_ALLOW_E2E_RATE_LIMIT_BUDGET/],
      [{ CORE_GLOBAL_RATE_LIMIT_MAX: '400' }, /CORE_GLOBAL_RATE_LIMIT_MAX/],
      [{ SEAT_GUEST_SESSION_SECRET: 'h'.repeat(32) }, /SEAT_GUEST_SESSION_SECRET/],
      [{ SEAT_IP_HASH_PEPPER: 'h'.repeat(32) }, /SEAT_IP_HASH_PEPPER/],
      [{ PAYMENT_WEBHOOK_SECRET: 'w'.repeat(24) }, /Webhook|PAYMENT_WEBHOOK_SECRET|32/i],
    ];

    for (const [override, pattern] of cases) {
      const env = await buildValidCloudDemoCoreEnv(override);
      await expect(loadCoreRuntimeEntrypointOptions(env)).rejects.toThrow(pattern);
    }

    // Valid cloud-demo allows opt-in VNPay Sandbox alongside Mock proxy (default MOCK)
    const dualCloudDemo = await buildValidCloudDemoCoreEnv({
      ENABLE_CORE_MOCK_PAYMENT_PROXY: 'true',
      ENABLE_CORE_VNPAY_CHECKOUT: 'true',
    });
    const dualOptions = await loadCoreRuntimeEntrypointOptions(dualCloudDemo);
    expect(dualOptions.featureConfig.bookings.enableVnpay).toBe(true);
    expect(dualOptions.featureConfig.bookings.enableMockPayment).toBe(true);

    // Pure production profile still forbids VNPay Sandbox even when bookings are enabled
    const pureProd = await buildValidCloudDemoCoreEnv({
      CINEBOOK_DEPLOYMENT_PROFILE: 'production',
      ENABLE_CORE_MOCK_PAYMENT_PROXY: 'false',
      ENABLE_CORE_VNPAY_CHECKOUT: 'true',
    });
    await expect(loadCoreRuntimeEntrypointOptions(pureProd)).rejects.toThrow(/VNPAY Sandbox/i);
  });

  it('enforces ownership, duplicate replay/conflict, and ignores client-supplied profile headers/body', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const bookingId = randomUUID();
      const paymentId = randomUUID();
      const ownerId = randomUUID();
      const otherUserId = randomUUID();
      const booking = {
        id: bookingId,
        bookingCode: 'CBKDEMO123',
        userId: ownerId,
        guestEmail: null,
        status: 'PENDING_PAYMENT',
        paymentId,
        paymentUrl: `https://cinebook-demo.example.test/payment/mock?paymentId=${paymentId}`,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      };
      const store = {
        withTransaction: async (fn) =>
          fn({
            findBookingSummaryByCodeUnlocked: async (code) =>
              code === booking.bookingCode ? booking : null,
            backfillBookingPaymentCoalesce: async () => booking,
          }),
      };
      const paymentClient = {
        getPaymentById: async () => ({ paymentId, status: 'PENDING' }),
        requestDemoGrant: async () => ({ demoGrant: 'v1.fake.grant' }),
        submitDemoPaymentResult: async () => ({ outcome: 'RECORDED' }),
      };

      // Without cloud-demo profile, production mock service rejects even with valid inputs
      const prodService = createMockPaymentService({
        store,
        paymentClient,
        enabled: true,
        nodeEnv: 'production',
        deploymentProfile: 'default',
      });
      await expect(
        prodService.submitMockPayment({
          bookingCode: booking.bookingCode,
          status: 'SUCCEEDED',
          userId: ownerId,
        }),
      ).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });

      // Client header / body cannot override deployment profile
      const demoDeniedRouter = createBookingsRouter({
        checkoutService: { createBooking: vi.fn() },
        refundService: { requestCancellation: vi.fn() },
        mockPaymentService: prodService,
        mockPaymentEnabled: true,
        rateLimitMiddleware: false,
      });
      const spoofApp = express();
      spoofApp.use(express.json());
      spoofApp.use('/api/v1', demoDeniedRouter);
      const bodySpoofRes = await request(spoofApp)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .set('X-Cinebook-Deployment-Profile', 'cloud-demo')
        .send({ status: 'SUCCEEDED', deploymentProfile: 'cloud-demo' });
      expect(bodySpoofRes.status).toBe(422);

      const headerSpoofRes = await request(spoofApp)
        .post(`/api/v1/bookings/${booking.bookingCode}/mock-payment`)
        .set('X-Cinebook-Deployment-Profile', 'cloud-demo')
        .send({ status: 'SUCCEEDED' });
      expect(headerSpoofRes.status).toBe(404);

      // Cloud-demo profile enforces cross-account ownership + duplicate replay/conflict
      const cloudDemoService = createMockPaymentService({
        store,
        paymentClient,
        enabled: true,
        nodeEnv: 'production',
        deploymentProfile: 'cloud-demo',
      });
      await expect(
        cloudDemoService.submitMockPayment({
          bookingCode: booking.bookingCode,
          status: 'SUCCEEDED',
          userId: otherUserId,
        }),
      ).rejects.toMatchObject({ status: 404, code: 'BOOKING_NOT_FOUND' });

      const first = await cloudDemoService.submitMockPayment({
        bookingCode: booking.bookingCode,
        status: 'SUCCEEDED',
        userId: ownerId,
      });
      expect(first.outcome).toBe('SUCCEEDED');
      expect(first.alreadyRecorded).toBe(false);

      booking.status = 'CONFIRMED';
      const replay = await cloudDemoService.submitMockPayment({
        bookingCode: booking.bookingCode,
        status: 'SUCCEEDED',
        userId: ownerId,
      });
      expect(replay.alreadyRecorded).toBe(true);

      await expect(
        cloudDemoService.submitMockPayment({
          bookingCode: booking.bookingCode,
          status: 'FAILED',
          userId: ownerId,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PAYMENT_CONFLICT' });
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('mounts GET /api/v1/bookings/payment-options before GET /api/v1/bookings/:bookingCode', async () => {
    const authKp = await generateKeyPair('EdDSA', { extractable: true });
    const app = createApp({
      database: createDbStub(),
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKp.privateKey,
        publicKey: authKp.publicKey,
        keyId: 'auth-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
      featureConfig: {
        enableTv2Admin: false,
        enableTv3Protected: false,
        bookingTickets: {
          qrSecrets: { 1: 'q'.repeat(32) },
          rateLimitMiddleware: false,
        },
        bookings: {
          holdSecret: 'h'.repeat(32),
          webhookSecret: 'w'.repeat(32),
          qrSecrets: { 1: 'q'.repeat(32) },
          enableVnpay: true,
          enableMockPayment: true,
          paymentClient: { createPayment: async () => null },
          notificationClient: {
            sendBookingTicketsEmail: async () => ({
              notificationId: randomUUID(),
              status: 'QUEUED',
            }),
          },
          notifyPolicy: 'gov-d09',
          rateLimitMiddleware: false,
        },
      },
    });

    const mounted = app.locals.coreFeatureAssembly.mounted;
    expect(mounted.indexOf('tv4-bookings')).toBeLessThan(mounted.indexOf('tv4-booking-tickets'));

    const res = await request(app).get('/api/v1/bookings/payment-options');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      providers: ['MOCK', 'VNPAY'],
      defaultProvider: 'MOCK',
    });
  });
});
