import express from 'express';
import {
  DomainError,
  formatZodValidationDetails,
  resolveRequestId,
  sendErrorResponse,
} from './errors.js';
import {
  createSeatHoldBodySchema,
  holdIdParamSchema,
  idempotencyKeyHeaderSchema,
  showtimeIdParamSchema,
} from './schemas.js';
import { GUEST_SESSION_COOKIE_NAME, GUEST_SESSION_TTL_MS } from './tokens.js';

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function readCookie(req, cookieName) {
  if (req.cookies && typeof req.cookies[cookieName] === 'string') {
    return req.cookies[cookieName];
  }
  const cookieHeader = req.get('cookie');
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return null;
  }
  for (const entry of cookieHeader.split(';')) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    if (entry.slice(0, eqIdx).trim() === cookieName) {
      const rawValue = entry.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

function hasAuthorizationCredential(req) {
  const authorizationHeader = req.get('authorization');
  return typeof authorizationHeader === 'string' && authorizationHeader.trim().length > 0;
}

function requireVerifiedOptionalUser(req, res, next) {
  if (hasAuthorizationCredential(req)) {
    if (!req.user?.id) {
      return sendErrorResponse(
        res,
        req,
        401,
        'UNAUTHORIZED',
        'Invalid or unverified authorization credentials',
      );
    }
  }
  return next();
}

export function createSeatReservationsRouter({
  service,
  optionalAuthenticate,
  cookieSecure = process.env.NODE_ENV === 'production',
}) {
  if (typeof optionalAuthenticate !== 'function') {
    throw new TypeError('createSeatReservationsRouter requires an optionalAuthenticate middleware');
  }

  const router = express.Router();

  router.get('/showtimes/:showtimeId/seats', optionalAuthenticate, async (req, res, next) => {
    try {
      const parsedParams = showtimeIdParamSchema.safeParse(req.params);
      if (!parsedParams.success) {
        return sendErrorResponse(
          res,
          req,
          400,
          'INVALID_REQUEST',
          'Invalid showtimeId parameter',
          formatZodValidationDetails(parsedParams.error),
        );
      }

      const isGuestCaller = !req.user?.id && !hasAuthorizationCredential(req);
      const incomingGuestCookie = isGuestCaller ? readCookie(req, GUEST_SESSION_COOKIE_NAME) : null;
      const guestSessionStatus = isGuestCaller
        ? service.verifyGuestSession(incomingGuestCookie)
        : { valid: true };
      const needsGuestBootstrap = isGuestCaller && !guestSessionStatus.valid;

      const result = await service.getSeatMap({
        showtimeId: parsedParams.data.showtimeId,
        ifNoneMatch: needsGuestBootstrap ? undefined : req.get('If-None-Match'),
      });

      res.vary('Cookie');
      res.vary('Authorization');
      res.setHeader('ETag', result.etag);

      if (needsGuestBootstrap) {
        const issued = service.issueGuestSession();
        res.cookie(GUEST_SESSION_COOKIE_NAME, issued.cookieValue, {
          httpOnly: true,
          sameSite: 'lax',
          path: '/api/v1',
          secure: cookieSecure,
          maxAge: service.guestSessionTtlMs ?? GUEST_SESSION_TTL_MS,
        });
        res.setHeader('Cache-Control', 'private, no-store');
        // Send JSON directly via res.end() to bypass Express automatic req.fresh -> 304 conversion during guest bootstrap.
        const bootstrapPayload = JSON.stringify({
          data: result.data,
          meta: { requestId: resolveRequestId(req) },
        });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', Buffer.byteLength(bootstrapPayload, 'utf8'));
        if (req.method === 'HEAD') {
          return res.status(200).end();
        }
        return res.status(200).end(bootstrapPayload);
      }

      res.setHeader('Cache-Control', 'private, no-cache');
      if (result.notModified) {
        return res.status(304).end();
      }

      return res.status(200).json({
        data: result.data,
        meta: { requestId: resolveRequestId(req) },
      });
    } catch (error) {
      if (error instanceof DomainError) {
        return sendErrorResponse(res, req, error.status, error.code, error.message, error.details);
      }
      return next(error);
    }
  });

  router.post(
    '/showtimes/:showtimeId/seat-holds',
    optionalAuthenticate,
    requireVerifiedOptionalUser,
    async (req, res, next) => {
      try {
        const parsedParams = showtimeIdParamSchema.safeParse(req.params);
        if (!parsedParams.success) {
          return sendErrorResponse(
            res,
            req,
            400,
            'INVALID_REQUEST',
            'Invalid showtimeId parameter',
            formatZodValidationDetails(parsedParams.error),
          );
        }

        const parsedKey = idempotencyKeyHeaderSchema.safeParse(req.get('Idempotency-Key'));
        if (!parsedKey.success) {
          return sendErrorResponse(
            res,
            req,
            400,
            'INVALID_REQUEST',
            'Valid Idempotency-Key header is required',
            formatZodValidationDetails(parsedKey.error),
          );
        }

        const parsedBody = createSeatHoldBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          return sendErrorResponse(
            res,
            req,
            422,
            'VALIDATION_ERROR',
            'Invalid seat hold request body',
            formatZodValidationDetails(parsedBody.error),
          );
        }

        const result = await service.createSeatHold({
          showtimeId: parsedParams.data.showtimeId,
          seatIds: parsedBody.data.seatIds,
          replaceHoldId: parsedBody.data.replaceHoldId,
          replaceHoldToken: parsedBody.data.replaceHoldToken,
          idempotencyKey: parsedKey.data,
          userId: req.user?.id ?? null,
          clientIp: getClientIp(req),
          guestSessionCookie: req.user?.id ? null : readCookie(req, GUEST_SESSION_COOKIE_NAME),
        });

        return res.status(result.replayed ? 200 : 201).json({
          data: result.hold,
          meta: { requestId: resolveRequestId(req) },
        });
      } catch (error) {
        if (error instanceof DomainError) {
          return sendErrorResponse(
            res,
            req,
            error.status,
            error.code,
            error.message,
            error.details,
          );
        }
        return next(error);
      }
    },
  );

  router.delete(
    '/seat-holds/:holdId',
    optionalAuthenticate,
    requireVerifiedOptionalUser,
    async (req, res, next) => {
      try {
        const parsedParams = holdIdParamSchema.safeParse(req.params);
        if (!parsedParams.success) {
          return sendErrorResponse(
            res,
            req,
            400,
            'INVALID_REQUEST',
            'Invalid holdId parameter',
            formatZodValidationDetails(parsedParams.error),
          );
        }

        await service.releaseSeatHold({
          holdId: parsedParams.data.holdId,
          userId: req.user?.id ?? null,
          holdToken: req.get('X-Hold-Token') ?? null,
        });

        return res.status(204).end();
      } catch (error) {
        if (error instanceof DomainError) {
          return sendErrorResponse(
            res,
            req,
            error.status,
            error.code,
            error.message,
            error.details,
          );
        }
        return next(error);
      }
    },
  );

  return router;
}
