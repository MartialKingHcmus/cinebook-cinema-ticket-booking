import { createHash } from 'node:crypto';
import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { sendNoContent, sendSuccess } from '@cinebook/contracts/http-responses';
import { parseBody } from '@cinebook/contracts/http-validation';
import { extractSingleRawHeader } from '@cinebook/contracts/s2s-client';
import { REFRESH_COOKIE_NAME } from '../../config/auth-env.js';
import { generateOpaqueSecret, sha256Hex } from './oidc-security.js';

const BROWSER_BINDING_COOKIE_NAME = 'cb_oidc_browser';
const BROWSER_BINDING_COOKIE_REGEX = /^[A-Za-z0-9_-]{32,256}$/;
const BROWSER_BINDING_READ_REGEX = /^[A-Za-z0-9_-]{16,256}$/;
const BROWSER_BINDING_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const GUARDED_AUTH_COOKIES = new Set([
  REFRESH_COOKIE_NAME,
  BROWSER_BINDING_COOKIE_NAME,
  'cb_oidc_tx',
  'cb_oidc_finish',
]);
import {
  changePasswordBodySchema,
  emailOnlyBodySchema,
  loginBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  verifyEmailBodySchema,
} from './auth.schemas.js';

function normalizedEmailHash(rawEmail) {
  if (typeof rawEmail !== 'string') return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed) return null;
  return createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, 32);
}

function createRateLimitExceededResponder(windowMs) {
  const defaultRetrySeconds = Math.max(1, Math.ceil(windowMs / 1000));
  return (req, res) => {
    const resetTime = req.rateLimit?.resetTime;
    const retryAfterSeconds =
      resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : defaultRetrySeconds;
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
  };
}

function createDefaultRateLimiter(scope, { windowMs = 60_000, limit = 30 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${scope}:ip:${ipKeyGenerator(req.ip || 'unknown')}`,
    handler: createRateLimitExceededResponder(windowMs),
  });
}

function createEmailHashRateLimiter(scope, { windowMs = 60_000, limit = 10 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => normalizedEmailHash(req.body?.email) === null,
    keyGenerator: (req) => `${scope}:email:${normalizedEmailHash(req.body?.email)}`,
    handler: createRateLimitExceededResponder(windowMs),
  });
}

function createAuthenticatedUserLimiter(scope, { windowMs = 60_000, limit = 15 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => !req.user?.id,
    keyGenerator: (req) => `${scope}:user:${String(req.user.id)}`,
    handler: createRateLimitExceededResponder(windowMs),
  });
}

function resolveEndpointLimiters(
  rateLimitMiddleware,
  endpoint,
  { ipLimit = 20, windowMs = 60_000, byEmailHash = false, emailLimit = 10, byUser = false } = {},
) {
  if (rateLimitMiddleware === false) return [];
  if (typeof rateLimitMiddleware === 'function') return [rateLimitMiddleware];
  if (Array.isArray(rateLimitMiddleware)) return rateLimitMiddleware;
  const list = [createDefaultRateLimiter(`auth:${endpoint}`, { windowMs, limit: ipLimit })];
  if (byEmailHash) {
    list.push(createEmailHashRateLimiter(`auth:${endpoint}`, { windowMs, limit: emailLimit }));
  }
  if (byUser) {
    list.push(createAuthenticatedUserLimiter(`auth:${endpoint}`, { windowMs, limit: ipLimit }));
  }
  return list;
}

function readSingleOriginHeader(req) {
  const raw = extractSingleRawHeader(req, 'origin');
  if (raw.status !== 'present' || typeof raw.value !== 'string') return null;
  return raw.value.trim();
}

function hasDuplicateGuardedCookie(req) {
  const raw = extractSingleRawHeader(req, 'cookie');
  if (raw.status === 'ambiguous') return true;
  if (raw.status !== 'present' || typeof raw.value !== 'string') return false;
  const seen = new Set();
  for (const segment of raw.value.split(';')) {
    const eqIndex = segment.indexOf('=');
    const name = (eqIndex === -1 ? segment : segment.slice(0, eqIndex)).trim();
    if (!GUARDED_AUTH_COOKIES.has(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function readRefreshCookie(req) {
  const cookieVal = req.cookies?.[REFRESH_COOKIE_NAME];
  return typeof cookieVal === 'string' && cookieVal.length > 0 ? cookieVal : null;
}

function readValidBrowserBindingCookie(req) {
  const cookieVal = req.cookies?.[BROWSER_BINDING_COOKIE_NAME];
  if (typeof cookieVal !== 'string' || !BROWSER_BINDING_COOKIE_REGEX.test(cookieVal)) {
    return null;
  }
  return cookieVal;
}

function readBrowserBindingHash(req) {
  const cookieVal = req.cookies?.[BROWSER_BINDING_COOKIE_NAME];
  if (typeof cookieVal !== 'string' || !BROWSER_BINDING_READ_REGEX.test(cookieVal)) {
    return null;
  }
  return sha256Hex(cookieVal);
}

function setBrowserBindingCookie(res, token, { secure }) {
  res.cookie(BROWSER_BINDING_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(secure),
    path: '/api/v1/auth',
    maxAge: BROWSER_BINDING_MAX_AGE_MS,
  });
}

function setRefreshCookie(res, token, { maxAgeSeconds, secure }) {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth',
    maxAge: maxAgeSeconds * 1000,
  });
}

function clearRefreshCookie(res, { secure }) {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth',
  });
}

export function createAuthRouter({
  service,
  authenticate,
  refreshTtlSeconds = 7 * 24 * 60 * 60,
  secureCookie = process.env.NODE_ENV === 'production',
  rateLimitMiddleware,
} = {}) {
  if (!service) {
    throw new TypeError('createAuthRouter requires service');
  }
  if (typeof authenticate !== 'function') {
    throw new TypeError('createAuthRouter requires authenticate middleware');
  }

  const router = express.Router();
  const registerLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'register', {
    ipLimit: 15,
    byEmailHash: true,
    emailLimit: 8,
  });
  const verifyEmailLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'verify-email', {
    ipLimit: 20,
  });
  const resendLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'resend-verification', {
    ipLimit: 10,
    byEmailHash: true,
    emailLimit: 5,
  });
  const loginLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'login', {
    ipLimit: 20,
    byEmailHash: true,
    emailLimit: 10,
  });
  const refreshLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'refresh', {
    ipLimit: 30,
  });
  const forgotLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'forgot-password', {
    ipLimit: 10,
    byEmailHash: true,
    emailLimit: 5,
  });
  const resetLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'reset-password', {
    ipLimit: 15,
  });
  const changePasswordLimiters = resolveEndpointLimiters(rateLimitMiddleware, 'change-password', {
    ipLimit: 15,
    byUser: true,
  });
  const authGuard = authenticate();

  router.post('/register', ...registerLimiters, async (req, res, next) => {
    try {
      const body = parseBody(registerBodySchema, req.body, { input: req.body });
      const result = await service.register(body);
      return sendSuccess(
        res,
        req,
        {
          userId: result.userId,
          email: result.email,
          status: result.status,
          verificationEmailQueued: result.verificationEmailQueued,
        },
        { status: 201, noStore: true },
      );
    } catch (error) {
      return next(error);
    }
  });

  router.post('/verify-email', ...verifyEmailLimiters, async (req, res, next) => {
    try {
      const body = parseBody(verifyEmailBodySchema, req.body, { input: req.body });
      const result = await service.verifyEmail(body);
      return sendSuccess(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/resend-verification', ...resendLimiters, async (req, res, next) => {
    try {
      const body = parseBody(emailOnlyBodySchema, req.body, { input: req.body });
      const result = await service.resendVerification(body);
      return sendSuccess(res, req, result, { status: 202, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/login', ...loginLimiters, async (req, res, next) => {
    try {
      if (hasDuplicateGuardedCookie(req)) {
        return sendErrorResponse(res, req, 400, 'VALIDATION_ERROR', 'Duplicate auth cookie header');
      }
      const body = parseBody(loginBodySchema, req.body, { input: req.body });
      const existingBrowserCookie = readValidBrowserBindingCookie(req);
      const candidateBrowserCookie = existingBrowserCookie ?? generateOpaqueSecret(32);
      const result = await service.login({
        ...body,
        browserBindingHash: existingBrowserCookie ? sha256Hex(existingBrowserCookie) : null,
        candidateBrowserBindingHash: sha256Hex(candidateBrowserCookie),
        incomingRefreshToken: readRefreshCookie(req),
      });
      if (result.shouldSetBrowserCookie === true) {
        setBrowserBindingCookie(res, candidateBrowserCookie, { secure: secureCookie });
      }
      setRefreshCookie(res, result.refreshToken, {
        maxAgeSeconds: refreshTtlSeconds,
        secure: secureCookie,
      });
      return sendSuccess(
        res,
        req,
        {
          accessToken: result.accessToken,
          tokenType: result.tokenType,
          expiresIn: result.expiresIn,
          user: result.user,
        },
        { status: 200, noStore: true },
      );
    } catch (error) {
      return next(error);
    }
  });

  async function handleRefresh(req, res, next, { allowGuest = false } = {}) {
    try {
      service.assertTrustedOrigin(readSingleOriginHeader(req));
      if (hasDuplicateGuardedCookie(req)) {
        return sendErrorResponse(res, req, 400, 'VALIDATION_ERROR', 'Duplicate auth cookie header');
      }
      const rawRefreshToken = readRefreshCookie(req);
      if (allowGuest && !Object.hasOwn(req.cookies ?? {}, REFRESH_COOKIE_NAME)) {
        return sendNoContent(res, req, { noStore: true });
      }
      const result = await service.refresh({
        rawRefreshToken,
        browserBindingHash: readBrowserBindingHash(req),
      });
      setRefreshCookie(res, result.refreshToken, {
        maxAgeSeconds: refreshTtlSeconds,
        secure: secureCookie,
      });
      return sendSuccess(
        res,
        req,
        {
          accessToken: result.accessToken,
          tokenType: result.tokenType,
          expiresIn: result.expiresIn,
          user: result.user,
        },
        { status: 200, noStore: true },
      );
    } catch (error) {
      // CR-03: only clear refresh cookie when ownership/reuse requires it, never on stale/missing-binding 401.
      if (error?.status === 401 && error?.clearRefreshCookie === true) {
        clearRefreshCookie(res, { secure: secureCookie });
      }
      return next(error);
    }
  }

  router.post('/refresh', ...refreshLimiters, (req, res, next) => handleRefresh(req, res, next));
  router.post('/session', ...refreshLimiters, (req, res, next) =>
    handleRefresh(req, res, next, { allowGuest: true }),
  );

  router.post('/logout', async (req, res, next) => {
    try {
      service.assertTrustedOrigin(readSingleOriginHeader(req));
      if (hasDuplicateGuardedCookie(req)) {
        return sendErrorResponse(res, req, 400, 'VALIDATION_ERROR', 'Duplicate auth cookie header');
      }
      const result = await service.logout({
        rawRefreshToken: readRefreshCookie(req),
        browserBindingHash: readBrowserBindingHash(req),
      });
      if (result?.shouldClearCookie === true) {
        clearRefreshCookie(res, { secure: secureCookie });
      }
      return sendNoContent(res, req, { noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/forgot-password', ...forgotLimiters, async (req, res, next) => {
    try {
      const body = parseBody(emailOnlyBodySchema, req.body, { input: req.body });
      await service.forgotPassword(body);
      return sendSuccess(res, req, { accepted: true }, { status: 202, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/reset-password', ...resetLimiters, async (req, res, next) => {
    try {
      const body = parseBody(resetPasswordBodySchema, req.body, { input: req.body });
      const result = await service.resetPassword(body);
      // CR-03: email token does not prove current browser owns the active cookie; rely on server-side revoke + security_version bump.
      return sendSuccess(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/change-password', authGuard, ...changePasswordLimiters, async (req, res, next) => {
    try {
      const body = parseBody(changePasswordBodySchema, req.body, { input: req.body });
      const result = await service.changePassword({
        userId: req.user.id,
        ...body,
      });
      clearRefreshCookie(res, { secure: secureCookie });
      return sendSuccess(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
