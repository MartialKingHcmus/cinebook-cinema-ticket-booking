import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { pollJobs } from '../../../scripts/tv5-worker.mjs';
import { createWebhookWorker } from '../src/modules/webhooks/runtime.js';
import { createPayment } from '../src/modules/payments/ledger.service.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { describePaymentDatabase } from './payment-database.js';

it('drains one active tick and interrupts idle sleep on shutdown', async () => {
  for (const idle of [false, true]) {
    const ctl = new AbortController();
    const run = vi.fn(async () => {
      if (idle) setImmediate(() => ctl.abort());
      else ctl.abort();
      return idle ? 'IDLE' : 'DELIVERED';
    });
    await pollJobs({ run, signal: ctl.signal, idleMs: 60000, logger: { info: vi.fn() } });
    expect(run).toHaveBeenCalledTimes(1);
  }
});
it('rejects missing credentials, invalid origins, and enforces NODE_ENV-aware secret length', () => {
  const env = { CORE_SERVICE_URL: 'http://localhost:3001', PAYMENT_WEBHOOK_SECRET: randomUUID() };
  for (const patch of [
    { PAYMENT_WEBHOOK_SECRET: '' },
    { PAYMENT_WEBHOOK_SECRET: 'short_secret_15' },
    { PAYMENT_WEBHOOK_SECRET: ' ' + 'a'.repeat(32) },
    { CORE_SERVICE_URL: 'https://example.test/other' },
    { CORE_SERVICE_URL: 'https://example.test?foo=bar' },
    { CORE_SERVICE_URL: 'https://example.test#frag' },
    { CORE_SERVICE_URL: 'https://user:pass@example.test' },
    { S2S_HTTP_TIMEOUT_MS: '5001' },
    { NODE_ENV: 'production', PAYMENT_WEBHOOK_SECRET: 'a'.repeat(31) },
  ]) {
    expect(() => createWebhookWorker(null, { ...env, ...patch })).toThrow();
  }
  expect(
    createWebhookWorker(null, {
      ...env,
      NODE_ENV: 'test',
      PAYMENT_WEBHOOK_SECRET: 'a'.repeat(16),
    }).idleMs,
  ).toBe(1000);
  expect(
    createWebhookWorker(null, {
      ...env,
      NODE_ENV: 'production',
      CORE_SERVICE_URL: 'https://core.example.test/',
      PAYMENT_WEBHOOK_SECRET: 'a'.repeat(32),
    }).idleMs,
  ).toBe(1000);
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
      const { run } = createWebhookWorker(db, {
        CORE_SERVICE_URL: 'http://127.0.0.1:' + server.address().port,
        PAYMENT_WEBHOOK_SECRET: secret,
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
