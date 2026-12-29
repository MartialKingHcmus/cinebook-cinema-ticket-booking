import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const GUEST_SESSION_COOKIE_NAME = 'cbk_guest_sid';
export const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const GUEST_QUOTA_LOCK_NAMESPACE = 40101;
const CUSTOMER_HOLD_LOCK_NAMESPACE = 40102;
const GUEST_SESSION_LOCK_NAMESPACE = 40103;
const SHOWTIME_HOLD_LOCK_NAMESPACE = 40104;
const GUEST_SESSION_DOMAIN_TAG = 'cinebook:guest-session:v1';
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertNonEmptySecret(secret, label) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error(`${label} must be a string with at least 16 characters`);
  }
}

function resolveGuestSessionSigningKey({ holdSecret, guestSessionSecret = null }) {
  if (guestSessionSecret !== null && guestSessionSecret !== undefined) {
    assertNonEmptySecret(guestSessionSecret, 'Guest session secret');
    return createHmac('sha256', guestSessionSecret).update(GUEST_SESSION_DOMAIN_TAG).digest();
  }
  assertNonEmptySecret(holdSecret, 'Hold secret');
  return createHmac('sha256', holdSecret).update(GUEST_SESSION_DOMAIN_TAG).digest();
}

export function normalizeClientIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return 'unknown';
  const trimmed = rawIp.trim();
  if (trimmed.startsWith('::ffff:')) return trimmed.slice(7);
  return trimmed;
}

export function hashClientIp(rawIp, pepper) {
  assertNonEmptySecret(pepper, 'IP hash pepper');
  const normalized = normalizeClientIp(rawIp);
  return createHash('sha256').update(`${pepper}:${normalized}`).digest('hex');
}

export function hashGuestSessionId(sessionId, pepper) {
  assertNonEmptySecret(pepper, 'IP hash pepper');
  if (typeof sessionId !== 'string' || !UUID_V4_REGEX.test(sessionId)) {
    throw new Error('Guest sessionId must be a valid UUIDv4');
  }
  return createHash('sha256')
    .update(`${pepper}:guest-session:${sessionId.toLowerCase()}`)
    .digest('hex');
}

export function computeGuestAdvisoryLockKey(clientIpHash) {
  const digest = createHash('sha256').update(String(clientIpHash)).digest();
  // pg_advisory_xact_lock(int4, int4) accepts signed 32-bit integers.
  const key = digest.readInt32BE(0);
  return { namespace: GUEST_QUOTA_LOCK_NAMESPACE, key };
}

export function computeGuestSessionAdvisoryLockKey(guestSessionHash) {
  const digest = createHash('sha256').update(String(guestSessionHash)).digest();
  const key = digest.readInt32BE(0);
  return { namespace: GUEST_SESSION_LOCK_NAMESPACE, key };
}

export function computeCustomerAdvisoryLockKey(userId, showtimeId) {
  const digest = createHash('sha256').update(`${userId}:${showtimeId}`).digest();
  const key = digest.readInt32BE(0);
  return { namespace: CUSTOMER_HOLD_LOCK_NAMESPACE, key };
}

export function computeShowtimeHoldAdvisoryLockKey(showtimeId) {
  const digest = createHash('sha256').update(String(showtimeId).toLowerCase()).digest();
  const key = digest.readInt32BE(0);
  return { namespace: SHOWTIME_HOLD_LOCK_NAMESPACE, key };
}

export function issueGuestSessionCookie({
  sessionId = randomUUID(),
  keyVersion = 1,
  now = new Date(),
  ttlMs = GUEST_SESSION_TTL_MS,
  holdSecret,
  guestSessionSecret = null,
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid clock timestamp for guest session');
  }
  if (!UUID_V4_REGEX.test(String(sessionId))) {
    throw new Error('Guest sessionId must be a valid UUIDv4');
  }
  const normalizedSid = String(sessionId).toLowerCase();
  const expiresAtMs = nowMs + ttlMs;
  const payload = `gsd_v${keyVersion}.${normalizedSid}.${expiresAtMs}`;
  const signingKey = resolveGuestSessionSigningKey({ holdSecret, guestSessionSecret });
  const signature = createHmac('sha256', signingKey).update(payload).digest('base64url');
  return {
    sessionId: normalizedSid,
    keyVersion,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    cookieValue: `${payload}.${signature}`,
  };
}

export function verifyGuestSessionCookie(
  cookieValue,
  { holdSecret, guestSessionSecret = null, now = new Date() } = {},
) {
  if (typeof cookieValue !== 'string' || cookieValue.length === 0) {
    return { valid: false, reason: 'MISSING' };
  }
  const parts = cookieValue.split('.');
  if (parts.length !== 4) {
    return { valid: false, reason: 'INVALID' };
  }
  const [versionPrefix, sessionId, expiresAtStr, providedSig] = parts;
  const versionMatch = /^gsd_v([1-9]\d*)$/.exec(versionPrefix);
  if (
    !versionMatch ||
    !UUID_V4_REGEX.test(sessionId) ||
    !/^\d+$/.test(expiresAtStr) ||
    !/^[A-Za-z0-9_-]{16,128}$/.test(providedSig)
  ) {
    return { valid: false, reason: 'INVALID' };
  }
  const expiresAtMs = Number(expiresAtStr);
  if (!Number.isSafeInteger(expiresAtMs)) {
    return { valid: false, reason: 'INVALID' };
  }

  let signingKey;
  try {
    signingKey = resolveGuestSessionSigningKey({ holdSecret, guestSessionSecret });
  } catch {
    return { valid: false, reason: 'INVALID' };
  }
  const payload = `${versionPrefix}.${sessionId}.${expiresAtStr}`;
  const expectedSig = createHmac('sha256', signingKey).update(payload).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: 'INVALID' };
  }

  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs) || expiresAtMs <= nowMs) {
    return { valid: false, reason: 'EXPIRED' };
  }

  return {
    valid: true,
    sessionId: sessionId.toLowerCase(),
    keyVersion: Number(versionMatch[1]),
    expiresAtMs,
  };
}

export function deriveHoldToken(holdId, keyVersion, secret) {
  assertNonEmptySecret(secret, 'Hold secret');
  const digest = createHmac('sha256', secret).update(`${holdId}:${keyVersion}`).digest('base64url');
  return `hld_v${keyVersion}.${digest}`;
}

export function verifyHoldToken(token, holdId, keyVersion, secret) {
  if (typeof token !== 'string' || !holdId) return false;
  let expected;
  try {
    expected = deriveHoldToken(holdId, keyVersion, secret);
  } catch {
    return false;
  }
  const actualBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function hashCreateHoldRequest({ showtimeId, seatIds, replaceHoldId = null }) {
  const canonical = JSON.stringify({
    showtimeId,
    seatIds: [...seatIds].sort(),
    replaceHoldId: replaceHoldId ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function computeSeatMapEtag(showtimeId, seats, showtimeStatus = '') {
  const canonical = seats
    .map(
      (seat) =>
        `${seat.seatId}:${seat.status}:${seat.holdExpiresAt ?? ''}:${seat.physicalStatus ?? ''}:${seat.priceVnd ?? ''}:${seat.groupPriceVnd ?? ''}`,
    )
    .join('|');
  const digest = createHash('sha256')
    .update(`${showtimeId}|${showtimeStatus}|${canonical}`)
    .digest('base64url')
    .slice(0, 22);
  return `"${digest}"`;
}
