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

describe('Notification M06.4 validation & response helpers', () => {
  it('validates requests and emits canonical envelopes across Notification routes', async () => {
    const router = express.Router();
    router.use((req, _res, next) => {
      req.internalAuth = { authenticated: true };
      next();
    });
    router.use(createTrustedInternalRequestIdMiddleware({ requireHeader: true }));

    router.get('/messages', (req, res) => {
      const q = parseQuery(createPaginationQuerySchema(), req.query);
      return sendPaginated(res, req, {
        items: [{ id: VALID_UUID }],
        page: q.page,
        pageSize: q.pageSize,
        totalItems: 1,
      });
    });

    router.post('/messages/:messageId', (req, res) => {
      const { messageId } = parseParams(z.object({ messageId: uuidSchema }), req.params);
      parseHeaders(z.object({ 'idempotency-key': uuidSchema }), req);
      const body = parseBody(z.object({ templateCode: z.string().min(1) }).strict(), req.body);
      return sendSuccess(res, req, { messageId, templateCode: body.templateCode }, { status: 202 });
    });

    router.delete('/messages/:messageId', (req, res) => {
      parseParams(z.object({ messageId: uuidSchema }), req.params);
      return sendNoContent(res, req);
    });

    const app = createApp({
      database: { raw: async () => [{ '?column?': 1 }] },
      settings,
      internalRouter: router,
    });

    const pageRes = await request(app)
      .get('/internal/messages')
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .expect(200);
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
    expect(pageRes.headers['x-request-id']).toBe(TRACE_ID);

    await request(app)
      .get('/internal/messages?page=1abc')
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .expect(400);

    const okPost = await request(app)
      .post(`/internal/messages/${VALID_UUID}`)
      .set(REQUEST_ID_HEADER, TRACE_ID)
      .set('Idempotency-Key', VALID_UUID)
      .send({ templateCode: 'VERIFY_EMAIL' })
      .expect(202);
    expect(
      createSuccessResponseSchema(
        z.object({ messageId: z.string(), templateCode: z.string() }),
      ).safeParse(okPost.body).success,
    ).toBe(true);
    expect(okPost.headers['x-request-id']).toBe(TRACE_ID);

    const delRes = await request(app)
      .delete(`/internal/messages/${VALID_UUID}`)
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
    try {
      parseBody(
        z.object({
          tpl: z.string().refine(
            () => false,
            (v) => ({ message: `leak:${v}` }),
          ),
        }),
        { tpl: 'SYNTH_NTF_LEAK_1' },
      );
    } catch (e) {
      expect(JSON.stringify(e.details)).not.toContain('SYNTH_NTF_LEAK_1');
    }

    expect(() =>
      parseHeaders(z.object({}).passthrough(), {}, { listValuedHeaders: ['X-Webhook-Signature'] }),
    ).toThrow(TypeError);
    expect(() =>
      parseHeaders(z.object({}).passthrough(), {}, { allowDuplicateKeys: ['x-webhook-timestamp'] }),
    ).toThrow(TypeError);

    try {
      parseBody(z.object({ templateCode: z.string() }).strict(), {
        templateCode: 'VERIFY_EMAIL',
        SYNTH_NTF_KEY_ABC123: 'val',
      });
    } catch (e) {
      expect(e.details).toEqual([{ path: '<unrecognized_field>', issue: 'Unrecognized field' }]);
      expect(JSON.stringify(e.details)).not.toContain('SYNTH_NTF_KEY_ABC123');
    }
  });
});
