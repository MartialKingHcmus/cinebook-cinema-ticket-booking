import http from 'node:http';
import { randomUUID } from 'node:crypto';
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
import {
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
});
