import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { describeRaces, whileLocked } from '../../../scripts/tv5-isolated-races.mjs';
import { describePaymentDatabase } from './payment-database.js';

async function pending(db, expiresAt = db.raw("clock_timestamp() + interval '7 minutes'")) {
  const id = randomUUID();
  await db('payment_transactions').insert({
    id,
    booking_id: randomUUID(),
    booking_reference: id.slice(0, 16),
    amount_vnd: 90000,
    idempotency_key: randomUUID(),
    request_hash: 'a'.repeat(64),
    expires_at: expiresAt,
  });
  return id;
}

describePaymentDatabase('Standalone simulated gateway', (getDb) => {
  it.each(['SUCCEEDED', 'FAILED'])('records %s and queues exactly one delivery', async (status) => {
    const db = getDb();
    const paymentId = await pending(db);
    const input = { paymentId, status };
    const { event } = await simulatePayment(db, input);
    expect(event).toMatchObject({
      paymentId,
      status,
      amountVnd: 90000,
      bookingReference: paymentId.slice(0, 16),
      eventType: 'PAYMENT_' + status,
    });
    expect(await simulatePayment(db, input)).toEqual({ outcome: 'REPLAY' });
    expect(
      await simulatePayment(db, {
        paymentId,
        status: status === 'FAILED' ? 'SUCCEEDED' : 'FAILED',
      }),
    ).toEqual({ outcome: 'CONFLICT' });
    const payment = await db('payment_transactions').where({ id: paymentId }).first();
    expect(payment).toMatchObject({
      status,
      provider_reference: event.providerReference,
      captured_at: status === 'FAILED' ? null : new Date(event.occurredAt),
    });
    expect(
      await db('payment_events').where({ transaction_id: paymentId }).pluck('payload'),
    ).toEqual([event]);
    expect(
      await db('webhook_deliveries').where({ event_id: event.eventId }).pluck('status'),
    ).toEqual(['PENDING']);
  });
  it('refuses unknown, expired and refunded payments', async () => {
    const db = getDb();
    const input = { paymentId: randomUUID(), status: 'SUCCEEDED' };
    expect(await simulatePayment(db, input)).toEqual({ outcome: 'NOT_FOUND' });
    input.paymentId = await pending(db, db.raw('clock_timestamp()'));
    expect(await simulatePayment(db, input)).toEqual({ outcome: 'EXPIRED' });
    await db('payment_transactions')
      .where({ id: input.paymentId })
      .update({ status: 'REFUNDED', captured_at: db.fn.now() });
    expect(await simulatePayment(db, input)).toEqual({ outcome: 'CONFLICT' });
    expect(await db('payment_events').where({ transaction_id: input.paymentId })).toHaveLength(0);
  });
  it('rejects amount overrides and invalid results', () => {
    const paymentId = randomUUID();
    expect(() =>
      simulatePayment(getDb(), { paymentId, status: 'SUCCEEDED', amountVnd: 1 }),
    ).toThrow();
    expect(() => simulatePayment(getDb(), { paymentId, status: 'REFUNDED' })).toThrow();
  });
  it('rolls back both capture and event if delivery cannot be queued', async () => {
    const db = getDb();
    const paymentId = await pending(db);
    await db.transaction(async (tx) => {
      const previous = await tx('webhook_deliveries').orderBy('id').pluck('id');
      await tx.raw(
        'alter table webhook_deliveries add constraint simulate_outage check(false) not valid',
      );
      await expect(simulatePayment(tx, { paymentId, status: 'SUCCEEDED' })).rejects.toMatchObject({
        code: '23514',
      });
      expect(await tx('payment_transactions').where({ id: paymentId }).pluck('status')).toEqual([
        'PENDING',
      ]);
      expect(await tx('payment_events').where({ transaction_id: paymentId })).toHaveLength(0);
      expect(await tx('webhook_deliveries').orderBy('id').pluck('id')).toEqual(previous);
      await tx.raw('alter table webhook_deliveries drop constraint simulate_outage');
    });
  });
});

const migrations = import.meta.glob('../src/db/migrations/*.js', { eager: true });
describeRaces(
  'payment',
  Object.keys(migrations)
    .sort()
    .map((name) => migrations[name]),
  (getDb) => {
    it.each([
      ['SUCCEEDED', 'SUCCEEDED', 'REPLAY'],
      ['FAILED', 'FAILED', 'REPLAY'],
      ['SUCCEEDED', 'FAILED', 'CONFLICT'],
      ['FAILED', 'SUCCEEDED', 'CONFLICT'],
    ])('serializes %s followed by concurrent %s', async (winner, contender, outcome) => {
      const db = getDb();
      const paymentId = await pending(db);
      let event;
      const result = await whileLocked(
        db,
        async (tx) => {
          const recorded = await simulatePayment(tx, { paymentId, status: winner });
          expect(recorded.outcome).toBe('RECORDED');
          event = recorded.event;
        },
        (tx) => simulatePayment(tx, { paymentId, status: contender }),
      );
      expect(result).toEqual({ outcome });
      const payment = await db('payment_transactions').where({ id: paymentId }).first();
      expect(payment.status).toBe(winner);
      expect(payment.captured_at !== null).toBe(winner === 'SUCCEEDED');
      expect(await db('payment_events').select('event_id', 'payload')).toEqual([
        { event_id: event.eventId, payload: event },
      ]);
      expect(await db('webhook_deliveries').pluck('event_id')).toEqual([event.eventId]);
    });

    it('cannot capture after waiting across expires_at', async () => {
      const db = getDb();
      const paymentId = await pending(db, db.raw("clock_timestamp() + interval '1 second'"));
      const result = await whileLocked(
        db,
        (tx) => tx('payment_transactions').where({ id: paymentId }).forUpdate().first(),
        (tx) => simulatePayment(tx, { paymentId, status: 'SUCCEEDED' }),
        async (tx) => {
          const {
            rows: [{ remaining }],
          } = await tx.raw(
            'select extract(epoch from expires_at - clock_timestamp())::float8 as remaining from payment_transactions where id = ?',
            [paymentId],
          );
          expect(remaining).toBeGreaterThan(0);
          await tx.raw('select pg_sleep(?)', [remaining + 0.02]);
        },
      );
      expect(result).toEqual({ outcome: 'EXPIRED' });
      expect(await db('payment_transactions').first()).toMatchObject({
        status: 'PENDING',
        captured_at: null,
      });
      expect(await db('payment_events')).toHaveLength(0);
      expect(await db('webhook_deliveries')).toHaveLength(0);
    });

    it('rolls back a recorded outcome including the delivery and releases the lock', async () => {
      const db = getDb();
      const paymentId = await pending(db);
      const input = { paymentId, status: 'SUCCEEDED' };
      await expect(
        db.transaction(async (tx) => {
          expect((await simulatePayment(tx, input)).outcome).toBe('RECORDED');
          expect(await tx('webhook_deliveries')).toHaveLength(1);
          throw new Error('rollback after delivery');
        }),
      ).rejects.toThrow('rollback after delivery');
      expect(await db('payment_transactions').first()).toMatchObject({
        status: 'PENDING',
        captured_at: null,
      });
      expect(await db('payment_events')).toHaveLength(0);
      expect(await db('webhook_deliveries')).toHaveLength(0);
      const { event } = await simulatePayment(db, input);
      expect(await db('webhook_deliveries').pluck('event_id')).toEqual([event.eventId]);
    });
  },
);
