import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createDeliveryWorker } from '../src/modules/webhooks/worker.service.js';
import { createWebhookWorker } from '../src/modules/webhooks/runtime.js';
import { createPayment } from '../src/modules/payments/ledger.service.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { describePaymentDatabase } from './payment-database.js';

const schedule = { leaseMs: 15000, windowMs: 3600000, backoffMs: [1000, 5000] };
const options = {
  db: () => {},
  s2s: {
    coreServiceUrl: 'https://core.example.test',
    paymentWebhookSecret: randomUUID(),
    timeoutMs: 5000,
  },
  schedule,
  createHttpWebhookDispatcher: vi.fn(),
};
it('requires the shared client, dispatcher and bounded M06.5 timeout', () => {
  for (const patch of [
    { db: null },
    { createHttpWebhookDispatcher: undefined },
    { schedule: { ...schedule, leaseMs: 5000 } },
  ])
    expect(() => createWebhookWorker({ ...options, ...patch })).toThrow();
  for (const timeoutMs of [0, 499, 5001, NaN])
    expect(() => createWebhookWorker({ ...options, s2s: { ...options.s2s, timeoutMs } })).toThrow();
  expect(typeof createWebhookWorker(options)).toBe('function');
});
describePaymentDatabase('Payment worker runtime', (getDb) => {
  it('posts signed bytes to the Core callback and records a successful delivery', async () => {
    const db = getDb();
    const id = randomUUID();
    const { data } = await createPayment(
      db,
      {
        bookingReference: 'CBK123456',
        bookingId: id,
        amountVnd: 95000,
        currency: 'VND',
        expiresAt: new Date(Date.now() + 420000).toISOString(),
      },
      'payment:booking:' + id,
      'https://web.example.test',
    );
    const { event } = await simulatePayment(db, { paymentId: data.paymentId, status: 'SUCCEEDED' });
    const secret = randomUUID();
    const received = [];
    const server = createServer(async (req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      const ts = req.headers['x-webhook-timestamp'];
      const signature =
        'v1=' +
        createHmac('sha256', secret)
          .update(ts + '.' + event.eventId + '.' + raw)
          .digest('hex');
      const valid =
        signature === req.headers['x-webhook-signature'] &&
        req.headers['x-webhook-event-id'] === event.eventId;
      received.push({ url: req.url, method: req.method, valid, raw });
      res.writeHead(valid ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: { accepted: true },
          meta: { requestId: req.headers['x-request-id'] },
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const run = createDeliveryWorker({
        db,
        coreOrigin: 'http://127.0.0.1:' + server.address().port,
        secret,
        schedule: { ...schedule, timeoutMs: 5000 },
      });
      expect(await run()).toBe('DELIVERED');
      expect(await run()).toBe('IDLE');
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        url: '/internal/payment-events',
        method: 'POST',
        valid: true,
      });
      expect(JSON.parse(received[0].raw)).toEqual(event);
      expect(
        await db('webhook_deliveries').where({ event_id: event.eventId }).first(),
      ).toMatchObject({ status: 'DELIVERED', attempt_count: 1 });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
