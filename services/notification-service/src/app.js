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
} = {}) {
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
      handler: (req, res) =>
        res.status(429).json({
          error: { code: 'RATE_LIMITED', message: 'Too many requests', requestId: req.id },
        }),
    }),
  );
  app.get('/health', (req, res) =>
    res.json({ data: { status: 'ok', service: 'notification' }, meta: { requestId: req.id } }),
  );
  app.get('/ready', async (req, res) => {
    try {
      await database.raw('select 1');
      res.json({ data: { status: 'ready', service: 'notification' }, meta: { requestId: req.id } });
    } catch (error) {
      req.log.warn({ err: error }, 'database not ready');
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Service is not ready',
          requestId: req.id,
        },
      });
    }
  });
  const openapi = createOpenApi();
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  // Feature owners mount approved routers under /api/v1 or /internal here via TV1 review.
  if (internalRouter) {
    app.use('/internal', ...withRouteBase('/internal', internalRouter));
  }
  app.use((req, res) =>
    res
      .status(404)
      .json({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: req.id } }),
  );
  app.use((error, req, res, _next) => {
    req.log.error({ err: error }, 'request failed');
    const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 500;
    res.status(status).json({
      error: {
        code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
        message: status === 500 ? 'Internal server error' : 'Invalid request',
        requestId: req.id,
      },
    });
  });
  return app;
}
