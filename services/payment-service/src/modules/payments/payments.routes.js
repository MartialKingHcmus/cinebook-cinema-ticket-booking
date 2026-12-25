import { Router } from 'express';
import { z } from 'zod';
import { matchesApiKey, acceptsServiceToken } from '../../shared/service-auth.js';
import {
  extractBearerToken,
  formatSafeValidationDetails,
  handle,
  readSingleHeader,
} from './payments.controller.js';
import { createPayment, lookupPayment, refundPayment, paymentFacts } from './ledger.service.js';
import { attemptKey, batch, creation, refund } from './ledger.schema.js';

const paymentIdParamSchema = z.strictObject({ paymentId: z.uuid().toLowerCase() });
const bookingReferenceQuerySchema = z.strictObject({
  bookingReference: z.string().min(1).max(16).regex(/^\S+$/),
});
const createIdempotencyKeySchema = z
  .string()
  .regex(/^payment:booking:[a-f0-9-]{36}$/)
  .refine((value) => z.uuid().safeParse(value.slice('payment:booking:'.length)).success);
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
export function paymentRoutes({ db, apiKey, publicKey, webOrigin }) {
  const router = Router();
  const keyAuth = (req) =>
    matchesApiKey(readSingleHeader(req, 'x-api-key'), apiKey) ? null : 'INVALID_API_KEY';
  const factsAuth = async (req) => {
    const token = extractBearerToken(req);
    return (await acceptsServiceToken({ publicKey, token, scope: 'payments:facts:read' }))
      ? null
      : 'INVALID_SERVICE_TOKEN';
  };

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
      return createPayment(db, parsedBody.data, key, webOrigin);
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
      return refundPayment(db, { ...parsedBody.data, paymentId: parsedParams.data.paymentId }, key);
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
