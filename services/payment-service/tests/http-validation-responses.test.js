import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createPaginatedResponseSchema, createSuccessResponseSchema } from '@cinebook/contracts';
import {
  createPaginationQuerySchema,
  parseBody,
  parseHeaders,
  parseParams,
  parseQuery,
  uuidSchema,
} from '@cinebook/contracts/http-validation';
import { sendNoContent, sendPaginated, sendSuccess } from '@cinebook/contracts/http-responses';
import {
  REQUEST_ID_HEADER,
  createTrustedInternalRequestIdMiddleware,
} from '@cinebook/contracts/request-context';
import { createApp } from '../src/app.js';

const settings = { webOrigin: 'http://localhost:5173' };
const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';
const TRACE_ID = '01955e6a-1b2c-7d3e-8f4a-5b6c7d8e9f01';

describe('Payment M06.4 validation & response helpers', () => {
  it('validates requests and emits canonical envelopes across Payment routes', async () => {
    const router = express.Router();
    router.use((req, _res, next) => {
      req.internalAuth = { authenticated: true };
      next();
    });
    router.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));

    router.get('/facts', (req, res) => {
      const q = parseQuery(createPaginationQuerySchema(), req.query);
      return sendPaginated(res, req, {
        items: [{ id: VALID_UUID }],
        page: q.page,
        pageSize: q.pageSize,
        totalItems: 1,
      });
    });

    router.post('/payments/:paymentId', (req, res) => {
      const { paymentId } = parseParams(z.object({ paymentId: uuidSchema }), req.params);
      parseHeaders(z.object({ 'idempotency-key': uuidSchema }), req);
      const body = parseBody(
        z.object({ amountVnd: z.number().int().positive() }).strict(),
        req.body,
      );
      return sendSuccess(res, req, { paymentId, amountVnd: body.amountVnd }, { status: 201 });
    });

    router.delete('/payments/:paymentId', (req, res) => {
      parseParams(z.object({ paymentId: uuidSchema }), req.params);
      return sendNoContent(res, req);
    });

    const app = createApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings,
      internalRouter: router,
    });

    const pageRes = await request(app)
      .get('/internal/facts')
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .expect(200);
    expect(pageRes.headers['x-request-id']).toBe(TRACE_ID);
    expect(
      createPaginatedResponseSchema(z.object({ id: z.string() })).safeParse(pageRes.body).success,
    ).toBe(true);
    expect(pageRes.body.meta).toEqual({
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
      requestId: TRACE_ID,
    });

    await request(app)
      .get('/internal/facts?pageSize=101')
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .expect(400);

    const okPost = await request(app)
      .post(`/internal/payments/${VALID_UUID}`)
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .set('Idempotency-Key', VALID_UUID)
      .send({ amountVnd: 90000 })
      .expect(201);
    expect(
      createSuccessResponseSchema(
        z.object({ paymentId: z.string(), amountVnd: z.number() }),
      ).safeParse(okPost.body).success,
    ).toBe(true);
    expect(okPost.headers['x-request-id']).toBe(TRACE_ID);

    const delRes = await request(app)
      .delete(`/internal/payments/${VALID_UUID}`)
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .expect(204);
    expect(delRes.text).toBe('');
    expect(delRes.headers['x-request-id']).toBe(TRACE_ID);

    expect(() =>
      parseHeaders(z.object({ 'idempotency-key': uuidSchema }), {
        'Idempotency-Key': VALID_UUID,
        'idempotency-key': TRACE_ID,
      }),
    ).toThrow();
    expect(() =>
      parseBody(
        z.object({
          note: z.string().refine(
            () => false,
            (v) => ({ message: `leak:${v}` }),
          ),
        }),
        { note: 'SYNTH_PAY_LEAK_1' },
      ),
    ).toThrow();
    try {
      parseBody(
        z.object({
          note: z.string().refine(
            () => false,
            (v) => ({ message: `leak:${v}` }),
          ),
        }),
        { note: 'SYNTH_PAY_LEAK_1' },
      );
    } catch (e) {
      expect(JSON.stringify(e.details)).not.toContain('SYNTH_PAY_LEAK_1');
    }

    expect(() =>
      parseHeaders(z.object({}).passthrough(), {}, { listValuedHeaders: ['Authorization'] }),
    ).toThrow(TypeError);
    expect(() =>
      parseHeaders(z.object({}).passthrough(), {}, { allowDuplicateKeys: ['x-webhook-event-id'] }),
    ).toThrow(TypeError);

    try {
      parseBody(z.object({ amountVnd: z.number() }).strict(), {
        amountVnd: 1000,
        SYNTH_PAY_KEY_ABC123: 'val',
      });
    } catch (e) {
      expect(e.details).toEqual([{ path: '<unrecognized_field>', issue: 'Unrecognized field' }]);
      expect(JSON.stringify(e.details)).not.toContain('SYNTH_PAY_KEY_ABC123');
    }
  });
});
