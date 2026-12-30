import { z } from 'zod';

export function matchesKey(code, key) {
  if (typeof key !== 'string') return false;
  const [ns, type, id, ...tail] = key.split(':');
  if (ns !== 'notify' || !z.uuid().safeParse(id).success) return false;
  if (type === 'booking-resend')
    return code === 'BOOKING_TICKETS_QR' && tail.length === 1 && /^[1-9]\d*$/.test(tail[0]);
  return (
    !tail.length &&
    type ===
      {
        VERIFY_EMAIL: 'verify-email',
        PASSWORD_RESET: 'password-reset',
        BOOKING_TICKETS_QR: 'booking-confirmed',
        BOOKING_CANCELLED: 'booking-cancelled',
        LATE_PAYMENT_REFUNDED: 'late-refund',
        REFUND_REJECTED: 'refund-rejected',
        CANCELLATION_RECEIVED: 'cancellation-received',
      }[code]
  );
}
