import { createAuthMiddlewares } from '../../middlewares/auth.js';
import { createAuthRepository } from './auth.repository.js';
import { createAuthRouter } from './auth.router.js';
import { createAuthService } from './auth.service.js';
import { createAdminUsersRouter, createUsersRouter } from './users.router.js';

export { registerAuthAndUsersOpenApi } from './auth.schemas.js';
export { createAuthRepository } from './auth.repository.js';
export { createAuthService } from './auth.service.js';
export { createAuthRouter } from './auth.router.js';
export { createUsersRouter, createAdminUsersRouter } from './users.router.js';

export function createAuthModule({
  database,
  privateKey,
  publicKey,
  publicKeys,
  keyId = 'auth-k1',
  issuer = 'cinebook-core',
  audience = 'cinebook-web',
  webOrigin = 'http://localhost:5173',
  accessTtlSeconds = 900,
  refreshTtlSeconds = 7 * 24 * 60 * 60,
  emailVerificationTtlSeconds = 24 * 60 * 60,
  passwordResetTtlSeconds = 30 * 60,
  bcryptCost = 12,
  secureCookie = process.env.NODE_ENV === 'production',
  notificationClient = null,
  throwOnNotificationUnavailable = false,
  rateLimitMiddleware,
  clock,
  logger,
} = {}) {
  const repository = createAuthRepository(database);
  const service = createAuthService({
    repository,
    privateKey,
    keyId,
    issuer,
    audience,
    webOrigin,
    accessTtlSeconds,
    refreshTtlSeconds,
    emailVerificationTtlSeconds,
    passwordResetTtlSeconds,
    bcryptCost,
    notificationClient,
    throwOnNotificationUnavailable,
    clock,
    logger,
  });
  const middlewares = createAuthMiddlewares({
    database,
    publicKey,
    publicKeys,
    issuer,
    audience,
  });

  const authRouter = createAuthRouter({
    service,
    authenticate: middlewares.authenticate,
    refreshTtlSeconds,
    secureCookie,
    rateLimitMiddleware,
  });
  const usersRouter = createUsersRouter({
    service,
    authenticate: middlewares.authenticate,
  });
  const adminUsersRouter = createAdminUsersRouter({
    service,
    authenticate: middlewares.authenticate,
    authorize: middlewares.authorize,
  });

  return Object.freeze({
    repository,
    service,
    middlewares,
    authRouter,
    usersRouter,
    adminUsersRouter,
  });
}
