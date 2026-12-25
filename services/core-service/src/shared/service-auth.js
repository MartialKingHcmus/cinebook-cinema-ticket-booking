import { importPKCS8, SignJWT } from 'jose';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';
import { extractSingleRawHeader } from '@cinebook/contracts/s2s-client';
import { DomainError } from '../modules/bookings/errors.js';
import { verifyWebhookSignature } from '../modules/bookings/crypto.js';

const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

export const ALLOWED_S2S_TOKEN_TARGETS = Object.freeze({
  'payment-service': Object.freeze(['payments:facts:read']),
  'notification-service': Object.freeze(['notifications:send', 'notifications:read']),
});

export async function createEd25519ServiceTokenSigner({
  privateKey = undefined,
  privateKeyPem = undefined,
  keyId,
  issuer = 'core-service',
  ttlSeconds = 60,
} = {}) {
  if (typeof keyId !== 'string' || !KEY_ID_REGEX.test(keyId)) {
    throw new TypeError('Service token signer requires a valid non-empty keyId');
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 5 || ttlSeconds > 60) {
    throw new RangeError('Service token TTL must be an integer between 5 and 60 seconds');
  }
  if (issuer !== 'core-service') {
    throw new TypeError('Service token issuer must be core-service');
  }

  let signingKey = privateKey;
  if (!signingKey) {
    if (typeof privateKeyPem !== 'string' || !privateKeyPem.trim()) {
      throw new TypeError('Service token signer requires privateKey or privateKeyPem');
    }
    signingKey = await importPKCS8(privateKeyPem, 'EdDSA');
  }
  if (signingKey?.type !== 'private' || signingKey?.algorithm?.name !== 'Ed25519') {
    throw new TypeError('Service token signing key must be an Ed25519 private CryptoKey');
  }

  async function mintToken({ audience, scope, nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
    const allowedScopes = ALLOWED_S2S_TOKEN_TARGETS[audience];
    if (!allowedScopes || !allowedScopes.includes(scope)) {
      throw new TypeError('Invalid S2S token audience or scope');
    }
    if (!Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) {
      throw new TypeError('Service token nowSeconds must be a positive integer');
    }
    return new SignJWT({
      iss: issuer,
      aud: audience,
      scope,
      iat: nowSeconds,
      exp: nowSeconds + ttlSeconds,
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: keyId })
      .sign(signingKey);
  }

  return Object.freeze({
    keyId,
    issuer,
    ttlSeconds,
    mintToken,
  });
}

export function verifyWebhookSignatureWithRotation({
  rawBody,
  timestampHeader,
  eventIdHeader,
  signatureHeader,
  webhookSecret,
  previousWebhookSecret = undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxSkewSeconds = 300,
}) {
  const secrets = [webhookSecret];
  if (typeof previousWebhookSecret === 'string' && previousWebhookSecret.length >= 16) {
    secrets.push(previousWebhookSecret);
  }
  let lastError;
  for (const secret of secrets) {
    try {
      verifyWebhookSignature({
        rawBody,
        timestampHeader,
        eventIdHeader,
        signatureHeader,
        webhookSecret: secret,
        nowSeconds,
        maxSkewSeconds,
      });
      return;
    } catch (err) {
      lastError = err;
      // Stale timestamps fail immediately across all secrets.
      if (err instanceof DomainError && err.code === 'STALE_TIMESTAMP') {
        throw err;
      }
    }
  }
  throw lastError;
}

export function createPaymentWebhookAuthMiddleware({
  webhookSecret,
  previousWebhookSecret = undefined,
  maxSkewSeconds = 300,
  nowSeconds = undefined,
  requireRequestIdHeader = true,
} = {}) {
  if (typeof webhookSecret !== 'string' || webhookSecret.length < 16) {
    throw new TypeError('Webhook auth middleware requires a valid webhookSecret');
  }
  if (!Number.isInteger(maxSkewSeconds) || maxSkewSeconds < 30 || maxSkewSeconds > 300) {
    throw new RangeError('Webhook maxSkewSeconds must be an integer between 30 and 300');
  }

  const trustedRequestIdMiddleware = createTrustedInternalRequestIdMiddleware({
    requireHeader: requireRequestIdHeader,
    allowLegacyFormat: false,
  });

  return (req, res, next) => {
    const rawBody = Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : Buffer.isBuffer(req.body)
        ? req.body
        : typeof req.body === 'string'
          ? req.body
          : null;

    if (rawBody === null) {
      return sendErrorResponse(
        res,
        req,
        400,
        'INVALID_REQUEST',
        'Webhook endpoint requires raw JSON request body',
      );
    }

    const ts = extractSingleRawHeader(req, 'x-webhook-timestamp');
    const eventId = extractSingleRawHeader(req, 'x-webhook-event-id');
    const sig = extractSingleRawHeader(req, 'x-webhook-signature');

    if (ts.status === 'duplicate' || eventId.status === 'duplicate' || sig.status === 'duplicate') {
      return sendErrorResponse(
        res,
        req,
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'Duplicate webhook signature headers are not permitted',
      );
    }

    try {
      verifyWebhookSignatureWithRotation({
        rawBody,
        timestampHeader: ts.value,
        eventIdHeader: eventId.value,
        signatureHeader: sig.value,
        webhookSecret,
        previousWebhookSecret,
        nowSeconds: typeof nowSeconds === 'function' ? nowSeconds() : nowSeconds,
        maxSkewSeconds,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        return sendErrorResponse(res, req, error.status, error.code, error.message, error.details);
      }
      return sendErrorResponse(
        res,
        req,
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'Webhook signature verification failed',
      );
    }

    req.internalAuth = Object.freeze({
      authenticated: true,
      service: 'payment-service',
      mechanism: 'hmac-sha256',
    });

    return trustedRequestIdMiddleware(req, res, next);
  };
}
