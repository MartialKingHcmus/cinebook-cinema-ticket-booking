import { createHash } from 'node:crypto';
import { reviewSnapshot } from '@cinebook/contracts';
import { DomainError } from './errors.js';
import { ADMIN_CANCEL_REASON_LABELS } from './refund-email.repository.js';

function deterministicEmailOutboxId(prefix, bookingId, attempt) {
  const bytes = createHash('sha256')
    .update(`${prefix}:${bookingId}:attempt-${attempt}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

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
  availabilityBus = null,
  dispatchRefundEmail,
}) {
  async function resolvePaymentIdIfMissing({
    bookingId,
    bookingCode,
    currentPaymentId,
    currentPaymentUrl,
  }) {
    if (currentPaymentId) {
      return { status: 'RESOLVED', paymentId: currentPaymentId };
    }
    const found = await paymentClient.getPaymentByBookingReference(bookingCode);
    if (!found?.paymentId) {
      return { status: 'MISSING', paymentId: null };
    }
    const persisted = await store.withTransaction(async (tx) => {
      const updated = await tx.backfillBookingPaymentCoalesce({
        bookingId,
        paymentId: found.paymentId,
        paymentUrl: found.paymentUrl ?? currentPaymentUrl ?? null,
      });
      if (updated?.paymentId && updated.paymentId !== found.paymentId) {
        const now = await tx.getClock();
        await tx.insertBookingEvent?.({
          bookingId,
          ticketId: null,
          eventType: 'PAYMENT_ID_MISMATCH_ON_REFUND_LOOKUP',
          payload: {
            persistedPaymentId: updated.paymentId,
            lookupPaymentId: found.paymentId,
          },
          createdAt: now,
        });
      }
      return updated;
    });

    if (!persisted?.paymentId) {
      return { status: 'MISSING', paymentId: null };
    }
    if (persisted.paymentId !== found.paymentId) {
      return { status: 'CONFLICT', paymentId: null, booking: persisted };
    }
    return { status: 'RESOLVED', paymentId: persisted.paymentId };
  }

  async function applyRefundSuccess({
    bookingId,
    attempt,
    refundResponse,
    review = false,
    cancelReasonLabel = null,
  }) {
    const result = await store.withTransaction(async (tx) => {
      const unlocked = await tx.readBookingSummaryUnlocked(bookingId);
      if (!unlocked) return { applied: false, alreadySucceeded: false, booking: null };

      if (unlocked.status === 'CONFIRMED') {
        const seatIds = [...unlocked.seatIds].sort();
        await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        const booking = await tx.lockBookingForUpdate(bookingId);
        const tickets = await tx.lockTicketsByBookingForUpdate(bookingId);

        if (!booking) {
          return { applied: false, alreadySucceeded: false, booking: null };
        }
        if (booking.status === 'CANCELLED' && booking.refundStatus === 'SUCCEEDED') {
          return { applied: false, alreadySucceeded: true, booking };
        }
        if (
          booking.refundAttempt !== attempt ||
          booking.refundStatus !== (review ? 'MANUAL_REVIEW' : 'PENDING') ||
          (review &&
            (booking.status !== 'CONFIRMED' ||
              !tickets.length ||
              tickets.some((t) => t.status !== 'VALID') ||
              !matches(booking, refundResponse)))
        ) {
          return { applied: false, alreadySucceeded: false, booking };
        }
        if (review) await finishReview(tx, booking, refundResponse);
        const now = await tx.getClock();
        const completed = await tx.completeConfirmedBookingRefund({
          method: refundResponse.method,
          bookingId: booking.id,
          showtimeId: booking.showtimeId,
          seatIds,
          refundId: refundResponse.refundId,
          refundedAmountVnd: refundResponse.amountVnd,
          refundedAt: refundResponse.refundedAt,
          cancelReasonLabel,
          now,
        });
        return {
          applied: true,
          alreadySucceeded: false,
          booking: completed,
          releasedEvent: {
            showtimeId: booking.showtimeId,
            reason: 'BOOKING_CANCELLED',
            seatIds,
            occurredAt: now,
          },
        };
      }

      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking) {
        return { applied: false, alreadySucceeded: false, booking: null };
      }
      if (booking.refundStatus === 'SUCCEEDED') {
        return { applied: false, alreadySucceeded: true, booking };
      }
      if (booking.refundAttempt !== attempt || booking.refundStatus !== 'PENDING') {
        return { applied: false, alreadySucceeded: false, booking };
      }

      const now = await tx.getClock();
      const completed = await tx.completeNonConfirmedBookingRefund({
        bookingId: booking.id,
        refundId: refundResponse.refundId,
        refundedAmountVnd: refundResponse.amountVnd,
        refundedAt: refundResponse.refundedAt,
        now,
      });
      return { applied: true, alreadySucceeded: false, booking: completed };
    });

    if (result.applied && dispatchRefundEmail) {
      // The durable row lets the sweeper recover even if this process exits.
      void dispatchRefundEmail({ refundId: refundResponse.refundId }).catch(() => {});
    }
    if (result.applied && result.releasedEvent) {
      try {
        availabilityBus?.publishSeatAvailabilityChanged(result.releasedEvent);
      } catch {
        // Best-effort post-commit notification must never disrupt refund completion.
      }
    }

    return {
      applied: result.applied,
      alreadySucceeded: result.alreadySucceeded,
      booking: result.booking,
    };
  }

  async function applyDefiniteRejection({ bookingId, attempt, reasonCode }) {
    const result = await store.withTransaction(async (tx) => {
      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking || booking.refundAttempt !== attempt || booking.refundStatus !== 'PENDING') {
        return { applied: false, booking, emailRefundId: null };
      }
      const now = await tx.getClock();
      if (booking.status === 'CONFIRMED') {
        // Sweeper must NEVER auto-retry CONFIRMED + FAILED.
        const failed = await tx.markBookingRefundFailed({
          bookingId: booking.id,
          errorCode: reasonCode,
          nextRetryAt: null,
          now,
        });
        const emailRefundId = deterministicEmailOutboxId(
          'refund-rejected-email',
          booking.id,
          attempt,
        );
        await tx.recordRefundRejectedEmail?.({
          bookingId: booking.id,
          refundId: emailRefundId,
          reasonLabel: 'Yêu cầu hoàn tiền không thể thực hiện tự động',
          rejectedAt: now.toISOString(),
          now,
        });
        return { applied: true, booking: failed, emailRefundId };
      }
      if (booking.refundAttempt >= maxLateRefundAttempts) {
        const manual = await tx.markBookingRefundManualReview({
          bookingId: booking.id,
          errorCode: reasonCode,
          now,
        });
        return { applied: true, booking: manual, emailRefundId: null };
      }
      const failed = await tx.markBookingRefundFailed({
        bookingId: booking.id,
        errorCode: reasonCode,
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        now,
      });
      return { applied: true, booking: failed, emailRefundId: null };
    });

    if (result.applied && result.emailRefundId && dispatchRefundEmail) {
      void dispatchRefundEmail({ refundId: result.emailRefundId }).catch(() => {});
    }
    return { applied: result.applied, booking: result.booking };
  }

  async function applyAmbiguousOrConflict({ bookingId, attempt, forceManualReview, errorCode }) {
    return store.withTransaction(async (tx) => {
      const booking = await tx.lockBookingForUpdate(bookingId);
      if (!booking || booking.refundAttempt !== attempt || booking.refundStatus !== 'PENDING') {
        return { applied: false, booking };
      }
      const now = await tx.getClock();
      const requestedAtMs = booking.refundRequestedAt
        ? Date.parse(booking.refundRequestedAt)
        : now.getTime();
      const slaExceeded = now.getTime() - requestedAtMs > refundSlaMs;

      if (forceManualReview || slaExceeded) {
        const manual = await tx.markBookingRefundManualReview({
          bookingId: booking.id,
          errorCode,
          now,
        });
        return { applied: true, booking: manual };
      }

      const pending = await tx.updateBookingRefundSchedule({
        bookingId: booking.id,
        nextRetryAt: new Date(now.getTime() + REFUND_RETRY_DELAY_MS),
        lastError: errorCode,
        now,
      });
      return { applied: true, booking: pending };
    });
  }

  function mapRefundOutcomeFromPersisted(booking, { fallbackOutcome = 'STALE' } = {}) {
    if (!booking) {
      return { outcome: fallbackOutcome, booking: null };
    }
    if (booking.refundStatus === 'SUCCEEDED') {
      return { outcome: 'REFUNDED', booking };
    }
    if (booking.refundStatus === 'FAILED') {
      return { outcome: 'FAILED', booking };
    }
    if (booking.refundStatus === 'MANUAL_REVIEW') {
      return { outcome: 'MANUAL_REVIEW', booking };
    }
    if (booking.refundStatus === 'PENDING') {
      return { outcome: 'PENDING', booking };
    }
    return { outcome: fallbackOutcome, booking };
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
      const lookup = await resolvePaymentIdIfMissing({
        bookingId,
        bookingCode,
        currentPaymentId: paymentId,
      });
      if (lookup.status === 'CONFLICT') {
        const conflictResult = await applyAmbiguousOrConflict({
          bookingId,
          attempt,
          forceManualReview: true,
          errorCode: 'PAYMENT_ID_MISMATCH',
        });
        return mapRefundOutcomeFromPersisted(conflictResult.booking, {
          fallbackOutcome: 'MANUAL_REVIEW',
        });
      }
      if (lookup.status !== 'RESOLVED') {
        const missingResult = await applyAmbiguousOrConflict({
          bookingId,
          attempt,
          forceManualReview: false,
          errorCode: 'PAYMENT_ID_UNAVAILABLE',
        });
        return mapRefundOutcomeFromPersisted(missingResult.booking, { fallbackOutcome: 'PENDING' });
      }

      const resolvedPaymentId = lookup.paymentId;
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
        const invalidResult = await applyAmbiguousOrConflict({
          bookingId,
          attempt,
          forceManualReview: true,
          errorCode: 'INVALID_REFUND_RESPONSE',
        });
        return mapRefundOutcomeFromPersisted(invalidResult.booking, {
          fallbackOutcome: 'MANUAL_REVIEW',
        });
      }

      const successResult = await applyRefundSuccess({
        bookingId,
        attempt,
        refundResponse: response,
      });
      if (successResult.applied || successResult.alreadySucceeded) {
        return { outcome: 'REFUNDED', booking: successResult.booking, refundResponse: response };
      }
      return mapRefundOutcomeFromPersisted(successResult.booking, { fallbackOutcome: 'STALE' });
    } catch (error) {
      const status = error?.status ?? 500;
      const code = error?.code ?? 'REFUND_TRANSPORT_ERROR';

      // STEP03B: ONLY definite REFUND_REJECTED transitions to FAILED.
      if (status === 409 && code === 'REFUND_REJECTED') {
        const rejectResult = await applyDefiniteRejection({
          bookingId,
          attempt,
          reasonCode: code,
        });
        if (rejectResult.applied) {
          return { outcome: 'REJECTED', booking: rejectResult.booking, error };
        }
        return mapRefundOutcomeFromPersisted(rejectResult.booking, { fallbackOutcome: 'STALE' });
      }

      const forceManualReview =
        code === 'IDEMPOTENCY_CONFLICT' || (status === 409 && code === 'REFUND_MANUAL_REVIEW');
      const pendingOrManual = await applyAmbiguousOrConflict({
        bookingId,
        attempt,
        forceManualReview,
        errorCode: code,
      });
      return mapRefundOutcomeFromPersisted(pendingOrManual.booking, { fallbackOutcome: 'PENDING' });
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

    if (result.booking?.status === 'CANCELLED' && result.booking?.refundStatus === 'SUCCEEDED') {
      return {
        statusCode: 200,
        data: {
          bookingCode: result.booking.bookingCode,
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: result.booking.refundAmountVnd ?? result.booking.totalVnd,
          cancelledAt: result.booking.cancelledAt,
        },
      };
    }

    if (result.outcome === 'REJECTED' || result.booking?.refundStatus === 'FAILED') {
      throw new DomainError(
        409,
        'REFUND_REJECTED',
        'Payment cannot be refunded in current state',
        result.error?.details ?? {},
      );
    }

    if (result.booking?.refundStatus === 'MANUAL_REVIEW') {
      const receivedEmailId = deterministicEmailOutboxId(
        'cancellation-received-email',
        claim.booking.id,
        claim.booking.refundAttempt,
      );
      const reasonLabel =
        (adminReason && ADMIN_CANCEL_REASON_LABELS[adminReason]) ||
        ADMIN_CANCEL_REASON_LABELS.CUSTOMER_REQUEST;
      let shouldDispatch = false;
      await store.withTransaction(async (tx) => {
        const current = await tx.lockBookingForUpdate(claim.booking.id);
        if (
          !current ||
          current.status !== 'CONFIRMED' ||
          current.refundStatus !== 'MANUAL_REVIEW' ||
          current.refundAttempt !== claim.booking.refundAttempt
        ) {
          return;
        }
        const now = await tx.getClock();
        await tx.recordCancellationReceivedEmail?.({
          bookingId: claim.booking.id,
          refundId: receivedEmailId,
          reasonLabel,
          requestedAt: current.refundRequestedAt ?? now.toISOString(),
          now,
        });
        shouldDispatch = true;
      });
      if (shouldDispatch && dispatchRefundEmail) {
        void dispatchRefundEmail({ refundId: receivedEmailId }).catch(() => {});
      }
      return {
        statusCode: 202,
        data: {
          bookingCode: result.booking.bookingCode ?? claim.booking.bookingCode,
          status: 'CONFIRMED',
          refundStatus: 'MANUAL_REVIEW',
          message: 'Refund requires manual reconciliation; automatic retry has stopped',
        },
      };
    }

    if (result.booking?.refundStatus === 'PENDING') {
      const hasScheduledRetry = result.booking.refundNextRetryAt !== null;
      return {
        statusCode: 202,
        data: {
          bookingCode: result.booking.bookingCode ?? claim.booking.bookingCode,
          status: 'CONFIRMED',
          refundStatus: 'PENDING',
          message: hasScheduledRetry
            ? 'Refund is being processed, please check back shortly'
            : 'Refund is pending reconciliation; automatic retry is not scheduled',
        },
      };
    }

    throw new DomainError(
      409,
      'REFUND_STATE_CONFLICT',
      'Refund state changed concurrently; please refresh booking status',
    );
  }

  function matches(booking, data) {
    return (
      booking.paymentId === data.paymentId &&
      booking.bookingCode === data.bookingReference &&
      booking.totalVnd === data.amountVnd &&
      booking.refundAttempt === data.attempt
    );
  }
  function conflict() {
    throw new DomainError(409, 'REFUND_STATE_CONFLICT', 'Refresh the refund review');
  }
  async function finishReview(tx, booking, data) {
    await tx.scheduleRefundSync(booking.id, null);
    await tx.insertBookingEvent({
      bookingId: booking.id,
      eventType: 'REFUND_REVIEW_COMPLETED',
      payload: {
        attempt: data.attempt,
        status: data.status,
        method: data.method,
        actorId: data.resolvedBy,
        refundId: data.refundId,
      },
      createdAt: await tx.getClock(),
    });
  }
  async function reviewCancellation(bookingId, decision, actorId, requestId) {
    const writing = decision && decision.decision !== 'SYNC';
    const booking = await store.withTransaction(async (tx) => {
      const row = await tx.lockBookingForUpdate(bookingId);
      if (!row) throw new DomainError(404, 'RESOURCE_NOT_FOUND', 'Booking not found');
      if (
        row.status !== 'CONFIRMED' ||
        row.refundStatus !== 'MANUAL_REVIEW' ||
        row.refundReason !== 'CUSTOMER_CANCELLED_BEFORE_CUTOFF' ||
        !row.paymentId ||
        !row.refundAttempt ||
        !row.refundRequestedAt ||
        Date.parse(row.showtimeStartAt) - Date.parse(row.refundRequestedAt) < CANCEL_CUTOFF_MS ||
        (decision?.attempt && decision.attempt !== row.refundAttempt)
      )
        conflict();
      const tickets = await tx.lockTicketsByBookingForUpdate(bookingId);
      if (!tickets.length || tickets.some((t) => t.status !== 'VALID')) conflict();
      if (writing) {
        const now = await tx.getClock();
        await tx.scheduleRefundSync(bookingId, new Date(now.getTime() + 30000));
        await tx.insertBookingEvent({
          bookingId,
          eventType: 'REFUND_REVIEW_REQUESTED',
          payload: { actorId, attempt: decision.attempt, decision: decision.decision },
          createdAt: now,
        });
      }
      return row;
    });
    const key = 'refund:booking:' + bookingId + ':attempt-' + booking.refundAttempt;
    const input = writing
      ? { ...decision, actorId, bookingReference: booking.bookingCode, amountVnd: booking.totalVnd }
      : null;
    let data;
    try {
      data = reviewSnapshot.parse(
        await paymentClient.reviewRefund(booking.paymentId, key, input, requestId),
      );
    } catch (error) {
      if (error.status === 422) throw new DomainError(422, 'VALIDATION_ERROR', 'Invalid evidence');
      if ([404, 409].includes(error.status)) conflict();
      throw new DomainError(503, 'SERVICE_UNAVAILABLE', 'Review unavailable');
    }
    if (!matches(booking, data)) conflict();
    if (writing && data.status !== (decision.decision === 'APPROVE' ? 'REFUNDED' : 'FAILED'))
      conflict();
    if (decision && data.status !== 'PENDING') {
      if (!data.refundId) conflict();
      if (data.status === 'REFUNDED') {
        if (!data.refundedAt) conflict();
        const done = await applyRefundSuccess({
          bookingId,
          attempt: data.attempt,
          refundResponse: data,
          review: true,
          cancelReasonLabel: writing ? decision.note : null,
        });
        if (!done.applied && !done.alreadySucceeded) conflict();
      } else {
        await store.withTransaction(async (tx) => {
          const current = await tx.lockBookingForUpdate(bookingId);
          if (
            !current ||
            !matches(current, data) ||
            current.status !== 'CONFIRMED' ||
            current.refundStatus !== 'MANUAL_REVIEW'
          )
            conflict();
          const now = await tx.getClock();
          await finishReview(tx, current, data);
          await tx.markBookingRefundFailed({
            bookingId,
            errorCode: 'REFUND_REJECTED',
            nextRetryAt: null,
            now,
          });
          await tx.recordRefundRejectedEmail?.({
            bookingId,
            refundId: data.refundId,
            reasonLabel: writing ? decision.note : null,
            rejectedAt: now.toISOString(),
            now,
          });
        });
        if (dispatchRefundEmail) {
          void dispatchRefundEmail({ refundId: data.refundId }).catch(() => {});
        }
      }
    }
    return { ...data, requestedAt: booking.refundRequestedAt };
  }
  return {
    requestCancellation,
    reviewCancellation,
    executeRefundAttempt,
  };
}
