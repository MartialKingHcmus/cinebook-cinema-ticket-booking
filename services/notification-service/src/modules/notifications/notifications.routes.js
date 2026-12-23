import { Router } from 'express';
import { acceptsServiceToken } from '../../shared/service-auth.js';
import { enqueueEmail, notificationStatus } from './queue.service.js';
import { handle } from './notifications.controller.js';

// Candidate for /internal/notifications. No automatic registration in createApp.
export function notificationRoutes({ db, keys, webOrigin, publicKey }) {
  const router = Router();
  const authorize = (scope) => async (req) => {
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    return (await acceptsServiceToken({ publicKey, token, scope }))
      ? null
      : 'INVALID_SERVICE_TOKEN';
  };
  router.post(
    '/email',
    handle(authorize('notifications:send'), (req) =>
      enqueueEmail(
        { db, keys, webOrigin },
        { key: req.get('Idempotency-Key'), requestId: req.id, message: req.body },
      ),
    ),
  );
  router.get(
    '/:id',
    handle(authorize('notifications:read'), (req) => notificationStatus(db, req.params.id)),
  );
  return router;
}
