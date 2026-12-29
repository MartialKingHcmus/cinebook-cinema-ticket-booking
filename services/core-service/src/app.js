import {
  createErrorMiddleware,
  createNotFoundHandler,
  createRateLimitExceededHandler,
  sendErrorResponse,
  toSafeDiagnosticError,
} from '@cinebook/contracts/http-errors';
import { sendSuccess } from '@cinebook/contracts/http-responses';
import { DEFAULT_READINESS_TIMEOUT_MS, createReadinessProbe } from '@cinebook/contracts/lifecycle';
import {
  REQUEST_ID_HEADER,
  createRequestIdMiddleware,
  createSafeHttpSerializers,
  withRouteBase,
} from '@cinebook/contracts/request-context';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { rateLimit } from 'express-rate-limit';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { loadConfig } from './config/env.js';
import { createAuthModule } from './modules/auth/index.js';
import { createPublicCinemasRouter } from './modules/cinemas/cinemas.routes.js';
import { createPublicCombosRouter } from './modules/combos/combos.routes.js';
import { createPublicGenresRouter } from './modules/genres/genres.routes.js';
import { createPublicMoviesRouter } from './modules/movies/movies.routes.js';
import { createPublicShareMoviesRouter } from './modules/movies/movies-share.routes.js';
import { createPublicPricingRouter } from './modules/pricing/pricing.routes.js';
import { createPublicRoomsRouter } from './modules/rooms/rooms.routes.js';
import { createPublicSeatsRouter } from './modules/seats/seats.routes.js';
import { createPublicShowtimesRouter } from './modules/showtimes/showtimes.routes.js';
import { logger } from './shared/logger.js';
import { createOpenApi } from './shared/openapi.js';
import { mountCoreProtectedFeatureRouters } from './shared/runtime-assembly.js';

export function createApp({
  database,
  settings = loadConfig(),
  logger: appLogger = logger,
  internalRouter,
  lifecycle,
  readinessTimeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
  authConfig,
  authModule,
  notificationClient,
  featureConfig,
} = {}) {
  const readinessProbe = createReadinessProbe({
    database,
    timeoutMs: readinessTimeoutMs,
    isShuttingDown: () => lifecycle?.isShuttingDown?.() ?? false,
    isStarted: () => lifecycle?.isStarted?.() ?? true,
  });
  const app = express();
  const safeSerializers = createSafeHttpSerializers();
  app.disable('x-powered-by');
  app.use(createRequestIdMiddleware());
  app.use(
    pinoHttp({
      logger: appLogger,
      genReqId: (req) => req.id,
      wrapSerializers: false,
      // Keep quietReqLogger false so pino-http@11 does not freeze a pre-auth reqId child
      // on its completion logger after trusted internal callers adopt X-Request-Id.
      quietReqLogger: false,
      quietResLogger: true,
      customSuccessObject: (req, _res, val) => ({ ...val, req: safeSerializers.req(req) }),
      customErrorObject: (req, _res, err, val) => ({
        ...val,
        req: safeSerializers.req(req),
        err: safeSerializers.err(err),
      }),
      serializers: safeSerializers,
    }),
  );
  // Keep req.log / res.log on appLogger so mixin reads dynamic AsyncLocalStorage requestId
  // after trusted internal callers adopt an incoming X-Request-Id post-auth.
  app.use((req, res, next) => {
    req.log = appLogger;
    res.log = appLogger;
    next();
  });
  app.use(helmet());
  app.use(
    cors({
      origin: settings.webOrigin,
      credentials: true,
      exposedHeaders: [REQUEST_ID_HEADER],
    }),
  );
  app.use(cookieParser());
  app.use(compression());
  const globalJsonParser = express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      const pathname = req.originalUrl?.split('?')[0] ?? '';
      if (/^\/internal\/payment-events\/?$/.test(pathname)) {
        req.rawBody = buf;
      }
    },
  });
  app.use((req, res, next) => {
    const pathname = req.originalUrl?.split('?')[0] ?? '';
    // EXT-02 CR-07: exclude /api/v1/auth/google/* from global 1mb JSON parser (GET callback parses no JSON; POST enforces strict 8 KiB parser).
    if (/^\/api\/v1\/auth\/google(\/|$)/.test(pathname)) {
      return next();
    }
    return globalJsonParser(req, res, next);
  });
  app.get('/health', (req, res) => sendSuccess(res, req, { status: 'ok', service: 'core' }));
  app.get('/ready', async (req, res) => {
    try {
      await readinessProbe.check();
      return sendSuccess(res, req, { status: 'ready', service: 'core' });
    } catch (error) {
      req.log.warn(
        { err: toSafeDiagnosticError(error), httpStatus: 503, errorCode: 'SERVICE_UNAVAILABLE' },
        'database not ready',
      );
      return sendErrorResponse(res, req, 503, 'SERVICE_UNAVAILABLE', 'Service is not ready');
    }
  });
  const globalRateLimitWindowMs = settings?.globalRateLimit?.windowMs ?? 60_000;
  const globalRateLimitMax = settings?.globalRateLimit?.max ?? 120;
  app.use(
    rateLimit({
      windowMs: globalRateLimitWindowMs,
      limit: globalRateLimitMax,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: createRateLimitExceededHandler(),
    }),
  );
  const openapi = createOpenApi();
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  // Feature owners mount approved routers under /api/v1 or /internal here via TV1 review.
  // TV2 public cinema/room/seat/pricing/combo routes (admin routes await TV1 runtime authenticate/authorize middlewares).
  app.use(
    '/api/v1/cinemas',
    ...withRouteBase('/api/v1/cinemas', createPublicCinemasRouter({ database })),
  );
  app.use('/api/v1', ...withRouteBase('/api/v1', createPublicRoomsRouter({ database })));
  app.use('/api/v1', ...withRouteBase('/api/v1', createPublicSeatsRouter({ database })));
  app.use(
    '/api/v1/pricing',
    ...withRouteBase('/api/v1/pricing', createPublicPricingRouter({ database })),
  );
  app.use(
    '/api/v1/combos',
    ...withRouteBase('/api/v1/combos', createPublicCombosRouter({ database })),
  );
  // TV3 public catalog routes (admin routes await TV1 runtime authenticate/authorize middlewares).
  app.use(
    '/api/v1/movies',
    ...withRouteBase('/api/v1/movies', createPublicMoviesRouter({ database })),
  );
  app.use(
    '/share/movies',
    ...withRouteBase(
      '/share/movies',
      createPublicShareMoviesRouter({ database, webOrigin: settings.webOrigin }),
    ),
  );
  app.use(
    '/api/v1/genres',
    ...withRouteBase('/api/v1/genres', createPublicGenresRouter({ database })),
  );
  // TV3 public showtime routes (manager routes await TV1 runtime authenticate/authorize/scopeToCinema middlewares).
  app.use('/api/v1', ...withRouteBase('/api/v1', createPublicShowtimesRouter({ database })));
  const resolvedAuthModule =
    authModule ??
    (authConfig?.privateKey
      ? createAuthModule({
          database,
          privateKey: authConfig.privateKey,
          publicKey: authConfig.publicKey,
          publicKeys: authConfig.publicKeys,
          keyId: authConfig.keyId,
          issuer: authConfig.issuer,
          audience: authConfig.audience,
          webOrigin: authConfig.webOrigin ?? settings.webOrigin,
          accessTtlSeconds: authConfig.accessTtlSeconds,
          refreshTtlSeconds: authConfig.refreshTtlSeconds,
          emailVerificationTtlSeconds: authConfig.emailVerificationTtlSeconds,
          passwordResetTtlSeconds: authConfig.passwordResetTtlSeconds,
          bcryptCost: authConfig.bcryptCost,
          secureCookie: authConfig.secureCookie,
          notificationClient,
          oidcConfig: authConfig.oidcConfig ?? null,
          rateLimitMiddleware: authConfig.rateLimitMiddleware,
          logger: appLogger,
        })
      : null);
  if (resolvedAuthModule) {
    // EXT-02: Mount /api/v1/auth/google strictly when validated oidcConfig enables oidcRouter (flags default false).
    if (resolvedAuthModule.oidcRouter) {
      app.use(
        '/api/v1/auth/google',
        ...withRouteBase('/api/v1/auth/google', resolvedAuthModule.oidcRouter),
      );
    }
    app.use('/api/v1/auth', ...withRouteBase('/api/v1/auth', resolvedAuthModule.authRouter));
    app.use('/api/v1/users', ...withRouteBase('/api/v1/users', resolvedAuthModule.usersRouter));
    app.use(
      '/api/v1/admin/users',
      ...withRouteBase('/api/v1/admin/users', resolvedAuthModule.adminUsersRouter),
    );
    if (featureConfig !== false) {
      app.locals.coreFeatureAssembly = mountCoreProtectedFeatureRouters({
        app,
        database,
        authModule: resolvedAuthModule,
        featureConfig: featureConfig ?? {},
        logger: appLogger,
      });
    }
  }
  if (internalRouter) {
    app.use('/internal', ...withRouteBase('/internal', internalRouter));
  }
  app.use(createNotFoundHandler());
  app.use(createErrorMiddleware({ service: 'core', logger: appLogger }));
  return app;
}
