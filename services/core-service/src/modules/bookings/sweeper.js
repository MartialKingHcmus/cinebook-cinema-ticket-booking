import {
  buildBookingTicketsEmailRequest,
  classifyNotificationDeliveryFailure,
  computeBookingNotifyDeadlineMs,
  GOV_D09_RETRY_DELAYS_MS,
  isValidNotificationAck,
} from './notification-payload.js';

const DEFAULT_BATCH_LIMIT = 25;
const DEFAULT_REFUND_SLA_MS = 5 * 60 * 1000;
const DEFAULT_MAX_LATE_REFUND_ATTEMPTS = 5;
const DEFAULT_MAX_NOTIFY_RETRIES = 5;
const RETRY_STEP_DELAY_MS = 20 * 1000;

export function createBookingSweeper({
  store,
  refundService,
  notificationClient,
  dispatchRefundEmail,
  qrSecret,
  qrSecrets,
  qrKeyVersion = 1,
  batchLimit = DEFAULT_BATCH_LIMIT,
  refundSlaMs = DEFAULT_REFUND_SLA_MS,
  maxLateRefundAttempts = DEFAULT_MAX_LATE_REFUND_ATTEMPTS,
  maxNotifyRetries = DEFAULT_MAX_NOTIFY_RETRIES,
  notifyPolicy = 'legacy',
  availabilityBus = null,
}) {
  const retryScheduleMs = notifyPolicy === 'gov-d09' ? GOV_D09_RETRY_DELAYS_MS : null;
  const effectiveMaxRetries = Array.isArray(retryScheduleMs)
    ? retryScheduleMs.length
    : maxNotifyRetries;

  function publishAvailability(payload) {
    try {
      availabilityBus?.publishSeatAvailabilityChanged(payload);
    } catch {
      // Best-effort post-commit notification must never interrupt sweeper iterations.
    }
  }

  async function expirePendingBookings() {
    const candidateIds = await store.findExpiredPendingBookingIds(batchLimit);
    let expiredCount = 0;

    for (const bookingId of candidateIds) {
      const result = await store.withTransaction(async (tx) => {
        const unlocked = await tx.readBookingSummaryUnlocked(bookingId);
        if (!unlocked || unlocked.status !== 'PENDING_PAYMENT') return null;

        const seatIds = [...unlocked.seatIds].sort();
        await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        await tx.lockHoldForUpdate(unlocked.holdId);
        const booking = await tx.lockBookingForUpdate(bookingId);
        const now = await tx.getClock();

        if (!booking || booking.status !== 'PENDING_PAYMENT') return null;
        if (Date.parse(booking.expiresAt) > now.getTime()) return null;

        await tx.expirePendingBookingAndHoldCas({
          bookingId: booking.id,
          holdId: booking.holdId,
          showtimeId: booking.showtimeId,
          seatIds,
          now,
        });
        return {
          showtimeId: booking.showtimeId,
          seatIds,
          occurredAt: now,
        };
      });
      if (result) {
        expiredCount += 1;
        publishAvailability({
          showtimeId: result.showtimeId,
          reason: 'BOOKING_EXPIRED',
          seatIds: result.seatIds,
          occurredAt: result.occurredAt,
        });
      }
    }

    return expiredCount;
  }

  async function expireActiveSeatHolds() {
    const candidateIds = await store.findExpiredActiveHoldIds(batchLimit);
    let expiredCount = 0;

    for (const holdId of candidateIds) {
      const result = await store.withTransaction(async (tx) => {
        const unlocked = await tx.readHoldSummaryUnlocked(holdId);
        if (!unlocked || unlocked.status !== 'ACTIVE') return null;

        const seatIds = [...unlocked.seatIds].sort();
        await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        const hold = await tx.lockHoldForUpdate(holdId);
        const now = await tx.getClock();

        if (!hold || hold.status !== 'ACTIVE') return null;
        if (Date.parse(hold.expiresAt) > now.getTime()) return null;

        await tx.expireHoldAndReleaseSeatsCas({
          showtimeId: hold.showtimeId,
          holdId: hold.id,
          seatIds,
          now,
        });
        return {
          showtimeId: hold.showtimeId,
          seatIds,
          occurredAt: now,
        };
      });
      if (result) {
        expiredCount += 1;
        publishAvailability({
          showtimeId: result.showtimeId,
          reason: 'HOLD_EXPIRED',
          seatIds: result.seatIds,
          occurredAt: result.occurredAt,
        });
      }
    }

    return expiredCount;
  }

  async function processRefundRetries() {
    if (store.claimReviewSync && refundService.reviewCancellation) {
      for (const id of await store.claimReviewSync(Math.min(batchLimit, 5))) {
        try {
          await refundService.reviewCancellation(id, { decision: 'SYNC' });
        } catch {
          // The durable claim expires. Never send another provider refund on a lost response.
          continue;
        }
      }
    }
    const candidateIds = await store.findRefundRetryCandidateIds(batchLimit);
    let processedCount = 0;

    for (const bookingId of candidateIds) {
      const action = await store.withTransaction(async (tx) => {
        const booking = await tx.lockBookingForUpdate(bookingId);
        if (!booking || !booking.refundNextRetryAt) return null;

        const now = await tx.getClock();
        if (Date.parse(booking.refundNextRetryAt) > now.getTime()) return null;

        // Guard: NEVER auto-retry CONFIRMED + FAILED in sweeper.
        if (booking.status === 'CONFIRMED' && booking.refundStatus === 'FAILED') {
          await tx.updateBookingRefundSchedule({
            bookingId: booking.id,
            nextRetryAt: null,
            lastError: booking.lastRefundError,
            now,
          });
          return null;
        }

        if (booking.refundStatus === 'PENDING') {
          const requestedMs = booking.refundRequestedAt
            ? Date.parse(booking.refundRequestedAt)
            : now.getTime();
          if (now.getTime() - requestedMs > refundSlaMs) {
            await tx.markBookingRefundManualReview({
              bookingId: booking.id,
              errorCode: 'REFUND_SLA_EXCEEDED',
              now,
            });
            return null;
          }

          await tx.updateBookingRefundSchedule({
            bookingId: booking.id,
            nextRetryAt: new Date(now.getTime() + RETRY_STEP_DELAY_MS),
            lastError: booking.lastRefundError,
            now,
          });

          return {
            bookingId: booking.id,
            bookingCode: booking.bookingCode,
            paymentId: booking.paymentId,
            amountVnd: booking.totalVnd,
            attempt: booking.refundAttempt,
            reason: booking.refundReason ?? 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
          };
        }

        if (
          booking.refundStatus === 'FAILED' &&
          (booking.status === 'EXPIRED' || booking.status === 'PAYMENT_FAILED')
        ) {
          if (booking.refundAttempt >= maxLateRefundAttempts) {
            await tx.markBookingRefundManualReview({
              bookingId: booking.id,
              errorCode: 'REFUND_MAX_RETRIES_EXCEEDED',
              now,
            });
            return null;
          }

          const nextAttempt = booking.refundAttempt + 1;
          const claimed = await tx.claimLateBookingRefund({
            bookingId: booking.id,
            refundAttempt: nextAttempt,
            nextRetryAt: new Date(now.getTime() + RETRY_STEP_DELAY_MS),
            now,
          });
          return {
            bookingId: claimed.id,
            bookingCode: claimed.bookingCode,
            paymentId: claimed.paymentId,
            amountVnd: claimed.totalVnd,
            attempt: claimed.refundAttempt,
            reason: claimed.refundReason ?? 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
          };
        }

        return null;
      });

      if (action) {
        await refundService.executeRefundAttempt(action);
        processedCount += 1;
      }
    }

    return processedCount;
  }

  async function processNotificationRetries() {
    const candidateIds = await store.findNotificationRetryCandidateIds(batchLimit);
    let processedCount = 0;

    for (const bookingId of candidateIds) {
      let eligible = false;
      try {
        const claimed = await store.withTransaction(async (tx) => {
          const booking = await tx.lockBookingForUpdate(bookingId);
          if (!booking || !booking.notificationNextRetryAt) return { skip: true };

          const now = await tx.getClock();
          if (Date.parse(booking.notificationNextRetryAt) > now.getTime()) return { skip: true };
          if (
            booking.status !== 'CONFIRMED' ||
            ['QUEUED', 'SENT'].includes(booking.notificationStatus)
          ) {
            return { skip: true };
          }

          const retryDeadlineMs = retryScheduleMs
            ? computeBookingNotifyDeadlineMs(booking.confirmedAt)
            : null;
          if (retryScheduleMs && (retryDeadlineMs === null || now.getTime() >= retryDeadlineMs)) {
            await tx.updateBookingNotificationState({
              bookingId: booking.id,
              notificationStatus: 'FAILED',
              notificationRetryCount: booking.notificationRetryCount,
              notificationNextRetryAt: null,
              notificationId: booking.notificationId,
              now,
            });
            return { skip: true };
          }

          if (booking.notificationRetryCount >= effectiveMaxRetries) {
            await tx.updateBookingNotificationState({
              bookingId: booking.id,
              notificationStatus: 'FAILED',
              notificationRetryCount: booking.notificationRetryCount,
              notificationNextRetryAt: null,
              notificationId: booking.notificationId,
              now,
            });
            return { skip: true };
          }

          return { skip: false };
        });

        if (claimed.skip) continue;
        eligible = true;

        const snapshot = await store.withTransaction((tx) =>
          tx.readBookingTicketEmailSnapshot(bookingId),
        );
        if (!snapshot) {
          throw new Error('Missing booking ticket email snapshot');
        }

        const emailRequest = buildBookingTicketsEmailRequest({
          snapshot,
          qrSecrets,
          qrSecret,
          qrKeyVersion,
        });
        const ack = await notificationClient.sendBookingTicketsEmail(emailRequest, {
          idempotencyKey: `notify:booking-confirmed:${bookingId}`,
        });
        if (!isValidNotificationAck(ack)) {
          throw new Error('Invalid notification acknowledgement');
        }
        await store.withTransaction(async (tx) => {
          const booking = await tx.lockBookingForUpdate(bookingId);
          if (
            !booking ||
            booking.status !== 'CONFIRMED' ||
            !['NONE', 'FAILED'].includes(booking.notificationStatus)
          ) {
            return;
          }
          const now = await tx.getClock();
          await tx.updateBookingNotificationState({
            bookingId: booking.id,
            notificationStatus: 'QUEUED',
            notificationRetryCount: booking.notificationRetryCount,
            notificationNextRetryAt: null,
            notificationId: ack.notificationId,
            now,
          });
        });
      } catch (error) {
        if (!eligible) continue;
        await store
          .withTransaction(async (tx) => {
            const booking = await tx.lockBookingForUpdate(bookingId);
            if (
              !booking ||
              booking.status !== 'CONFIRMED' ||
              !['NONE', 'FAILED'].includes(booking.notificationStatus)
            ) {
              return;
            }
            const now = await tx.getClock();
            const nextRetries = booking.notificationRetryCount + 1;
            const decision = classifyNotificationDeliveryFailure(error, {
              retryCount: nextRetries,
              maxNotifyRetries,
              now,
              retryScheduleMs,
              deadlineMs: retryScheduleMs
                ? computeBookingNotifyDeadlineMs(booking.confirmedAt)
                : null,
              requireDeadline: Boolean(retryScheduleMs),
            });
            await tx.updateBookingNotificationState({
              bookingId: booking.id,
              notificationStatus: 'FAILED',
              notificationRetryCount: nextRetries,
              notificationNextRetryAt: decision.nextRetryAt,
              notificationId: booking.notificationId,
              now,
            });
          })
          .catch(() => {});
      }

      processedCount += 1;
    }

    return processedCount;
  }

  async function runCycle() {
    const expiredBookings = await expirePendingBookings();
    const expiredHolds = await expireActiveSeatHolds();
    const refundRetries = await processRefundRetries();
    const notifyRetries = await processNotificationRetries();
    await dispatchRefundEmail?.({ limit: batchLimit });
    return { expiredBookings, expiredHolds, refundRetries, notifyRetries };
  }

  return {
    expirePendingBookings,
    expireActiveSeatHolds,
    processRefundRetries,
    processNotificationRetries,
    runCycle,
  };
}
