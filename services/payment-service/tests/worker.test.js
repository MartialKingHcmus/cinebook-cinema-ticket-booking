import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { describePaymentDatabase } from './payment-database.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { createPayment, refundPayment } from '../src/modules/payments/ledger.service.js';
import { createDeliveryWorker } from '../src/modules/webhooks/worker.service.js';
import { claimDelivery, finishDelivery } from '../src/modules/webhooks/worker.repository.js';
const schedule = { timeoutMs: 500, leaseMs: 2000, windowMs: 60000, backoffMs: [1000] };
it('bounds the schedule by the HTTP contract and available retry time', () => {
  const worker = (patch) =>
    createDeliveryWorker({
      coreOrigin: 'https://core.example.test',
      secret: randomUUID(),
      schedule: { ...schedule, ...patch },
    });
  expect(worker({ timeoutMs: 5000, leaseMs: 5001, backoffMs: [] })).toBeTypeOf('function');
  expect(worker({ windowMs: 2001, backoffMs: [1000, 1000] })).toBeTypeOf('function');
  for (const patch of [
    { timeoutMs: 5001, leaseMs: 6000 },
    { timeoutMs: 0 },
    { leaseMs: 500 },
    { windowMs: 0 },
    { windowMs: 2147483648 },
    { windowMs: Infinity },
    { backoffMs: [999] },
    { backoffMs: [1000.5] },
    { backoffMs: [60000] },
    { backoffMs: Array(61).fill(1000) },
    { maxAttempts: Infinity },
  ])
    expect(() => worker(patch)).toThrow();
});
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
  const config = {
    db,
    coreOrigin: 'https://core.example.test',
    secret: randomUUID(),
    schedule,
    fetchImpl,
  };
  const run = createDeliveryWorker(config);
  const row = () => db('webhook_deliveries').where({ event_id: event.eventId });
  return { run, row, config, event, bookingId };
}
describePaymentDatabase('Webhook delivery', (suiteDb) => {
  // A crashed/expired claim intentionally stays pending. Isolate each case so
  // another worker test cannot pick it up when the real database clock advances.
  let transaction;
  const getDb = () => transaction;
  beforeEach(async () => {
    transaction = await suiteDb().transaction();
  });
  afterEach(async () => {
    await transaction?.rollback();
    transaction = undefined;
  });
  it('hands the stored event to the dispatcher once and keeps only a safe retry code', async () => {
    const { config, event, row } = await prepare(getDb(), vi.fn());
    const dispatchPaymentEvent = vi.fn(async () => ({
      status: 503,
      code: 'PRIVATE',
      retryAfterInfo: { kind: 'valid', delayMs: 10000 },
    }));
    const dispatcherFactory = vi.fn(() => ({ dispatchPaymentEvent }));
    const worker = createDeliveryWorker({ ...config, dispatcherFactory });
    expect(await worker()).toBe('PENDING');
    expect(dispatchPaymentEvent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(dispatchPaymentEvent.mock.calls[0][0].rawBody)).toEqual(event);
    expect(config.fetchImpl).not.toHaveBeenCalled();
    const saved = await row().first();
    expect(saved.last_error_code).toBe('HTTP_503');
    expect(saved.next_retry_at.getTime() - saved.created_at.getTime()).toBeGreaterThanOrEqual(
      10000,
    );
  });
  it('does not dispatch after the lease lapses within a longer retry window', async () => {
    const send = vi.fn();
    const { config } = await prepare(getDb(), send);
    const run = createDeliveryWorker({
      ...config,
      clock: (job) => job.leaseUntil.getTime(),
    });
    expect(await run()).toBe('SUPERSEDED');
    expect(send).not.toHaveBeenCalled();
  });
  it.each([0, 1])('does not send when signing finishes %i ms past the deadline', async (late) => {
    const send = vi.fn();
    const { config, row } = await prepare(getDb(), send);
    const deadline = (await row().first()).created_at.getTime() + schedule.windowMs;
    const clock = vi
      .fn()
      .mockReturnValueOnce(deadline - 10)
      .mockReturnValue(deadline + late);
    const run = createDeliveryWorker({
      ...config,
      clock,
      schedule: { ...schedule, leaseMs: 90000 },
    });
    expect(await run()).toBe('FAILED');
    expect(send).not.toHaveBeenCalled();
    expect(await row().first()).toMatchObject({
      status: 'FAILED',
      next_retry_at: null,
      last_error_code: 'RETRY_EXHAUSTED',
    });
  });
  it('clips HTTP timeout to the remaining window and rejects Retry-After beyond it', async () => {
    const send = vi.fn(
      async () => new Response(null, { status: 429, headers: { 'Retry-After': '10' } }),
    );
    const { config, row } = await prepare(getDb(), send);
    const deadline = (await row().first()).created_at.getTime() + schedule.windowMs;
    const clock = () => deadline - 125;
    const run = createDeliveryWorker({
      ...config,
      clock,
      schedule: { ...schedule, leaseMs: 90000 },
    });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      expect(await run()).toBe('FAILED');
      expect(timeout).toHaveBeenCalledWith(125);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await row().first()).toMatchObject({ status: 'FAILED', next_retry_at: null });
    } finally {
      timeout.mockRestore();
    }
  });
  it('keeps signed bytes across restart and refund after a lost mock Core ACK', async () => {
    const db = getDb();
    const seen = new Set();
    const effects = vi.fn();
    const send = vi.fn(async (_url, { headers }) => {
      const id = headers['X-Webhook-Event-Id'];
      if (!seen.has(id)) {
        seen.add(id);
        effects();
        throw new Error('ACK lost');
      }
      return new Response(null, { status: 200 });
    });
    const { config, row, event, bookingId, run } = await prepare(db, send);
    const persisted = async () =>
      (await db('payment_events').where({ event_id: event.eventId }).first()).payload;
    const bytes = JSON.stringify(await persisted());
    expect(await run()).toBe('PENDING');
    const { paymentId, bookingReference, amountVnd } = event;
    const refund = await refundPayment(
      db,
      { paymentId, bookingReference, amountVnd, reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' },
      'refund:booking:' + bookingId + ':attempt-1',
    );
    expect(refund.status).toBe(200);
    const next = (await row().first()).next_retry_at.getTime();
    await row().update({ next_retry_at: new Date(0) });
    const restarted = createDeliveryWorker({ ...config, clock: () => next });
    expect(await restarted()).toBe('DELIVERED');
    expect(await restarted()).toBe('IDLE');
    expect(effects).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(await persisted())).toBe(bytes);
    const requests = send.mock.calls.map(([, request]) => request);
    for (const { body, headers } of requests) {
      expect(body).toBe(bytes);
      expect(headers['X-Webhook-Event-Id']).toBe(event.eventId);
      const prefix = headers['X-Webhook-Timestamp'] + '.' + event.eventId + '.';
      const mac = createHmac('sha256', config.secret)
        .update(prefix)
        .update(Buffer.from(body, 'utf8'))
        .digest('hex');
      expect(headers['X-Webhook-Signature'] === 'v1=' + mac).toBe(true);
    }
    const [a, b] = requests.map((r) => r.headers);
    expect(Number(b['X-Webhook-Timestamp'])).toBeGreaterThan(Number(a['X-Webhook-Timestamp']));
    expect(a['X-Webhook-Signature'] !== b['X-Webhook-Signature']).toBe(true);
  });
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
    expect(Number(second.headers['X-Webhook-Timestamp'])).toBeGreaterThan(
      Number(first.headers['X-Webhook-Timestamp']),
    );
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
  it('stops after the final claim crashes without sending another request', async () => {
    const db = getDb();
    const send = vi.fn();
    const { run, row } = await prepare(db, send);
    for (let attempt = 1; attempt <= schedule.backoffMs.length + 1; attempt++) {
      expect((await claimDelivery(db, schedule)).attemptCount).toBe(attempt);
      await row().update({ next_retry_at: new Date(0) });
    }
    expect(await run()).toBe('FAILED');
    expect(await row().first()).toMatchObject({
      status: 'FAILED',
      last_error_code: 'RETRY_EXHAUSTED',
      next_retry_at: null,
    });
    expect(await run()).toBe('IDLE');
    expect(send).not.toHaveBeenCalled();
  });
  it('retries stale timestamps but not invalid credentials', async () => {
    const { run, row } = await prepare(getDb(), async () =>
      Response.json({ error: { code: 'STALE_TIMESTAMP' } }, { status: 401 }),
    );
    expect(await run()).toBe('PENDING');
    await row().update({ next_retry_at: new Date(0) });
    expect(await run()).toBe('FAILED');
  });
  it('handles M06.5 dispatcher Retry-After classifications accurately for 429 and 503', async () => {
    const baseReply = { retryAfter: null, retryAfterMs: null };
    // valid delay honored (not shortened below Retry-After)
    {
      const { config, row } = await prepare(getDb(), vi.fn());
      const dispatchPaymentEvent = vi.fn(async () => ({
        ...baseReply,
        status: 429,
        code: 'RATE_LIMITED',
        retryAfter: '25',
        retryAfterInfo: { kind: 'valid', delayMs: 25_000 },
      }));
      const worker = createDeliveryWorker({
        ...config,
        dispatcherFactory: () => ({ dispatchPaymentEvent }),
      });
      const before = Date.now();
      expect(await worker()).toBe('PENDING');
      const saved = await row().first();
      expect(saved.last_error_code).toBe('HTTP_429');
      expect(saved.next_retry_at.getTime()).toBeGreaterThanOrEqual(before + 25_000);
    }
    // valid delay beyond deadline -> FAILED
    {
      const { config, row } = await prepare(getDb(), vi.fn());
      const dispatchPaymentEvent = vi.fn(async () => ({
        ...baseReply,
        status: 503,
        code: 'DEPENDENCY_UNAVAILABLE',
        retryAfter: '120',
        retryAfterInfo: { kind: 'valid', delayMs: 120_000 },
      }));
      const worker = createDeliveryWorker({
        ...config,
        dispatcherFactory: () => ({ dispatchPaymentEvent }),
      });
      expect(await worker()).toBe('FAILED');
      expect((await row().first()).next_retry_at).toBeNull();
    }
    // unrepresentable Retry-After -> FAILED without premature retry
    {
      const { config, row } = await prepare(getDb(), vi.fn());
      const dispatchPaymentEvent = vi.fn(async () => ({
        ...baseReply,
        status: 429,
        code: 'RATE_LIMITED',
        retryAfter: '999999999999999',
        retryAfterInfo: { kind: 'unrepresentable', delayMs: null },
      }));
      const worker = createDeliveryWorker({
        ...config,
        dispatcherFactory: () => ({ dispatchPaymentEvent }),
      });
      expect(await worker()).toBe('FAILED');
      expect((await row().first()).status).toBe('FAILED');
    }
    // missing and invalid Retry-After -> fall back to configured backoff
    for (const kind of ['missing', 'invalid']) {
      const { config, row } = await prepare(getDb(), vi.fn());
      const dispatchPaymentEvent = vi.fn(async () => ({
        ...baseReply,
        status: 429,
        code: 'RATE_LIMITED',
        retryAfterInfo: { kind, delayMs: null },
      }));
      const worker = createDeliveryWorker({
        ...config,
        dispatcherFactory: () => ({ dispatchPaymentEvent }),
      });
      const before = Date.now();
      expect(await worker()).toBe('PENDING');
      const saved = await row().first();
      expect(saved.next_retry_at.getTime()).toBeGreaterThanOrEqual(before + 1000);
      expect(saved.next_retry_at.getTime()).toBeLessThan(before + 10_000);
    }
  });
  it('retries STALE_TIMESTAMP from M06.5 dispatcher with a fresh timestamp and succeeds', async () => {
    const { config, row } = await prepare(getDb(), vi.fn());
    const dispatchPaymentEvent = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, code: 'STALE_TIMESTAMP', retryAfter: null })
      .mockResolvedValueOnce({ status: 200, code: null, retryAfter: null });
    const worker = createDeliveryWorker({
      ...config,
      dispatcherFactory: () => ({ dispatchPaymentEvent }),
    });
    expect(await worker()).toBe('PENDING');
    expect((await row().first()).last_error_code).toBe('STALE_TIMESTAMP');
    await row().update({ next_retry_at: new Date(0) });
    expect(await worker()).toBe('DELIVERED');
    expect(dispatchPaymentEvent).toHaveBeenCalledTimes(2);
    expect(dispatchPaymentEvent.mock.calls[1][0].now).toBeGreaterThanOrEqual(
      dispatchPaymentEvent.mock.calls[0][0].now,
    );
    expect(dispatchPaymentEvent.mock.calls[1][0].requestId).not.toBe(
      dispatchPaymentEvent.mock.calls[0][0].requestId,
    );
  });
  it('catches dispatcher exceptions without crashing or leaking secrets', async () => {
    const { config, row } = await prepare(getDb(), vi.fn());
    const dispatcherFactory = vi.fn(() => ({
      dispatchPaymentEvent: async () => {
        throw new Error('secret_webhook_token_leak');
      },
    }));
    const worker = createDeliveryWorker({ ...config, dispatcherFactory });
    expect(await worker()).toBe('PENDING');
    const saved = await row().first();
    expect(saved.last_error_code).toBe('TIMEOUT');
    expect(JSON.stringify(saved)).not.toContain('secret_webhook_token_leak');
  });
  it('skips invoking M06.5 dispatcherFactory when remaining budget is below 500 ms', async () => {
    const { config, row } = await prepare(getDb(), vi.fn());
    const dispatcherFactory = vi.fn();
    const deadline = (await row().first()).created_at.getTime() + schedule.windowMs;
    const worker = createDeliveryWorker({
      ...config,
      dispatcherFactory,
      clock: () => deadline - 250,
      schedule: { ...schedule, leaseMs: 90000 },
    });
    // Backoff (1000 ms) exceeds remaining 250 ms window, so delivery fails cleanly without calling dispatcher.
    expect(await worker()).toBe('FAILED');
    expect(dispatcherFactory).not.toHaveBeenCalled();
    expect(await row().first()).toMatchObject({
      status: 'FAILED',
      last_error_code: 'TIMEOUT',
      next_retry_at: null,
    });
  });
});
