import { ZodError } from 'zod';
import {
  resolveCanonicalRequestId,
  sendErrorResponse,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';

const DEFAULT_ERROR_MESSAGES = Object.freeze({
  INVALID_REQUEST: 'Invalid request',
  VALIDATION_ERROR: 'Request validation failed',
  INVALID_API_KEY: 'Missing or invalid API key',
  INVALID_SERVICE_TOKEN: 'Service token is missing, expired or has invalid scope',
  PAYMENT_NOT_FOUND: 'Payment not found',
  IDEMPOTENCY_CONFLICT: 'Idempotency key already used with different payload',
  REFUND_REJECTED: 'Payment cannot be refunded in current state',
  REFUND_IN_PROGRESS: 'Refund is currently in progress',
  SERVICE_UNAVAILABLE: 'Service temporarily unavailable',
});

export function readSingleHeader(req, name) {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractBearerToken(req) {
  const header = readSingleHeader(req, 'authorization');
  if (!header) return undefined;
  return /^Bearer ([^\s]+)$/i.exec(header)?.[1];
}

export function formatSafeValidationDetails(error, fallbackPath = 'body') {
  if (!(error instanceof ZodError) || error.issues.length === 0) {
    return [{ path: fallbackPath, issue: 'Invalid input' }];
  }
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : fallbackPath,
    issue: 'Invalid input',
  }));
}

function reply(req, res, { status, data, code, message, details }) {
  res.set('Cache-Control', 'no-store');
  if (data !== undefined) {
    return res.status(status).json({
      data,
      meta: { requestId: resolveCanonicalRequestId(req, res) },
    });
  }
  const resolvedMessage =
    message ?? DEFAULT_ERROR_MESSAGES[code] ?? 'Request could not be completed';
  const isValidation = code === 'INVALID_REQUEST' || code === 'VALIDATION_ERROR';
  const resolvedDetails =
    details ??
    (isValidation
      ? [{ path: status === 400 ? 'request' : 'body', issue: 'Invalid input' }]
      : undefined);
  return sendErrorResponse(res, req, status, code, resolvedMessage, resolvedDetails);
}

export function handle(authorize, operation) {
  return [
    async function authenticate(req, res, next) {
      const denied = await authorize(req);
      if (denied) return reply(req, res, { status: 401, code: denied });
      req.internalAuth = { authenticated: true };
      next();
    },
    createTrustedInternalRequestIdMiddleware({ requireHeader: true }),
    async function controller(req, res) {
      res.set('Cache-Control', 'no-store');
      try {
        return reply(req, res, await operation(req));
      } catch (error) {
        if (error instanceof ZodError) {
          return reply(req, res, {
            status: 422,
            code: 'VALIDATION_ERROR',
            details: formatSafeValidationDetails(error, 'body'),
          });
        }
        req.log?.warn?.(
          {
            err: toSafeDiagnosticError(error),
            httpStatus: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
          },
          'payment HTTP operation failed',
        );
        return reply(req, res, { status: 503, code: 'SERVICE_UNAVAILABLE' });
      }
    },
  ];
}
