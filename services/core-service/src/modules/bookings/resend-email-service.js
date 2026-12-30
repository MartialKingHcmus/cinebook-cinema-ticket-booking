import { DomainError } from './errors.js';
import { buildBookingTicketsEmailRequest, isValidNotificationAck } from './notification-payload.js';

const MAX_RESEND_COUNT = 5;

export function createResendEmailService({
  store,
  notificationClient,
  qrSecrets,
  qrSecret,
  qrKeyVersion = 1,
}) {
  async function resendBookingTicketsEmail({ bookingCode, userId = null, email = null }) {
    if (!notificationClient?.sendBookingTicketsEmail) {
      throw new DomainError(
        503,
        'SERVICE_UNAVAILABLE',
        'Notification service is temporarily unavailable',
      );
    }

    const prepared = await store.withTransaction(async (tx) => {
      const unlocked = await tx.findBookingSummaryByCodeUnlocked(bookingCode);
      if (!unlocked) {
        throw new DomainError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
      }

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

      const booking = await tx.lockBookingForUpdate(unlocked.id);
      if (!booking || booking.status !== 'CONFIRMED') {
        throw new DomainError(
          409,
          'BOOKING_NOT_CONFIRMED',
          'Booking ticket email can only be resent for confirmed bookings',
        );
      }

      if (booking.notificationResendCount >= MAX_RESEND_COUNT) {
        throw new DomainError(
          429,
          'RATE_LIMITED',
          'Maximum ticket email resend attempts reached for this booking',
        );
      }

      const snapshot = await tx.readBookingTicketEmailSnapshot(booking.id);
      if (!snapshot?.recipientEmail || !snapshot?.recipientName) {
        throw new DomainError(
          409,
          'BOOKING_PII_REDACTED',
          'Booking contact information is unavailable',
        );
      }

      const emailRequest = buildBookingTicketsEmailRequest({
        snapshot,
        qrSecrets,
        qrSecret,
        qrKeyVersion,
      });
      const now = await tx.getClock();
      const updated = await tx.incrementBookingNotificationResendCount({
        bookingId: booking.id,
        expectedCount: booking.notificationResendCount,
        now,
      });
      if (!updated) {
        throw new DomainError(409, 'INVALID_STATE', 'Please retry sending the ticket email');
      }

      return {
        bookingId: booking.id,
        bookingCode: booking.bookingCode,
        sequence: updated.notificationResendCount,
        emailRequest,
      };
    });

    const idempotencyKey = `notify:booking-resend:${prepared.bookingId}:${prepared.sequence}`;
    let ack;
    try {
      ack = await notificationClient.sendBookingTicketsEmail(prepared.emailRequest, {
        idempotencyKey,
      });
    } catch {
      throw new DomainError(
        503,
        'SERVICE_UNAVAILABLE',
        'Notification service is temporarily unavailable',
      );
    }

    if (!isValidNotificationAck(ack)) {
      throw new DomainError(
        503,
        'SERVICE_UNAVAILABLE',
        'Notification service returned an invalid acknowledgement',
      );
    }

    return {
      statusCode: 202,
      data: {
        bookingCode: prepared.bookingCode,
        notificationStatus: 'QUEUED',
      },
    };
  }

  return {
    resendBookingTicketsEmail,
  };
}
