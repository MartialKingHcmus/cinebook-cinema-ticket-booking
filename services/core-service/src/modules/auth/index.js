import { createAuthMiddlewares } from '../../middlewares/auth.js';
import { createAuthRepository } from './auth.repository.js';
import { createAuthRouter } from './auth.router.js';
import { createAuthService } from './auth.service.js';
import { createAdminUsersRouter, createUsersRouter } from './users.router.js';
import { createAeadKeyring } from './oidc-security.js';
import { createOidcRepository } from './oidc.repository.js';
import { createGoogleOidcProvider } from './oidc-provider.js';
import { createOidcRouter } from './oidc.router.js';
import { createOidcBrowserBindingPolicy, createOidcService } from './oidc.service.js';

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
  browserBindingPolicy = null,
  oidcConfig = null,
  oidcProviderFactory = createGoogleOidcProvider,
  rateLimitMiddleware,
  clock,
  logger,
} = {}) {
  const effectiveEnvFlags = oidcConfig?.enabled
    ? Object.freeze({
        enabled: true,
        linkingEnabled: Boolean(oidcConfig.linkingEnabled),
        signupEnabled: Boolean(oidcConfig.signupEnabled),
      })
    : null;
  const effectiveBrowserBindingPolicy =
    browserBindingPolicy ??
    (effectiveEnvFlags ? createOidcBrowserBindingPolicy({ envFlags: effectiveEnvFlags }) : null);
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
    browserBindingPolicy: effectiveBrowserBindingPolicy,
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

  let oidcRepository = null;
  let oidcService = null;
  let oidcRouter = null;
  if (oidcConfig?.enabled) {
    oidcRepository = createOidcRepository(database);
    const keyring = createAeadKeyring(
      { [oidcConfig.txKeyVersion]: oidcConfig.txKeyBase64 },
      oidcConfig.txKeyVersion,
    );
    const provider = oidcProviderFactory({
      issuerUrl: oidcConfig.issuerUrl ?? 'https://accounts.google.com',
      ...(oidcConfig.expectedAuthorizationEndpoint
        ? { expectedAuthorizationEndpoint: oidcConfig.expectedAuthorizationEndpoint }
        : {}),
      clientId: oidcConfig.clientId,
      clientSecret: oidcConfig.clientSecret,
      redirectUri: oidcConfig.redirectUri,
      allowInsecureRequestsForTestOnly: Boolean(oidcConfig.allowInsecureRequestsForTestOnly),
      allowLocalhostHttpCallbackForDevOnly: Boolean(
        oidcConfig.allowLocalhostHttpCallbackForDevOnly,
      ),
      clock,
    });
    oidcService = createOidcService({
      oidcRepository,
      authRepository: repository,
      provider,
      keyring,
      envFlags: effectiveEnvFlags,
      privateKey,
      keyId,
      issuer,
      audience,
      webOrigin,
      accessTtlSeconds,
      refreshTtlSeconds,
      clock,
    });
    oidcRouter = createOidcRouter({
      service: oidcService,
      optionalAuthenticate: middlewares.optionalAuthenticate,
      expectedIssuer: oidcConfig.issuerUrl ?? 'https://accounts.google.com',
      refreshTtlSeconds,
      secureCookie,
      rateLimitMiddleware,
    });
  }

  return Object.freeze({
    repository,
    service,
    middlewares,
    authRouter,
    usersRouter,
    adminUsersRouter,
    oidcRepository,
    oidcService,
    oidcRouter,
  });
}
