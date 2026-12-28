import { isMockPaymentAllowed } from '../../../../../infra/postgres/governance/deployment-profile.js';
import { DomainError } from './errors.js';

function assertMockPaymentEnabled(enabled, nodeEnv, deploymentProfile = 'default') {
  if (enabled !== true || !isMockPaymentAllowed({ nodeEnv, deploymentProfile })) {
    throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Mock payment is disabled');
  }
}

function assertActorOwnsBooking(booking, { userId, email }) {
  if (!booking) {
    throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
  }
  if (booking.userId) {
    if (!userId || userId !== booking.userId) {
      throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    return;
  }
  const normalizedInput = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const normalizedSaved = (booking.guestEmail ?? '').trim().toLowerCase();
  if (userId || !normalizedInput || normalizedInput !== normalizedSaved) {
    throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
  }
}

function buildResult({ bookingCode, bookingStatus, paymentId, outcome, alreadyRecorded }) {
  return {
    bookingCode,
    bookingStatus,
    paymentId,
    outcome,
    alreadyRecorded,
  };
}

function mapTerminalPaymentLookup(
  payment,
  { bookingCode, bookingStatus, paymentId, requestedStatus },
) {
  if (!payment) {
    throw new DomainError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
  }
  if (payment.status === 'SUCCEEDED' || payment.status === 'FAILED') {
    if (payment.status === requestedStatus) {
      return buildResult({
        bookingCode,
        bookingStatus,
        paymentId,
        outcome: payment.status,
        alreadyRecorded: true,
      });
    }
    throw new DomainError(
      409,
      'PAYMENT_CONFLICT',
      'Payment has already recorded a different outcome',
    );
  }
  if (payment.status === 'EXPIRED') {
    throw new DomainError(409, 'PAYMENT_EXPIRED', 'Payment window has expired');
  }
  return null;
}

export function createMockPaymentService({
  store,
  paymentClient,
  enabled = false,
  nodeEnv = process.env.NODE_ENV,
  deploymentProfile = 'default',
  clock = () => new Date(),
} = {}) {
  async function resolveBookingPaymentId(booking) {
    if (booking.paymentId) {
      return booking.paymentId;
    }
    const found = await paymentClient.getPaymentByBookingReference(booking.bookingCode);
    if (!found?.paymentId) {
      return null;
    }
    const persisted = await store.withTransaction(async (tx) =>
      tx.backfillBookingPaymentCoalesce({
        bookingId: booking.id,
        paymentId: found.paymentId,
        paymentUrl: found.paymentUrl ?? booking.paymentUrl ?? null,
      }),
    );
    return persisted?.paymentId ?? found.paymentId;
  }

  async function submitMockPayment({ bookingCode, status, userId = null, email = null }) {
    assertMockPaymentEnabled(enabled, nodeEnv, deploymentProfile);

    const booking = await store.withTransaction(async (tx) => {
      const unlocked = await tx.findBookingSummaryByCodeUnlocked(bookingCode);
      assertActorOwnsBooking(unlocked, { userId, email });
      return unlocked;
    });

    if (booking.status === 'CONFIRMED') {
      if (status === 'SUCCEEDED') {
        return buildResult({
          bookingCode: booking.bookingCode,
          bookingStatus: booking.status,
          paymentId: booking.paymentId,
          outcome: 'SUCCEEDED',
          alreadyRecorded: true,
        });
      }
      throw new DomainError(409, 'PAYMENT_CONFLICT', 'Booking is already confirmed');
    }

    if (booking.status === 'PAYMENT_FAILED') {
      if (status === 'FAILED') {
        return buildResult({
          bookingCode: booking.bookingCode,
          bookingStatus: booking.status,
          paymentId: booking.paymentId,
          outcome: 'FAILED',
          alreadyRecorded: true,
        });
      }
      throw new DomainError(409, 'PAYMENT_CONFLICT', 'Booking payment has already failed');
    }

    if (booking.status === 'EXPIRED') {
      throw new DomainError(409, 'BOOKING_EXPIRED', 'Booking hold or payment window has expired');
    }

    if (booking.status !== 'PENDING_PAYMENT') {
      throw new DomainError(
        409,
        'PAYMENT_CONFLICT',
        'Booking cannot accept mock payment in its current state',
      );
    }

    const paymentId = await resolveBookingPaymentId(booking);
    if (!paymentId) {
      throw new DomainError(
        409,
        'PAYMENT_NOT_READY',
        'Payment has not been initiated for this booking',
      );
    }

    const existingPayment = await paymentClient.getPaymentById(paymentId);
    const settled = mapTerminalPaymentLookup(existingPayment, {
      bookingCode: booking.bookingCode,
      bookingStatus: booking.status,
      paymentId,
      requestedStatus: status,
    });
    if (settled) {
      return settled;
    }

    if (Date.parse(booking.expiresAt) <= clock().getTime()) {
      throw new DomainError(409, 'PAYMENT_EXPIRED', 'Payment window has expired');
    }

    try {
      const issued = await paymentClient.requestDemoGrant(paymentId);
      if (typeof issued?.demoGrant !== 'string' || !issued.demoGrant.trim()) {
        throw new DomainError(503, 'PAYMENT_UNAVAILABLE', 'Demo payment grant unavailable');
      }
      const simulated = await paymentClient.submitDemoPaymentResult(paymentId, {
        status,
        grantToken: issued.demoGrant,
      });
      if (simulated?.outcome === 'RECORDED' || simulated?.outcome === 'REPLAY') {
        return buildResult({
          bookingCode: booking.bookingCode,
          bookingStatus: booking.status,
          paymentId,
          outcome: status,
          alreadyRecorded: simulated.outcome === 'REPLAY',
        });
      }
      throw new DomainError(
        503,
        'PAYMENT_UNAVAILABLE',
        'Payment service did not return a valid demo acknowledgement',
      );
    } catch (error) {
      const latestPayment = await paymentClient.getPaymentById(paymentId).catch(() => null);
      if (latestPayment) {
        const recovered = mapTerminalPaymentLookup(latestPayment, {
          bookingCode: booking.bookingCode,
          bookingStatus: booking.status,
          paymentId,
          requestedStatus: status,
        });
        if (recovered) {
          return recovered;
        }
      }
      if (error instanceof DomainError) {
        throw error;
      }
      const code = error?.code;
      if (code === 'PAYMENT_EXPIRED') {
        throw new DomainError(409, 'PAYMENT_EXPIRED', 'Payment window has expired');
      }
      if (code === 'PAYMENT_CONFLICT') {
        throw new DomainError(409, 'PAYMENT_CONFLICT', 'Payment cannot accept this operation');
      }
      if (code === 'PAYMENT_NOT_FOUND') {
        throw new DomainError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
      }
      if (code === 'RATE_LIMITED' || error?.status === 429) {
        throw new DomainError(429, 'RATE_LIMITED', 'Too many requests');
      }
      throw new DomainError(503, 'PAYMENT_UNAVAILABLE', 'Payment service temporarily unavailable');
    }
  }

  return { submitMockPayment };
}
