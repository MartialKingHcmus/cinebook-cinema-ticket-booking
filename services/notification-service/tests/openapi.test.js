import refundSamples from '../../../docs/api-contracts/examples/refund-emails.json';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorResponseSchema, validationErrorResponseSchema } from '@cinebook/contracts';
import { notification as reviewFixture } from '../../../docs/api-contracts/examples/tv5-review.json';
import { M02 } from '../../../docs/api-contracts/examples/merge-readiness-examples.json';
import { createApp } from '../src/app.js';
import { createOpenApi } from '../src/shared/openapi.js';
import {
  idempotencyKeySchema,
  authPayloadSchema,
  enqueueEmailRequestSchema,
  notificationEnqueueDataSchema,
  notificationStatusDataSchema,
} from '../src/modules/notifications/notifications.openapi.js';

const settings = { webOrigin: 'http://localhost:5173' };

function flattenOperations(doc) {
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );
}

describe('Notification OpenAPI 3.1 contract', () => {
  const doc = createOpenApi();

  it('checks UUIDs, resend sequence, echoed keys and action links', () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const key = 'notify:booking-resend:' + id + ':1';
    expect(idempotencyKeySchema.parse(key)).toBe(key);
    expect(idempotencyKeySchema.parse('notify:refund-rejected:' + id)).toBe(
      'notify:refund-rejected:' + id,
    );
    expect(idempotencyKeySchema.parse('notify:cancellation-received:' + id)).toBe(
      'notify:cancellation-received:' + id,
    );
    expect(
      enqueueEmailRequestSchema.safeParse({
        templateCode: 'CANCELLATION_RECEIVED',
        recipientEmail: 'customer@example.test',
        recipientName: 'Nguyễn Minh Khôi',
        payload: {
          bookingCode: 'CBKRECV01',
          movieTitle: 'Chuyến tàu cuối cùng',
          cinemaName: 'Cinebook Nguyễn Du',
          roomName: 'Phòng 01',
          showtimeStartIso: '2026-12-30T11:00:00.000Z',
          requestedAt: '2026-12-30T05:00:00.000Z',
          amountVnd: 80000,
          reasonLabel: 'Yêu cầu hủy từ khách hàng',
        },
      }).success,
    ).toBe(true);
    expect(
      enqueueEmailRequestSchema.safeParse({
        templateCode: 'REFUND_REJECTED',
        recipientEmail: 'customer@example.test',
        recipientName: 'Phạm Gia Hân',
        payload: {
          bookingCode: 'CBKREJECT01',
          movieTitle: 'Hẻm nhỏ nhiều chuyện',
          cinemaName: 'Cinebook Nguyễn Du',
          roomName: 'Phòng 02',
          showtimeStartIso: '2026-12-30T13:00:00.000Z',
          rejectedAt: '2026-12-30T04:00:00.000Z',
          amountVnd: 80000,
          reasonLabel: 'Không tìm thấy giao dịch hoàn tiền',
        },
      }).success,
    ).toBe(true);
    for (const bad of [
      'notify:verify-email:' + '-'.repeat(36),
      'notify:booking-resend:' + id + ':0',
      key + ':2',
    ]) {
      expect(idempotencyKeySchema.safeParse(bad).success).toBe(false);
      expect(
        notificationEnqueueDataSchema.safeParse({
          notificationId: id,
          status: 'QUEUED',
          idempotencyKey: bad,
        }).success,
      ).toBe(false);
    }
    for (const url of [
      'ftp://example.com',
      'https://user@example.com',
      'https://example.com/a b',
      'https://example.com/a\\b',
      'invalid',
    ]) {
      expect(authPayloadSchema.shape.actionUrl.safeParse(url).success).toBe(false);
    }
  });

  const operations = flattenOperations(doc);

  it('serves the exact generated document from GET /openapi.json', async () => {
    const app = createApp({ database: { raw: async () => {} }, settings });
    const response = await request(app).get('/openapi.json').expect(200);
    expect(response.body).toEqual(JSON.parse(JSON.stringify(doc)));
  });

  it('registers all four runtime operations with Ed25519 serviceBearer security and headers', () => {
    expect(operations).toHaveLength(4);
    const byId = Object.fromEntries(operations.map((op) => [op.operation.operationId, op]));
    expect(Object.keys(byId).sort()).toEqual(
      ['enqueueNotificationEmail', 'getHealth', 'getNotificationStatus', 'getReady'].sort(),
    );

    expect(doc.components.securitySchemes).toMatchObject({
      serviceBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    });

    const enqueue = byId.enqueueNotificationEmail;
    expect(enqueue.method).toBe('post');
    expect(enqueue.path).toBe('/internal/notifications/email');
    expect(enqueue.operation.security).toEqual([{ serviceBearer: [] }]);
    expect(enqueue.operation.parameters.filter((p) => p.in === 'header')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'X-Request-Id', required: true }),
        expect.objectContaining({ name: 'Idempotency-Key', required: true }),
      ]),
    );
    expect(enqueue.operation.responses[202]).toBeDefined();
    expect(enqueue.operation.responses[409]).toBeDefined();
    expect(enqueue.operation.responses[413]?.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/ErrorResponse',
    });
    expect(enqueue.operation.responses[422]?.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/ValidationErrorResponse',
    });

    const status = byId.getNotificationStatus;
    expect(status.method).toBe('get');
    expect(status.path).toBe('/internal/notifications/{id}');
    expect(status.operation.security).toEqual([{ serviceBearer: [] }]);
    expect(status.operation.parameters.filter((p) => p.in === 'header')).toContainEqual(
      expect.objectContaining({ name: 'X-Request-Id', required: true }),
    );
    expect(status.operation.responses[200]).toBeDefined();
    expect(status.operation.responses[404]).toBeDefined();

    for (const op of [enqueue, status]) {
      expect(op.operation.responses[400]?.content['application/json'].schema).toEqual({
        $ref: '#/components/schemas/ValidationErrorResponse',
      });
      for (const code of [401, 403, 429, 500, 503]) {
        expect(op.operation.responses[code]?.content['application/json'].schema).toEqual({
          $ref: '#/components/schemas/ErrorResponse',
        });
      }
    }
  });

  it('validates template request and status fixtures strictly without leaking payload or PII', () => {
    for (const sample of [M02.verify, M02.reset, M02.ticket, ...Object.values(refundSamples)]) {
      expect(enqueueEmailRequestSchema.parse(sample.request.body)).toEqual(sample.request.body);
      expect(notificationEnqueueDataSchema.parse(sample.response.body.data)).toEqual(
        sample.response.body.data,
      );
    }

    expect(
      enqueueEmailRequestSchema.safeParse({
        ...M02.ticket.request.body,
        payload: {
          ...M02.ticket.request.body.payload,
          tickets: [{ ticketCode: 'TK1', seatCode: 'A01', qrToken: 'INVALID' }],
        },
      }).success,
    ).toBe(false);

    expect(
      enqueueEmailRequestSchema.safeParse({
        templateCode: 'UNKNOWN',
        recipientEmail: 'demo@example.test',
        recipientName: 'Demo',
        payload: {},
      }).success,
    ).toBe(false);

    for (const state of ['queued', 'sent', 'failed']) {
      const data = reviewFixture[state].data;
      expect(notificationStatusDataSchema.parse(data)).toEqual(data);
      expect(notificationStatusDataSchema.safeParse({ ...data, payload: {} }).success).toBe(false);
    }
    expect(
      notificationStatusDataSchema.safeParse({ ...reviewFixture.sent.data, sentAt: null }).success,
    ).toBe(false);
  });

  it('matches actual malformed JSON (400) and payload-limit (413) runtime envelopes', async () => {
    const app = createApp({ database: { raw: async () => {} }, settings });
    const malformed = await request(app)
      .post('/internal/notifications/email')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(malformed.status).toBe(400);
    expect(validationErrorResponseSchema.parse(malformed.body)).toEqual(malformed.body);

    const oversized = await request(app)
      .post('/internal/notifications/email')
      .send({ recipientName: 'x'.repeat(1024 * 1024 + 1) });
    expect(oversized.status).toBe(413);
    expect(errorResponseSchema.parse(oversized.body)).toEqual(oversized.body);
  });
});
