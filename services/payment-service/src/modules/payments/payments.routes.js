import { reviewInput } from '@cinebook/contracts';
import { reviewRefund } from './ledger.service.js';
import { Router } from 'express';
import { z } from 'zod';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';
import {
  acceptsServiceToken,
  createRequireApiKeyMiddleware,
  createRequireServiceTokenMiddleware,
} from '../../shared/service-auth.js';
import {
  extractBearerToken,
  formatSafeValidationDetails,
  handle,
  readSingleHeader,
} from './payments.controller.js';
import { createPayment, lookupPayment, refundPayment, paymentFacts } from './ledger.service.js';
import {
  attemptKey,
  batch,
  creation,
  refund,
  reference,
  createIdempotencyKeySchema,
} from './ledger.schema.js';

const paymentIdParamSchema = z.strictObject({ paymentId: z.uuid().toLowerCase() });
const bookingReferenceQuerySchema = z.strictObject({
  bookingReference: reference,
});
const refundBodySchema = refund.omit({ paymentId: true });

function badRequest(path, issue) {
  return { status: 400, code: 'INVALID_REQUEST', details: [{ path, issue }] };
}

function unprocessableBody(error) {
  return {
    status: 422,
    code: 'VALIDATION_ERROR',
    details: formatSafeValidationDetails(error, 'body'),
  };
}

// Standalone contract candidate. Requires Core tracing and JSON middleware before mounting.
// Adopts M06.5 internal auth middlewares when configured (supporting key rotation + endpoint allowlist)
// while preserving single-key fallback for unit harnesses.
export function paymentRoutes({
  db,
  apiKey,
  previousApiKey,
  publicKeys,
  publicKey,
  webOrigin,
  vnpay,
}) {
  const router = Router();
  const keyAuth = createRequireApiKeyMiddleware({
    apiKey,
    previousApiKey,
    unauthorizedCode: 'INVALID_API_KEY',
  });

  const factsAuth =
    publicKeys && typeof publicKeys === 'object' && Object.keys(publicKeys).length > 0
      ? createRequireServiceTokenMiddleware({ publicKeys })
      : [
          async function authenticateLegacyFacts(req, res, next) {
            const token = extractBearerToken(req);
            if (!(await acceptsServiceToken({ publicKey, token, scope: 'payments:facts:read' }))) {
              res.set('Cache-Control', 'no-store');
              return sendErrorResponse(
                res,
                req,
                401,
                'INVALID_SERVICE_TOKEN',
                'Service token is missing, expired or has invalid scope',
              );
            }
            req.serviceAuth = Object.freeze({
              authenticated: true,
              issuer: 'core-service',
              audience: 'payment-service',
              scope: 'payments:facts:read',
            });
            req.internalAuth = Object.freeze({
              authenticated: true,
              service: 'core-service',
              mechanism: 'ed25519-jwt',
            });
            return next();
          },
          createTrustedInternalRequestIdMiddleware({ requireHeader: true }),
        ];

  router.post(
    '/',
    handle(keyAuth, (req) => {
      const key = readSingleHeader(req, 'idempotency-key');
      if (!key || !createIdempotencyKeySchema.safeParse(key).success) {
        return badRequest('headers.idempotency-key', 'Missing or invalid Idempotency-Key header');
      }
      const parsedBody = creation.safeParse(req.body);
      if (!parsedBody.success) return unprocessableBody(parsedBody.error);
      if (key !== 'payment:booking:' + parsedBody.data.bookingId) {
        return badRequest('headers.idempotency-key', 'Idempotency-Key does not match bookingId');
      }
      return createPayment(db, parsedBody.data, key, webOrigin, vnpay);
    }),
  );

  router.get(
    '/',
    handle(keyAuth, (req) => {
      const parsedQuery = bookingReferenceQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        return badRequest('query.bookingReference', 'Invalid bookingReference query parameter');
      }
      return lookupPayment(db, parsedQuery.data);
    }),
  );

  router.get(
    '/:paymentId',
    handle(keyAuth, (req) => {
      const parsedParams = paymentIdParamSchema.safeParse(req.params);
      if (!parsedParams.success) {
        return badRequest('params.paymentId', 'Invalid paymentId parameter');
      }
      return lookupPayment(db, parsedParams.data);
    }),
  );

  for (const verb of ['get', 'post']) {
    router[verb](
      '/:paymentId/refund-review',
      handle(keyAuth, (req) => {
        const key = readSingleHeader(req, 'idempotency-key');
        if (!attemptKey.safeParse(key).success)
          return badRequest('headers.idempotency-key', 'Invalid refund key');
        const { paymentId } = paymentIdParamSchema.parse(req.params);
        return reviewRefund(
          db,
          paymentId,
          key,
          verb === 'post' ? reviewInput.parse(req.body) : null,
          vnpay,
        );
      }),
    );
  }
  router.post(
    '/:paymentId/refund',
    handle(keyAuth, (req) => {
      const key = readSingleHeader(req, 'idempotency-key');
      if (!key || !attemptKey.safeParse(key).success) {
        return badRequest('headers.idempotency-key', 'Missing or invalid Idempotency-Key header');
      }
      const parsedParams = paymentIdParamSchema.safeParse(req.params);
      if (!parsedParams.success) {
        return badRequest('params.paymentId', 'Invalid paymentId parameter');
      }
      const parsedBody = refundBodySchema.safeParse(req.body);
      if (!parsedBody.success) return unprocessableBody(parsedBody.error);
      return refundPayment(
        db,
        { ...parsedBody.data, paymentId: parsedParams.data.paymentId },
        key,
        {
          vnpay,
        },
      );
    }),
  );

  router.post(
    '/facts/batch',
    handle(factsAuth, async (req) => {
      const parsedBody = batch.safeParse(req.body);
      if (!parsedBody.success) return unprocessableBody(parsedBody.error);
      return { status: 200, data: await paymentFacts(db, parsedBody.data) };
    }),
  );

  return router;
}
