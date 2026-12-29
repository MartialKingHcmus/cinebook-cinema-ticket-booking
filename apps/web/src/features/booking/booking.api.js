import { apiRequest } from '../../lib/api-client.js';

const baseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api/v1';

export const bookingQueryKeys = {
  all: ['booking'],
  showtimeSeats: (showtimeId) => ['showtimeSeats', showtimeId],
  activeCombos: () => ['combos', { status: 'ACTIVE', pageSize: 100 }],
  paymentOptions: () => ['booking', 'payment-options'],
  detail: (bookingCode) => ['booking', bookingCode],
};

export function createIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function fetchShowtimeSeats(showtimeId, { accessToken, ifNoneMatch, signal } = {}) {
  const response = await fetch(`${baseUrl}/showtimes/${encodeURIComponent(showtimeId)}/seats`, {
    method: 'GET',
    credentials: 'include',
    signal,
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {}),
    },
  });

  if (response.status === 304) {
    return {
      notModified: true,
      etag: response.headers?.get?.('ETag') ?? ifNoneMatch ?? null,
    };
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(payload?.error?.message || 'Không thể tải sơ đồ ghế.'), {
      status: response.status,
      code: payload?.error?.code,
      details: payload?.error?.details,
      requestId: payload?.error?.requestId,
    });
  }

  return {
    notModified: false,
    etag: response.headers?.get?.('ETag') ?? null,
    data: payload?.data ?? null,
  };
}

export function createSeatHold(
  showtimeId,
  { seatIds, replaceHoldId, replaceHoldToken },
  { accessToken, idempotencyKey } = {},
) {
  const body = { seatIds };
  if (replaceHoldId && replaceHoldToken) {
    body.replaceHoldId = replaceHoldId;
    body.replaceHoldToken = replaceHoldToken;
  }

  return apiRequest(`/showtimes/${encodeURIComponent(showtimeId)}/seat-holds`, {
    method: 'POST',
    accessToken,
    body,
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
  });
}

export function releaseSeatHold(holdId, { accessToken, holdToken } = {}) {
  return apiRequest(`/seat-holds/${encodeURIComponent(holdId)}`, {
    method: 'DELETE',
    accessToken,
    headers: holdToken ? { 'X-Hold-Token': holdToken } : {},
  });
}

export function fetchActiveCombos({ signal } = {}) {
  return apiRequest('/combos?status=ACTIVE&pageSize=100', {
    method: 'GET',
    signal,
  });
}

export function fetchPaymentOptions({ signal } = {}) {
  return apiRequest('/bookings/payment-options', {
    method: 'GET',
    signal,
  });
}

export function createBooking(
  { holdId, acceptedTotalVnd, comboItems = [], contact, paymentProvider },
  { accessToken, holdToken, idempotencyKey } = {},
) {
  const body = {
    holdId,
    acceptedTotalVnd,
    comboItems,
    ...(contact ? { contact } : {}),
    ...(paymentProvider ? { paymentProvider } : {}),
  };

  return apiRequest('/bookings', {
    method: 'POST',
    accessToken,
    body,
    headers: {
      'Idempotency-Key': idempotencyKey,
      ...(holdToken ? { 'X-Hold-Token': holdToken } : {}),
    },
  });
}
