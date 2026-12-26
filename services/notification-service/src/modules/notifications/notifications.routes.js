import { Router } from 'express';
import { z } from 'zod';
import { sendErrorResponse } from '@cinebook/contracts/http-errors';
import { createTrustedInternalRequestIdMiddleware } from '@cinebook/contracts/request-context';
import {
  acceptsServiceToken,
  createRequireServiceTokenMiddleware,
} from '../../shared/service-auth.js';
import { enqueueEmail, notificationStatus } from './queue.service.js';
import { extractBearerToken, handle, readSingleHeader } from './notifications.controller.js';

const notificationIdParamSchema = z.strictObject({ id: z.uuid() });

// Candidate for /internal/notifications. No automatic registration in createApp.
// Adopts M06.5 createRequireServiceTokenMiddleware when publicKeys map is supplied,
// while preserving single-key fallback for standalone TV5 tests.
export function notificationRoutes({ db, keys, webOrigin, publicKeys, publicKey }) {
  const router = Router();
  const hasPublicKeysMap =
    publicKeys && typeof publicKeys === 'object' && Object.keys(publicKeys).length > 0;
  const serviceTokenMw = hasPublicKeysMap
    ? createRequireServiceTokenMiddleware({ publicKeys })
    : null;
  const authorize = (scope) =>
    serviceTokenMw ?? [
      async function authenticateLegacyToken(req, res, next) {
        const token = extractBearerToken(req);
        if (!(await acceptsServiceToken({ publicKey, token, scope }))) {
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
          audience: 'notification-service',
          scope,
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
    '/email',
    handle(authorize('notifications:send'), (req) =>
      enqueueEmail(
        { db, keys, webOrigin },
        {
          key: readSingleHeader(req, 'idempotency-key'),
          requestId: req.id,
          message: req.body,
        },
      ),
    ),
  );

  router.get(
    '/:id',
    handle(authorize('notifications:read'), (req) => {
      const parsedParams = notificationIdParamSchema.safeParse(req.params);
      if (!parsedParams.success) {
        return {
          status: 400,
          code: 'INVALID_REQUEST',
          details: [{ path: 'params.id', issue: 'Invalid notification id parameter' }],
        };
      }
      return notificationStatus(db, parsedParams.data.id);
    }),
  );

  return router;
}
