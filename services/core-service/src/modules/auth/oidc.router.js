import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { AppError, sendErrorResponse } from '@cinebook/contracts/http-errors';
import { sendNoContent, sendSuccess } from '@cinebook/contracts/http-responses';
import { extractSingleRawHeader } from '@cinebook/contracts/s2s-client';
import { REFRESH_COOKIE_NAME } from '../../config/auth-env.js';
import {
  OIDC_MAX_POST_BODY_BYTES,
  hasDuplicateJsonKeys,
  oidcCancelBodySchema,
  oidcCompleteBodySchema,
  oidcPreviewBodySchema,
  oidcStartBodySchema,
  parseOidcBody,
  parseOidcCallbackQuery,
} from './oidc.schemas.js';

export const OIDC_BROWSER_COOKIE_NAME = 'cb_oidc_browser';
export const OIDC_TX_COOKIE_NAME = 'cb_oidc_tx';
export const OIDC_FINISH_COOKIE_NAME = 'cb_oidc_finish';

const BROWSER_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const TX_COOKIE_MAX_AGE_MS = 300 * 1000;
const GUARDED_COOKIES = new Set([
  REFRESH_COOKIE_NAME,
  OIDC_BROWSER_COOKIE_NAME,
  OIDC_TX_COOKIE_NAME,
  OIDC_FINISH_COOKIE_NAME,
]);

function setSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function sendMinimalCallbackHtml(res, status, message) {
  setSecurityHeaders(res);
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res
    .status(status)
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Google Sign-In</title></head><body><main><p>${message}</p></main></body></html>`,
    );
}

function hasDuplicateOidcCookie(req) {
  const raw = extractSingleRawHeader(req, 'cookie');
  if (raw.status === 'ambiguous') return true;
  if (raw.status !== 'present' || typeof raw.value !== 'string') return false;
  const seen = new Set();
  for (const seg of raw.value.split(';')) {
    const eq = seg.indexOf('=');
    const name = (eq === -1 ? seg : seg.slice(0, eq)).trim();
    if (!GUARDED_COOKIES.has(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function readSingleOrigin(req) {
  const raw = extractSingleRawHeader(req, 'origin');
  if (raw.status !== 'present' || typeof raw.value !== 'string') return null;
  return raw.value.trim();
}

function setBrowserCookie(res, val, secure) {
  res.cookie(OIDC_BROWSER_COOKIE_NAME, val, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(secure),
    path: '/api/v1/auth',
    maxAge: BROWSER_COOKIE_MAX_AGE_MS,
  });
}

function setTxCookie(res, val, secure) {
  res.cookie(OIDC_TX_COOKIE_NAME, val, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(secure),
    path: '/api/v1/auth',
    maxAge: TX_COOKIE_MAX_AGE_MS,
  });
}

function clearTxCookie(res, secure) {
  res.clearCookie(OIDC_TX_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(secure),
    path: '/api/v1/auth',
  });
}

function setFinishCookie(res, val, maxAgeSeconds, secure) {
  res.cookie(OIDC_FINISH_COOKIE_NAME, val, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth/google',
    maxAge: Math.max(1, Math.min(90, maxAgeSeconds)) * 1000,
  });
}

function clearFinishCookie(res, secure) {
  res.clearCookie(OIDC_FINISH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth/google',
  });
}

function setRefreshCookie(res, val, maxAgeSeconds, secure) {
  res.cookie(REFRESH_COOKIE_NAME, val, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth',
    maxAge: maxAgeSeconds * 1000,
  });
}

function clearRefreshCookie(res, secure) {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(secure),
    path: '/api/v1/auth',
  });
}

/**
 * Strict 8 KiB JSON parser scoped exclusively to POST /api/v1/auth/google/*.
 * Rejects wrong Content-Type (415), oversize bodies (413), malformed JSON and duplicate keys (400).
 */
function strictOidcJsonParser(req, res, next) {
  const ct = String(req.headers['content-type'] ?? '');
  const mime = ct.split(';', 1)[0].trim().toLowerCase();
  if (mime !== 'application/json') {
    setSecurityHeaders(res);
    return sendErrorResponse(
      res,
      req,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Type must be application/json',
    );
  }

  let totalBytes = 0;
  let exceeded = false;
  let settled = false;
  const chunks = [];

  req.on('data', (chunk) => {
    if (exceeded || settled) return;
    totalBytes += chunk.length;
    if (totalBytes > OIDC_MAX_POST_BODY_BYTES) {
      exceeded = true;
      return;
    }
    chunks.push(chunk);
  });
  req.on('error', () => {
    if (settled) return;
    settled = true;
    setSecurityHeaders(res);
    return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Invalid request body');
  });
  req.on('end', () => {
    if (settled) return;
    settled = true;
    if (exceeded) {
      setSecurityHeaders(res);
      return sendErrorResponse(
        res,
        req,
        413,
        'PAYLOAD_TOO_LARGE',
        'Request body exceeds maximum size',
      );
    }
    const rawText = Buffer.concat(chunks).toString('utf8');
    if (rawText.trim().length === 0 || hasDuplicateJsonKeys(rawText)) {
      setSecurityHeaders(res);
      return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Invalid JSON body');
    }
    try {
      req.body = JSON.parse(rawText);
      return next();
    } catch {
      setSecurityHeaders(res);
      return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Invalid JSON body');
    }
  });
}

function createLimiter(scope, limit, rateLimitMiddleware, isHtml = false) {
  if (rateLimitMiddleware === false) return [];
  if (typeof rateLimitMiddleware === 'function') return [rateLimitMiddleware];
  return [
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => `oidc:${scope}:${ipKeyGenerator(req.ip || 'unknown')}`,
      handler: (req, res) => {
        setSecurityHeaders(res);
        res.setHeader('Retry-After', '60');
        if (isHtml) {
          return sendMinimalCallbackHtml(res, 429, 'Too many requests. Try again later.');
        }
        return sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
      },
    }),
  ];
}

export function createOidcRouter({
  service,
  optionalAuthenticate,
  expectedIssuer = 'https://accounts.google.com',
  refreshTtlSeconds = 7 * 24 * 60 * 60,
  secureCookie = process.env.NODE_ENV === 'production',
  rateLimitMiddleware,
} = {}) {
  if (!service) {
    throw new TypeError('createOidcRouter requires service');
  }
  if (typeof optionalAuthenticate !== 'function') {
    throw new TypeError('createOidcRouter requires optionalAuthenticate');
  }

  const router = express.Router();
  const optAuth = optionalAuthenticate();

  router.use((_req, res, next) => {
    setSecurityHeaders(res);
    next();
  });

  // 1) GET /capabilities
  router.get('/capabilities', async (req, res) => {
    const caps = await service.getCapabilities();
    return sendSuccess(res, req, caps, { status: 200, noStore: true });
  });

  // 2) POST /start (BIND | LOGIN | LINK)
  router.post(
    '/start',
    ...createLimiter('start', 20, rateLimitMiddleware),
    strictOidcJsonParser,
    optAuth,
    async (req, res, next) => {
      try {
        service.assertTrustedOrigin(readSingleOrigin(req));
        if (hasDuplicateOidcCookie(req)) {
          return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Duplicate auth cookie');
        }
        if (Object.keys(req.query ?? {}).length > 0) {
          return sendErrorResponse(
            res,
            req,
            400,
            'OIDC_INVALID_REQUEST',
            'Query parameters are not permitted',
          );
        }
        const body = parseOidcBody(oidcStartBodySchema, req.body);

        if (body.intent === 'BIND') {
          const result = await service.bindBrowser({
            rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
            principal: req.user ?? null,
          });
          setBrowserCookie(res, result.browserCookie, secureCookie);
          return sendSuccess(res, req, { bound: true }, { status: 200, noStore: true });
        }

        const result = await service.start({
          intent: body.intent,
          returnKey: body.returnKey,
          currentPassword: body.currentPassword,
          rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
          principal: req.user ?? null,
        });
        setTxCookie(res, result.txCookie, secureCookie);
        return sendSuccess(
          res,
          req,
          { authorizationUrl: result.authorizationUrl },
          { status: 200, noStore: true },
        );
      } catch (error) {
        return next(error);
      }
    },
  );

  // 3) GET /callback (top-level navigation; NO JSON parser, NO query echo!)
  router.get(
    '/callback',
    ...createLimiter('callback', 30, rateLimitMiddleware, true),
    async (req, res) => {
      try {
        if (hasDuplicateOidcCookie(req)) {
          return sendMinimalCallbackHtml(res, 400, 'Authentication could not be verified.');
        }
        const parsedQuery = parseOidcCallbackQuery(req.originalUrl, expectedIssuer);
        const outcome = await service.handleCallback({
          parsedQuery,
          rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
          rawTxCookie: req.cookies?.[OIDC_TX_COOKIE_NAME] ?? null,
        });
        setFinishCookie(res, outcome.finishTicket, outcome.finishMaxAgeSeconds, secureCookie);
        setSecurityHeaders(res);
        return res.redirect(303, outcome.redirectUrl);
      } catch (error) {
        if (error instanceof AppError && error.status === 404) {
          return sendMinimalCallbackHtml(res, 404, 'Google sign-in is disabled.');
        }
        if (error instanceof AppError && error.status === 503) {
          return sendMinimalCallbackHtml(
            res,
            503,
            'Authentication service is temporarily unavailable.',
          );
        }
        return sendMinimalCallbackHtml(
          res,
          400,
          'Authentication could not be completed. Return to sign in.',
        );
      }
    },
  );

  // 4) POST /preview
  router.post(
    '/preview',
    ...createLimiter('preview', 30, rateLimitMiddleware),
    strictOidcJsonParser,
    optAuth,
    async (req, res, next) => {
      try {
        service.assertTrustedOrigin(readSingleOrigin(req));
        if (hasDuplicateOidcCookie(req)) {
          return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Duplicate auth cookie');
        }
        if (Object.keys(req.query ?? {}).length > 0) {
          return sendErrorResponse(
            res,
            req,
            400,
            'OIDC_INVALID_REQUEST',
            'Query parameters are not permitted',
          );
        }
        parseOidcBody(oidcPreviewBodySchema, req.body);
        const result = await service.preview({
          rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
          rawTxCookie: req.cookies?.[OIDC_TX_COOKIE_NAME] ?? null,
          rawFinishCookie: req.cookies?.[OIDC_FINISH_COOKIE_NAME] ?? null,
          principal: req.user ?? null,
        });
        return sendSuccess(res, req, result, { status: 200, noStore: true });
      } catch (error) {
        return next(error);
      }
    },
  );

  // 5) POST /complete
  router.post(
    '/complete',
    ...createLimiter('complete', 20, rateLimitMiddleware),
    strictOidcJsonParser,
    optAuth,
    async (req, res, next) => {
      try {
        service.assertTrustedOrigin(readSingleOrigin(req));
        if (hasDuplicateOidcCookie(req)) {
          return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Duplicate auth cookie');
        }
        if (Object.keys(req.query ?? {}).length > 0) {
          return sendErrorResponse(
            res,
            req,
            400,
            'OIDC_INVALID_REQUEST',
            'Query parameters are not permitted',
          );
        }
        const body = parseOidcBody(oidcCompleteBodySchema, req.body);
        const result = await service.complete({
          confirmationId: body.confirmationId,
          rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
          rawTxCookie: req.cookies?.[OIDC_TX_COOKIE_NAME] ?? null,
          rawFinishCookie: req.cookies?.[OIDC_FINISH_COOKIE_NAME] ?? null,
          principal: req.user ?? null,
        });
        clearTxCookie(res, secureCookie);
        clearFinishCookie(res, secureCookie);
        if (result.intent === 'LINK') {
          clearRefreshCookie(res, secureCookie);
          return sendSuccess(res, req, result.body, { status: 200, noStore: true });
        }
        setRefreshCookie(res, result.refreshToken, refreshTtlSeconds, secureCookie);
        return sendSuccess(res, req, result.body, { status: 200, noStore: true });
      } catch (error) {
        return next(error);
      }
    },
  );

  // 6) POST /cancel
  router.post(
    '/cancel',
    ...createLimiter('cancel', 30, rateLimitMiddleware),
    strictOidcJsonParser,
    optAuth,
    async (req, res, next) => {
      try {
        service.assertTrustedOrigin(readSingleOrigin(req));
        if (hasDuplicateOidcCookie(req)) {
          return sendErrorResponse(res, req, 400, 'OIDC_INVALID_REQUEST', 'Duplicate auth cookie');
        }
        if (Object.keys(req.query ?? {}).length > 0) {
          return sendErrorResponse(
            res,
            req,
            400,
            'OIDC_INVALID_REQUEST',
            'Query parameters are not permitted',
          );
        }
        const body = parseOidcBody(oidcCancelBodySchema, req.body);
        await service.cancel({
          confirmationId: body.confirmationId ?? null,
          rawBrowserCookie: req.cookies?.[OIDC_BROWSER_COOKIE_NAME] ?? null,
          rawTxCookie: req.cookies?.[OIDC_TX_COOKIE_NAME] ?? null,
          rawFinishCookie: req.cookies?.[OIDC_FINISH_COOKIE_NAME] ?? null,
          principal: req.user ?? null,
        });
        clearTxCookie(res, secureCookie);
        clearFinishCookie(res, secureCookie);
        return sendNoContent(res, req, { noStore: true });
      } catch (error) {
        return next(error);
      }
    },
  );

  return router;
}
