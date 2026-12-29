import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { AppError, toSafeDiagnosticError } from '@cinebook/contracts/http-errors';
import { errorResponseSchema } from '@cinebook/contracts';
import {
  REQUEST_ID_HEADER,
  createTrustedInternalRequestIdMiddleware,
} from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';

const settings = { webOrigin: 'http://localhost:5173' };
const VALID_UUID_V7 = '01955e6a-1b2c-7d3e-8f4a-5b6c7d8e9f01';

describe('Payment M06.3 HTTP error contracts', () => {
  it('enforces Cache-Control: no-store, canonical requestId, and fail-closed 5xx boundaries', async () => {
    const internalRouter = express.Router();
    internalRouter.use((req, _res, next) => {
      req.internalAuth = { authenticated: true };
      next();
    });
    internalRouter.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));
    internalRouter.get('/validation-err', () => {
      throw new AppError(400, 'INVALID_REQUEST', 'Invalid payment payload', [
        { path: 'amountVnd', issue: 'Must be greater than zero' },
      ]);
    });
    internalRouter.get('/pricing-503-disallowed', () => {
      throw new AppError(503, 'PRICING_UNAVAILABLE', 'core-only 503 code');
    });
    internalRouter.get('/dep-503', () => {
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'gateway token=secret_pay_123');
    });

    const app = createApp({
      database: {
        raw: async () => {
          throw new Error('pg://user:synth_pw@127.0.0.1:5432/pay');
        },
      },
      settings,
      internalRouter,
    });

    const res404 = await request(app).get('/api/v1/payments/missing').expect(404);
    expect(res404.headers['cache-control']).toBe('no-store');
    expect(res404.body.error.code).toBe('NOT_FOUND');
    expect(errorResponseSchema.safeParse(res404.body).success).toBe(true);

    const resReady = await request(app).get('/ready').expect(503);
    expect(resReady.headers['cache-control']).toBe('no-store');
    expect(resReady.body.error.code).toBe('SERVICE_UNAVAILABLE');

    const resVal = await request(app)
      .get('/internal/validation-err')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(400);
    expect(resVal.headers['cache-control']).toBe('no-store');
    expect(resVal.body).toEqual({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Invalid payment payload',
        details: [{ path: 'amountVnd', issue: 'Must be greater than zero' }],
        requestId: VALID_UUID_V7,
      },
    });

    const resCoreOnly503 = await request(app)
      .get('/internal/pricing-503-disallowed')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(500);
    expect(resCoreOnly503.body.error.code).toBe('INTERNAL_ERROR');

    const resDep503 = await request(app)
      .get('/internal/dep-503')
      .set(REQUEST_ID_HEADER, VALID_UUID_V7)
      .expect(503);
    expect(resDep503.body.error).toEqual({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Dependent service temporarily unavailable',
      requestId: VALID_UUID_V7,
    });

    const spoofed = new Error('pay db secret');
    spoofed.name = 'CustomPaymentSecret';
    spoofed.code = 'PAY_LEAK_TOKEN';
    expect(toSafeDiagnosticError(spoofed)).toEqual({ type: 'Error' });
  });
});
