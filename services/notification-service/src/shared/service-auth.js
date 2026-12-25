import { decodeProtectedHeader, jwtVerify } from 'jose';
import { createServiceTokenAuthMiddleware } from '@cinebook/contracts/s2s-client';

const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

export const NOTIFICATION_ENDPOINT_ALLOWLIST = Object.freeze([
  {
    method: 'POST',
    pattern: /^\/(?:internal\/)?notifications\/email\/?$/,
    scope: 'notifications:send',
  },
  {
    method: 'GET',
    pattern: /^\/(?:internal\/)?notifications\/(?!email(?:\/|$))[^/]+\/?$/,
    scope: 'notifications:read',
  },
]);

function resolveVerifyingKey({ publicKey, publicKeys, token, requireKid }) {
  let header;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    return null;
  }
  if (!header || header.alg !== 'EdDSA') {
    return null;
  }
  if (publicKeys) {
    if (typeof header.kid !== 'string' || !KEY_ID_REGEX.test(header.kid)) {
      return null;
    }
    if (!Object.prototype.hasOwnProperty.call(publicKeys, header.kid)) {
      return null;
    }
    return { key: publicKeys[header.kid], kid: header.kid };
  }
  if (requireKid && (typeof header.kid !== 'string' || !KEY_ID_REGEX.test(header.kid))) {
    return null;
  }
  return { key: publicKey, kid: typeof header.kid === 'string' ? header.kid : undefined };
}

// Standalone verifier. Pass only pinned Core service public key(s), never user JWT keys.
export async function acceptsServiceToken({
  token,
  publicKey = undefined,
  publicKeys = undefined,
  scope,
  requireKid = Boolean(publicKeys),
}) {
  if (
    !['notifications:send', 'notifications:read'].includes(scope) ||
    typeof token !== 'string' ||
    !token
  ) {
    return false;
  }
  const resolved = resolveVerifyingKey({ publicKey, publicKeys, token, requireKid });
  const verifyKey = resolved?.key;
  if (verifyKey?.type !== 'public' || verifyKey.algorithm?.name !== 'Ed25519') {
    return false;
  }
  try {
    const { payload } = await jwtVerify(token, verifyKey, {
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

export function createRequireServiceTokenMiddleware({
  publicKeys,
  allowedEndpoints = NOTIFICATION_ENDPOINT_ALLOWLIST,
  adoptRequestId = true,
} = {}) {
  if (!Array.isArray(allowedEndpoints) || allowedEndpoints.length === 0) {
    throw new TypeError(
      'createRequireServiceTokenMiddleware requires a non-empty endpoint allowlist',
    );
  }
  if (!Array.isArray(allowedEndpoints) || allowedEndpoints.length === 0) {
    throw new TypeError(
      'createRequireServiceTokenMiddleware requires a non-empty endpoint allowlist',
    );
  }
  return createServiceTokenAuthMiddleware({
    audience: 'notification-service',
    verifyToken: acceptsServiceToken,
    publicKeys,
    allowedScopes: ['notifications:send', 'notifications:read'],
    allowedEndpoints,
    adoptRequestId,
  });
}
