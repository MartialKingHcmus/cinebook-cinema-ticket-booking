import { resolveRoleScopedClusterIds } from '../../middlewares/auth.js';

export class AppError extends Error {
  constructor(status, code, message, details = []) {
    super(message);
    this.name = 'AppError';
    this.isAppError = true;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function formatZodIssues(issues) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : '$',
    issue: issue.message,
  }));
}

export function parseParams(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      400,
      'INVALID_REQUEST',
      'Invalid path parameters',
      formatZodIssues(result.error.issues),
    );
  }
  return result.data;
}

export function parseQuery(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      400,
      'INVALID_REQUEST',
      'Invalid query parameters',
      formatZodIssues(result.error.issues),
    );
  }
  return result.data;
}

export function parseBody(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'Request validation failed',
      formatZodIssues(result.error.issues),
    );
  }
  return result.data;
}

export function resolveActor(req) {
  const user = req.user;
  if (!user) {
    return { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };
  }

  const normalizedRoles = Array.isArray(user.roles)
    ? user.roles.map((r) => String(r).toLowerCase())
    : user.role
      ? [String(user.role).toLowerCase()]
      : [];
  const scoped = resolveRoleScopedClusterIds({ ...user, roles: normalizedRoles }, [
    'manager',
    'admin',
  ]);
  const isAdmin = scoped.isAdmin;
  const isManager = !isAdmin && normalizedRoles.includes('manager');
  const clusterIds = isManager ? [...scoped.clusterIds] : [];

  return { isAuthenticated: true, isAdmin, isManager, clusterIds };
}

export function defaultRequireAdmin(req, res, next) {
  const actor = resolveActor(req);
  if (!actor.isAuthenticated) {
    res.setHeader('Cache-Control', 'no-store');
    return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  }
  if (!actor.isAdmin) {
    res.setHeader('Cache-Control', 'no-store');
    return next(new AppError(403, 'FORBIDDEN', 'Admin role required'));
  }
  return next();
}

export function buildAdminGuards({ authenticate, authorize } = {}) {
  if (typeof authenticate === 'function' && typeof authorize === 'function') {
    return [authenticate, authorize('ADMIN')];
  }
  return [defaultRequireAdmin];
}

export function sendItem(res, req, data, { status = 200, noStore = false } = {}) {
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({
    data,
    meta: { requestId: req.id },
  });
}

export function sendPage(
  res,
  req,
  { items, page, pageSize, totalItems },
  { noStore = false } = {},
) {
  if (noStore) res.setHeader('Cache-Control', 'no-store');
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
  return res.status(200).json({
    data: items,
    meta: {
      page,
      pageSize,
      totalItems,
      totalPages,
      requestId: req.id,
    },
  });
}

export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export async function hasTable(knex, tableName) {
  return knex.schema.hasTable(tableName);
}

export function toIsoString(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
