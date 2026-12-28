import http from 'node:http';
import { Writable } from 'node:stream';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import * as rootContracts from '@cinebook/contracts';
import * as httpErrors from '@cinebook/contracts/http-errors';
import {
  AppError,
  CORE_SERVICE_5XX_CONTRACTS,
  DEFAULT_SERVICE_5XX_CONTRACTS,
  createErrorMiddleware,
  normalizeHttpError,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import {
  ALLOWED_DIAGNOSTIC_ERROR_CODES,
  ALLOWED_DIAGNOSTIC_ERROR_NAMES,
  ALLOWED_DIAGNOSTIC_ERROR_TYPES,
  REQUEST_ID_HEADER,
  UNMATCHED_ROUTE,
  createSafeHttpSerializers,
  createServiceLoggerOptions,
  createTrustedInternalRequestIdMiddleware,
} from '@cinebook/contracts/request-context';
import { createApp as createCoreApp } from '../src/app.js';
import { AppError as Tv2CinemaAppError } from '../src/modules/cinemas/tv2-http.js';
import { CatalogHttpError as Tv3CatalogHttpError } from '../src/modules/movies/catalog-http.js';
import { AppError as Tv2PricingAppError } from '../src/modules/pricing/pricing-http.js';
import { createApp as createNotificationApp } from '../../notification-service/src/app.js';
import { createApp as createPaymentApp } from '../../payment-service/src/app.js';

const settings = { webOrigin: 'http://localhost:5173' };
const VALID_UUID_V7 = '01937651-8f2a-7c10-9a11-445566778899';
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createLogCapture(serviceName) {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  const logger = pino(createServiceLoggerOptions({ service: serviceName, level: 'info' }), stream);
  return {
    logger,
    raw: () => chunks.join(''),
    parseLogs: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

function makeCircularDetails() {
  const obj = { field: 'a' };
  obj.self = obj;
  return obj;
}

describe('M06.3 @cinebook/contracts/http-errors unit & security contracts', () => {
  it('keeps root @cinebook/contracts purely wire schemas and constructs canonical AppError strictly', () => {
    expect(rootContracts.AppError).toBeUndefined();
    expect(rootContracts.createErrorMiddleware).toBeUndefined();
    expect(typeof httpErrors.AppError).toBe('function');

    const minimal = new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    expect(minimal).toBeInstanceOf(Error);
    expect(minimal).toBeInstanceOf(AppError);
    expect(minimal.name).toBe('AppError');
    expect(minimal.isAppError).toBe(true);
    expect(minimal.status).toBe(404);
    expect(minimal.statusCode).toBe(404);
    expect(minimal.code).toBe('RESOURCE_NOT_FOUND');
    expect(minimal.message).toBe('Resource not found');
    expect('details' in minimal).toBe(false);

    const validation = new AppError(422, 'VALIDATION_ERROR', 'Validation failed', [
      { path: 'email', issue: 'Invalid format' },
    ]);
    expect(validation.details).toEqual([{ path: 'email', issue: 'Invalid format' }]);

    expect(() => new AppError(200, 'OK', 'Invalid')).toThrow(RangeError);
    expect(() => new AppError(399, 'INVALID', 'Invalid')).toThrow(RangeError);
    expect(() => new AppError(600, 'INVALID', 'Invalid')).toThrow(RangeError);
    expect(() => new AppError(400.5, 'INVALID', 'Invalid')).toThrow(RangeError);
    expect(() => new AppError('400', 'INVALID', 'Invalid')).toThrow(RangeError);
    expect(() => new AppError(400, 'bad-code', 'Invalid')).toThrow(TypeError);
    expect(() => new AppError(400, 'INVALID_REQUEST', 'bad\nsecret')).toThrow(TypeError);
    expect(() => new AppError(400, 'INVALID_REQUEST', '   ')).toThrow(TypeError);
    expect(() => new AppError(400, 'CUSTOM_ERR', 'Valid', makeCircularDetails())).toThrow(
      TypeError,
    );
    expect(() => new AppError(400, 'CUSTOM_ERR', 'Valid', { bad: 1n })).toThrow(TypeError);
    expect(() => new AppError(400, 'VALIDATION_ERROR', 'Valid', { notAnArray: true })).toThrow(
      TypeError,
    );
  });

  it('supports legacy TV2 AppError and TV3 CatalogHttpError while failing closed on malformed typed or spoofed errors', () => {
    const tv2Cinema = new Tv2CinemaAppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
    expect(normalizeHttpError(tv2Cinema)).toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
      message: 'Cinema not found',
      hasDetails: true,
      details: [],
    });

    const tv2Pricing = new Tv2PricingAppError(
      422,
      'VALIDATION_ERROR',
      'Request validation failed',
      [{ path: 'priceVnd', issue: 'Must be positive' }],
    );
    expect(normalizeHttpError(tv2Pricing)).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      hasDetails: true,
      details: [{ path: 'priceVnd', issue: 'Must be positive' }],
    });

    const tv3Catalog = new Tv3CatalogHttpError({
      status: 409,
      code: 'MOVIE_SLUG_CONFLICT',
      message: 'Slug already exists',
    });
    expect(normalizeHttpError(tv3Catalog)).toMatchObject({
      status: 409,
      code: 'MOVIE_SLUG_CONFLICT',
      message: 'Slug already exists',
      hasDetails: true,
      details: [],
    });

    const businessObj = new AppError(409, 'SEAT_CONFLICT', 'Seats already held', {
      seatIds: ['seat-1', 'seat-2'],
    });
    expect(normalizeHttpError(businessObj)).toMatchObject({
      status: 409,
      code: 'SEAT_CONFLICT',
      hasDetails: true,
      details: { seatIds: ['seat-1', 'seat-2'] },
    });

    // Spoofed plain object with isAppError=true is NOT trusted and falls back to 500
    expect(
      normalizeHttpError({
        isAppError: true,
        name: 'AppError',
        status: 400,
        code: 'INVALID_REQUEST',
        message: 'spoofed plain object',
      }),
    ).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      hasDetails: false,
      isInternalFallback: true,
    });

    // Random SyntaxError/TypeError even with isAppError=true fails closed to 500
    const rawTypeErr = new TypeError('db_secret=leaked');
    rawTypeErr.isAppError = true;
    rawTypeErr.status = 400;
    rawTypeErr.code = 'INVALID_REQUEST';
    expect(normalizeHttpError(rawTypeErr)).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      isInternalFallback: true,
    });

    // Malformed legacy typed errors fail closed to 500 (never enter generic 4xx fallback)
    const malformedCases = [
      new Tv2CinemaAppError(200, 'OK', 'wrong status'),
      new Tv2CinemaAppError(404.5, 'RESOURCE_NOT_FOUND', 'fractional status'),
      new Tv2CinemaAppError('404', 'RESOURCE_NOT_FOUND', 'string status'),
      new Tv2CinemaAppError(400, 'lowercase_code', 'bad code'),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', ''),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'line1\nsecret'),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'circular details', makeCircularDetails()),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'bigint details', { n: 42n }),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'nan details', { n: Number.NaN }),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'error details', {
        inner: new Error('secret stack'),
      }),
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'map details', new Map([['a', 1]])),
      new Tv3CatalogHttpError({
        status: 400,
        code: 'RESOURCE_NOT_FOUND',
        message: 'bigint array details',
        details: [{ n: 42n }],
      }),
      new Tv2CinemaAppError(422, 'VALIDATION_ERROR', 'bad validation shape', [
        { path: 'email', code: 'invalid_type' },
      ]),
    ];

    const throwingGetterDetails = {};
    Object.defineProperty(throwingGetterDetails, 'trap', {
      enumerable: true,
      get() {
        throw new Error('getter explosion secret');
      },
    });
    malformedCases.push(
      new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'getter trap', throwingGetterDetails),
    );

    const conflictingStatus = new Tv2CinemaAppError(400, 'RESOURCE_NOT_FOUND', 'conflict');
    conflictingStatus.statusCode = 409;
    malformedCases.push(conflictingStatus);

    for (const bad of malformedCases) {
      const normalized = normalizeHttpError(bad);
      expect(normalized.status).toBe(500);
      expect(normalized.code).toBe('INTERNAL_ERROR');
      expect(normalized.message).toBe('Internal server error');
      expect(normalized.hasDetails).toBe(false);
      expect(normalized.isInternalFallback).toBe(true);
    }
  });

  it('handles generic 4xx precedence safely and restricts 5xx to approved contracts', () => {
    const generic = new Error('Sensitive internal reason');
    generic.statusCode = 404;
    expect(normalizeHttpError(generic)).toMatchObject({
      status: 404,
      code: 'BAD_REQUEST',
      message: 'Invalid request',
      hasDetails: false,
    });

    for (const badStatus of [399, 500, 600, 404.2, '404', Number.NaN, null]) {
      const err = new Error('leak');
      err.status = badStatus;
      expect(normalizeHttpError(err)).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    }

    const conflict = new Error('leak');
    conflict.status = 404;
    conflict.statusCode = 500;
    expect(normalizeHttpError(conflict)).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });

    const invalidFirst = new Error('leak');
    invalidFirst.status = '404';
    invalidFirst.statusCode = 400;
    expect(normalizeHttpError(invalidFirst)).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });

    // Arbitrary SyntaxError from JSON.parse in app code MUST NOT become 400 INVALID_REQUEST
    let appSyntaxErr;
    try {
      JSON.parse('not-json');
    } catch (e) {
      appSyntaxErr = e;
    }
    expect(normalizeHttpError(appSyntaxErr)).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      isInternalFallback: true,
    });

    // Approved 5xx contracts sanitize message & omit details
    const depUnavailable = new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'dbpass=secret');
    expect(
      normalizeHttpError(depUnavailable, { allowed5xxContracts: CORE_SERVICE_5XX_CONTRACTS }),
    ).toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Dependent service temporarily unavailable',
      hasDetails: false,
    });

    const pricingErr = new AppError(503, 'PRICING_UNAVAILABLE', 'secret');
    expect(
      normalizeHttpError(pricingErr, { allowed5xxContracts: CORE_SERVICE_5XX_CONTRACTS }).status,
    ).toBe(503);
    expect(
      normalizeHttpError(pricingErr, { allowed5xxContracts: DEFAULT_SERVICE_5XX_CONTRACTS }),
    ).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });

    const unapproved502 = new Tv2CinemaAppError(502, 'UPSTREAM_GATEWAY', 'secret upstream URL');
    expect(
      normalizeHttpError(unapproved502, { allowed5xxContracts: CORE_SERVICE_5XX_CONTRACTS }),
    ).toMatchObject({ status: 500, code: 'INTERNAL_ERROR', hasDetails: false });
  });
});

function createProbeInternalRouter({ mode = 'json' } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.headers['x-test-auth'] !== 'ok') {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    }
    req.internalAuth = { authenticated: true };
    return next();
  });
  router.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));

  router.get('/typed-404/:id', () => {
    throw new Tv2CinemaAppError(404, 'RESOURCE_NOT_FOUND', 'Cinema cluster not found');
  });
  router.get('/legacy-validation', () => {
    throw new Tv2PricingAppError(422, 'VALIDATION_ERROR', 'Request validation failed', [
      { path: 'priceVnd', issue: 'Must be positive' },
    ]);
  });
  router.get('/legacy-tv3-conflict', () => {
    throw new Tv3CatalogHttpError({
      status: 409,
      code: 'MOVIE_SLUG_CONFLICT',
      message: 'Slug already exists',
    });
  });
  router.get('/business-details', () => {
    throw new AppError(409, 'SEAT_CONFLICT', 'Seats already held', { seatIds: ['s1'] });
  });
  router.get('/generic-404', (_req, _res, next) => {
    const err = new Error('private route hint secret');
    err.status = 404;
    next(err);
  });
  router.get('/invalid-generic-status', (_req, _res, next) => {
    const err = new Error('secret');
    err.status = 400.5;
    next(err);
  });
  router.get('/typed-dep-503', () => {
    throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'postgres://user:pw@127.0.0.1:5432/db');
  });
  router.get('/typed-pricing-503', () => {
    throw new AppError(503, 'PRICING_UNAVAILABLE', 'pricing secret token=abc');
  });
  router.get('/typed-oidc-503', () => {
    throw new AppError(
      503,
      'OIDC_UNAVAILABLE',
      'google client_secret=synth_oidc_secret token=synth_tok',
    );
  });
  router.get('/unknown-boom/:secretParam', (_req, _res, next) => {
    const err = new Error(
      'fatal postgresql://admin:synth_db_pw_123@127.0.0.1:5432/core accessToken=synth_jwt_999',
    );
    err.code = 'ECONNRESET';
    err.cause = new Error('nested synth_cause_secret_777');
    err.stack = 'Error: stack_synth_pw_888\n    at secretFile.js:1:1';
    next(err);
  });
  router.get('/malformed-typed', (_req, _res, next) => {
    const err = new Tv2CinemaAppError(400, 'bad code!', 'leaked');
    next(err);
  });
  router.get('/unsafe-details', (_req, _res, next) => {
    const circ = [];
    circ.push(circ);
    const err = new Tv3CatalogHttpError({
      status: 400,
      code: 'RESOURCE_NOT_FOUND',
      message: 'Should fail closed',
      details: circ,
    });
    next(err);
  });
  router.get('/headers-sent-boom/:secretParam', (_req, res, next) => {
    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.flushHeaders();
    res.write('{"partial":true');
    const err = new Error('stream failed password=synth_stream_secret_555');
    err.code = 'EPIPE';
    next(err);
  });

  if (mode === 'post') {
    router.post('/echo', (req, res) => {
      res.json({
        data: { size: JSON.stringify(req.body ?? {}).length },
        meta: { requestId: req.id },
      });
    });
  }
  return router;
}

describe.each([
  ['core', createCoreApp],
  ['payment', createPaymentApp],
  ['notification', createNotificationApp],
])('M06.3 three-service HTTP error parity & security (%s)', (serviceName, createServiceApp) => {
  it('handles 404, malformed JSON 400, oversized 413, readiness 503, rate-limit 429, typed/generic/5xx, unsafe details, and preserves ETag/304', async () => {
    const capture = createLogCapture(serviceName);
    let readyDown = false;
    const app = createServiceApp({
      database: {
        raw: async () => {
          if (readyDown) {
            const e = new Error('postgresql://user:synth_ready_pw@127.0.0.1:5432/db');
            e.code = '28P01';
            throw e;
          }
          return [{ '?column?': 1 }];
        },
      },
      settings,
      logger: capture.logger,
      internalRouter: createProbeInternalRouter({ mode: 'post' }),
    });

    // 1. Unknown route 404 with no-store, X-Request-Id, CORS and Helmet headers
    const res404 = await request(app)
      .get('/api/v1/does-not-exist?token=query_secret_404')
      .set('Origin', settings.webOrigin)
      .expect(404);
    expect(res404.headers['cache-control']).toBe('no-store');
    expect(res404.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(res404.headers['access-control-expose-headers']).toContain('X-Request-Id');
    expect(res404.headers['x-content-type-options']).toBe('nosniff');
    expect(res404.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
        requestId: res404.headers['x-request-id'],
      },
    });

    // 2. Malformed JSON 400 INVALID_REQUEST
    const resJson = await request(app)
      .post('/api/v1/missing')
      .set('Content-Type', 'application/json')
      .send('{"password":"synth_json_pw", bad')
      .expect(400);
    expect(resJson.headers['cache-control']).toBe('no-store');
    expect(resJson.body).toEqual({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Invalid request',
        details: [],
        requestId: resJson.headers['x-request-id'],
      },
    });
    expect(JSON.stringify(resJson.body)).not.toContain('SyntaxError');

    // 3. Oversized payload 413 PAYLOAD_TOO_LARGE
    const largeBody = JSON.stringify({ data: 'x'.repeat(1_100_000) });
    const res413 = await request(app)
      .post('/api/v1/missing')
      .set('Content-Type', 'application/json')
      .send(largeBody)
      .expect(413);
    expect(res413.headers['cache-control']).toBe('no-store');
    expect(res413.body).toEqual({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Payload too large',
        details: [],
        requestId: res413.headers['x-request-id'],
      },
    });

    // 4. Readiness 503 SERVICE_UNAVAILABLE with Cache-Control: no-store
    readyDown = true;
    const res503Ready = await request(app).get('/ready').expect(503);
    readyDown = false;
    expect(res503Ready.headers['cache-control']).toBe('no-store');
    expect(res503Ready.body).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service is not ready',
        requestId: res503Ready.headers['x-request-id'],
      },
    });

    // 5. Legacy TV2/TV3 typed 4xx + omitted business details + generic 404
    const resTv2 = await request(app)
      .get('/internal/typed-404/c1')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(404);
    expect(resTv2.headers['cache-control']).toBe('no-store');
    expect(resTv2.body).toEqual({
      error: {
        code: 'RESOURCE_NOT_FOUND',
        message: 'Cinema cluster not found',
        details: [],
        requestId: VALID_UUID_V7,
      },
    });

    const resVal = await request(app)
      .get('/internal/legacy-validation')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(422);
    expect(resVal.body.error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: [{ path: 'priceVnd', issue: 'Must be positive' }],
      requestId: VALID_UUID_V7,
    });

    const resTv3 = await request(app)
      .get('/internal/legacy-tv3-conflict')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(409);
    expect(resTv3.body.error).toEqual({
      code: 'MOVIE_SLUG_CONFLICT',
      message: 'Slug already exists',
      details: [],
      requestId: VALID_UUID_V7,
    });

    const resBiz = await request(app)
      .get('/internal/business-details')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(409);
    expect(resBiz.body.error.details).toEqual({ seatIds: ['s1'] });

    const resGen404 = await request(app)
      .get('/internal/generic-404')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(404);
    expect(resGen404.body.error).toEqual({
      code: 'BAD_REQUEST',
      message: 'Invalid request',
      requestId: VALID_UUID_V7,
    });
    expect('details' in resGen404.body.error).toBe(false);

    // 6. Approved 5xx dependency vs Core-only PRICING_UNAVAILABLE
    const resDep = await request(app)
      .get('/internal/typed-dep-503')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(503);
    expect(resDep.body.error).toEqual({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Dependent service temporarily unavailable',
      requestId: VALID_UUID_V7,
    });

    const resPricing = await request(app)
      .get('/internal/typed-pricing-503')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7);
    expect(resPricing.status).toBe(serviceName === 'core' ? 503 : 500);
    expect(resPricing.body.error.code).toBe(
      serviceName === 'core' ? 'PRICING_UNAVAILABLE' : 'INTERNAL_ERROR',
    );

    const resOidc = await request(app)
      .get('/internal/typed-oidc-503')
      .set('x-test-auth', 'ok')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7);
    expect(resOidc.status).toBe(serviceName === 'core' ? 503 : 500);
    expect(resOidc.body.error).toEqual({
      code: serviceName === 'core' ? 'OIDC_UNAVAILABLE' : 'INTERNAL_ERROR',
      message:
        serviceName === 'core'
          ? 'External sign-in service is temporarily unavailable'
          : 'Internal server error',
      requestId: VALID_UUID_V7,
    });
    expect(JSON.stringify(resOidc.body)).not.toMatch(/synth_oidc_secret|synth_tok/);

    // 7. Unknown boom, malformed typed error, invalid generic status, unsafe details -> 500 INTERNAL_ERROR
    for (const path of [
      '/internal/unknown-boom/synth_path_tok',
      '/internal/malformed-typed',
      '/internal/invalid-generic-status',
      '/internal/unsafe-details',
    ]) {
      const res = await request(app)
        .get(path)
        .set('x-test-auth', 'ok')
        .set(REQUEST_ID_HEADER, VALID_UUID_V7)
        .expect(500);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
          requestId: VALID_UUID_V7,
        },
      });
    }

    // 8. Verify ETag and 304 behavior preserved on /openapi.json (AC15)
    const oa1 = await request(app).get('/openapi.json').expect(200);
    expect(oa1.headers.etag).toBeTruthy();
    await request(app).get('/openapi.json').set('If-None-Match', oa1.headers.etag).expect(304);

    // 9. Verify rate limit 429 has Cache-Control: no-store and preserves RateLimit/Retry-After/X-Request-Id
    // Start with an empty limiter store. Only Core exempts health probes.
    const isCore = serviceName === 'core';
    const limit = isCore ? 1 : 120;
    const path = isCore ? '/openapi.json' : '/health';
    const limitedApp = createServiceApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings: isCore
        ? { ...settings, globalRateLimit: { windowMs: 60_000, max: limit } }
        : settings,
      logger: capture.logger,
    });
    for (let i = 0; i < limit; i += 1) {
      await request(limitedApp).get(path).expect(200);
    }
    const res429 = await request(limitedApp).get(path).expect(429);
    expect(res429).not.toBeNull();
    expect(res429.headers['cache-control']).toBe('no-store');
    expect(res429.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(res429.headers.ratelimit).toBeTruthy();
    expect(res429.headers['retry-after']).toMatch(/^[1-9]\d*$/);
    expect(res429.body).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests',
        requestId: res429.headers['x-request-id'],
      },
    });

    // 10. Secret redaction across all serialized logs
    const rawLogs = capture.raw();
    for (const secret of [
      'query_secret_404',
      'synth_json_pw',
      'synth_ready_pw',
      'private route hint secret',
      'synth_db_pw_123',
      'synth_jwt_999',
      'synth_cause_secret_777',
      'stack_synth_pw_888',
      'synth_path_tok',
      'pricing secret token=abc',
    ]) {
      expect(rawLogs).not.toContain(secret);
    }

    const parsedLogs = capture.parseLogs();
    const boomLog = parsedLogs.find(
      (l) =>
        l.requestId === VALID_UUID_V7 &&
        l.msg === 'request failed' &&
        l.route === '/internal/unknown-boom/:secretParam',
    );
    expect(boomLog).toBeDefined();
    expect(boomLog.err).toEqual({ type: 'Error', code: 'ECONNRESET' });
    expect(boomLog.httpStatus).toBe(500);
    expect(boomLog.errorCode).toBe('INTERNAL_ERROR');
  });

  it('delegates safely without double response or header mutation when res.headersSent is true', async () => {
    const capture = createLogCapture(serviceName);
    const app = createServiceApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings,
      logger: capture.logger,
      internalRouter: createProbeInternalRouter(),
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;

    try {
      const outcome = await new Promise((resolve) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: '/internal/headers-sent-boom/synth_stream_tok_444',
            method: 'GET',
            headers: {
              'x-test-auth': 'ok',
              [REQUEST_ID_HEADER]: VALID_UUID_V7,
            },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
                closedPrematurely: false,
              });
            });
            res.on('close', () => {
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
                closedPrematurely: !res.complete,
              });
            });
          },
        );
        req.on('error', () => {
          resolve({ status: 200, headers: {}, body: '', closedPrematurely: true });
        });
        req.end();
      });

      expect(outcome.status).toBe(200);
      expect(outcome.headers['cache-control']).toBeUndefined();
      expect(outcome.body).not.toContain('INTERNAL_ERROR');
      expect(outcome.body).not.toContain('synth_stream_secret_555');

      const rawLogs = capture.raw();
      expect(rawLogs).not.toContain('synth_stream_secret_555');
      expect(rawLogs).not.toContain('synth_stream_tok_444');
      const sentLog = capture
        .parseLogs()
        .find((l) => l.msg === 'request failed after headers sent');
      expect(sentLog).toBeDefined();
      expect(sentLog.requestId).toBe(VALID_UUID_V7);
      expect(sentLog.headersSent).toBe(true);
      expect(sentLog.route).toBe('/internal/headers-sent-boom/:secretParam');
      expect(sentLog.err).toEqual({ type: 'Error', code: 'EPIPE' });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('M06.3 createErrorMiddleware edge safety', () => {
  it('ignores unmatched route template safely and does not duplicate diagnostic logs', async () => {
    const capture = createLogCapture('core');
    const errApp = express();
    errApp.use((req, _res, next) => {
      req.log = capture.logger;
      next();
    });
    errApp.use((_req, _res, next) => next(new Error('raw secret')));
    errApp.use(createErrorMiddleware({ service: 'core', logger: capture.logger }));

    const res = await request(errApp).get('/missing-ctx?secret=abc').expect(500);
    expect(res.headers['x-request-id']).toMatch(UUID_V4_REGEX);
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    const errorLogs = capture.parseLogs().filter((l) => l.msg === 'request failed');
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0].route).toBe(UNMATCHED_ROUTE);
  });

  it('enforces exact shared diagnostic allowlist across toSafeDiagnosticError and Pino serializers and tolerates throwing getters', () => {
    const { err: serializeErr } = createSafeHttpSerializers();
    expect(ALLOWED_DIAGNOSTIC_ERROR_NAMES.has('AppError')).toBe(true);
    expect(ALLOWED_DIAGNOSTIC_ERROR_TYPES.has('entity.parse.failed')).toBe(true);
    expect(ALLOWED_DIAGNOSTIC_ERROR_CODES.has('EPIPE')).toBe(true);
    expect(ALLOWED_DIAGNOSTIC_ERROR_CODES.has('28P01')).toBe(true);

    // Arbitrary regex-safe tokens outside allowlists must never pass through
    const spoofedDiag = new Error('raw diagnostic msg secret');
    spoofedDiag.name = 'ArbitrarySecretName';
    spoofedDiag.code = 'SYNTH_ARB_CODE_SECRET_999';
    spoofedDiag.type = 'custom.secret.type';
    spoofedDiag.status = 502;
    spoofedDiag.cause = new Error('secret cause');

    expect(toSafeDiagnosticError(spoofedDiag)).toEqual({ type: 'Error', status: 502 });
    expect(serializeErr(spoofedDiag)).toEqual({ type: 'Error', status: 502 });

    // Non-allowlisted 5-char SQLSTATE-shaped token must NOT pass by pattern matching
    const fakeSql = new Error('fake');
    fakeSql.code = 'ZZ999';
    expect(toSafeDiagnosticError(fakeSql)).toEqual({ type: 'Error' });

    // Throwing getters & primitive thrown values never crash loggers/middleware
    const poisoned = {};
    for (const prop of ['name', 'code', 'type', 'status', 'statusCode', 'isAppError']) {
      Object.defineProperty(poisoned, prop, {
        enumerable: true,
        get() {
          throw new Error(`getter trap secret ${prop}`);
        },
      });
    }
    expect(toSafeDiagnosticError(poisoned)).toEqual({ type: 'Error' });
    expect(serializeErr(poisoned)).toEqual({ type: 'Error' });
    expect(toSafeDiagnosticError('raw string secret')).toEqual({ type: 'Error' });
  });

  it('prevents external mutation of diagnostic allowlists across serializers, helpers, and HTTP logs (M063-L01)', async () => {
    const syntheticName = 'SyntheticAllowlistLeakName';
    const syntheticCode = 'SYNTH_MUTATED_CODE';
    const syntheticType = 'synthetic.mutated.type';

    for (const view of [
      ALLOWED_DIAGNOSTIC_ERROR_NAMES,
      ALLOWED_DIAGNOSTIC_ERROR_TYPES,
      ALLOWED_DIAGNOSTIC_ERROR_CODES,
    ]) {
      expect(() => view.add('SyntheticEntry')).toThrow(TypeError);
      expect(() => view.delete('Error')).toThrow(TypeError);
      expect(() => view.clear()).toThrow(TypeError);
      expect(() => Set.prototype.add.call(view, 'SyntheticEntry')).toThrow(TypeError);
      expect(() => Set.prototype.delete.call(view, 'Error')).toThrow(TypeError);
      expect(() => Set.prototype.clear.call(view)).toThrow(TypeError);
      expect(() => {
        view.has = () => true;
      }).toThrow(TypeError);
      expect(Reflect.setPrototypeOf(view, Set.prototype)).toBe(false);
      expect(() => Object.defineProperty(view, 'has', { value: () => true })).toThrow(TypeError);

      let capturedForEachTarget;
      view.forEach((value, key, target) => {
        expect(typeof value).toBe('string');
        expect(key).toBe(value);
        if (!capturedForEachTarget) capturedForEachTarget = target;
      });
      expect(capturedForEachTarget).toBe(view);
      expect(() => capturedForEachTarget.add('SyntheticForEach')).toThrow(TypeError);
      expect(() => Set.prototype.add.call(capturedForEachTarget, 'SyntheticForEach')).toThrow(
        TypeError,
      );

      for (const iter of [view.values(), view.keys(), view[Symbol.iterator]()]) {
        const first = iter.next();
        expect(first.done).toBe(false);
        expect(typeof first.value).toBe('string');
      }
      const firstEntry = view.entries().next();
      expect(firstEntry.done).toBe(false);
      expect(typeof firstEntry.value[0]).toBe('string');
      expect(firstEntry.value[1]).toBe(firstEntry.value[0]);
    }

    expect(ALLOWED_DIAGNOSTIC_ERROR_NAMES.has(syntheticName)).toBe(false);
    expect(ALLOWED_DIAGNOSTIC_ERROR_CODES.has(syntheticCode)).toBe(false);
    expect(ALLOWED_DIAGNOSTIC_ERROR_TYPES.has(syntheticType)).toBe(false);
    expect(ALLOWED_DIAGNOSTIC_ERROR_NAMES.has('AppError')).toBe(true);
    expect(ALLOWED_DIAGNOSTIC_ERROR_TYPES.size).toBeGreaterThan(0);
    expect([...ALLOWED_DIAGNOSTIC_ERROR_TYPES]).toContain('entity.parse.failed');

    const { err: serializeErr } = createSafeHttpSerializers();
    const leaked = new Error('raw synthetic leak');
    leaked.name = syntheticName;
    leaked.code = syntheticCode;
    leaked.type = syntheticType;

    expect(toSafeDiagnosticError(leaked)).toEqual({ type: 'Error' });
    expect(serializeErr(leaked)).toEqual({ type: 'Error' });

    const capture = createLogCapture('core');
    const router = express.Router();
    router.get('/mutated-diag', () => {
      throw leaked;
    });
    const app = createCoreApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings,
      logger: capture.logger,
      internalRouter: router,
    });
    const res = await request(app).get('/internal/mutated-diag').expect(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(res.body.error.message).toBe('Internal server error');
    expect(capture.raw()).not.toContain(syntheticName);
    expect(capture.raw()).not.toContain(syntheticCode);
    expect(capture.raw()).not.toContain(syntheticType);
    expect(capture.raw()).not.toContain('raw synthetic leak');
  });

  it('forwards only a sanitized static Error to downstream next() when res.headersSent is true', () => {
    const capture = createLogCapture('core');
    const middleware = createErrorMiddleware({ service: 'core', logger: capture.logger });

    const rawErr = new Error('postgres://user:synth_pw@127.0.0.1:5432/core');
    rawErr.name = 'CustomSecretError';
    rawErr.code = 'SYNTH_SECRET_CODE';
    rawErr.stack = 'Error: SYNTH_RAW_STACK\n    at secret.js:1:1';
    rawErr.cause = new Error('SYNTH_RAW_CAUSE');
    rawErr.extraSecret = 'synth_extra_secret';

    let forwarded;
    const req = {
      id: VALID_UUID_V7,
      method: 'GET',
      route: { path: '/stream' },
      log: capture.logger,
    };
    const res = {
      headersSent: true,
      status() {
        throw new Error('must not call status when headersSent');
      },
      json() {
        throw new Error('must not call json when headersSent');
      },
      setHeader() {
        throw new Error('must not call setHeader when headersSent');
      },
    };

    middleware(rawErr, req, res, (nextArg) => {
      forwarded = nextArg;
    });

    expect(forwarded).toBeInstanceOf(Error);
    expect(forwarded).not.toBe(rawErr);
    expect(forwarded.message).toBe('Request failed after headers sent');
    expect(forwarded.stack).toBe('Error: Request failed after headers sent');
    expect(forwarded.code).toBeUndefined();
    expect(forwarded.cause).toBeUndefined();
    expect(forwarded.extraSecret).toBeUndefined();
    expect(forwarded.name).toBe('Error');
  });
});
