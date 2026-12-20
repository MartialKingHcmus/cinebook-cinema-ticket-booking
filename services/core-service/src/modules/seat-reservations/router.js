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

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function requireVerifiedOptionalUser(req, res, next) {
  const authorizationHeader = req.get('authorization');
  if (typeof authorizationHeader === 'string' && authorizationHeader.trim().length > 0) {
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

export function createSeatReservationsRouter({ service, optionalAuthenticate }) {
  if (typeof optionalAuthenticate !== 'function') {
    throw new TypeError('createSeatReservationsRouter requires an optionalAuthenticate middleware');
  }

  const router = express.Router();

  router.get('/showtimes/:showtimeId/seats', async (req, res, next) => {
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

      const result = await service.getSeatMap({
        showtimeId: parsedParams.data.showtimeId,
        ifNoneMatch: req.get('If-None-Match'),
      });

      res.setHeader('ETag', result.etag);
      res.setHeader('Cache-Control', 'no-cache');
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
