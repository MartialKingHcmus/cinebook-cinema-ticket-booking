import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { describePaymentDatabase } from './payment-database.js';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import {
  createPayment,
  lookupPayment,
  refundPayment,
  paymentFacts,
} from '../src/modules/payments/ledger.service.js';
const origin = 'https://web.example.test';
function fixture() {
  const bookingId = randomUUID();
  const body = {
    bookingId,
    bookingReference: bookingId.slice(0, 12),
    currency: 'VND',
    amountVnd: 95000,
    expiresAt: new Date(Date.now() + 420000).toISOString(),
  };
  return { body, key: 'payment:booking:' + bookingId };
}
async function captured(db) {
  const { body, key } = fixture();
  const { data } = await createPayment(db, body, key, origin);
  const { paymentId, bookingReference, amountVnd } = data;
  await simulatePayment(db, { paymentId, status: 'SUCCEEDED' });
  return {
    input: { paymentId, bookingReference, amountVnd, reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' },
    key: 'refund:booking:' + body.bookingId + ':attempt-',
  };
}
describePaymentDatabase('Payment ledger', (getDb) => {
  it('replays the same creation independently of property order', async () => {
    const db = getDb();
    const { body, key } = fixture();
    const first = await createPayment(db, body, key, origin);
    expect(first.status).toBe(201);
    expect(first.data.paymentUrl).toBe(origin + '/payment/mock?paymentId=' + first.data.paymentId);
    expect(
      await createPayment(db, Object.fromEntries(Object.entries(body).reverse()), key, origin),
    ).toEqual({ ...first, status: 200 });
    const { bookingReference } = body;
    const result = await lookupPayment(db, { bookingReference });
    expect(result).toEqual(await lookupPayment(db, { paymentId: first.data.paymentId }));
    expect(result.data).not.toHaveProperty('request_hash');
    expect(await createPayment(db, { ...body, amountVnd: 1 }, key, origin)).toMatchObject({
      status: 409,
    });
  });
  it.each([0, -1, 2147483648, 1.1])('rejects amount %s without inserting', async (amountVnd) => {
    const { body, key } = fixture();
    await expect(createPayment(getDb(), { ...body, amountVnd }, key, origin)).rejects.toThrow();
    expect((await lookupPayment(getDb(), { bookingReference: body.bookingReference })).status).toBe(
      404,
    );
  });
  it('rejects an arbitrary redirect or mismatched booking key', async () => {
    const { body, key } = fixture();
    await expect(
      createPayment(getDb(), { ...body, returnUrl: origin }, key, origin),
    ).rejects.toThrow();
    await expect(createPayment(getDb(), body, key + 'x', origin)).rejects.toThrow();
  });
  it('replays after lost ACK and reports one capture and one refund', async () => {
    const db = getDb();
    const { input, key } = await captured(db);
    const first = await refundPayment(db, input, key + '1');
    expect(first.data.status).toBe('REFUNDED');
    expect(await refundPayment(db, input, key + '1')).toEqual(first);
    expect((await refundPayment(db, input, key + '2')).status).toBe(409);
    expect(
      (await refundPayment(db, { ...input, reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY' }, key + '1'))
        .code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    const [{ facts }] = await paymentFacts(db, { bookingReferences: [input.bookingReference] });
    expect(facts).toEqual([
      expect.objectContaining({ kind: 'CAPTURE', factId: input.paymentId }),
      expect.objectContaining({ kind: 'REFUND', factId: first.data.refundId }),
    ]);
  });
  it('persists a definite rejection and permits a fresh attempt', async () => {
    const db = getDb();
    const { input, key } = await captured(db);
    const rejection = await refundPayment(db, input, key + '1', { simulateRejection: true });
    expect(rejection).toEqual({ status: 409, code: 'REFUND_REJECTED' });
    expect(await refundPayment(db, input, key + '1')).toEqual(rejection);
    expect(
      (await paymentFacts(db, { bookingReferences: [input.bookingReference] }))[0].facts,
    ).toHaveLength(1);
    expect((await refundPayment(db, input, key + '2')).status).toBe(200);
    expect(await refundPayment(db, input, key + '1')).toEqual(rejection);
  });
  it('never calls a mismatch a definite rejection', async () => {
    const db = getDb();
    const { input, key } = await captured(db);
    for (const patch of [{ amountVnd: 1 }, { bookingReference: 'OTHER' }]) {
      expect((await refundPayment(db, { ...input, ...patch }, key + '1')).code).toBe(
        'IDEMPOTENCY_CONFLICT',
      );
    }
    expect((await lookupPayment(db, { paymentId: input.paymentId })).data.status).toBe('SUCCEEDED');
  });
  it('separates empty facts from unknown references and rejects duplicates', async () => {
    const { body, key } = fixture();
    const { bookingReference } = body;
    await createPayment(getDb(), body, key, origin);
    expect(
      await paymentFacts(getDb(), { bookingReferences: ['unknown', bookingReference] }),
    ).toEqual([
      { bookingReference: 'unknown', facts: null },
      { bookingReference, facts: [] },
    ]);
    await expect(paymentFacts(getDb(), { bookingReferences: ['a', 'a'] })).rejects.toThrow();
  });
});
