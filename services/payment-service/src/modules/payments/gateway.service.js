import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withLockedPayment } from './gateway.repository.js';

// Internal simulator only. Never trust the browser for price, booking or capture time.
const decisionSchema = z.strictObject({
  paymentId: z.uuid(),
  status: z.enum(['SUCCEEDED', 'FAILED']),
});

export function simulatePayment(db, input) {
  const { paymentId, status } = decisionSchema.parse(input);
  return withLockedPayment(db, paymentId, (payment, now) => {
    if (payment.status !== 'PENDING') {
      return { outcome: payment.status === status ? 'REPLAY' : 'CONFLICT' };
    }
    if (now >= payment.expires_at) return { outcome: 'EXPIRED' };
    return {
      outcome: 'RECORDED',
      event: {
        eventId: randomUUID(),
        eventType: status === 'SUCCEEDED' ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED',
        occurredAt: now.toISOString(),
        bookingReference: payment.booking_reference,
        paymentId: payment.id,
        status,
        amountVnd: payment.amount_vnd,
        providerReference: 'MOCK_GW_' + randomUUID(),
      },
    };
  });
}
