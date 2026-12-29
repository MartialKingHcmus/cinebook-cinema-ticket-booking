import { DomainError } from './errors.js';
import { buildEmailQrImagePath, deriveQrToken, hashQrToken } from './crypto.js';

const BASE_NOTIFY_BACKOFF_MS = 60_000;
const MAX_NOTIFY_BACKOFF_MS = 30 * 60_000;
const DEFAULT_MAX_NOTIFY_RETRIES = 5;
const MAX_JS_DATE_MS = 8_640_000_000_000_000;

export const GOV_D09_RETRY_DELAYS_MS = Object.freeze([30_000, 60_000, 120_000, 240_000, 420_000]);
export const GOV_D09_BOOKING_DEADLINE_MS = 15 * 60_000;

export function computeBookingNotifyDeadlineMs(confirmedAt) {
  if (confirmedAt == null) return null;
  const confirmedMs =
    confirmedAt instanceof Date ? confirmedAt.getTime() : Date.parse(String(confirmedAt));
  if (!Number.isFinite(confirmedMs)) return null;
  return confirmedMs + GOV_D09_BOOKING_DEADLINE_MS;
}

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

  if (error.retryAfterInfo?.kind === 'unrepresentable') {
    return null;
  }
  if (
    error.retryAfterInfo?.kind === 'valid' &&
    Number.isFinite(error.retryAfterInfo.delayMs) &&
    error.retryAfterInfo.delayMs >= 0
  ) {
    return error.retryAfterInfo.delayMs;
  }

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
    const ms = Math.round(Number(trimmed) * 1000);
    return Number.isSafeInteger(ms) ? ms : null;
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, targetMs - nowMs);
  }

  return null;
}

export function classifyNotificationDeliveryFailure(
  error,
  {
    retryCount = 0,
    maxNotifyRetries = DEFAULT_MAX_NOTIFY_RETRIES,
    now = new Date(),
    retryScheduleMs = null,
    deadlineMs = null,
    confirmedAt = null,
    requireDeadline = Boolean(retryScheduleMs),
  } = {},
) {
  const rawStatus = error?.status ?? error?.statusCode ?? error?.response?.status;
  const status =
    rawStatus !== undefined && rawStatus !== null && Number.isInteger(Number(rawStatus))
      ? Number(rawStatus)
      : null;

  const isPermanent4xx =
    status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
  const effectiveMaxRetries = Array.isArray(retryScheduleMs)
    ? retryScheduleMs.length
    : maxNotifyRetries;
  if (isPermanent4xx || retryCount >= effectiveMaxRetries) {
    return {
      permanent: isPermanent4xx,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    };
  }

  if (error?.retryAfterInfo?.kind === 'unrepresentable') {
    return {
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    };
  }

  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const expBackoffMs = Array.isArray(retryScheduleMs)
    ? retryScheduleMs[Math.max(0, retryCount)]
    : Math.min(BASE_NOTIFY_BACKOFF_MS * 2 ** Math.max(0, retryCount), MAX_NOTIFY_BACKOFF_MS);
  const retryAfterMs = parseRetryAfterMs(error, nowMs);
  const delayMs = retryAfterMs !== null ? Math.max(expBackoffMs, retryAfterMs) : expBackoffMs;
  const nextRetryMs = nowMs + delayMs;
  const effectiveDeadlineMs =
    typeof deadlineMs === 'number' && Number.isFinite(deadlineMs)
      ? deadlineMs
      : computeBookingNotifyDeadlineMs(confirmedAt);

  if (requireDeadline && (effectiveDeadlineMs === null || !Number.isFinite(effectiveDeadlineMs))) {
    return {
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    };
  }

  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(delayMs) ||
    !Number.isFinite(nextRetryMs) ||
    Math.abs(nextRetryMs) > MAX_JS_DATE_MS ||
    (effectiveDeadlineMs !== null && nextRetryMs > effectiveDeadlineMs)
  ) {
    return {
      permanent: false,
      terminal: true,
      nextRetryAt: null,
      delayMs: null,
    };
  }

  return {
    permanent: false,
    terminal: false,
    nextRetryAt: new Date(nextRetryMs),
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

  const showtimeEndIso =
    typeof snapshot.showtimeEndIso === 'string' && snapshot.showtimeEndIso.trim()
      ? snapshot.showtimeEndIso.trim()
      : null;
  const posterUrl =
    typeof snapshot.posterUrl === 'string' && snapshot.posterUrl.trim()
      ? snapshot.posterUrl.trim()
      : null;
  const backdropUrl =
    typeof snapshot.backdropUrl === 'string' && snapshot.backdropUrl.trim()
      ? snapshot.backdropUrl.trim()
      : null;

  const tickets = snapshot.tickets.map((ticket) => {
    const version = Number(ticket.qrKeyVersion ?? qrKeyVersion ?? 1);
    const ticketId = ticket.id ?? ticket.ticketId;
    const secret = resolveQrSecret({
      qrSecrets,
      qrSecret,
      keyVersion: version,
      defaultKeyVersion: qrKeyVersion,
    });
    const qrToken = ticket.qrToken ?? deriveQrToken(ticketId, version, secret);
    if (!ticket.qrTokenHash || hashQrToken(qrToken) !== ticket.qrTokenHash) {
      throw new DomainError(
        503,
        'QR_SIGNING_UNAVAILABLE',
        'QR signing key mismatch or unavailable for ticket verification',
      );
    }
    const qrImagePath =
      ticketId && showtimeEndIso
        ? buildEmailQrImagePath(ticketId, showtimeEndIso, version, secret)
        : undefined;
    return {
      ticketCode: ticket.ticketCode,
      seatCode: ticket.seatCode,
      qrToken,
      ...(qrImagePath ? { qrImagePath } : {}),
    };
  });

  return {
    templateCode: 'BOOKING_TICKETS_QR',
    recipientEmail: snapshot.recipientEmail,
    recipientName: snapshot.recipientName,
    payload: {
      bookingCode: snapshot.bookingCode,
      movieTitle: snapshot.movieTitle,
      ...(posterUrl ? { posterUrl } : {}),
      ...(backdropUrl ? { backdropUrl } : {}),
      cinemaName: snapshot.cinemaName,
      roomName: snapshot.roomName,
      showtimeStartIso: snapshot.showtimeStartIso,
      ...(showtimeEndIso ? { showtimeEndIso } : {}),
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
