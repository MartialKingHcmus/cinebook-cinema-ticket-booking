import { jwtVerify } from 'jose';

// Standalone verifier. Pass only the pinned Core service public key, never a user JWT key.
export async function acceptsServiceToken({ token, publicKey, scope }) {
  if (
    !['notifications:send', 'notifications:read'].includes(scope) ||
    publicKey?.type !== 'public' ||
    publicKey.algorithm?.name !== 'Ed25519'
  )
    return false;
  try {
    const { payload } = await jwtVerify(token, publicKey, {
      issuer: 'core-service',
      audience: 'notification-service',
      algorithms: ['EdDSA'],
      requiredClaims: ['iat', 'exp', 'scope'],
      maxTokenAge: 60,
    });
    return (
      payload.scope === scope &&
      payload.aud === 'notification-service' &&
      Number.isSafeInteger(payload.iat) &&
      Number.isSafeInteger(payload.exp) &&
      payload.exp > payload.iat &&
      payload.exp - payload.iat <= 60
    );
  } catch {
    return false;
  }
}
