import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createDemoGrantToken, MAX_DEMO_GRANT_TTL_MS } from './demo-grant.js';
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

// Sample the DB clock after locking, just as for mock-result. Issuing a grant never emits an event.
export function issueDemoGrant(db, paymentId, { secret, nodeEnv }) {
  return withLockedPayment(db, paymentId, (payment, now) => {
    if (payment.status !== 'PENDING') return { outcome: 'CONFLICT' };
    if (now >= payment.expires_at) return { outcome: 'EXPIRED' };
    const issuedAt = now.getTime();
    const expiresAt = new Date(
      Math.min(payment.expires_at.getTime(), issuedAt + MAX_DEMO_GRANT_TTL_MS),
    ).toISOString();
    const demoGrant = createDemoGrantToken({
      paymentId: payment.id,
      expiresAt,
      secret,
      nodeEnv,
      now: issuedAt,
    });
    return { outcome: 'ISSUED', data: { paymentId: payment.id, demoGrant, expiresAt } };
  });
}
