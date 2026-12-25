import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { race, describeRaces, whileLocked } from '../../../scripts/tv5-isolated-races.mjs';
import {
  createPayment,
  refundPayment,
  paymentFacts,
} from '../src/modules/payments/ledger.service.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { claimDelivery, finishDelivery } from '../src/modules/webhooks/worker.repository.js';
import { createDeliveryWorker } from '../src/modules/webhooks/worker.service.js';

const migrations = import.meta.glob('../src/db/migrations/*.js', { eager: true });
const schedule = { timeoutMs: 3000, leaseMs: 10000, windowMs: 60000, backoffMs: [1000] };
function booking() {
  const bookingId = randomUUID();
  const body = {
    bookingId,
    bookingReference: bookingId.slice(0, 12),
    currency: 'VND',
    amountVnd: 95000,
    expiresAt: new Date(Date.now() + 420000).toISOString(),
  };
  const create = (tx, overrides = {}) =>
    createPayment(
      tx,
      { ...body, ...overrides },
      'payment:booking:' + bookingId,
      'https://web.example.test',
    );
  return { create, body };
}
async function capture(db) {
  const { body, create } = booking();
  const {
    data: { paymentId },
  } = await create(db);
  const { event } = await simulatePayment(db, { paymentId, status: 'SUCCEEDED' });
  const input = {
    paymentId,
    bookingReference: body.bookingReference,
    amountVnd: body.amountVnd,
    reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
  };
  const refund = (tx, attempt = 1, patch = {}) =>
    refundPayment(
      tx,
      { ...input, ...patch },
      'refund:booking:' + body.bookingId + ':attempt-' + attempt,
    );
  return { input, refund, event, key: 'refund:booking:' + body.bookingId + ':attempt-1' };
}
describeRaces(
  'payment',
  Object.keys(migrations)
    .sort()
    .map((k) => migrations[k]),
  (getDb) => {
    it('creates only one charge and returns its ID to both sessions', async () => {
      const db = getDb();
      const { create } = booking();
      let original;
      const replay = await whileLocked(
        db,
        async (tx) => {
          original = await create(tx);
        },
        create,
      );
      expect(original.status).toBe(201);
      expect(replay).toEqual({ status: 200, data: original.data });
      expect(await db('payment_transactions').pluck('id')).toEqual([original.data.paymentId]);
    });
    it('preserves the winning payload on conflicting creates', async () => {
      const db = getDb();
      const { create } = booking();
      const results = await race(db, create, (tx) => create(tx, { amountVnd: 10000 }));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const saved = await db('payment_transactions').first();
      expect(saved.amount_vnd).toBe(results.find((r) => r.status === 201).data.amountVnd);
    });
    it('serializes conflicting gateway results and creates one delivery', async () => {
      const db = getDb();
      const {
        data: { paymentId },
      } = await booking().create(db);
      const decide = (status) => (tx) => simulatePayment(tx, { paymentId, status });
      const results = await race(db, decide('SUCCEEDED'), decide('FAILED'));
      expect(results.map((r) => r.outcome).sort()).toEqual(['CONFLICT', 'RECORDED']);
      const event = results.find((r) => r.event).event;
      expect(await db('payment_events').pluck('event_id')).toEqual([event.eventId]);
      expect(await db('webhook_deliveries').pluck('event_id')).toEqual([event.eventId]);
      expect((await db('payment_transactions').first()).status).toBe(event.status);
    });
    it('replays one refund with one ledger movement under contention', async () => {
      const db = getDb();
      const { refund, input } = await capture(db);
      let original;
      const replay = await whileLocked(
        db,
        async (tx) => {
          original = await refund(tx);
        },
        refund,
      );
      expect(original.status).toBe(200);
      expect(replay).toEqual(original);
      expect(await db('payment_refunds').pluck('id')).toEqual([original.data.refundId]);
      const [{ facts }] = await paymentFacts(db, { bookingReferences: [input.bookingReference] });
      expect(facts.map((f) => f.kind)).toEqual(['CAPTURE', 'REFUND']);
    });
    it('serializes a shared refund key across different payment IDs without leaking a replay', async () => {
      const db = getDb();
      const a = await capture(db);
      const b = await capture(db);
      const wrong = (tx) => refundPayment(tx, b.input, a.key);
      // Two distinct parents: hold B to prove the contender actually locks its
      // target. A commits the shared key before B resumes and reads history.
      let original;
      const conflict = await whileLocked(
        db,
        async (tx) => {
          await tx('payment_transactions').where({ id: b.input.paymentId }).forUpdate().first();
          original = await a.refund(tx);
        },
        wrong,
      );
      expect(original.status).toBe(200);
      expect(conflict).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
      expect(await a.refund(db)).toEqual(original);
      expect(await db('payment_refunds').pluck('payment_id')).toEqual([a.input.paymentId]);
      expect(
        (await db('payment_transactions').where({ id: b.input.paymentId }).first()).status,
      ).toBe('SUCCEEDED');
      expect((await b.refund(db)).status).toBe(200);
    });
    it('rejects a mismatched payment before the winning key becomes visible', async () => {
      const db = getDb();
      const a = await capture(db);
      const b = await capture(db);
      await db.transaction(async (owner) => {
        expect((await a.refund(owner)).status).toBe(200);
        const result = await db.transaction(async (peer) => {
          await peer.raw("set local lock_timeout = '2s'");
          return refundPayment(peer, b.input, a.key);
        });
        expect(result).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
      });
      expect(await db('payment_refunds').pluck('payment_id')).toEqual([a.input.paymentId]);
    });
    it('rolls back both sides of a refund before retrying the same attempt', async () => {
      const db = getDb();
      const { refund, input } = await capture(db);
      await expect(
        db.transaction(async (tx) => {
          expect((await refund(tx)).status).toBe(200);
          throw new Error('rollback before commit');
        }),
      ).rejects.toThrow('rollback before commit');
      expect(await db('payment_refunds').pluck('id')).toEqual([]);
      expect(
        await db('payment_transactions').where({ id: input.paymentId }).pluck('status'),
      ).toEqual(['SUCCEEDED']);
      expect((await refund(db)).status).toBe(200);
      expect(await db('payment_refunds').pluck('status')).toEqual(['REFUNDED']);
    });
    it.each(['attempt', 'body'])('blocks the losing refund with different %s', async (variant) => {
      const db = getDb();
      const { refund } = await capture(db);
      const results = await race(db, refund, (tx) =>
        variant === 'attempt'
          ? refund(tx, 2)
          : refund(tx, 1, { reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY' }),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409).code).toBe('IDEMPOTENCY_CONFLICT');
      expect(await db('payment_refunds').pluck('status')).toEqual(['REFUNDED']);
    });
    it('locks one delivery per event and skips a competing claim', async () => {
      const db = getDb();
      await capture(db);
      const claims = await race(db, (tx) => claimDelivery(tx, schedule));
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect((await db('webhook_deliveries').first()).attempt_count).toBe(1);
    });
    it('does not hold a transaction during HTTP or let another worker resend', async () => {
      const db = getDb();
      await capture(db);
      const started = Promise.withResolvers(),
        ack = Promise.withResolvers();
      const send = vi.fn(() => {
        started.resolve();
        return ack.promise;
      });
      const config = {
        db,
        coreOrigin: 'https://core.example.test',
        secret: randomUUID(),
        schedule,
        fetchImpl: send,
      };
      const first = createDeliveryWorker(config)();
      try {
        await started.promise;
        await db.transaction((tx) => tx('webhook_deliveries').forUpdate().noWait().first());
        expect(await createDeliveryWorker(config)()).toBe('IDLE');
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        ack.resolve(new Response(null, { status: 200 }));
        await first;
      }
      expect(await first).toBe('DELIVERED');
    });
    it.each([10000, 30000])(
      'preserves a scheduled retry at +%i ms after a late result',
      async (delay) => {
        const db = getDb();
        await capture(db);
        const job = await claimDelivery(db, schedule);
        const retry = { status: 'PENDING', nextRetryAt: new Date(job.now + delay) };
        expect(await finishDelivery(db, job, retry, 'HTTP_429')).toBe(1);
        expect(await finishDelivery(db, job, { status: 'FAILED' }, 'TIMEOUT')).toBe(0);
        expect(await db('webhook_deliveries').first()).toMatchObject({
          status: 'PENDING',
          last_error_code: 'HTTP_429',
          next_retry_at: retry.nextRetryAt,
        });
        await db('webhook_deliveries')
          .where({ id: job.id })
          .update({ next_retry_at: new Date(0) });
        const next = await claimDelivery(db, schedule);
        expect(await finishDelivery(db, next, { status: 'DELIVERED' }, null)).toBe(1);
      },
    );
    it('ignores expired worker completions before a new lease is taken', async () => {
      const db = getDb();
      await capture(db);
      const old = await claimDelivery(db, schedule);
      old.leaseUntil = new Date(0);
      await db('webhook_deliveries')
        .where({ id: old.id })
        .update({ next_retry_at: new Date(0) });
      expect(await finishDelivery(db, old, { status: 'FAILED' }, 'TIMEOUT')).toBe(0);
      const attempts = await race(db, (tx) => claimDelivery(tx, schedule));
      expect(attempts.filter(Boolean)).toHaveLength(1);
      expect(attempts.find(Boolean).attemptCount).toBe(2);
    });
  },
);
