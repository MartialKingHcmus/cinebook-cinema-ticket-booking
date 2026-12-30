import { reviewDecision } from '@cinebook/contracts';
import express from 'express';
import {
  DomainError,
  formatZodValidationDetails,
  sendErrorResponse,
  sendPaginatedResponse,
  sendSuccessResponse,
} from './errors.js';
import {
  adminCancelBodySchema,
  bookingIdParamSchema,
  managerBookingsQuerySchema,
} from './schemas.js';

function parseOrThrow(schema, input, status, code, message) {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new DomainError(status, code, message, formatZodValidationDetails(result.error));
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
  if (error instanceof DomainError || error?.isAppError) {
    return sendErrorResponse(res, req, error.status, error.code, error.message, error.details);
  }
  return next(error);
}

export function createManagerBookingsRouter({ service, authenticate, authorize } = {}) {
  if (!service) {
    throw new TypeError('createManagerBookingsRouter requires a service');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError(
      'createManagerBookingsRouter requires authenticate and authorize middlewares',
    );
  }

  const router = express.Router();
  const guards = [authenticate, requireVerifiedActor, authorize('MANAGER', 'ADMIN')];

  router.get('/manager/bookings', ...guards, async (req, res, next) => {
    try {
      const query = parseOrThrow(
        managerBookingsQuerySchema,
        req.query,
        400,
        'INVALID_REQUEST',
        'Invalid manager bookings query parameters',
      );
      const result = await service.listOperationsBookings(req.user, query);
      return sendPaginatedResponse(res, req, result, { noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  router.get('/manager/bookings/:bookingId', ...guards, async (req, res, next) => {
    try {
      const { bookingId } = parseOrThrow(
        bookingIdParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid bookingId parameter',
      );
      const data = await service.getOperationsBookingDetail(req.user, bookingId);
      return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  return router;
}

export function createAdminBookingsRouter({ service, authenticate, authorize } = {}) {
  if (!service) {
    throw new TypeError('createAdminBookingsRouter requires a service');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError(
      'createAdminBookingsRouter requires authenticate and authorize middlewares',
    );
  }

  const router = express.Router();
  const guards = [authenticate, requireVerifiedActor, authorize('ADMIN')];

  for (const method of ['get', 'post']) {
    router[method](
      '/admin/bookings/:bookingId/refund-review',
      ...guards,
      async (req, res, next) => {
        try {
          const { bookingId } = parseOrThrow(
            bookingIdParamSchema,
            req.params,
            400,
            'INVALID_REQUEST',
            'Invalid booking',
          );
          const input =
            method === 'post'
              ? parseOrThrow(reviewDecision, req.body, 422, 'VALIDATION_ERROR', 'Invalid review')
              : null;
          const data = await service.reviewRefund(req.user, bookingId, input, req.id);
          return sendSuccessResponse(res, req, data, { status: 200, noStore: true });
        } catch (error) {
          return handleRouterError(error, res, req, next);
        }
      },
    );
  }
  router.post('/admin/bookings/:bookingId/cancel', ...guards, async (req, res, next) => {
    try {
      const { bookingId } = parseOrThrow(
        bookingIdParamSchema,
        req.params,
        400,
        'INVALID_REQUEST',
        'Invalid bookingId parameter',
      );
      const body = parseOrThrow(
        adminCancelBodySchema,
        req.body,
        422,
        'VALIDATION_ERROR',
        'Invalid operational cancellation request body',
      );
      const result = await service.cancelBookingAsAdmin(req.user, bookingId, body);
      return sendSuccessResponse(res, req, result.data, {
        status: result.statusCode,
        noStore: true,
      });
    } catch (error) {
      return handleRouterError(error, res, req, next);
    }
  });

  return router;
}
