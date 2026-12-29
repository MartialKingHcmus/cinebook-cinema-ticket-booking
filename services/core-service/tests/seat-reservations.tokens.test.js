import { describe, expect, it } from 'vitest';
import {
  GUEST_SESSION_TTL_MS,
  computeGuestAdvisoryLockKey,
  computeGuestSessionAdvisoryLockKey,
  computeSeatMapEtag,
  deriveHoldToken,
  hashClientIp,
  hashCreateHoldRequest,
  hashGuestSessionId,
  issueGuestSessionCookie,
  verifyGuestSessionCookie,
  verifyHoldToken,
} from '../src/modules/seat-reservations/tokens.js';

const TEST_SECRET = 'test-hold-secret-at-least-16-chars';
const GUEST_SECRET = 'test-guest-secret-at-least-16-chars';
const TEST_PEPPER = 'test-ip-pepper-at-least-16-chars';
const HOLD_ID = '01937651-0001-7000-8000-000000000010';
const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';
const SHOWTIME_ID = '01937650-1111-7000-8000-000000000001';
const SEAT_A = '01937640-4444-7000-8000-000000000101';
const SEAT_B = '01937640-4444-7000-8000-000000000102';

describe('seat-reservations token and hash helpers', () => {
  it('derives deterministic HMAC holdToken and verifies constant-time equality', () => {
    const token = deriveHoldToken(HOLD_ID, 1, TEST_SECRET);
    expect(token).toMatch(/^hld_v1\.[A-Za-z0-9_-]{43}$/);
    expect(deriveHoldToken(HOLD_ID, 1, TEST_SECRET)).toBe(token);
    expect(verifyHoldToken(token, HOLD_ID, 1, TEST_SECRET)).toBe(true);
    expect(verifyHoldToken(token, HOLD_ID, 2, TEST_SECRET)).toBe(false);
    expect(verifyHoldToken(`${token}x`, HOLD_ID, 1, TEST_SECRET)).toBe(false);
    expect(verifyHoldToken('invalid', HOLD_ID, 1, TEST_SECRET)).toBe(false);
  });

  it('issues and verifies signed guest session cookies with expiry, domain separation, and advisory lock key', () => {
    const issuedAt = new Date('2026-12-22T10:00:00.000Z');
    const issued = issueGuestSessionCookie({
      sessionId: SESSION_ID,
      now: issuedAt,
      holdSecret: TEST_SECRET,
    });
    expect(issued.cookieValue).toMatch(/^gsd_v1\.[0-9a-f-]{36}\.\d+\.[A-Za-z0-9_-]{16,128}$/);
    expect(issued.expiresAtMs - issuedAt.getTime()).toBe(GUEST_SESSION_TTL_MS);

    expect(
      verifyGuestSessionCookie(issued.cookieValue, {
        holdSecret: TEST_SECRET,
        now: new Date(issuedAt.getTime() + 1000),
      }),
    ).toMatchObject({
      valid: true,
      sessionId: SESSION_ID,
      keyVersion: 1,
    });

    // Expiry check enforces server-side timestamp even before cookie Max-Age eviction.
    expect(
      verifyGuestSessionCookie(issued.cookieValue, {
        holdSecret: TEST_SECRET,
        now: new Date(issuedAt.getTime() + GUEST_SESSION_TTL_MS),
      }),
    ).toEqual({ valid: false, reason: 'EXPIRED' });

    // Tampered, missing, non-v4 UUID, and holdToken cross-use must fail.
    expect(verifyGuestSessionCookie(null, { holdSecret: TEST_SECRET })).toEqual({
      valid: false,
      reason: 'MISSING',
    });
    expect(
      verifyGuestSessionCookie(`${issued.cookieValue}x`, {
        holdSecret: TEST_SECRET,
        now: issuedAt,
      }),
    ).toEqual({ valid: false, reason: 'INVALID' });

    const holdToken = deriveHoldToken(SESSION_ID, 1, TEST_SECRET);
    expect(verifyGuestSessionCookie(holdToken, { holdSecret: TEST_SECRET, now: issuedAt })).toEqual(
      { valid: false, reason: 'INVALID' },
    );
    expect(verifyHoldToken(issued.cookieValue, SESSION_ID, 1, TEST_SECRET)).toBe(false);

    const separateIssued = issueGuestSessionCookie({
      sessionId: SESSION_ID,
      now: issuedAt,
      holdSecret: TEST_SECRET,
      guestSessionSecret: GUEST_SECRET,
    });
    expect(
      verifyGuestSessionCookie(separateIssued.cookieValue, {
        holdSecret: TEST_SECRET,
        now: issuedAt,
      }),
    ).toEqual({ valid: false, reason: 'INVALID' });

    const sessionHash = hashGuestSessionId(SESSION_ID, TEST_PEPPER);
    expect(sessionHash).toMatch(/^[0-9a-f]{64}$/);
    const sessionLock = computeGuestSessionAdvisoryLockKey(sessionHash);
    expect(sessionLock.namespace).toBe(40103);
    expect(Number.isInteger(sessionLock.key)).toBe(true);
  });

  it('normalizes IPv6-mapped IPv4 addresses and derives signed 32-bit advisory lock key', () => {
    const h1 = hashClientIp('192.168.1.50', TEST_PEPPER);
    const h2 = hashClientIp('::ffff:192.168.1.50', TEST_PEPPER);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);

    const lock = computeGuestAdvisoryLockKey(h1);
    expect(lock.namespace).toBe(40101);
    expect(Number.isInteger(lock.key)).toBe(true);
    expect(lock.key).toBeGreaterThanOrEqual(-2147483648);
    expect(lock.key).toBeLessThanOrEqual(2147483647);
  });

  it('hashes createHold payloads canonically regardless of seatIds array order', () => {
    const hash1 = hashCreateHoldRequest({ showtimeId: SHOWTIME_ID, seatIds: [SEAT_A, SEAT_B] });
    const hash2 = hashCreateHoldRequest({ showtimeId: SHOWTIME_ID, seatIds: [SEAT_B, SEAT_A] });
    const hash3 = hashCreateHoldRequest({
      showtimeId: SHOWTIME_ID,
      seatIds: [SEAT_A, SEAT_B],
      replaceHoldId: HOLD_ID,
    });

    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hash3);
  });

  it('produces distinct ETags when seat effective state, expiry, or price changes', () => {
    const etag1 = computeSeatMapEtag(
      SHOWTIME_ID,
      [
        {
          seatId: SEAT_A,
          physicalStatus: 'ACTIVE',
          status: 'AVAILABLE',
          holdExpiresAt: null,
          priceVnd: 115000,
        },
      ],
      'on_sale',
    );
    const etag2 = computeSeatMapEtag(
      SHOWTIME_ID,
      [
        {
          seatId: SEAT_A,
          physicalStatus: 'ACTIVE',
          status: 'HELD',
          holdExpiresAt: '2026-12-14T10:00:00.000Z',
          priceVnd: 115000,
        },
      ],
      'on_sale',
    );
    const etag3 = computeSeatMapEtag(
      SHOWTIME_ID,
      [
        {
          seatId: SEAT_A,
          physicalStatus: 'ACTIVE',
          status: 'AVAILABLE',
          holdExpiresAt: null,
          priceVnd: 135000,
        },
      ],
      'on_sale',
    );
    expect(etag1).not.toBe(etag2);
    expect(etag1).not.toBe(etag3);
  });
});
