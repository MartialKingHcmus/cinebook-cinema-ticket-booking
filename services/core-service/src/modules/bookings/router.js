import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { sendSuccess } from '@cinebook/contracts/http-responses';
import { DomainError, formatZodValidationDetails, sendErrorResponse } from './errors.js';
import {
  bookingCodeParamSchema,
  cancelBookingBodySchema,
  createBookingBodySchema,
  idempotencyKeyHeaderSchema,
  mockPaymentBodySchema,
  resendBookingEmailBodySchema,
} from './schemas.js';

function noopOptionalAuth(_req, _res, next) {
  next();
}

function createDefaultScopedRateLimiter(keyPrefix, { windowMs = 60_000, limit = 30 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${keyPrefix}:${ipKeyGenerator(req.ip || 'unknown')}`,
    handler: (req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
    },
  });
}

function resolveScopedLimiters(rateLimitMiddleware, keyPrefix, options) {
  if (rateLimitMiddleware === false) return [];
  if (typeof rateLimitMiddleware === 'function') return [rateLimitMiddleware];
  if (Array.isArray(rateLimitMiddleware)) return rateLimitMiddleware;
  return [createDefaultScopedRateLimiter(keyPrefix, options)];
}

export function createBookingsRouter({
  checkoutService,
  refundService,
  resendEmailService = null,
  mockPaymentService = null,
  mockPaymentEnabled = false,
  optionalAuthenticate = noopOptionalAuth,
  rateLimitMiddleware,
}) {
  const router = express.Router();
  const cancelLimiters = resolveScopedLimiters(rateLimitMiddleware, 'booking-cancel');
  const resendLimiters = resolveScopedLimiters(rateLimitMiddleware, 'booking-resend-email', {
    limit: 5,
  });
  const mockPaymentLimiters = resolveScopedLimiters(rateLimitMiddleware, 'booking-mock-payment');

  router.get('/bookings/payment-options', (req, res) => {
    const options =
      typeof checkoutService.getPaymentOptions === 'function'
        ? checkoutService.getPaymentOptions()
        : { providers: [], defaultProvider: null };
    return sendSuccess(res, req, options, { status: 200, noStore: true });
  });

  router.post('/bookings', optionalAuthenticate, async (req, res, next) => {
    try {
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

      const parsedBody = createBookingBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return sendErrorResponse(
          res,
          req,
          422,
          'VALIDATION_ERROR',
          'Invalid booking request body',
          formatZodValidationDetails(parsedBody.error),
        );
      }

      const result = await checkoutService.createBooking({
        customerIp: req.ip,
        holdId: parsedBody.data.holdId,
        acceptedTotalVnd: parsedBody.data.acceptedTotalVnd,
        comboItems: parsedBody.data.comboItems,
        contact: parsedBody.data.contact,
        paymentProvider: parsedBody.data.paymentProvider,
        idempotencyKey: parsedKey.data,
        userId: req.user?.id ?? null,
        holdToken: req.get('X-Hold-Token') ?? null,
      });

      return sendSuccess(res, req, result.booking, {
        status: result.replayed ? 200 : 201,
        noStore: true,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        return sendErrorResponse(res, req, error.status, error.code, error.message, error.details);
      }
      return next(error);
    }
  });

  router.post(
    '/bookings/:bookingCode/cancel',
    ...cancelLimiters,
    optionalAuthenticate,
    async (req, res, next) => {
      try {
        const parsedParams = bookingCodeParamSchema.safeParse(req.params);
        if (!parsedParams.success) {
          return sendErrorResponse(
            res,
            req,
            400,
            'INVALID_REQUEST',
            'Invalid bookingCode parameter',
            formatZodValidationDetails(parsedParams.error),
          );
        }

        const parsedBody = cancelBookingBodySchema.safeParse(req.body ?? {});
        if (!parsedBody.success) {
          return sendErrorResponse(
            res,
            req,
            422,
            'VALIDATION_ERROR',
            'Invalid cancellation request body',
            formatZodValidationDetails(parsedBody.error),
          );
        }

        const result = await refundService.requestCancellation({
          bookingCode: parsedParams.data.bookingCode,
          userId: req.user?.id ?? null,
          email: parsedBody.data.email ?? null,
        });

        return sendSuccess(res, req, result.data, { status: result.statusCode, noStore: true });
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

  if (resendEmailService) {
    router.post(
      '/bookings/:bookingCode/resend-email',
      ...resendLimiters,
      optionalAuthenticate,
      async (req, res, next) => {
        try {
          const parsedParams = bookingCodeParamSchema.safeParse(req.params);
          if (!parsedParams.success) {
            return sendErrorResponse(
              res,
              req,
              400,
              'INVALID_REQUEST',
              'Invalid bookingCode parameter',
              formatZodValidationDetails(parsedParams.error),
            );
          }

          const parsedBody = resendBookingEmailBodySchema.safeParse(req.body ?? {});
          if (!parsedBody.success) {
            return sendErrorResponse(
              res,
              req,
              422,
              'VALIDATION_ERROR',
              'Invalid resend email request body',
              formatZodValidationDetails(parsedBody.error),
            );
          }

          const result = await resendEmailService.resendBookingTicketsEmail({
            bookingCode: parsedParams.data.bookingCode,
            userId: req.user?.id ?? null,
            email: parsedBody.data.email ?? null,
          });

          return sendSuccess(res, req, result.data, { status: result.statusCode, noStore: true });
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
  }

  if (mockPaymentEnabled === true && mockPaymentService) {
    router.post(
      '/bookings/:bookingCode/mock-payment',
      ...mockPaymentLimiters,
      optionalAuthenticate,
      async (req, res, next) => {
        try {
          const parsedParams = bookingCodeParamSchema.safeParse(req.params);
          if (!parsedParams.success) {
            return sendErrorResponse(
              res,
              req,
              400,
              'INVALID_REQUEST',
              'Invalid bookingCode parameter',
              formatZodValidationDetails(parsedParams.error),
            );
          }

          const parsedBody = mockPaymentBodySchema.safeParse(req.body);
          if (!parsedBody.success) {
            return sendErrorResponse(
              res,
              req,
              422,
              'VALIDATION_ERROR',
              'Invalid mock payment request body',
              formatZodValidationDetails(parsedBody.error),
            );
          }

          const result = await mockPaymentService.submitMockPayment({
            bookingCode: parsedParams.data.bookingCode,
            status: parsedBody.data.status,
            userId: req.user?.id ?? null,
            email: parsedBody.data.email ?? null,
          });

          return sendSuccess(res, req, result, { status: 200, noStore: true });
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
  }

  return router;
}

export function createPaymentWebhookRouter({ webhookService }) {
  const router = express.Router();

  router.post(
    '/payment-events',
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res, next) => {
      try {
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
        const result = await webhookService.handlePaymentEvent({
          rawBody,
          headers: req.headers,
        });
        return sendSuccess(res, req, result, { status: 200, noStore: true });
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
