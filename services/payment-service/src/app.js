import { createVnpayRouter } from './modules/payments/vnpay.routes.js';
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
import { logger } from './shared/logger.js';
import { createOpenApi } from './shared/openapi.js';

export function createApp({
  database,
  settings = loadConfig(),
  logger: appLogger = logger,
  internalRouter,
  vnpayConfig,
  lifecycle,
  readinessTimeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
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
  app.use(express.json({ limit: '1mb' }));
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: createRateLimitExceededHandler(),
    }),
  );
  app.get('/health', (req, res) => sendSuccess(res, req, { status: 'ok', service: 'payment' }));
  app.get('/ready', async (req, res) => {
    try {
      await readinessProbe.check();
      return sendSuccess(res, req, { status: 'ready', service: 'payment' });
    } catch (error) {
      req.log.warn(
        { err: toSafeDiagnosticError(error), httpStatus: 503, errorCode: 'SERVICE_UNAVAILABLE' },
        'database not ready',
      );
      return sendErrorResponse(res, req, 503, 'SERVICE_UNAVAILABLE', 'Service is not ready');
    }
  });
  const openapi = createOpenApi();
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  // Feature owners mount approved routers under /api/v1 or /internal here via TV1 review.
  if (internalRouter) {
    app.use('/internal', ...withRouteBase('/internal', internalRouter));
  }
  if (vnpayConfig) {
    const path = '/api/v1/payments/vnpay';
    app.use(path, ...withRouteBase(path, createVnpayRouter({ db: database, config: vnpayConfig })));
  }
  app.use(createNotFoundHandler());
  app.use(createErrorMiddleware({ service: 'payment', logger: appLogger }));
  return app;
}
