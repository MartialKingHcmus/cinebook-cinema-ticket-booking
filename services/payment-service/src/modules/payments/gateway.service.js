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
    if (payment.provider === 'VNPAY') return { outcome: 'NOT_FOUND' };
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
export function issueDemoGrant(db, paymentId, { secret, nodeEnv, deploymentProfile = 'default' }) {
  return withLockedPayment(db, paymentId, (payment, now) => {
    if (payment.provider === 'VNPAY') return { outcome: 'NOT_FOUND' };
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
      deploymentProfile,
      now: issuedAt,
    });
    return { outcome: 'ISSUED', data: { paymentId: payment.id, demoGrant, expiresAt } };
  });
}

export async function recordVnpayPayment(db, notification) {
  const { paymentId, amount, providerReference, status, capturedAt } = notification;
  const result = await withLockedPayment(db, paymentId, (payment, now) => {
    if (payment.provider !== 'VNPAY') return { outcome: '01' };
    if (payment.amount_vnd * 100 !== amount) return { outcome: '04' };
    if (payment.status !== 'PENDING') return { outcome: '02' };
    if (notification.reconciliationCode) {
      return {
        outcome: '00',
        reconciliationCode: notification.reconciliationCode,
        providerReference,
      };
    }
    if (!status) return { outcome: '99' };
    if (status === 'SUCCEEDED') {
      const createdSecond = Math.floor(payment.created_at.getTime() / 1000) * 1000;
      if (capturedAt.getTime() < createdSecond || capturedAt.getTime() > now.getTime() + 60_000)
        return { outcome: '99' };
    }
    return {
      outcome: '00',
      event: {
        eventId: randomUUID(),
        eventType: status === 'SUCCEEDED' ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED',
        occurredAt: (status === 'SUCCEEDED' ? capturedAt : now).toISOString(),
        bookingReference: payment.booking_reference,
        paymentId,
        status,
        amountVnd: payment.amount_vnd,
        providerReference,
      },
    };
  });
  return result.outcome === 'NOT_FOUND' ? { outcome: '01' } : result;
}
