import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import {
  AppError,
  formatZodValidationDetails,
  sendErrorResponse,
  sendPaginatedResponse,
  sendSuccessResponse,
} from './errors.js';
import {
  bookingCodeParamSchema,
  customerBookingsQuerySchema,
  emailQrParamsSchema,
  guestTicketAccessBodySchema,
  showtimeIdParamSchema,
  staffAttendeesQuerySchema,
  staffCheckInBodySchema,
  ticketCodeParamSchema,
} from './schemas.js';

function parseOrThrow(schema, input, status, code, message) {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(status, code, message, formatZodValidationDetails(result.error));
  }
  return result.data;
}

function requireVerifiedActor(req, res, next) {
  if (!req.user?.id) {
    return sendErrorResponse(res, req, 401, 'UNAUTHENTICATED', 'Authentication required');
  }
  return next();
}

function handleRouterError(error, res, req, next) {
  if (error instanceof AppError || error?.isAppError) {
    return sendErrorResponse(res, req, error.status, error.code, error.message, error.details);
  }
  return next(error);
}

function createDefaultPublicRateLimiter(scopeName, { windowMs = 60_000, limit = 30 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${scopeName}:${ipKeyGenerator(req.ip || 'unknown')}`,
    handler: (req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
    },
  });
}

function createBookingCodeRateLimiter({ windowMs = 60_000, limit = 30 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const normalized = String(req.params?.bookingCode ?? '')
        .trim()
        .toUpperCase();
      return /^CBK[A-Z0-9]{4,13}$/.test(normalized)
        ? `public-booking-code:${normalized}`
        : 'public-booking-code:__invalid__';
    },
    handler: (req, res) => {
      res.set('Cache-Control', 'no-store');
      return sendErrorResponse(res, req, 429, 'RATE_LIMITED', 'Too many requests');
    },
  });
}

function resolvePublicLimiters(rateLimitMiddleware, scopeName, extraLimiters = []) {
  if (rateLimitMiddleware === false) {
    return [];
  }
  if (typeof rateLimitMiddleware === 'function') {
    return [rateLimitMiddleware];
  }
  if (Array.isArray(rateLimitMiddleware)) {
    return rateLimitMiddleware;
  }
  return [createDefaultPublicRateLimiter(scopeName), ...extraLimiters];
}

export function createPublicBookingTicketsRouter({ service, rateLimitMiddleware } = {}) {
  if (!service) {
    throw new TypeError('createPublicBookingTicketsRouter requires a service');
  }

  const router = express.Router();
  const lookupLimiters = resolvePublicLimiters(rateLimitMiddleware, 'public-booking-lookup', [
    createBookingCodeRateLimiter(),
  ]);
  const guestAccessLimiters = resolvePublicLimiters(rateLimitMiddleware, 'guest-ticket-access');
  const emailQrLimiters = resolvePublicLimiters(rateLimitMiddleware, 'email-qr-image');

  router.get(
    '/tickets/email-qr/:ticketId/:signature',
    ...emailQrLimiters,
    async (req, res, next) => {
      try {
        const parsed = emailQrParamsSchema.safeParse(req.params);
        if (!parsed.success) {
          throw new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
        }
        const pngBuffer = await service.getEmailQrPngBuffer(
          parsed.data.ticketId,
          parsed.data.signature,
        );
        res.set('Content-Type', 'image/png');
        res.set('Cache-Control', 'private, no-store');
        res.set('Cross-Origin-Resource-Policy', 'cross-origin');
        res.set('X-Content-Type-Options', 'nosniff');
        return res.status(200).send(pngBuffer);
      } catch (error) {
        res.set('Cache-Control', 'private, no-store');
        return handleRouterError(error, res, req, next);
      }
    },
  );

  router.get('/bookings/:bookingCode', ...lookupLimiters, async (req, res, next) => {
    try {
      const { bookingCode } = parseOrThrow(
        bookingCodeParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid bookingCode parameter',
      );
      const data = await service.getPublicBookingByCode(bookingCode);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  router.post('/tickets/:ticketCode/access', ...guestAccessLimiters, async (req, res, next) => {
    try {
      const { ticketCode } = parseOrThrow(
        ticketCodeParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid ticketCode parameter',
      );
      const body = parseOrThrow(
        guestTicketAccessBodySchema,
        req.body,
        422,
        'VALIDATION_ERROR',
        'Invalid ticket access request body',
      );
      const data = await service.accessGuestTicketByCode(ticketCode, body);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  return router;
}

export function createCustomerBookingTicketsRouter({ service, authenticate, authorize } = {}) {
  if (!service) {
    throw new TypeError('createCustomerBookingTicketsRouter requires a service');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError(
      'createCustomerBookingTicketsRouter requires authenticate and authorize middlewares',
    );
  }

  const router = express.Router();
  const guards = [authenticate, requireVerifiedActor, authorize('CUSTOMER')];

  router.get('/users/me/bookings', ...guards, async (req, res, next) => {
    try {
      const query = parseOrThrow(
        customerBookingsQuerySchema,
        req.query,
        400,
        'INVALID_REQUEST',
        'Invalid booking history query parameters',
      );
      const result = await service.listCustomerBookings(req.user.id, query);
      return sendPaginatedResponse(res, req, result, { noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  router.get('/tickets/:ticketCode', ...guards, async (req, res, next) => {
    try {
      const { ticketCode } = parseOrThrow(
        ticketCodeParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid ticketCode parameter',
      );
      const data = await service.getCustomerTicketByCode(ticketCode, req.user.id);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  return router;
}

export function createStaffBookingTicketsRouter({ service, authenticate, authorize } = {}) {
  if (!service) {
    throw new TypeError('createStaffBookingTicketsRouter requires a service');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError(
      'createStaffBookingTicketsRouter requires authenticate and authorize middlewares',
    );
  }

  const router = express.Router();
  const guards = [authenticate, requireVerifiedActor, authorize('STAFF', 'MANAGER', 'ADMIN')];

  router.get('/staff/showtimes/:showtimeId/attendees', ...guards, async (req, res, next) => {
    try {
      const { showtimeId } = parseOrThrow(
        showtimeIdParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid showtimeId parameter',
      );
      const query = parseOrThrow(
        staffAttendeesQuerySchema,
        req.query,
        400,
        'INVALID_REQUEST',
        'Invalid attendees query parameters',
      );
      const result = await service.listStaffShowtimeAttendees(req.user, showtimeId, query);
      return sendPaginatedResponse(res, req, result, { noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  router.post('/staff/check-ins/verify', ...guards, async (req, res, next) => {
    try {
      const body = parseOrThrow(
        staffCheckInBodySchema,
        req.body,
        422,
        'VALIDATION_ERROR',
        'Invalid check-in verification request body',
      );
      const data = await service.verifyStaffTicket(req.user, body);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  router.post('/staff/check-ins', ...guards, async (req, res, next) => {
    try {
      const body = parseOrThrow(
        staffCheckInBodySchema,
        req.body,
        422,
        'VALIDATION_ERROR',
        'Invalid check-in request body',
      );
      const data = await service.checkInStaffTicket(req.user, body);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  return router;
}
