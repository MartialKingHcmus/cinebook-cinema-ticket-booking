import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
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
      await tx.raw('alter table webhook_deliveries drop constraint simulate_outage');
    });
  });
});
