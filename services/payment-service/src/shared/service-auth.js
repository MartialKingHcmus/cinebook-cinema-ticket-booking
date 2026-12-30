import { createHash, timingSafeEqual } from 'node:crypto';
import { decodeProtectedHeader, jwtVerify } from 'jose';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';
import {
  createServiceTokenAuthMiddleware,
  extractSingleRawHeader,
  getRequestPathname,
  hasUnsafeInternalPath,
} from '@cinebook/contracts/s2s-client';

const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

export const PAYMENT_ENDPOINT_ALLOWLIST = Object.freeze({
  API_KEY: Object.freeze([
    { method: 'POST', pattern: /^\/(?:internal\/)?payments\/?$/ },
    { method: 'GET', pattern: /^\/(?:internal\/)?payments\/?$/ },
    { method: 'GET', pattern: /^\/(?:internal\/)?payments\/(?!facts(?:\/|$))[^/]+\/?$/ },
    { method: 'POST', pattern: /^\/(?:internal\/)?payments\/[^/]+\/refund-review\/?$/ },
    { method: 'GET', pattern: /^\/(?:internal\/)?payments\/[^/]+\/refund-review\/?$/ },
    { method: 'POST', pattern: /^\/(?:internal\/)?payments\/[^/]+\/refund\/?$/ },
  ]),
  TOKEN: Object.freeze([
    {
      method: 'POST',
      pattern: /^\/(?:internal\/)?payments\/facts\/batch\/?$/,
      scope: 'payments:facts:read',
    },
  ]),
});

export function matchesApiKey(value, expected) {
  if (
    typeof expected !== 'string' ||
    !expected.trim() ||
    typeof value !== 'string' ||
    !value.trim()
  ) {
    return false;
  }
  const digest = (input) => createHash('sha256').update(input).digest();
  return timingSafeEqual(digest(value), digest(expected));
}

export function matchesApiKeyWithRotation(value, expectedKeys = []) {
  const candidates = (Array.isArray(expectedKeys) ? expectedKeys : [expectedKeys]).filter(
    (k) => typeof k === 'string' && k.trim().length > 0,
  );
  if (candidates.length === 0) {
    return false;
  }
  let matched = false;
  for (const candidate of candidates) {
    if (matchesApiKey(value, candidate)) {
      matched = true;
    }
  }
  return matched;
}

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
  if (!['payments:facts:read'].includes(scope) || typeof token !== 'string' || !token) {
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

export function createRequireApiKeyMiddleware({
  apiKey,
  previousApiKey = undefined,
  allowedEndpoints = PAYMENT_ENDPOINT_ALLOWLIST.API_KEY,
  adoptRequestId = true,
  unauthorizedCode = 'UNAUTHORIZED',
} = {}) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 32) {
    throw new TypeError('createRequireApiKeyMiddleware requires a valid CORE_TO_PAYMENT_API_KEY');
  }
  if (!Array.isArray(allowedEndpoints) || allowedEndpoints.length === 0) {
    throw new TypeError('createRequireApiKeyMiddleware requires a non-empty endpoint allowlist');
  }

  const trustedRequestId = adoptRequestId
    ? createTrustedInternalRequestIdMiddleware({ requireHeader: true, allowLegacyFormat: false })
    : (_req, _res, next) => next();

  return (req, res, next) => {
    const header = extractSingleRawHeader(req, 'x-api-key');
    if (
      header.status !== 'present' ||
      !matchesApiKeyWithRotation(header.value, [apiKey, previousApiKey])
    ) {
      return sendErrorResponse(
        res,
        req,
        401,
        unauthorizedCode,
        'Missing or invalid internal API key',
      );
    }

    const pathOnly = getRequestPathname(req);
    const endpointAllowed =
      !hasUnsafeInternalPath(pathOnly) &&
      allowedEndpoints.some((rule) => rule.method === req.method && rule.pattern.test(pathOnly));
    if (!endpointAllowed) {
      return sendErrorResponse(
        res,
        req,
        403,
        'FORBIDDEN',
        'Endpoint is not authorized for API-key service access',
      );
    }

    req.internalAuth = Object.freeze({
      authenticated: true,
      service: 'core-service',
      mechanism: 'api-key',
    });
    return trustedRequestId(req, res, next);
  };
}

export function createRequireServiceTokenMiddleware({
  publicKeys,
  allowedEndpoints = PAYMENT_ENDPOINT_ALLOWLIST.TOKEN,
  adoptRequestId = true,
} = {}) {
  return createServiceTokenAuthMiddleware({
    audience: 'payment-service',
    verifyToken: acceptsServiceToken,
    publicKeys,
    allowedScopes: ['payments:facts:read'],
    allowedEndpoints,
    adoptRequestId,
  });
}
