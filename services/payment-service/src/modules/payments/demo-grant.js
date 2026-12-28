import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isMockPaymentAllowed } from '../../../../../infra/postgres/governance/deployment-profile.js';

export const DEMO_GRANT_PURPOSE = 'payment-demo-mock-result';
export const MAX_DEMO_GRANT_TTL_MS = 15 * 60 * 1000;
const MIN_SECRET_LENGTH = 32;
const TOKEN_REGEX = /^v1\.([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/;

const grantPayloadSchema = z.strictObject({
  purpose: z.literal(DEMO_GRANT_PURPOSE),
  paymentId: z.uuid().toLowerCase(),
  expiresAt: z.iso.datetime(),
});

export function assertDemoGrantAllowed({
  secret,
  nodeEnv = process.env.NODE_ENV,
  deploymentProfile = 'default',
} = {}) {
  if (!isMockPaymentAllowed({ nodeEnv, deploymentProfile })) {
    throw new Error(
      'Demo payment grants are disabled outside development/test or explicit cloud-demo profile',
    );
  }
  if (
    typeof secret !== 'string' ||
    secret.trim().length < MIN_SECRET_LENGTH ||
    secret.trim() !== secret
  ) {
    throw new Error(
      `Demo payment grant secret must be at least ${MIN_SECRET_LENGTH} characters without outer whitespace`,
    );
  }
}

function signMessage(secret, encodedPayload) {
  return createHmac('sha256', secret)
    .update('v1.' + encodedPayload, 'utf8')
    .digest('hex');
}

export function createDemoGrantToken({
  paymentId,
  expiresAt,
  secret,
  nodeEnv = process.env.NODE_ENV,
  deploymentProfile = 'default',
  now = Date.now(),
} = {}) {
  assertDemoGrantAllowed({ secret, nodeEnv, deploymentProfile });
  const normalizedId = z.uuid().toLowerCase().parse(paymentId);
  const normalizedExpiry = z.iso.datetime().parse(expiresAt);
  const expiryMs = Date.parse(normalizedExpiry);
  if (!Number.isFinite(now) || expiryMs <= now || expiryMs > now + MAX_DEMO_GRANT_TTL_MS) {
    throw new RangeError('Demo payment grant expiresAt must be in the future and at most 15 min');
  }
  const encodedPayload = Buffer.from(
    JSON.stringify({
      purpose: DEMO_GRANT_PURPOSE,
      paymentId: normalizedId,
      expiresAt: normalizedExpiry,
    }),
    'utf8',
  ).toString('base64url');
  const signature = signMessage(secret, encodedPayload);
  return `v1.${encodedPayload}.${signature}`;
}

export function createDemoGrantVerifier({
  secret,
  nodeEnv = process.env.NODE_ENV,
  deploymentProfile = 'default',
  clock = Date.now,
} = {}) {
  assertDemoGrantAllowed({ secret, nodeEnv, deploymentProfile });
  return function verifyGrant(token) {
    if (typeof token !== 'string') return null;
    const match = TOKEN_REGEX.exec(token);
    if (!match) return null;
    const [, encodedPayload, providedHex] = match;
    const expectedHex = signMessage(secret, encodedPayload);
    const provided = Buffer.from(providedHex, 'hex');
    const expected = Buffer.from(expectedHex, 'hex');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return null;
    }
    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    const parsed = grantPayloadSchema.safeParse(decoded);
    if (!parsed.success) return null;
    const currentNow = clock();
    if (!Number.isFinite(currentNow) || Date.parse(parsed.data.expiresAt) <= currentNow) {
      return null;
    }
    return {
      paymentId: parsed.data.paymentId,
      expiresAt: parsed.data.expiresAt,
    };
  };
}
