import net from 'node:net';
import { Writable } from 'node:stream';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import * as rootContracts from '@cinebook/contracts';
import * as requestContext from '@cinebook/contracts/request-context';
import {
  REQUEST_ID_HEADER,
  UNMATCHED_ROUTE,
  createSafeHttpSerializers,
  createServiceLoggerOptions,
  createTraceHeaders,
  createTrustedInternalRequestIdMiddleware,
  extractIncomingRequestId,
  generateRequestId,
  getRequestContext,
  getRequestId,
  isValidLegacyRequestId,
  isValidRequestId,
  isValidUuidV4OrV7,
  runWithRequestContext,
} from '@cinebook/contracts/request-context';
import { createApp as createCoreApp } from '../src/app.js';
import { createApp as createPaymentApp } from '../../payment-service/src/app.js';
import { createApp as createNotificationApp } from '../../notification-service/src/app.js';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_UUID_V4 = '550e8400-e29b-41d4-a716-446655440000';
const VALID_UUID_V7 = '01937651-8f2a-7c10-9a11-445566778899';
const VALID_LEGACY = 'req_tv4_booking_0123';
const settings = { webOrigin: 'http://localhost:5173' };

function makeUuidV7(index) {
  return `01937651-8f2a-7c10-9a11-${String(index).padStart(12, '0')}`;
}

function createLogCapture(service = 'core') {
  const lines = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const capturedLogger = pino(createServiceLoggerOptions({ service, level: 'info' }), stream);
  const parseLogs = () =>
    lines
      .join('')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    logger: capturedLogger,
    raw: () => lines.join(''),
    parseLogs,
  };
}

function sendRawHttpRequest(app, { method = 'GET', path = '/', rawHeaderPairs = [] }) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const lines = [
        `${method} ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Connection: close',
        ...rawHeaderPairs.map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      const socket = net.connect({ host: '127.0.0.1', port }, () => {
        socket.write(lines.join('\r\n'));
      });
      const chunks = [];
      socket.on('data', (chunk) => chunks.push(chunk));
      socket.on('error', (err) => {
        server.close(() => reject(err));
      });
      socket.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const splitIdx = raw.indexOf('\r\n\r\n');
        const headText = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw;
        const bodyText = splitIdx >= 0 ? raw.slice(splitIdx + 4) : '';
        const headLines = headText.split('\r\n');
        const statusMatch = headLines[0].match(/^HTTP\/1\.[01]\s+(\d{3})/);
        const status = statusMatch ? Number(statusMatch[1]) : 0;
        const headers = {};
        for (const line of headLines.slice(1)) {
          const colon = line.indexOf(':');
          if (colon > 0) {
            headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
          }
        }
        let body;
        try {
          body = JSON.parse(bodyText);
        } catch {
          body = bodyText;
        }
        server.close(() => resolve({ status, headers, body }));
      });
    });
  });
}

function createInternalFixtureRouter({ requireHeader = true, allowLegacyFormat } = {}) {
  const router = express.Router();

  // Mock internal auth middleware (M06.2 integration hook test fixture; real auth belongs to Auth/T5-02).
  router.use((req, res, next) => {
    if (req.headers['x-test-internal-auth'] !== 'verified-fixture') {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(401).json({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Internal authentication required',
          requestId: req.id,
        },
      });
    }
    req.internalAuth = { authenticated: true, caller: 'core-fixture' };
    return next();
  });

  const middlewareOptions = { requireHeader };
  if (allowLegacyFormat !== undefined) {
    middlewareOptions.allowLegacyFormat = allowLegacyFormat;
  }
  router.use(createTrustedInternalRequestIdMiddleware(middlewareOptions));

  router.get('/echo-trace', async (req, res) => {
    const slot = req.query.slot !== undefined ? Number(req.query.slot) : undefined;
    const delayMs = Number(req.query.delayMs ?? 0);
    const beforeId = getRequestId();
    const beforePropagated = createTraceHeaders({ 'Content-Type': 'application/json' });
    if (slot !== undefined) {
      req.log.info(
        {
          event: 'before-async',
          slot,
          observedContextId: beforeId,
          propagatedId: beforePropagated[REQUEST_ID_HEADER],
        },
        'internal handler before async',
      );
    }

    await Promise.resolve();
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    await new Promise((resolve) => setImmediate(resolve));

    const afterId = getRequestId();
    const propagated = createTraceHeaders({ 'Content-Type': 'application/json' });
    req.log.info(
      {
        event: slot !== undefined ? 'after-async' : 'single-echo',
        ...(slot !== undefined
          ? { slot, observedContextId: afterId, propagatedId: propagated[REQUEST_ID_HEADER] }
          : {}),
        templateCode: 'VERIFY_EMAIL',
        attemptCount: 1,
        password: 'super-secret-password',
        currentPassword: 'current-secret-password',
        newPassword: 'new-secret-password',
        refreshToken: 'refresh-secret-value',
        accessToken: 'access-secret-value',
        apiKey: 'api-key-secret-value',
        signature: 'hmac-sig-secret-value',
        webhookSecret: 'webhook-secret-value',
        holdToken: 'hold-token-secret-value',
        qrToken: 'qr-token-secret-value',
        idempotencyKey: 'idem-key-secret-value',
        recipientName: 'Top Level Recipient',
        recipientEmail: 'recipient@example.com',
        actionUrl: 'https://cinebook.local/verify?token=top-action-token',
        payloadCiphertext: 'v1.top.ciphertext.secret',
        payload_ciphertext: 'v1.snake.ciphertext.secret',
        email: 'guest@example.com',
        phone: '0901234567',
        fullName: 'Nguyen Van A',
        level1: {
          recipientName: 'Level 1 Recipient',
          actionUrl: 'https://cinebook.local/reset?token=l1-action-token',
          payloadCiphertext: 'v1.l1.ciphertext.secret',
          level2: {
            recipientEmail: 'l2-recipient@example.com',
            recipientName: 'Level 2 Recipient',
            actionUrl: 'https://cinebook.local/reset?token=l2-action-token',
            payloadCiphertext: 'v1.l2.ciphertext.secret',
            password: 'nested-secret-password',
            level3: {
              recipientName: 'Level 3 Recipient',
              actionUrl: 'https://cinebook.local/reset?token=l3-action-token',
              payloadCiphertext: 'v1.l3.ciphertext.secret',
              email: 'l3@example.com',
              safeMarker: 'kept-safe-marker',
            },
          },
        },
      },
      'internal echo handled',
    );
    res.setHeader('Set-Cookie', 'refresh=cookie-secret-value; HttpOnly; Path=/');
    return res.json({
      data: {
        reqId: req.id,
        contextId: afterId,
        context: getRequestContext(),
        propagatedHeader: propagated[REQUEST_ID_HEADER],
      },
      meta: { requestId: req.id },
    });
  });

  router.get('/items/:itemId/tokens/:tokenId', (req, res) =>
    res.json({
      data: { ok: true, id: req.id },
      meta: { requestId: req.id },
    }),
  );

  router.get('/boom/:tokenId', (_req, _res, next) => {
    const err = new Error(
      'connect failed postgresql://dbuser:dbpass@127.0.0.1:5432/core Bearer secretjwt123 recipient=Alice',
    );
    err.code = 'ECONNRESET';
    err.status = 500;
    err.detail = 'secret_pg_detail_email@example.com';
    err.sql = 'SELECT password_hash FROM users WHERE email = $1';
    next(err);
  });

  router.get('/external-boom/:targetId', (_req, _res, next) => {
    const err = new Error(
      'upstream failed apiKey=ext-api-secret recipientName=TranVanB actionUrl=https://cinebook.local/verify?t=exttok payloadCiphertext=ext-cipher-999',
    );
    err.name = 'ExternalServiceError';
    err.code = 'Bearer leaked_in_code';
    err.status = 502;
    err.response = { body: { email: 'ext-pii@example.com' } };
    next(err);
  });

  return router;
}

describe('M06.2 request-context subpath & format validation', () => {
  it('keeps root @cinebook/contracts purely wire schemas and does not export AsyncLocalStorage', () => {
    expect(rootContracts.createRequestIdMiddleware).toBeUndefined();
    expect(rootContracts.requestContextStorage).toBeUndefined();
    expect(requestContext.requestContextStorage).toBeUndefined();
    expect(typeof requestContext.createRequestIdMiddleware).toBe('function');
    expect(typeof requestContext.createTrustedInternalRequestIdMiddleware).toBe('function');
    expect(typeof requestContext.getRequestId).toBe('function');
    expect(typeof requestContext.createTraceHeaders).toBe('function');
    expect(typeof requestContext.withRouteBase).toBe('function');
    expect(typeof requestContext.resolveSafeRouteTemplate).toBe('function');
    expect(requestContext.UNMATCHED_ROUTE).toBe('<unmatched>');
  });

  it('validates UUIDv4, UUIDv7, and legacy req_ IDs and rejects invalid values', () => {
    expect(isValidUuidV4OrV7(generateRequestId())).toBe(true);
    expect(isValidUuidV4OrV7(VALID_UUID_V4)).toBe(true);
    expect(isValidUuidV4OrV7(VALID_UUID_V7)).toBe(true);
    expect(isValidUuidV4OrV7('550e8400-e29b-11d4-a716-446655440000')).toBe(false); // v1
    expect(isValidUuidV4OrV7('550e8400-e29b-51d4-a716-446655440000')).toBe(false); // v5

    expect(isValidLegacyRequestId('req_1234')).toBe(true); // 8 chars
    expect(isValidLegacyRequestId(`req_${'a'.repeat(60)}`)).toBe(true); // 64 chars
    expect(isValidLegacyRequestId('req_123')).toBe(false); // 7 chars
    expect(isValidLegacyRequestId(`req_${'a'.repeat(61)}`)).toBe(false); // 65 chars
    expect(isValidLegacyRequestId('abc_123456')).toBe(false);

    expect(isValidRequestId(VALID_UUID_V4)).toBe(true);
    expect(isValidRequestId(VALID_LEGACY)).toBe(true);
    expect(isValidRequestId(VALID_LEGACY, { allowLegacyFormat: false })).toBe(false);
    expect(isValidRequestId(`${VALID_LEGACY}\r\nInjected: 1`)).toBe(false);
    expect(isValidRequestId('req_bad value')).toBe(false);
    expect(isValidRequestId('req_bad\x00value')).toBe(false);
    expect(isValidRequestId('')).toBe(false);
    expect(isValidRequestId(null)).toBe(false);
  });

  it('defaults extractIncomingRequestId to reject legacy req_ IDs and detects duplicates from rawHeaders', () => {
    expect(
      extractIncomingRequestId({
        rawHeaders: ['X-Request-Id', VALID_LEGACY],
      }),
    ).toEqual({ status: 'invalid', value: null });
    expect(
      extractIncomingRequestId(
        {
          rawHeaders: ['X-Request-Id', VALID_LEGACY],
        },
        { allowLegacyFormat: true },
      ),
    ).toEqual({ status: 'valid', value: VALID_LEGACY });
    expect(
      extractIncomingRequestId({
        rawHeaders: ['X-Request-Id', VALID_UUID_V4, 'x-request-id', VALID_UUID_V4],
        headers: { 'x-request-id': `${VALID_UUID_V4}, ${VALID_UUID_V4}` },
      }),
    ).toEqual({ status: 'duplicate', value: null });
    expect(
      extractIncomingRequestId({
        rawHeaders: ['X-Request-Id', `${VALID_UUID_V4}, ${VALID_UUID_V7}`],
      }),
    ).toEqual({ status: 'invalid', value: null });
    expect(extractIncomingRequestId({ rawHeaders: [] })).toEqual({
      status: 'missing',
      value: null,
    });
  });

  it('serializes only controlled error metadata and is idempotent against double serialization', () => {
    const { err: serializeErr } = createSafeHttpSerializers();
    const raw = new Error('password=plain-secret email=alice@example.com');
    raw.name = 'DatabaseError';
    raw.code = '28P01';
    raw.type = 'db.auth.failed';
    raw.status = 503;
    raw.detail = 'secret detail';
    raw.cause = new Error('inner secret');
    raw.isAppError = true;

    const first = serializeErr(raw);
    expect(first).toEqual({
      type: 'DatabaseError',
      code: '28P01',
      errorType: 'db.auth.failed',
      status: 503,
      isAppError: true,
    });
    expect('message' in first).toBe(false);
    expect('stack' in first).toBe(false);
    expect('detail' in first).toBe(false);
    expect('cause' in first).toBe(false);
    expect(serializeErr(first)).toBe(first);

    const unsafe = new Error('secret');
    unsafe.name = 'Bad Name With Spaces';
    unsafe.code = 'Bearer leaked_in_code';
    unsafe.type = 'invalid type with spaces';
    unsafe.status = 9999;
    expect(serializeErr(unsafe)).toEqual({ type: 'Error' });
  });

  it('propagates requestId via runWithRequestContext and createTraceHeaders without duplicating header keys', () => {
    const out = runWithRequestContext(VALID_UUID_V7, () =>
      createTraceHeaders({ 'x-request-id': 'stale', Accept: 'application/json' }),
    );
    expect(out).toEqual({ Accept: 'application/json', 'X-Request-Id': VALID_UUID_V7 });
    expect(Object.keys(out).filter((k) => k.toLowerCase() === 'x-request-id')).toEqual([
      'X-Request-Id',
    ]);
    expect(() => createTraceHeaders({}, { requestId: 'invalid!' })).toThrow(TypeError);
  });
});

describe.each([
  ['core', createCoreApp],
  ['payment', createPaymentApp],
  ['notification', createNotificationApp],
])('M06.2 service parity & security logging (%s)', (serviceName, createApp) => {
  it('always generates UUIDv4 on public/health/ready routes, logs route templates only, exposes CORS header, and ignores untrusted IDs', async () => {
    const capture = createLogCapture(serviceName);
    const app = createApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings,
      logger: capture.logger,
    });
    const rawUntrusted = 'UNTRUSTED_PUBLIC_SENTINEL_123';

    for (const path of ['/health', '/ready']) {
      const res = await request(app)
        .get(`${path}?email=query-leak@example.com`)
        .set('Origin', settings.webOrigin)
        .set('X-Request-Id', rawUntrusted)
        .expect(200);
      const id = res.headers['x-request-id'];
      expect(id).toMatch(UUID_V4_REGEX);
      expect(id).not.toBe(rawUntrusted);
      expect(res.body.meta.requestId).toBe(id);
      expect(res.headers['access-control-expose-headers']).toContain('X-Request-Id');
    }

    const spoofed = await request(app)
      .get('/health')
      .set('X-Request-Id', VALID_UUID_V4)
      .expect(200);
    expect(spoofed.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(spoofed.headers['x-request-id']).not.toBe(VALID_UUID_V4);

    const rawLogs = capture.raw();
    expect(rawLogs).not.toContain(rawUntrusted);
    expect(rawLogs).not.toContain(VALID_UUID_V4);
    expect(rawLogs).not.toContain('query-leak@example.com');
    const logs = capture.parseLogs();
    expect(logs.length).toBeGreaterThanOrEqual(3);
    for (const entry of logs) {
      expect(entry.service).toBe(serviceName);
      expect(entry.requestId).toMatch(UUID_V4_REGEX);
      if (entry.req) {
        expect(entry.req.id).toBe(entry.requestId);
        expect(entry.req.url).toBeUndefined();
        expect(['/health', '/ready']).toContain(entry.req.route);
      }
    }
  });

  it('rejects unauthenticated /internal requests with local UUIDv4 and never trusts prefix alone', async () => {
    const capture = createLogCapture(serviceName);
    const app = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });

    const res = await request(app)
      .get('/internal/echo-trace')
      .set('X-Request-Id', VALID_UUID_V7)
      .expect(401);
    const localId = res.headers['x-request-id'];
    expect(localId).toMatch(UUID_V4_REGEX);
    expect(localId).not.toBe(VALID_UUID_V7);
    expect(res.body.error).toMatchObject({ code: 'UNAUTHENTICATED', requestId: localId });
    expect(capture.raw()).not.toContain(VALID_UUID_V7);
  });

  it('defaults trusted internal middleware to UUIDv4/v7 only, rejects legacy IDs, and allows legacy only on explicit opt-in', async () => {
    const defaultCapture = createLogCapture(serviceName);
    const defaultApp = createApp({
      database: { raw: async () => {} },
      settings,
      logger: defaultCapture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });

    // Legacy ID rejected by default (F03)
    const legacyRejected = await request(defaultApp)
      .get('/internal/echo-trace')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', VALID_LEGACY)
      .expect(400);
    expect(legacyRejected.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(legacyRejected.body.error).toMatchObject({
      code: 'INVALID_REQUEST',
      details: [{ path: 'headers.x-request-id', issue: expect.any(String) }],
      requestId: legacyRejected.headers['x-request-id'],
    });
    expect(JSON.stringify(legacyRejected.body)).not.toContain(VALID_LEGACY);
    expect(defaultCapture.raw()).not.toContain(VALID_LEGACY);

    // UUIDv4 and UUIDv7 accepted by default
    for (const trustedId of [VALID_UUID_V4, VALID_UUID_V7]) {
      const ok = await request(defaultApp)
        .get('/internal/echo-trace')
        .set('x-test-internal-auth', 'verified-fixture')
        .set('X-Request-Id', trustedId)
        .expect(200);
      expect(ok.headers['x-request-id']).toBe(trustedId);
      expect(ok.body.data.contextId).toBe(trustedId);
    }

    // Explicit opt-in accepts legacy ID and redacts nested sensitive fields (F05)
    const optInCapture = createLogCapture(serviceName);
    const optInApp = createApp({
      database: { raw: async () => {} },
      settings,
      logger: optInCapture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true, allowLegacyFormat: true }),
    });

    const legacyOk = await request(optInApp)
      .get('/internal/echo-trace?email=query-pii@example.com&token=query-secret-token')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', VALID_LEGACY)
      .set('Authorization', 'Bearer auth-secret-jwt')
      .set('Cookie', 'session=cookie-secret-val')
      .set('X-Api-Key', 'api-key-header-secret')
      .set('X-Webhook-Signature', 'v1=webhook-sig-secret')
      .set('X-Hold-Token', 'hold-header-secret')
      .set('Idempotency-Key', 'idem-header-secret')
      .expect(200);

    expect(legacyOk.headers['x-request-id']).toBe(VALID_LEGACY);
    expect(legacyOk.body).toEqual({
      data: {
        reqId: VALID_LEGACY,
        contextId: VALID_LEGACY,
        context: {
          requestId: VALID_LEGACY,
          localRequestId: expect.stringMatching(UUID_V4_REGEX),
          trustedInternal: true,
          adoptedIncomingId: true,
        },
        propagatedHeader: VALID_LEGACY,
      },
      meta: { requestId: VALID_LEGACY },
    });

    const rawLogs = optInCapture.raw();
    for (const secret of [
      'auth-secret-jwt',
      'cookie-secret-val',
      'api-key-header-secret',
      'webhook-sig-secret',
      'hold-header-secret',
      'idem-header-secret',
      'query-pii@example.com',
      'query-secret-token',
      'super-secret-password',
      'current-secret-password',
      'new-secret-password',
      'refresh-secret-value',
      'access-secret-value',
      'api-key-secret-value',
      'hmac-sig-secret-value',
      'webhook-secret-value',
      'hold-token-secret-value',
      'qr-token-secret-value',
      'idem-key-secret-value',
      'Top Level Recipient',
      'recipient@example.com',
      'top-action-token',
      'v1.top.ciphertext.secret',
      'v1.snake.ciphertext.secret',
      'guest@example.com',
      '0901234567',
      'Nguyen Van A',
      'Level 1 Recipient',
      'l1-action-token',
      'v1.l1.ciphertext.secret',
      'l2-recipient@example.com',
      'Level 2 Recipient',
      'l2-action-token',
      'v1.l2.ciphertext.secret',
      'nested-secret-password',
      'Level 3 Recipient',
      'l3-action-token',
      'v1.l3.ciphertext.secret',
      'l3@example.com',
      'cookie-secret-value',
    ]) {
      expect(rawLogs).not.toContain(secret);
    }

    const optInLogs = optInCapture.parseLogs();
    const handlerLog = optInLogs.find(
      (l) => l.requestId === VALID_LEGACY && l.msg === 'internal echo handled',
    );
    expect(handlerLog).toBeDefined();
    expect(handlerLog.templateCode).toBe('VERIFY_EMAIL');
    expect(handlerLog.attemptCount).toBe(1);
    expect(handlerLog.level1.level2.level3.safeMarker).toBe('kept-safe-marker');
    expect(
      optInLogs.some(
        (l) =>
          l.requestId === VALID_LEGACY &&
          l.req?.id === VALID_LEGACY &&
          l.req?.route === '/internal/echo-trace' &&
          l.req?.url === undefined,
      ),
    ).toBe(true);
  });

  it('returns 400 INVALID_REQUEST with local UUIDv4 on missing, invalid, and raw HTTP duplicate internal X-Request-Id headers', async () => {
    const capture = createLogCapture(serviceName);
    const app = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });

    const missing = await request(app)
      .get('/internal/echo-trace')
      .set('x-test-internal-auth', 'verified-fixture')
      .expect(400);
    expect(missing.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(missing.body.error).toMatchObject({
      code: 'INVALID_REQUEST',
      details: [{ path: 'headers.x-request-id', issue: expect.any(String) }],
      requestId: missing.headers['x-request-id'],
    });

    const badSentinel = 'BAD_INTERNAL_ID_SHOULD_NOT_LEAK';
    const invalid = await request(app)
      .get('/internal/echo-trace')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', badSentinel)
      .expect(400);
    expect(invalid.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(invalid.body.error).toMatchObject({
      code: 'INVALID_REQUEST',
      details: [{ path: 'headers.x-request-id', issue: expect.any(String) }],
      requestId: invalid.headers['x-request-id'],
    });
    expect(JSON.stringify(invalid.body)).not.toContain(badSentinel);
    expect(capture.raw()).not.toContain(badSentinel);

    const dup = await sendRawHttpRequest(app, {
      path: '/internal/echo-trace',
      rawHeaderPairs: [
        ['x-test-internal-auth', 'verified-fixture'],
        ['X-Request-Id', VALID_UUID_V4],
        ['X-Request-Id', VALID_UUID_V7],
      ],
    });
    expect(dup.status).toBe(400);
    expect(dup.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(dup.body.error).toMatchObject({
      code: 'INVALID_REQUEST',
      details: [{ path: 'headers.x-request-id', issue: expect.any(String) }],
      requestId: dup.headers['x-request-id'],
    });
    expect(capture.raw()).not.toContain(VALID_UUID_V4);
    expect(capture.raw()).not.toContain(VALID_UUID_V7);
  });

  it('logs only safe route templates (fallback <unmatched>) and controlled error metadata on malformed JSON, 404, 503, DB, and external errors', async () => {
    const capture = createLogCapture(serviceName);
    const app = createApp({
      database: {
        raw: async () => {
          const err = new Error('postgres://dbadmin:super_db_pw@127.0.0.1:5432/prod offline');
          err.code = '28P01';
          err.detail = 'db_detail_pii@example.com';
          throw err;
        },
      },
      settings,
      logger: capture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });

    const malformed = await request(app)
      .post('/unmatched/secret_malformed_path')
      .set('Content-Type', 'application/json')
      .send(
        '{"password":"malformed-secret-pw","email":"malformed-pii@example.com","actionUrl":"https://cinebook.local/verify?token=malformed-tok", bad',
      )
      .expect(400);

    const notFound = await request(app)
      .get('/unmatched/alice@example.com/secret_404_tok')
      .expect(404);
    const unavailable = await request(app).get('/ready').expect(503);

    const matchedParam = await request(app)
      .get('/internal/items/alice@example.com/tokens/secret_path_tok_999')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', VALID_UUID_V4)
      .expect(200);

    const dbErrRes = await request(app)
      .get('/internal/boom/secret_boom_tok_888')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', VALID_UUID_V7)
      .expect(500);

    const extId = makeUuidV7(900);
    const extErrRes = await request(app)
      .get('/internal/external-boom/secret_ext_target_777')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', extId)
      .expect(500);

    for (const res of [malformed, notFound, unavailable]) {
      expect(res.headers['x-request-id']).toMatch(UUID_V4_REGEX);
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    }
    expect(matchedParam.headers['x-request-id']).toBe(VALID_UUID_V4);
    expect(dbErrRes.headers['x-request-id']).toBe(VALID_UUID_V7);
    expect(dbErrRes.body.error.requestId).toBe(VALID_UUID_V7);
    expect(extErrRes.headers['x-request-id']).toBe(extId);
    expect(extErrRes.body.error.requestId).toBe(extId);

    const rawLogs = capture.raw();
    for (const leaked of [
      'secret_malformed_path',
      'malformed-secret-pw',
      'malformed-pii@example.com',
      'malformed-tok',
      'alice@example.com',
      'secret_404_tok',
      'secret_path_tok_999',
      'secret_boom_tok_888',
      'secret_ext_target_777',
      'super_db_pw',
      'db_detail_pii@example.com',
      'dbpass',
      'secretjwt123',
      'secret_pg_detail_email@example.com',
      'password_hash',
      'ext-api-secret',
      'TranVanB',
      'exttok',
      'ext-cipher-999',
      'leaked_in_code',
      'ext-pii@example.com',
    ]) {
      expect(rawLogs).not.toContain(leaked);
    }

    const logs = capture.parseLogs();
    const malformedErrLog = logs.find(
      (l) => l.requestId === malformed.headers['x-request-id'] && l.msg === 'request failed',
    );
    expect(malformedErrLog.err).toEqual({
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
      logs.some(
        (l) =>
          l.requestId === notFound.headers['x-request-id'] &&
          l.req?.route === UNMATCHED_ROUTE &&
          l.req?.url === undefined &&
          l.res?.statusCode === 404,
      ),
    ).toBe(true);

    const readyWarnLog = logs.find(
      (l) => l.requestId === unavailable.headers['x-request-id'] && l.msg === 'database not ready',
    );
    expect(readyWarnLog.err).toEqual({ type: 'Error', code: '28P01' });

    expect(
      logs.some(
        (l) =>
          l.requestId === VALID_UUID_V4 &&
          l.req?.route === '/internal/items/:itemId/tokens/:tokenId' &&
          l.req?.url === undefined,
      ),
    ).toBe(true);

    const boomErrLog = logs.find(
      (l) => l.requestId === VALID_UUID_V7 && l.msg === 'request failed',
    );
    expect(boomErrLog.err).toEqual({ type: 'Error', code: 'ECONNRESET', status: 500 });
    expect(
      logs.some(
        (l) =>
          l.requestId === VALID_UUID_V7 &&
          l.req?.route === '/internal/boom/:tokenId' &&
          l.res?.statusCode === 500,
      ),
    ).toBe(true);

    const extErrLog = logs.find((l) => l.requestId === extId && l.msg === 'request failed');
    expect(extErrLog.err).toEqual({ type: 'ExternalServiceError', status: 502 });
    expect(extErrLog.err.code).toBeUndefined();
    expect(
      logs.some(
        (l) =>
          l.requestId === extId &&
          l.req?.route === '/internal/external-boom/:targetId' &&
          l.res?.statusCode === 500,
      ),
    ).toBe(true);
  });

  it('correlates handler and completion logs for 20 concurrent interleaved requests without cross-request contamination', async () => {
    const capture = createLogCapture(serviceName);
    const app = createApp({
      database: { raw: async () => {} },
      settings,
      logger: capture.logger,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });

    const expectedInternal = [];
    const expectedPublic = [];

    const tasks = Array.from({ length: 20 }, (_, i) => {
      const delayMs = (20 - i) * 3;
      if (i % 2 === 0) {
        const trustedId = makeUuidV7(i + 1);
        expectedInternal.push({ slot: i, id: trustedId });
        return request(app)
          .get(`/internal/echo-trace?slot=${i}&delayMs=${delayMs}`)
          .set('x-test-internal-auth', 'verified-fixture')
          .set('X-Request-Id', trustedId)
          .expect(200)
          .then((res) => {
            expect(res.headers['x-request-id']).toBe(trustedId);
            expect(res.body.data.reqId).toBe(trustedId);
            expect(res.body.data.contextId).toBe(trustedId);
            expect(res.body.data.propagatedHeader).toBe(trustedId);
            expect(res.body.meta.requestId).toBe(trustedId);
            return trustedId;
          });
      }
      const spoofedId = makeUuidV7(100 + i);
      return request(app)
        .get('/health')
        .set('X-Request-Id', spoofedId)
        .expect(200)
        .then((res) => {
          const id = res.headers['x-request-id'];
          expect(id).toMatch(UUID_V4_REGEX);
          expect(id).not.toBe(spoofedId);
          expect(res.body.meta.requestId).toBe(id);
          expectedPublic.push({ id, spoofedId });
          return id;
        });
    });

    const ids = await Promise.all(tasks);
    expect(new Set(ids).size).toBe(20);

    const rawLogs = capture.raw();
    const logs = capture.parseLogs();
    const completionLogs = logs.filter((l) => l.msg === 'request completed');
    expect(completionLogs).toHaveLength(20);
    expect(new Set(completionLogs.map((l) => l.requestId)).size).toBe(20);

    for (const { slot, id } of expectedInternal) {
      const slotLogs = logs.filter((l) => l.slot === slot);
      expect(slotLogs).toHaveLength(2);
      for (const entry of slotLogs) {
        expect(entry.requestId).toBe(id);
        expect(entry.observedContextId).toBe(id);
        expect(entry.propagatedId).toBe(id);
      }
      expect(slotLogs.some((l) => l.event === 'before-async')).toBe(true);
      expect(slotLogs.some((l) => l.event === 'after-async')).toBe(true);

      const idSlotLogs = logs.filter((l) => l.requestId === id && l.slot !== undefined);
      expect(idSlotLogs.every((l) => l.slot === slot)).toBe(true);

      const completion = completionLogs.find((l) => l.requestId === id);
      expect(completion).toBeDefined();
      expect(completion.req).toMatchObject({ id, route: '/internal/echo-trace' });
      expect(completion.req.url).toBeUndefined();
      expect(completion.res).toMatchObject({ statusCode: 200, requestId: id });
    }

    for (const { id, spoofedId } of expectedPublic) {
      expect(rawLogs).not.toContain(spoofedId);
      const completion = completionLogs.find((l) => l.requestId === id);
      expect(completion).toBeDefined();
      expect(completion.req).toMatchObject({ id, route: '/health' });
      expect(completion.req.url).toBeUndefined();
      expect(completion.res).toMatchObject({ statusCode: 200, requestId: id });
    }
  });
});

describe('M06.2 Core public parameterized routes & optional trusted options', () => {
  it('logs parameterized Core public route template without exposing path IDs', async () => {
    const capture = createLogCapture('core');
    const app = createCoreApp({
      database: Object.assign(
        () => ({
          where: () => ({ first: async () => null, orderBy: async () => [] }),
        }),
        { raw: async () => [{ '?column?': 1 }] },
      ),
      settings,
      logger: capture.logger,
    });

    const secretCinemaId = 'secret_cinema_id_999';
    const res = await request(app).get(`/api/v1/cinemas/${secretCinemaId}/rooms`);
    expect(res.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(capture.raw()).not.toContain(secretCinemaId);
    const completion = capture
      .parseLogs()
      .find((l) => l.requestId === res.headers['x-request-id'] && l.msg === 'request completed');
    expect(completion).toBeDefined();
    expect(completion.req.route).toBe('/api/v1/cinemas/:cinemaId/rooms');
    expect(completion.req.url).toBeUndefined();
  });

  it('logs safe route templates, ignores untrusted IDs, sanitizes DB errors, and keeps admin routes unmounted for Movie/Genre', async () => {
    const capture = createLogCapture('core');
    const createFailingQuery = () => {
      const rejectQuery = () => {
        const err = new Error('postgres://movieuser:movie_db_pw@127.0.0.1:5432/core');
        err.code = '28P01';
        return Promise.reject(err);
      };
      const proxy = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'then') {
              return (onFulfilled, onRejected) => rejectQuery().then(onFulfilled, onRejected);
            }
            if (prop === 'catch') {
              return (onRejected) => rejectQuery().catch(onRejected);
            }
            return () => proxy;
          },
        },
      );
      return proxy;
    };
    const mockDb = Object.assign(() => createFailingQuery(), {
      raw: async () => [{ '?column?': 1 }],
      fn: { now: () => 'NOW()' },
    });

    const app = createCoreApp({
      database: mockDb,
      settings,
      logger: capture.logger,
    });

    const untrusted = 'UNTRUSTED_CATALOG_SENTINEL';
    const moviesValidation = await request(app)
      .get('/api/v1/movies?page=0&secret=movie_query_secret')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', untrusted)
      .expect(400);
    const suggestValidation = await request(app)
      .get('/api/v1/movies/suggestions?q=&secret=suggest_query_secret')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', untrusted)
      .expect(400);
    const movieBadId = await request(app)
      .get('/api/v1/movies/secret_movie_path_id_999')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', untrusted)
      .expect(400);
    const movieDbFail = await request(app)
      .get('/api/v1/movies/10000000-0000-4000-8000-000000000001')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', untrusted)
      .expect(500);
    const genresValidation = await request(app)
      .get('/api/v1/genres?page=0&secret=genre_query_secret')
      .set('Origin', settings.webOrigin)
      .set('X-Request-Id', untrusted)
      .expect(400);
    const adminMovies = await request(app)
      .get('/api/v1/admin/movies')
      .set('X-Request-Id', untrusted)
      .expect(404);
    const adminGenres = await request(app)
      .get('/api/v1/admin/genres')
      .set('X-Request-Id', untrusted)
      .expect(404);

    for (const res of [
      moviesValidation,
      suggestValidation,
      movieBadId,
      movieDbFail,
      genresValidation,
    ]) {
      expect(res.headers['x-request-id']).toMatch(UUID_V4_REGEX);
      expect(res.headers['x-request-id']).not.toBe(untrusted);
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
      expect(res.headers['access-control-expose-headers']).toContain('X-Request-Id');
    }

    for (const res of [adminMovies, adminGenres]) {
      expect(res.headers['x-request-id']).toMatch(UUID_V4_REGEX);
      expect(res.headers['x-request-id']).not.toBe(untrusted);
      expect(res.body.error).toMatchObject({
        code: 'NOT_FOUND',
        requestId: res.headers['x-request-id'],
      });
    }

    const rawLogs = capture.raw();
    for (const leaked of [
      'UNTRUSTED_CATALOG_SENTINEL',
      'movie_query_secret',
      'suggest_query_secret',
      'secret_movie_path_id_999',
      '10000000-0000-4000-8000-000000000001',
      'movie_db_pw',
      'genre_query_secret',
    ]) {
      expect(rawLogs).not.toContain(leaked);
    }

    const logs = capture.parseLogs();
    const expectedRoutes = [
      [moviesValidation, '/api/v1/movies'],
      [suggestValidation, '/api/v1/movies/suggestions'],
      [movieBadId, '/api/v1/movies/:movieId'],
      [movieDbFail, '/api/v1/movies/:movieId'],
      [genresValidation, '/api/v1/genres'],
      [adminMovies, UNMATCHED_ROUTE],
      [adminGenres, UNMATCHED_ROUTE],
    ];
    for (const [res, route] of expectedRoutes) {
      const id = res.headers['x-request-id'];
      expect(
        logs.some(
          (l) =>
            l.requestId === id &&
            l.req?.id === id &&
            l.req?.route === route &&
            l.req?.url === undefined,
        ),
      ).toBe(true);
    }

    const dbErrLog = logs.find(
      (l) => l.requestId === movieDbFail.headers['x-request-id'] && l.msg === 'request failed',
    );
    expect(dbErrLog).toBeDefined();
    expect(dbErrLog.err).toEqual({ type: 'Error', code: '28P01' });
  });

  it('rejects legacy format by default and falls back when requireHeader is false', async () => {
    const strictApp = createCoreApp({
      database: { raw: async () => {} },
      settings,
      internalRouter: createInternalFixtureRouter({ requireHeader: true }),
    });
    const rejected = await request(strictApp)
      .get('/internal/echo-trace')
      .set('x-test-internal-auth', 'verified-fixture')
      .set('X-Request-Id', VALID_LEGACY)
      .expect(400);
    expect(rejected.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(rejected.body.error.code).toBe('INVALID_REQUEST');

    const optionalApp = createCoreApp({
      database: { raw: async () => {} },
      settings,
      internalRouter: createInternalFixtureRouter({ requireHeader: false }),
    });
    const fallback = await request(optionalApp)
      .get('/internal/echo-trace')
      .set('x-test-internal-auth', 'verified-fixture')
      .expect(200);
    expect(fallback.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(fallback.body.data.context.trustedInternal).toBe(true);
    expect(fallback.body.data.context.adoptedIncomingId).toBe(false);
  });

  it('emits one canonical Request ID in completion logs without stale reqId for trusted success, error, untrusted, and concurrent requests', async () => {
    const capture = createLogCapture();
    const internalRouter = express.Router();
    internalRouter.use((req, res, next) => {
      if (req.headers['x-test-internal-auth'] !== 'verified-fixture') {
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
      const err = new Error('internal boom secret=core_canon_secret');
      err.code = 'ECONNRESET';
      next(err);
    });

    const app = createCoreApp({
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
        .set('x-test-internal-auth', 'verified-fixture')
        .set('Cookie', 'refreshToken=core_canon_cookie')
        .set('X-Request-Id', okId),
      request(app)
        .get('/internal/canonical-err')
        .set('x-test-internal-auth', 'verified-fixture')
        .set('Authorization', 'Bearer core_canon_bearer')
        .set('X-Request-Id', errId),
      request(app)
        .post('/health')
        .set('Content-Type', 'application/json')
        .set('X-Request-Id', spoofId)
        .send({ token: 'core_canon_body_token' }),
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
      'core_canon_secret',
      'core_canon_cookie',
      'core_canon_bearer',
      'core_canon_body_token',
      'verified-fixture',
    ]) {
      expect(raw).not.toContain(secret);
    }

    const logs = capture.parseLogs();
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
