import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { reviewRefund } from '../src/modules/payments/ledger.service.js';

const PAYMENT_ID = 'c2000000-0000-4000-8000-000000000001';
const BOOKING_ID = 'b2000000-0000-4000-8000-000000000001';
const REFUND_ID = 'f2000000-0000-4000-8000-000000000001';
const ACTOR_ID = '60000000-0000-4000-8000-000000000001';
const KEY = `refund:booking:${BOOKING_ID}:attempt-1`;
const BOOKING_REF = 'CBKAUTOGUARD1';

function canonicalHash(value) {
  const sorted = Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, value[k]]),
  );
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

function makeFakeDb({ providerRequestedAt = new Date('2026-12-30T04:00:00.000Z') } = {}) {
  const payment = {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    booking_reference: BOOKING_REF,
    amount_vnd: 80000,
    provider: 'VNPAY',
    status: 'SUCCEEDED',
    provider_reference: '15499999',
    captured_at: new Date('2026-12-30T03:00:00.000Z'),
  };
  let row = {
    id: REFUND_ID,
    payment_id: PAYMENT_ID,
    attempt_no: 1,
    amount_vnd: 80000,
    reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
    status: 'PENDING',
    idempotency_key: KEY,
    request_hash: canonicalHash({
      bookingReference: BOOKING_REF,
      amountVnd: 80000,
      paymentId: PAYMENT_ID,
      reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
    }),
    provider_requested_at: providerRequestedAt,
    provider_refund_reference: null,
    resolution_method: 'AUTO',
    refunded_at: null,
    manual_reference: null,
    resolved_by: null,
  };
  const auditRows = [];
  const updateSpy = vi.fn(async (fields) => {
    row = { ...row, ...fields };
    return [row];
  });
  const makeQuery = (table) => {
    let excludeCurrent = false;
    const q = {
      where() {
        return q;
      },
      whereNot() {
        excludeCurrent = true;
        return q;
      },
      whereIn() {
        return q;
      },
      forUpdate() {
        return q;
      },
      async first() {
        if (table === 'payment_transactions') return payment;
        if (table === 'payment_refunds') return excludeCurrent ? null : row;
        if (table === 'refund_review_audit') return auditRows[0] ?? null;
        return null;
      },
      update(fields) {
        return {
          returning: () =>
            table === 'payment_refunds' ? updateSpy(fields) : Promise.resolve([payment]),
        };
      },
      async insert(record) {
        if (table === 'refund_review_audit') auditRows.push(record);
        return [record];
      },
    };
    return q;
  };
  return {
    db: { transaction: (fn) => fn(makeQuery) },
    updateSpy,
    auditRows,
  };
}

describe('reviewRefund fail-closed guard on AUTO in-flight attempts', () => {
  it.each(['MANUAL_SIMULATED', 'MANUAL'])(
    'blocks %s approve and reject when provider_requested_at is set',
    async (refundMode) => {
      const { db, updateSpy, auditRows } = makeFakeDb();

      const snapshot = await reviewRefund(db, PAYMENT_ID, KEY, null, { refundMode });
      expect(snapshot.status).toBe(200);
      expect(snapshot.data.sentToProvider).toBe(true);
      expect(snapshot.data.method).toBe('AUTO');
      expect(snapshot.data.enabled).toBe(false);

      const approve = await reviewRefund(
        db,
        PAYMENT_ID,
        KEY,
        {
          decision: 'APPROVE',
          attempt: 1,
          actorId: ACTOR_ID,
          bookingReference: BOOKING_REF,
          amountVnd: 80000,
          note: 'Attempt while AUTO pending',
          ...(refundMode === 'MANUAL_SIMULATED'
            ? { acknowledgeSimulation: true }
            : { evidence: '15499988', refundedAt: '2026-12-30T04:10:00.000Z' }),
        },
        { refundMode },
      );
      expect(approve).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

      const reject = await reviewRefund(
        db,
        PAYMENT_ID,
        KEY,
        {
          decision: 'REJECT',
          attempt: 1,
          actorId: ACTOR_ID,
          bookingReference: BOOKING_REF,
          amountVnd: 80000,
          note: 'Reject while AUTO pending',
          ...(refundMode === 'MANUAL' ? { evidence: 'BANK-CHECK-01' } : {}),
        },
        { refundMode },
      );
      expect(reject).toEqual({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(auditRows).toHaveLength(0);
    },
  );

  it('still allows MANUAL resolution when provider_requested_at is null', async () => {
    const { db, updateSpy, auditRows } = makeFakeDb({ providerRequestedAt: null });

    const res = await reviewRefund(
      db,
      PAYMENT_ID,
      KEY,
      {
        decision: 'APPROVE',
        attempt: 1,
        actorId: ACTOR_ID,
        bookingReference: BOOKING_REF,
        amountVnd: 80000,
        note: 'Verified bank statement',
        evidence: '15499988',
        refundedAt: '2026-12-30T04:10:00.000Z',
      },
      { refundMode: 'MANUAL' },
    );
    expect(res.status).toBe(200);
    expect(res.data.status).toBe('REFUNDED');
    expect(res.data.method).toBe('MANUAL');
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(auditRows).toHaveLength(1);
  });
});
