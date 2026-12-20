import { createHash, timingSafeEqual } from 'node:crypto';
import { jwtVerify } from 'jose';

export function matchesApiKey(value, expected) {
  if (
    typeof expected !== 'string' ||
    !expected.trim() ||
    typeof value !== 'string' ||
    !value.trim()
  )
    return false;
  const digest = (input) => createHash('sha256').update(input).digest();
  return timingSafeEqual(digest(value), digest(expected));
}

// Standalone verifier. Pass only the pinned Core service public key, never a user JWT key.
export async function acceptsServiceToken({ token, publicKey, scope }) {
  if (
    !['payments:facts:read'].includes(scope) ||
    publicKey?.type !== 'public' ||
    publicKey.algorithm?.name !== 'Ed25519'
  )
    return false;
  try {
    const { payload } = await jwtVerify(token, publicKey, {
      issuer: 'core-service',
      audience: 'payment-service',
      algorithms: ['EdDSA'],
      requiredClaims: ['iat', 'exp', 'scope'],
      maxTokenAge: 60,
    });
    return (
      payload.scope === scope &&
      payload.aud === 'payment-service' &&
      Number.isSafeInteger(payload.iat) &&
      Number.isSafeInteger(payload.exp) &&
      payload.exp > payload.iat &&
      payload.exp - payload.iat <= 60
    );
  } catch {
    return false;
  }
}
