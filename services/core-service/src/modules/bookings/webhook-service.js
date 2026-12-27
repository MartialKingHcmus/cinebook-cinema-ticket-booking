import { randomUUID } from 'node:crypto';
import { DomainError } from './errors.js';
import { generateTicketCode, hashQrToken, verifyWebhookSignature } from './crypto.js';
import {
  buildBookingTicketsEmailRequest,
  classifyNotificationDeliveryFailure,
  computeBookingNotifyDeadlineMs,
  GOV_D09_RETRY_DELAYS_MS,
  isValidNotificationAck,
  resolveQrSecret,
} from './notification-payload.js';
import { deriveQrToken } from './crypto.js';
import { paymentWebhookBodySchema } from './schemas.js';

class AnomalyRollbackSignal extends Error {
  constructor(anomaly) {
    super(anomaly.code);
    this.anomaly = anomaly;
  }
}

export function createWebhookService({
  store,
  webhookSecret,
  qrSecret,
  qrSecrets,
  qrKeyVersion = 1,
  maxNotifyRetries = 5,
  notifyPolicy = 'legacy',
  availabilityBus = null,
  onAsyncRefundNeeded = async () => {},
  onSendBookingTicketsEmail = async () => {},
  onOpsAlert = () => {},
}) {
  const retryScheduleMs = notifyPolicy === 'gov-d09' ? GOV_D09_RETRY_DELAYS_MS : null;
  async function handlePaymentEvent({ rawBody, headers, nowSeconds }) {
    const normalizedHeaders = Object.fromEntries(
      Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );

    verifyWebhookSignature({
      rawBody,
      timestampHeader: normalizedHeaders['x-webhook-timestamp'],
      eventIdHeader: normalizedHeaders['x-webhook-event-id'],
      signatureHeader: normalizedHeaders['x-webhook-signature'],
      webhookSecret,
      nowSeconds,
    });

    let parsedJson;
    try {
      const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new DomainError(400, 'INVALID_REQUEST', 'Invalid JSON webhook body');
    }

    const parsedBody = paymentWebhookBodySchema.safeParse(parsedJson);
    if (!parsedBody.success) {
      throw new DomainError(422, 'VALIDATION_ERROR', 'Invalid webhook payload', {
        issues: parsedBody.error.issues.map((i) => ({
          path: i.path.join('.') || 'root',
          issue: i.message,
        })),
      });
    }

    const event = parsedBody.data;
    if (normalizedHeaders['x-webhook-event-id'] !== event.eventId) {
      throw new DomainError(
        422,
        'VALIDATION_ERROR',
        'X-Webhook-Event-Id header must match body.eventId',
      );
    }

    let outcome;
    try {
      outcome = await store.withTransaction(async (tx) => {
        const unlocked = await tx.findBookingSummaryByCodeUnlocked(event.bookingReference);
        if (!unlocked) {
          throw new AnomalyRollbackSignal({
            status: 404,
            code: 'BOOKING_NOT_FOUND',
            message: 'Booking not found for webhook reference',
            bookingId: null,
          });
        }

        const seatIds = [...unlocked.seatIds].sort();
        const showtimeSeats = await tx.lockShowtimeSeats(unlocked.showtimeId, seatIds);
        await tx.lockHoldForUpdate(unlocked.holdId);
        const booking = await tx.lockBookingForUpdate(unlocked.id);
        await tx.lockTicketsByBookingForUpdate(unlocked.id);

        const insertedWebhook = await tx.insertWebhookEventIfNew({
          eventId: event.eventId,
          bookingId: booking.id,
          paymentId: event.paymentId,
          bookingReference: event.bookingReference,
          amountVnd: event.amountVnd,
          eventType: event.eventType,
          payload: event,
        });

        if (!insertedWebhook) {
          return {
            duplicate: true,
            bookingStatus: booking.status,
            eventId: event.eventId,
          };
        }

        if (booking.paymentId && booking.paymentId !== event.paymentId) {
          throw new AnomalyRollbackSignal({
            status: 422,
            code: 'PAYMENT_ID_MISMATCH',
            message: 'Webhook paymentId does not match booking paymentId',
            bookingId: booking.id,
            refundReason: 'PAYMENT_ID_MISMATCH',
            expectedPaymentId: booking.paymentId,
          });
        }

        const now = await tx.getClock();

        if (event.status === 'SUCCEEDED' && event.amountVnd !== booking.totalVnd) {
          throw new AnomalyRollbackSignal({
            status: 422,
            code: 'AMOUNT_MISMATCH',
            message: 'Payment amount does not match booking total',
            bookingId: booking.id,
            refundReason: 'AMOUNT_MISMATCH',
            expectedAmountVnd: booking.totalVnd,
            actualAmountVnd: event.amountVnd,
          });
        }

        if (!booking.paymentId) {
          await tx.backfillBookingPaymentCoalesce({
            bookingId: booking.id,
            paymentId: event.paymentId,
            paymentUrl: booking.paymentUrl,
          });
        }

        // Different eventId with same paymentId after already processed -> idempotent 200
        if (
          event.status === 'SUCCEEDED' &&
          (booking.status === 'CONFIRMED' ||
            booking.status === 'CANCELLED' ||
            ['PENDING', 'SUCCEEDED', 'MANUAL_REVIEW'].includes(booking.refundStatus))
        ) {
          await tx.insertBookingEvent({
            bookingId: booking.id,
            ticketId: null,
            eventType: 'WEBHOOK_DUPLICATE_BY_PAYMENT_ID',
            payload: { eventId: event.eventId, paymentId: event.paymentId },
            createdAt: now,
          });
          return {
            duplicate: true,
            bookingStatus: booking.status,
            eventId: event.eventId,
          };
        }

        if (booking.status === 'CONFIRMED' || booking.status === 'CANCELLED') {
          // Out-of-order FAILED event: fail-closed, do not downgrade status.
          await tx.insertBookingEvent({
            bookingId: booking.id,
            ticketId: null,
            eventType: 'WEBHOOK_IGNORED_OUT_OF_ORDER',
            payload: { eventId: event.eventId, eventType: event.eventType, status: booking.status },
            createdAt: now,
          });
          return {
            duplicate: false,
            bookingStatus: booking.status,
            eventId: event.eventId,
          };
        }

        if (event.status === 'FAILED') {
          await tx.markBookingPaymentFailedAndReleaseSeatsCas({
            bookingId: booking.id,
            holdId: booking.holdId,
            showtimeId: booking.showtimeId,
            seatIds,
            now,
          });
          return {
            duplicate: false,
            bookingStatus: 'PAYMENT_FAILED',
            eventId: event.eventId,
            changedEvent: {
              showtimeId: booking.showtimeId,
              reason: 'PAYMENT_FAILED',
              seatIds,
              occurredAt: now,
            },
          };
        }

        // event.status === 'SUCCEEDED'
        const seatById = new Map(showtimeSeats.map((s) => [s.seatId, s]));
        const allSeatsStillHeldByHold = seatIds.every((id) => {
          const seat = seatById.get(id);
          return seat && seat.status === 'HELD' && seat.currentHoldId === booking.holdId;
        });
        const isWithinHoldWindow = Date.parse(booking.expiresAt) > now.getTime();

        if (booking.status === 'PENDING_PAYMENT' && isWithinHoldWindow && allSeatsStillHeldByHold) {
          const activeQrSecret = resolveQrSecret({
            qrSecrets,
            qrSecret,
            keyVersion: qrKeyVersion,
            defaultKeyVersion: qrKeyVersion,
          });
          const ticketsToCreate = booking.seatLines.map((line) => {
            const ticketId = randomUUID();
            const qrToken = deriveQrToken(ticketId, qrKeyVersion, activeQrSecret);
            return {
              id: ticketId,
              bookingId: booking.id,
              bookingSeatId: line.id,
              showtimeId: booking.showtimeId,
              ticketCode: generateTicketCode(),
              seatCode: line.seatCode,
              qrToken,
              qrTokenHash: hashQrToken(qrToken),
              qrKeyVersion,
            };
          });

          const initialDelayMs = retryScheduleMs ? retryScheduleMs[0] : 60_000;
          const notifyRetryAt = new Date(now.getTime() + initialDelayMs);
          await tx.confirmBookingBookSeatsAndIssueTickets({
            bookingId: booking.id,
            showtimeId: booking.showtimeId,
            seatIds,
            tickets: ticketsToCreate,
            notificationNextRetryAt: notifyRetryAt,
            now,
          });

          const snapshot =
            typeof tx.buildInitialBookingTicketEmailSnapshot === 'function'
              ? await tx.buildInitialBookingTicketEmailSnapshot(booking.id)
              : await tx.readBookingTicketEmailSnapshot(booking.id);
          const hasValidRecipient =
            Boolean(snapshot) &&
            typeof snapshot.recipientEmail === 'string' &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(snapshot.recipientEmail.trim()) &&
            typeof snapshot.recipientName === 'string' &&
            snapshot.recipientName.trim().length > 0 &&
            Array.isArray(snapshot.tickets) &&
            snapshot.tickets.length > 0;

          if (hasValidRecipient && typeof tx.saveBookingTicketEmailSnapshot === 'function') {
            await tx.saveBookingTicketEmailSnapshot(booking.id, snapshot, now);
          }

          return {
            duplicate: false,
            bookingStatus: 'CONFIRMED',
            eventId: event.eventId,
            changedEvent: {
              showtimeId: booking.showtimeId,
              reason: 'BOOKING_CONFIRMED',
              seatIds,
              occurredAt: now,
            },
            emailNotificationJob: {
              bookingId: booking.id,
              snapshot: hasValidRecipient ? snapshot : null,
            },
          };
        }

        // Late SUCCEEDED (expired / seats stolen / already EXPIRED or PAYMENT_FAILED) -> Refund PENDING
        const nextBookingStatus = booking.status === 'PENDING_PAYMENT' ? 'EXPIRED' : booking.status;
        const nextAttempt = (booking.refundAttempt ?? 0) + 1;
        const nextRetryAt = new Date(now.getTime() + 20_000);

        await tx.markLatePaymentRefundPending({
          bookingId: booking.id,
          holdId: booking.holdId,
          showtimeId: booking.showtimeId,
          seatIds,
          wasPendingPayment: booking.status === 'PENDING_PAYMENT',
          nextBookingStatus,
          refundAttempt: nextAttempt,
          refundNextRetryAt: nextRetryAt,
          now,
        });

        return {
          duplicate: false,
          bookingStatus: nextBookingStatus,
          eventId: event.eventId,
          changedEvent:
            booking.status === 'PENDING_PAYMENT'
              ? {
                  showtimeId: booking.showtimeId,
                  reason: 'HOLD_EXPIRED',
                  seatIds,
                  occurredAt: now,
                }
              : null,
          asyncRefundJob: {
            bookingId: booking.id,
            bookingCode: booking.bookingCode,
            paymentId: event.paymentId,
            amountVnd: booking.totalVnd,
            attempt: nextAttempt,
            reason: 'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
          },
        };
      });
    } catch (error) {
      if (error instanceof AnomalyRollbackSignal) {
        const { anomaly } = error;
        // Separate transaction AFTER main transaction rolled back and released locks.
        await store.withTransaction(async (tx) => {
          const now = await tx.getClock();
          await tx.insertWebhookEventIfNew({
            eventId: event.eventId,
            bookingId: anomaly.bookingId,
            paymentId: event.paymentId,
            bookingReference: event.bookingReference,
            amountVnd: event.amountVnd,
            eventType: event.eventType,
            payload: event,
          });
          if (anomaly.bookingId) {
            await tx.flagBookingManualReviewAnomaly({
              bookingId: anomaly.bookingId,
              refundReason: anomaly.refundReason,
              refundAmountVnd: event.status === 'SUCCEEDED' ? event.amountVnd : null,
              lastError: anomaly.code,
              now,
            });
          }
          await tx.insertBookingEvent({
            bookingId: anomaly.bookingId,
            ticketId: null,
            eventType: `WEBHOOK_${anomaly.code}`,
            payload: {
              eventId: event.eventId,
              paymentId: event.paymentId,
              bookingReference: event.bookingReference,
              amountVnd: event.amountVnd,
              ...(anomaly.expectedAmountVnd !== undefined
                ? { expectedAmountVnd: anomaly.expectedAmountVnd }
                : {}),
              ...(anomaly.expectedPaymentId !== undefined
                ? { expectedPaymentId: anomaly.expectedPaymentId }
                : {}),
            },
            createdAt: now,
          });
        });

        onOpsAlert(anomaly);

        if (anomaly.code === 'AMOUNT_MISMATCH') {
          throw new DomainError(422, 'AMOUNT_MISMATCH', anomaly.message, {
            bookingReference: event.bookingReference,
            expectedAmountVnd: anomaly.expectedAmountVnd,
            actualAmountVnd: anomaly.actualAmountVnd,
          });
        }
        throw new DomainError(anomaly.status, anomaly.code, anomaly.message);
      }
      throw error;
    }

    if (outcome.changedEvent) {
      try {
        availabilityBus?.publishSeatAvailabilityChanged(outcome.changedEvent);
      } catch (err) {
        onOpsAlert({
          code: 'SEAT_AVAILABILITY_PUBLISH_FAILED',
          message: 'Post-commit seat availability notification failed',
          showtimeId: outcome.changedEvent.showtimeId,
          reason: outcome.changedEvent.reason,
          errorMessage: err?.message,
        });
      }
    }

    if (outcome.emailNotificationJob) {
      if (!outcome.emailNotificationJob.snapshot) {
        await store
          .withTransaction(async (tx) => {
            const lockedBooking = await tx.lockBookingForUpdate(
              outcome.emailNotificationJob.bookingId,
            );
            if (
              !lockedBooking ||
              lockedBooking.status !== 'CONFIRMED' ||
              !['NONE', 'FAILED'].includes(lockedBooking.notificationStatus)
            ) {
              return;
            }
            const now = await tx.getClock();
            await tx.updateBookingNotificationState({
              bookingId: lockedBooking.id,
              notificationStatus: 'FAILED',
              notificationRetryCount: lockedBooking.notificationRetryCount,
              notificationNextRetryAt: null,
              notificationId: lockedBooking.notificationId ?? null,
              now,
            });
          })
          .catch(() => {});
        try {
          onOpsAlert({
            code: 'BOOKING_EMAIL_SNAPSHOT_INVALID',
            bookingId: outcome.emailNotificationJob.bookingId,
            errorCode: 'INVALID_RECIPIENT_OR_SNAPSHOT',
          });
        } catch {
          // Non-blocking alert hook
        }
      } else {
        try {
          const emailRequest = buildBookingTicketsEmailRequest({
            snapshot: outcome.emailNotificationJob.snapshot,
            qrSecrets,
            qrSecret,
            qrKeyVersion,
          });
          const ack = await Promise.resolve(
            onSendBookingTicketsEmail(emailRequest, {
              bookingId: outcome.emailNotificationJob.bookingId,
              idempotencyKey: `notify:booking-confirmed:${outcome.emailNotificationJob.bookingId}`,
            }),
          );
          if (isValidNotificationAck(ack)) {
            await store
              .withTransaction(async (tx) => {
                const lockedBooking = await tx.lockBookingForUpdate(
                  outcome.emailNotificationJob.bookingId,
                );
                if (
                  !lockedBooking ||
                  lockedBooking.status !== 'CONFIRMED' ||
                  !['NONE', 'FAILED'].includes(lockedBooking.notificationStatus)
                ) {
                  return;
                }
                const now = await tx.getClock();
                await tx.updateBookingNotificationState({
                  bookingId: lockedBooking.id,
                  notificationStatus: 'QUEUED',
                  notificationRetryCount: lockedBooking.notificationRetryCount,
                  notificationNextRetryAt: null,
                  notificationId: ack.notificationId,
                  now,
                });
              })
              .catch(() => {});
          } else {
            await store
              .withTransaction(async (tx) => {
                const lockedBooking = await tx.lockBookingForUpdate(
                  outcome.emailNotificationJob.bookingId,
                );
                if (
                  !lockedBooking ||
                  lockedBooking.status !== 'CONFIRMED' ||
                  !['NONE', 'FAILED'].includes(lockedBooking.notificationStatus)
                ) {
                  return;
                }
                const now = await tx.getClock();
                const decision = classifyNotificationDeliveryFailure(
                  new Error('Invalid notification acknowledgement'),
                  {
                    retryCount: lockedBooking.notificationRetryCount,
                    maxNotifyRetries,
                    now,
                    retryScheduleMs,
                    deadlineMs: retryScheduleMs
                      ? computeBookingNotifyDeadlineMs(lockedBooking.confirmedAt)
                      : null,
                    requireDeadline: Boolean(retryScheduleMs),
                  },
                );
                await tx.updateBookingNotificationState({
                  bookingId: lockedBooking.id,
                  notificationStatus: decision.terminal
                    ? 'FAILED'
                    : lockedBooking.notificationStatus,
                  notificationRetryCount: lockedBooking.notificationRetryCount,
                  notificationNextRetryAt: decision.nextRetryAt,
                  notificationId: lockedBooking.notificationId,
                  now,
                });
              })
              .catch(() => {});
          }
        } catch (error) {
          await store
            .withTransaction(async (tx) => {
              const lockedBooking = await tx.lockBookingForUpdate(
                outcome.emailNotificationJob.bookingId,
              );
              if (
                !lockedBooking ||
                lockedBooking.status !== 'CONFIRMED' ||
                !['NONE', 'FAILED'].includes(lockedBooking.notificationStatus)
              ) {
                return;
              }
              const now = await tx.getClock();
              const decision = classifyNotificationDeliveryFailure(error, {
                retryCount: lockedBooking.notificationRetryCount,
                maxNotifyRetries,
                now,
                retryScheduleMs,
                deadlineMs: retryScheduleMs
                  ? computeBookingNotifyDeadlineMs(lockedBooking.confirmedAt)
                  : null,
                requireDeadline: Boolean(retryScheduleMs),
              });
              await tx.updateBookingNotificationState({
                bookingId: lockedBooking.id,
                notificationStatus: decision.terminal ? 'FAILED' : lockedBooking.notificationStatus,
                notificationRetryCount: lockedBooking.notificationRetryCount,
                notificationNextRetryAt: decision.nextRetryAt,
                notificationId: lockedBooking.notificationId,
                now,
              });
            })
            .catch(() => {});
        }
      }
    }

    if (outcome.asyncRefundJob) {
      const refundJob = outcome.asyncRefundJob;
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => onAsyncRefundNeeded(refundJob))
          .catch((error) => {
            onOpsAlert({
              code: 'ASYNC_REFUND_DISPATCH_FAILED',
              bookingId: refundJob.bookingId,
              errorCode: error?.code ?? 'INTERNAL_ERROR',
            });
          });
      });
    }

    return {
      received: true,
      eventId: outcome.eventId,
      bookingStatus: outcome.bookingStatus,
      duplicate: outcome.duplicate,
    };
  }

  return { handlePaymentEvent };
}
