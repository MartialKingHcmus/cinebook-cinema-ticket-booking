import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const GUEST_QUOTA_LOCK_NAMESPACE = 40101;
const CUSTOMER_HOLD_LOCK_NAMESPACE = 40102;

function assertNonEmptySecret(secret, label) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error(`${label} must be a string with at least 16 characters`);
  }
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

export function computeGuestAdvisoryLockKey(clientIpHash) {
  const digest = createHash('sha256').update(String(clientIpHash)).digest();
  // pg_advisory_xact_lock(int4, int4) accepts signed 32-bit integers.
  const key = digest.readInt32BE(0);
  return { namespace: GUEST_QUOTA_LOCK_NAMESPACE, key };
}

export function computeCustomerAdvisoryLockKey(userId, showtimeId) {
  const digest = createHash('sha256').update(`${userId}:${showtimeId}`).digest();
  const key = digest.readInt32BE(0);
  return { namespace: CUSTOMER_HOLD_LOCK_NAMESPACE, key };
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
