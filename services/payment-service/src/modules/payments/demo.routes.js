import { Router } from 'express';
import { z } from 'zod';
import { parseBody, parseParams, parseQuery } from '@cinebook/contracts/http-validation';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { sendSuccess } from '@cinebook/contracts/http-responses';
import { simulatePayment } from './gateway.service.js';

export const demoParams = z.strictObject({ paymentId: z.uuid() });
export const demoBody = z.strictObject({ status: z.enum(['SUCCEEDED', 'FAILED']) });
const grant = z.object({ paymentId: z.uuid(), expiresAt: z.iso.datetime() });

function extractSingleBearerToken(req) {
  const values = [];
  if (Array.isArray(req.rawHeaders)) {
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() === 'authorization') {
        values.push(req.rawHeaders[i + 1]);
      }
    }
  } else if (typeof req.headers?.authorization === 'string') {
    values.push(req.headers.authorization);
  } else if (Array.isArray(req.headers?.authorization)) {
    values.push(...req.headers.authorization);
  }
  if (values.length !== 1 || typeof values[0] !== 'string') return null;
  const match = /^Bearer ([^\s,]+)$/.exec(values[0].trim());
  return match ? match[1] : null;
}

// verifyGrant must validate a demo-only credential and return a trusted payment binding.
export function createDemoRouter({
  db,
  enabled = false,
  nodeEnv = process.env.NODE_ENV,
  verifyGrant,
  requireCore,
}) {
  const router = Router();
  if (
    enabled !== true ||
    !['development', 'test'].includes(nodeEnv) ||
    process.env.NODE_ENV === 'production'
  )
    return router;
  if (typeof verifyGrant !== 'function') throw new TypeError('Missing demo verifier');
  if (typeof requireCore !== 'function')
    throw new TypeError('Missing Core authentication middleware');
  router.post('/:paymentId/mock-result', requireCore, async (req, res) => {
    const auth = req.internalAuth;
    if (!auth?.authenticated || auth.service !== 'core-service' || auth.mechanism !== 'api-key') {
      return sendErrorResponse(
        res,
        req,
        401,
        'UNAUTHORIZED',
        'Authenticated Core service required',
      );
    }
    const token = extractSingleBearerToken(req);
    let candidate = null;
    if (token) {
      try {
        candidate = await verifyGrant(token);
      } catch {
        candidate = null;
      }
    }
    const checked = grant.safeParse(candidate);
    if (!checked.success || Date.parse(checked.data.expiresAt) <= Date.now())
      return sendErrorResponse(res, req, 401, 'UNAUTHORIZED', 'Valid demo credential required');
    const { paymentId } = parseParams(demoParams, req.params);
    if (paymentId.toLowerCase() !== checked.data.paymentId.toLowerCase())
      return sendErrorResponse(res, req, 403, 'FORBIDDEN', 'Payment outside demo grant');
    parseQuery(z.strictObject({}), req.query);
    const { status } = parseBody(demoBody, req.body);
    const { outcome } = await simulatePayment(db, { paymentId, status });
    if (outcome === 'NOT_FOUND')
      return sendErrorResponse(res, req, 404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    if (outcome === 'EXPIRED' || outcome === 'CONFLICT')
      return sendErrorResponse(
        res,
        req,
        409,
        outcome === 'EXPIRED' ? 'PAYMENT_EXPIRED' : 'PAYMENT_CONFLICT',
        'Payment cannot accept this result',
      );
    return sendSuccess(res, req, { outcome }, { noStore: true });
  });
  return router;
}
