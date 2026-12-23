import { Router } from 'express';
import { matchesApiKey, acceptsServiceToken } from '../../shared/service-auth.js';
import { handle } from './payments.controller.js';
import { createPayment, lookupPayment, refundPayment, paymentFacts } from './ledger.service.js';
import { refund, attemptKey } from './ledger.schema.js';

// Standalone contract candidate. Requires Core tracing and JSON middleware before mounting.
export function paymentRoutes({ db, apiKey, publicKey, webOrigin }) {
  const router = Router();
  const keyAuth = (req) => (matchesApiKey(req.get('X-Api-Key'), apiKey) ? null : 'INVALID_API_KEY');
  const factsAuth = async (req) => {
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    return (await acceptsServiceToken({ publicKey, token, scope: 'payments:facts:read' }))
      ? null
      : 'INVALID_SERVICE_TOKEN';
  };
  const invalid = { status: 400, code: 'INVALID_REQUEST' };
  router.post(
    '/',
    handle(keyAuth, (req) => {
      const key = req.get('Idempotency-Key');
      if (!key) return invalid;
      return createPayment(db, req.body, key, webOrigin);
    }),
  );
  router.get(
    '/',
    handle(keyAuth, (req) => {
      if (!Object.hasOwn(req.query, 'bookingReference')) return invalid;
      return lookupPayment(db, req.query);
    }),
  );
  router.get(
    '/:paymentId',
    handle(keyAuth, (req) => lookupPayment(db, req.params)),
  );
  router.post(
    '/:paymentId/refund',
    handle(keyAuth, (req) => {
      const key = req.get('Idempotency-Key');
      if (!attemptKey.safeParse(key).success) return invalid;
      const body = refund.omit({ paymentId: true }).parse(req.body);
      return refundPayment(db, { ...body, paymentId: req.params.paymentId }, key);
    }),
  );
  router.post(
    '/facts/batch',
    handle(factsAuth, async (req) => ({ status: 200, data: await paymentFacts(db, req.body) })),
  );
  return router;
}
