import { sandboxPaymentUrl } from '../payment-result/index.js';
import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';

export const bookingCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CBK[A-Z0-9]{4,13}$/, 'Mã đặt chỗ không hợp lệ (bắt đầu bằng CBK).');

export const bookingLookupQueryKeys = {
  all: ['booking'],
  detail: (bookingCode) => ['booking', bookingCode],
};

export function fetchPublicBooking(bookingCode, { signal } = {}) {
  return apiRequest(`/bookings/${encodeURIComponent(bookingCode)}`, {
    method: 'GET',
    signal,
    cache: 'no-store',
  });
}

export function cancelBookingRequest(bookingCode, { accessToken, email } = {}) {
  const body = accessToken
    ? {}
    : {
        email: String(email ?? '')
          .trim()
          .toLowerCase(),
      };
  return apiRequest(`/bookings/${encodeURIComponent(bookingCode)}/cancel`, {
    method: 'POST',
    accessToken,
    body,
  });
}

export function resendBookingEmailRequest(bookingCode, { accessToken, email } = {}) {
  const body = accessToken
    ? {}
    : {
        email: String(email ?? '')
          .trim()
          .toLowerCase(),
      };
  return apiRequest(`/bookings/${encodeURIComponent(bookingCode)}/resend-email`, {
    method: 'POST',
    accessToken,
    body,
  });
}

export function getSafePaymentContinuation(paymentUrl, bookingCode) {
  const sandboxUrl = sandboxPaymentUrl(paymentUrl, bookingCode);
  if (sandboxUrl) return sandboxUrl;
  if (!paymentUrl || typeof paymentUrl !== 'string' || !URL.canParse(paymentUrl)) return null;
  const parsed = new URL(paymentUrl);
  const paymentId = parsed.searchParams.get('paymentId');
  if (
    ['http:', 'https:'].includes(parsed.protocol) &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname === '/payment/mock' &&
    parsed.searchParams.getAll('paymentId').length === 1 &&
    typeof paymentId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentId) &&
    parsed.origin === window.location.origin
  ) {
    return `/payment/mock?paymentId=${encodeURIComponent(paymentId)}`;
  }
  return null;
}
