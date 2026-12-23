import { DomainError } from './errors.js';
import { deriveQrToken, hashQrToken } from './crypto.js';

const BASE_NOTIFY_BACKOFF_MS = 60_000;
const MAX_NOTIFY_BACKOFF_MS = 30 * 60_000;
const DEFAULT_MAX_NOTIFY_RETRIES = 5;

export function resolveQrSecret({ qrSecrets, qrSecret, keyVersion = 1, defaultKeyVersion = 1 }) {
  let candidate;
  if (qrSecrets instanceof Map) {
    candidate = qrSecrets.get(keyVersion) ?? qrSecrets.get(String(keyVersion));
  } else if (qrSecrets && typeof qrSecrets === 'object') {
    candidate = qrSecrets[keyVersion] ?? qrSecrets[String(keyVersion)];
  } else if (defaultKeyVersion == null || Number(keyVersion) === Number(defaultKeyVersion)) {
    candidate = qrSecret;
  }

  if (typeof candidate !== 'string' || candidate.length < 16) {
    throw new DomainError(
      503,
      'QR_SIGNING_UNAVAILABLE',
      'QR signing secret is unavailable for requested ticket key version',
    );
  }
  return candidate;
}

export function isValidNotificationAck(ack) {
  return Boolean(
    ack &&
    typeof ack === 'object' &&
    typeof ack.notificationId === 'string' &&
    ack.notificationId.length > 0 &&
    ['QUEUED', 'SENT'].includes(ack.status),
  );
}

export function parseRetryAfterMs(error, nowMs = Date.now()) {
  if (!error || typeof error !== 'object') return null;

  if (Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
    return error.retryAfterMs;
  }
  if (Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds >= 0) {
    return error.retryAfterSeconds * 1000;
  }

  const headerValue =
    error.retryAfter ??
    (typeof error.headers?.get === 'function'
      ? error.headers.get('retry-after')
      : (error.headers?.['retry-after'] ?? error.headers?.['Retry-After'])) ??
    (typeof error.response?.headers?.get === 'function'
      ? error.response.headers.get('retry-after')
      : (error.response?.headers?.['retry-after'] ?? error.response?.headers?.['Retry-After']));

  if (headerValue == null) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(Number(trimmed) * 1000);
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, targetMs - nowMs);
  }

  return null;
}

export function classifyNotificationDeliveryFailure(
  error,
  { retryCount = 0, maxNotifyRetries = DEFAULT_MAX_NOTIFY_RETRIES, now = new Date() } = {},
) {
  const rawStatus = error?.status ?? error?.statusCode ?? error?.response?.status;
  const status =
    rawStatus !== undefined && rawStatus !== null && Number.isInteger(Number(rawStatus))
      ? Number(rawStatus)
      : null;

  const isPermanent4xx =
    status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
  if (isPermanent4xx || retryCount >= maxNotifyRetries) {
    return {
      permanent: isPermanent4xx,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    };
  }

  const expBackoffMs = Math.min(
    BASE_NOTIFY_BACKOFF_MS * 2 ** Math.max(0, retryCount),
    MAX_NOTIFY_BACKOFF_MS,
  );
  const retryAfterMs = parseRetryAfterMs(error, now.getTime());
  const rawDelayMs = retryAfterMs !== null ? Math.max(expBackoffMs, retryAfterMs) : expBackoffMs;
  const delayMs = Math.min(Math.max(0, rawDelayMs), MAX_NOTIFY_BACKOFF_MS);

  return {
    permanent: false,
    terminal: false,
    nextRetryAt: new Date(now.getTime() + delayMs),
    delayMs,
  };
}

export function buildBookingTicketsEmailRequest({
  snapshot,
  qrSecrets,
  qrSecret,
  qrKeyVersion = 1,
}) {
  if (
    !snapshot ||
    !snapshot.bookingCode ||
    !snapshot.recipientEmail ||
    !snapshot.recipientName ||
    !snapshot.movieTitle ||
    !snapshot.cinemaName ||
    !snapshot.roomName ||
    !snapshot.showtimeStartIso ||
    !Array.isArray(snapshot.seats) ||
    snapshot.seats.length === 0 ||
    !Array.isArray(snapshot.tickets) ||
    snapshot.tickets.length === 0
  ) {
    throw new DomainError(
      500,
      'INTERNAL_ERROR',
      'Incomplete booking ticket snapshot for email notification',
    );
  }

  const tickets = snapshot.tickets.map((ticket) => {
    const version = Number(ticket.qrKeyVersion ?? qrKeyVersion ?? 1);
    const secret = resolveQrSecret({
      qrSecrets,
      qrSecret,
      keyVersion: version,
      defaultKeyVersion: qrKeyVersion,
    });
    const qrToken = ticket.qrToken ?? deriveQrToken(ticket.id ?? ticket.ticketId, version, secret);
    if (!ticket.qrTokenHash || hashQrToken(qrToken) !== ticket.qrTokenHash) {
      throw new DomainError(
        503,
        'QR_SIGNING_UNAVAILABLE',
        'QR signing key mismatch or unavailable for ticket verification',
      );
    }
    return {
      ticketCode: ticket.ticketCode,
      seatCode: ticket.seatCode,
      qrToken,
    };
  });

  return {
    templateCode: 'BOOKING_TICKETS_QR',
    recipientEmail: snapshot.recipientEmail,
    recipientName: snapshot.recipientName,
    payload: {
      bookingCode: snapshot.bookingCode,
      movieTitle: snapshot.movieTitle,
      cinemaName: snapshot.cinemaName,
      roomName: snapshot.roomName,
      showtimeStartIso: snapshot.showtimeStartIso,
      seats: [...snapshot.seats],
      combos: (snapshot.combos ?? []).map((combo) => ({
        name: combo.name,
        quantity: combo.quantity,
      })),
      totalVnd: snapshot.totalVnd,
      tickets,
    },
  };
}
