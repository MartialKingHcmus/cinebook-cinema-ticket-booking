import { DomainError } from './errors.js';

const CANCEL_CUTOFF_MS = 2 * 60 * 60 * 1000;
const PENDING_RETRY_MIN_AGE_MS = 15 * 1000;
const REFUND_RETRY_DELAY_MS = 20 * 1000;
const DEFAULT_REFUND_SLA_MS = 5 * 60 * 1000;
const DEFAULT_MAX_LATE_REFUND_ATTEMPTS = 5;

function isValidRefundSuccess(response, expected) {
  return (
    response &&
    response.status === 'REFUNDED' &&
    typeof response.refundId === 'string' &&
    response.refundId.length > 0 &&
    response.paymentId === expected.paymentId &&
    response.bookingReference === expected.bookingReference &&
    response.amountVnd === expected.amountVnd
  );
}

export function createRefundService({
  store,
  paymentClient,
  refundSlaMs = DEFAULT_REFUND_SLA_MS,
  maxLateRefundAttempts = DEFAULT_MAX_LATE_REFUND_ATTEMPTS,
}) {
  async function resolvePaymentIdIfMissing(booking) {
    if (booking.paymentId) return booking.paymentId;
    const found = await paymentClient.getPaymentByBookingReference(booking.bookingCode);
    if (!found?.paymentId) return null;
    await store.withTransaction(async (tx) => {
      await tx.backfillBookingPaymentCoalesce({
        bookingId: booking.id,
        paymentId: found.paymentId,
        paymentUrl: found.paymentUrl ?? booking.paymentUrl ?? null,
      });
    });
    return found.paymentId;
  }

  async function applyRefundSuccess({ bookingId, attempt, refundResponse }) {
    return store.withTransaction(async (tx) => {
      const unlocked = await tx.readBookingSummaryUnlocked(bookingId);
      if (!unlocked) return null;

      if (unlocked.status === 'CONFIRMED') {
        const seatIds = [...unlocked.seatIds].sort();
        await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        const booking = await tx.lockBookingForUpdate(bookingId);
        await tx.lockTicketsByBookingForUpdate(bookingId);

        if (!booking || booking.refundAttempt !== attempt || booking.refundStatus === 'SUCCEEDED') {
          return booking;
        }

        const now = await tx.getClock();
        return tx.completeConfirmedBookingRefund({
          bookingId: booking.id,
          showtimeId: booking.showtimeId,
          seatIds,
          refundId: refundResponse.refundId,
          refundedAmountVnd: refundResponse.amountVnd,
          now,
        });
      }

      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking || booking.refundAttempt !== attempt || booking.refundStatus === 'SUCCEEDED') {
        return booking;
      }

      const now = await tx.getClock();
      return tx.completeNonConfirmedBookingRefund({
        bookingId: booking.id,
        refundId: refundResponse.refundId,
        now,
      });
    });
  }

  async function applyDefiniteRejection({ bookingId, attempt, reasonCode }) {
    return store.withTransaction(async (tx) => {
      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking || booking.refundAttempt !== attempt || booking.refundStatus !== 'PENDING') {
        return booking;
      }
      const now = await tx.getClock();
      if (booking.status === 'CONFIRMED') {
        // Sweeper must NEVER auto-retry CONFIRMED + FAILED.
        return tx.markBookingRefundFailed({
          bookingId: booking.id,
          errorCode: reasonCode,
          nextRetryAt: null,
          now,
        });
      }
      if (booking.refundAttempt >= maxLateRefundAttempts) {
        return tx.markBookingRefundManualReview({
          bookingId: booking.id,
          errorCode: reasonCode,
          now,
        });
      }
      return tx.markBookingRefundFailed({
        bookingId: booking.id,
        errorCode: reasonCode,
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        now,
      });
    });
  }

  async function applyAmbiguousOrConflict({ bookingId, attempt, forceManualReview, errorCode }) {
    return store.withTransaction(async (tx) => {
      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking || booking.refundAttempt !== attempt || booking.refundStatus !== 'PENDING') {
        return booking;
      }
      const now = await tx.getClock();
      const requestedAtMs = booking.refundRequestedAt
        ? Date.parse(booking.refundRequestedAt)
        : now.getTime();
      const slaExceeded = now.getTime() - requestedAtMs > refundSlaMs;

      if (forceManualReview || slaExceeded) {
        return tx.markBookingRefundManualReview({
          bookingId: booking.id,
          errorCode,
          now,
        });
      }

      return tx.updateBookingRefundSchedule({
        bookingId: booking.id,
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        lastError: errorCode,
        now,
      });
    });
  }

  async function executeRefundAttempt({
    bookingId,
    bookingCode,
    paymentId,
    amountVnd,
    attempt,
    reason,
  }) {
    if (
      !bookingId ||
      !bookingCode ||
      !Number.isSafeInteger(amountVnd) ||
      amountVnd <= 0 ||
      !Number.isSafeInteger(attempt) ||
      attempt <= 0
    ) {
      throw new DomainError(500, 'INTERNAL_ERROR', 'Invalid refund job parameters');
    }

    try {
      const resolvedPaymentId =
        paymentId ?? (await resolvePaymentIdIfMissing({ id: bookingId, bookingCode }));
      if (!resolvedPaymentId) {
        const updated = await applyAmbiguousOrConflict({
          bookingId,
          attempt,
          forceManualReview: false,
          errorCode: 'PAYMENT_ID_UNAVAILABLE',
        });
        return { outcome: 'PENDING', booking: updated };
      }

      const response = await paymentClient.refundPayment(
        resolvedPaymentId,
        {
          bookingReference: bookingCode,
          amountVnd,
          reason,
        },
        {
          idempotencyKey: `refund:booking:${bookingId}:attempt-${attempt}`,
        },
      );

      if (
        !isValidRefundSuccess(response, {
          paymentId: resolvedPaymentId,
          bookingReference: bookingCode,
          amountVnd,
        })
      ) {
        const updated = await applyAmbiguousOrConflict({
          bookingId,
          attempt,
          forceManualReview: true,
          errorCode: 'INVALID_REFUND_RESPONSE',
        });
        return { outcome: 'MANUAL_REVIEW', booking: updated };
      }

      const completed = await applyRefundSuccess({
        bookingId,
        attempt,
        refundResponse: response,
      });
      return { outcome: 'REFUNDED', booking: completed, refundResponse: response };
    } catch (error) {
      const status = error?.status ?? 500;
      const code = error?.code ?? 'REFUND_TRANSPORT_ERROR';

      // STEP03B: ONLY definite REFUND_REJECTED transitions to FAILED.
      if (status === 409 && code === 'REFUND_REJECTED') {
        const failed = await applyDefiniteRejection({
          bookingId,
          attempt,
          reasonCode: code,
        });
        return { outcome: 'REJECTED', booking: failed, error };
      }

      const forceManualReview = code === 'IDEMPOTENCY_CONFLICT';
      const pendingOrManual = await applyAmbiguousOrConflict({
        bookingId,
        attempt,
        forceManualReview,
        errorCode: code,
      });
      return {
        outcome: pendingOrManual?.refundStatus === 'MANUAL_REVIEW' ? 'MANUAL_REVIEW' : 'PENDING',
        booking: pendingOrManual,
      };
    }
  }

  async function requestCancellation({
    bookingCode,
    bookingId,
    userId = null,
    email = null,
    adminActor = null,
    adminReason = null,
  }) {
    const claim = await store.withTransaction(async (tx) => {
      const unlocked = bookingId
        ? await tx.readBookingSummaryUnlocked(bookingId)
        : await tx.findBookingSummaryByCodeUnlocked(bookingCode);

      if (!unlocked) {
        throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
      }

      if (!adminActor) {
        if (unlocked.userId) {
          if (!userId || userId !== unlocked.userId) {
            throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
          }
        } else {
          const normalizedInput = typeof email === 'string' ? email.trim().toLowerCase() : '';
          const normalizedSaved = (unlocked.guestEmail ?? '').trim().toLowerCase();
          if (userId || !normalizedInput || normalizedInput !== normalizedSaved) {
            throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
          }
        }
      }

      const booking = await tx.lockBookingForUpdate(unlocked.id);
      const tickets = await tx.lockTicketsByBookingForUpdate(unlocked.id);
      const now = await tx.getClock();

      if (booking.status === 'CANCELLED' && booking.refundStatus === 'SUCCEEDED') {
        return {
          alreadyCancelled: true,
          booking,
        };
      }

      if (booking.status !== 'CONFIRMED') {
        throw new DomainError(
          409,
          'BOOKING_NOT_CANCELLABLE',
          'Booking cannot be cancelled in its current state',
        );
      }

      if (tickets.some((ticket) => ticket.status === 'CHECKED_IN')) {
        throw new DomainError(
          409,
          'TICKET_ALREADY_CHECKED_IN',
          'Cannot cancel booking because one or more tickets are already checked in',
        );
      }

      if (booking.refundStatus === 'MANUAL_REVIEW') {
        throw new DomainError(409, 'REFUND_IN_PROGRESS', 'Refund is pending manual reconciliation');
      }

      if (booking.refundStatus === 'PENDING') {
        const requestedAtMs = booking.refundRequestedAt
          ? Date.parse(booking.refundRequestedAt)
          : now.getTime();
        if (now.getTime() - requestedAtMs < PENDING_RETRY_MIN_AGE_MS) {
          throw new DomainError(
            409,
            'REFUND_IN_PROGRESS',
            'Cancellation refund is already in progress',
          );
        }

        // Branch 2: keep refund_attempt and refund_requested_at unchanged (do not re-check cutoff).
        const rescheduled = await tx.updateBookingRefundSchedule({
          bookingId: booking.id,
          nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
          lastError: booking.lastRefundError,
          now,
        });
        return { alreadyCancelled: false, booking: rescheduled };
      }

      // Branch 1: NONE or FAILED -> enforce 2h cutoff, increment attempt, reset refund_requested_at.
      const showtimeStartMs = Date.parse(booking.showtimeStartAt);
      if (showtimeStartMs - now.getTime() < CANCEL_CUTOFF_MS) {
        throw new DomainError(
          409,
          'CANCELLATION_CUTOFF_PASSED',
          'Bookings can only be cancelled at least 2 hours before showtime',
          { showtimeStartAt: booking.showtimeStartAt },
        );
      }

      const nextAttempt = (booking.refundAttempt ?? 0) + 1;
      const claimedBooking = await tx.claimConfirmedBookingRefund({
        bookingId: booking.id,
        refundAttempt: nextAttempt,
        refundReason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        adminActor,
        adminReason,
        now,
      });

      return { alreadyCancelled: false, booking: claimedBooking };
    });

    if (claim.alreadyCancelled) {
      return {
        statusCode: 200,
        data: {
          bookingCode: claim.booking.bookingCode,
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: claim.booking.refundAmountVnd ?? claim.booking.totalVnd,
          cancelledAt: claim.booking.cancelledAt,
        },
      };
    }

    const result = await executeRefundAttempt({
      bookingId: claim.booking.id,
      bookingCode: claim.booking.bookingCode,
      paymentId: claim.booking.paymentId,
      amountVnd: claim.booking.totalVnd,
      attempt: claim.booking.refundAttempt,
      reason: 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
    });

    if (result.outcome === 'REFUNDED') {
      return {
        statusCode: 200,
        data: {
          bookingCode: result.booking.bookingCode,
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: result.refundResponse.amountVnd,
          cancelledAt: result.booking.cancelledAt,
        },
      };
    }

    if (result.outcome === 'REJECTED') {
      throw new DomainError(
        409,
        'REFUND_REJECTED',
        'Payment cannot be refunded in current state',
        result.error?.details ?? {},
      );
    }

    return {
      statusCode: 202,
      data: {
        bookingCode: claim.booking.bookingCode,
        status: 'CONFIRMED',
        refundStatus: result.booking?.refundStatus ?? 'PENDING',
        message: 'Refund is being processed, please check back shortly',
      },
    };
  }

  return {
    requestCancellation,
    executeRefundAttempt,
  };
}
