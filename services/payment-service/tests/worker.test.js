import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { describePaymentDatabase } from './payment-database.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { createPayment } from '../src/modules/payments/ledger.service.js';
import { createDeliveryWorker } from '../src/modules/webhooks/worker.service.js';
import { claimDelivery, finishDelivery } from '../src/modules/webhooks/worker.repository.js';
const schedule = { timeoutMs: 500, leaseMs: 2000, windowMs: 60000, backoffMs: [1000] };
async function prepare(db, fetchImpl) {
  const bookingId = randomUUID();
  const { data } = await createPayment(
    db,
    {
      bookingId,
      bookingReference: bookingId.slice(0, 12),
      amountVnd: 9000,
      currency: 'VND',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
    'payment:booking:' + bookingId,
    'https://web.example.test',
  );
  const { event } = await simulatePayment(db, { paymentId: data.paymentId, status: 'SUCCEEDED' });
  const run = createDeliveryWorker({
    db,
    coreOrigin: 'https://core.example.test',
    secret: randomUUID(),
    schedule,
    fetchImpl,
  });
  const row = () => db('webhook_deliveries').where({ event_id: event.eventId });
  return { run, row };
}
describePaymentDatabase('Webhook delivery', (getDb) => {
  it('honors Retry-After then delivers the same signed event once', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const { run, row } = await prepare(getDb(), send);
    const before = Date.now();
    expect(await run()).toBe('PENDING');
    expect((await row().first()).next_retry_at.getTime()).toBeGreaterThanOrEqual(before + 10000);
    expect(await run()).toBe('IDLE');
    await new Promise((resolve) => setTimeout(resolve, 1050));
    await row().update({ next_retry_at: new Date(0) });
    expect(await run()).toBe('DELIVERED');
    expect(await run()).toBe('IDLE');
    const [first, second] = send.mock.calls.map((call) => call[1]);
    expect(first.body).toBe(second.body);
    expect(first.headers['X-Webhook-Event-Id']).toBe(second.headers['X-Webhook-Event-Id']);
    expect(first.headers['X-Webhook-Signature'] !== second.headers['X-Webhook-Signature']).toBe(
      true,
    );
    expect(second.redirect).toBe('manual');
  });
  it.each([400, 401, 404, 422])('stops on %s', async (status) => {
    const { run } = await prepare(getDb(), async () => new Response(null, { status }));
    expect(await run()).toBe('FAILED');
  });
  it('bounds retries on lost responses and sanitizes transport errors', async () => {
    const { run, row } = await prepare(getDb(), async () => {
      throw new Error('private details');
    });
    expect(await run()).toBe('PENDING');
    await row().update({ next_retry_at: new Date(0) });
    expect(await run()).toBe('FAILED');
    expect(await row().first()).toMatchObject({
      attempt_count: 2,
      last_error_code: 'TIMEOUT',
      next_retry_at: null,
    });
  });
  it('reclaims a crash and ignores a late failure from the first worker', async () => {
    const db = getDb();
    const { row, run } = await prepare(db, async () => new Response(null, { status: 200 }));
    const stale = await claimDelivery(db, schedule);
    await row().update({ next_retry_at: new Date(0) });
    expect(await run()).toBe('DELIVERED');
    expect(await finishDelivery(db, stale, { status: 'FAILED' }, 'TIMEOUT')).toBe(0);
    expect((await row().first()).status).toBe('DELIVERED');
  });
  it('retries stale timestamps but not invalid credentials', async () => {
    const { run, row } = await prepare(getDb(), async () =>
      Response.json({ error: { code: 'STALE_TIMESTAMP' } }, { status: 401 }),
    );
    expect(await run()).toBe('PENDING');
    await row().update({ next_retry_at: new Date(0) });
    expect(await run()).toBe('FAILED');
  });
});
