import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { simulatePayment } from '../src/modules/payments/gateway.service.js';
import { withLockedPayment } from '../src/modules/payments/gateway.repository.js';

vi.mock('../src/modules/payments/gateway.repository.js', () => ({ withLockedPayment: vi.fn() }));

const now = new Date('2026-12-23T10:00:00Z');

function decide(previous, status, remainingMs = 1) {
  const paymentId = randomUUID();
  const payment = {
    id: paymentId,
    status: previous,
    booking_reference: 'CBK9F4K2M8',
    amount_vnd: 295000,
    expires_at: new Date(now.getTime() + remainingMs),
  };
  withLockedPayment.mockImplementationOnce((_db, id, callback) => {
    expect(id).toBe(paymentId);
    return callback(payment, now);
  });
  return simulatePayment({}, { paymentId, status });
}

it.each(['SUCCEEDED', 'FAILED'])('uses the locked row and database time for %s', (status) => {
  expect(decide('PENDING', status)).toMatchObject({
    outcome: 'RECORDED',
    event: {
      status,
      eventType: 'PAYMENT_' + status,
      amountVnd: 295000,
      bookingReference: 'CBK9F4K2M8',
      occurredAt: now.toISOString(),
    },
  });
});

it.each([0, -1])('rejects a pending payment with %i milliseconds left', (remainingMs) => {
  expect(decide('PENDING', 'SUCCEEDED', remainingMs)).toEqual({ outcome: 'EXPIRED' });
});

it.each([
  ['SUCCEEDED', 'SUCCEEDED', 'REPLAY'],
  ['FAILED', 'FAILED', 'REPLAY'],
  ['SUCCEEDED', 'FAILED', 'CONFLICT'],
  ['FAILED', 'SUCCEEDED', 'CONFLICT'],
  ['REFUNDED', 'SUCCEEDED', 'CONFLICT'],
])('does not enqueue another event for %s followed by %s', (previous, status, outcome) => {
  expect(decide(previous, status, -1)).toEqual({ outcome });
});
