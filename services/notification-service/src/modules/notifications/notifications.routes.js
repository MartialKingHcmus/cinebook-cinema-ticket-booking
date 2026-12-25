import { Router } from 'express';
import { z } from 'zod';
import { acceptsServiceToken } from '../../shared/service-auth.js';
import { enqueueEmail, notificationStatus } from './queue.service.js';
import { extractBearerToken, handle, readSingleHeader } from './notifications.controller.js';

const notificationIdParamSchema = z.strictObject({ id: z.uuid() });

// Candidate for /internal/notifications. No automatic registration in createApp.
export function notificationRoutes({ db, keys, webOrigin, publicKey }) {
  const router = Router();
  const authorize = (scope) => async (req) => {
    const token = extractBearerToken(req);
    return (await acceptsServiceToken({ publicKey, token, scope }))
      ? null
      : 'INVALID_SERVICE_TOKEN';
  };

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
