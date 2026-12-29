import express from 'express';
import { sendSuccess, sendPaginated } from '@cinebook/contracts/http-responses';
import { parseBody, parseParams, parseQuery } from '@cinebook/contracts/http-validation';
import {
  adminUsersQuerySchema,
  updateMeBodySchema,
  updateUserClustersBodySchema,
  updateUserRolesBodySchema,
  updateUserStatusBodySchema,
  userIdParamSchema,
} from './auth.schemas.js';

export function createUsersRouter({ service, authenticate } = {}) {
  if (!service) {
    throw new TypeError('createUsersRouter requires service');
  }
  if (typeof authenticate !== 'function') {
    throw new TypeError('createUsersRouter requires authenticate middleware');
  }

  const router = express.Router();
  const authGuard = authenticate();

  router.get('/me', authGuard, async (req, res, next) => {
    try {
      const profile = await service.getMe(req.user.id);
      return sendSuccess(res, req, profile, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.patch('/me', authGuard, async (req, res, next) => {
    try {
      const body = parseBody(updateMeBodySchema, req.body, { input: req.body });
      const profile = await service.updateMe(req.user.id, body);
      return sendSuccess(res, req, profile, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export function createAdminUsersRouter({ service, authenticate, authorize } = {}) {
  if (!service) {
    throw new TypeError('createAdminUsersRouter requires service');
  }
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new TypeError('createAdminUsersRouter requires authenticate and authorize middlewares');
  }

  const router = express.Router();
  const guards = [authenticate(), authorize('admin')];

  router.get('/', ...guards, async (req, res, next) => {
    try {
      const query = parseQuery(adminUsersQuerySchema, req.query, { input: req.query });
      const result = await service.listUsers(query);
      return sendPaginated(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/:userId', ...guards, async (req, res, next) => {
    try {
      const { userId } = parseParams(userIdParamSchema, req.params, { input: req.params });
      const detail = await service.getAdminUser(userId);
      return sendSuccess(res, req, detail, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.patch('/:userId/status', ...guards, async (req, res, next) => {
    try {
      const { userId } = parseParams(userIdParamSchema, req.params, { input: req.params });
      const body = parseBody(updateUserStatusBodySchema, req.body, { input: req.body });
      const updated = await service.updateUserStatus(userId, body);
      return sendSuccess(res, req, updated, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.put('/:userId/roles', ...guards, async (req, res, next) => {
    try {
      const { userId } = parseParams(userIdParamSchema, req.params, { input: req.params });
      const body = parseBody(updateUserRolesBodySchema, req.body, { input: req.body });
      const updated = await service.updateUserRoles(userId, body);
      return sendSuccess(res, req, updated, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/:userId/clusters', ...guards, async (req, res, next) => {
    try {
      const { userId } = parseParams(userIdParamSchema, req.params, { input: req.params });
      const result = await service.listUserClusters(userId);
      return sendSuccess(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  router.put('/:userId/clusters', ...guards, async (req, res, next) => {
    try {
      const { userId } = parseParams(userIdParamSchema, req.params, { input: req.params });
      const body = parseBody(updateUserClustersBodySchema, req.body, { input: req.body });
      const result = await service.updateUserClusters(userId, body);
      return sendSuccess(res, req, result, { status: 200, noStore: true });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
