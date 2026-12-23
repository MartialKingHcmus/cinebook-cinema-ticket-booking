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
import { createPublicCinemasRouter } from './modules/cinemas/cinemas.routes.js';
import { createPublicCombosRouter } from './modules/combos/combos.routes.js';
import { createPublicGenresRouter } from './modules/genres/genres.routes.js';
import { createPublicMoviesRouter } from './modules/movies/movies.routes.js';
import { createPublicPricingRouter } from './modules/pricing/pricing.routes.js';
import { createPublicRoomsRouter } from './modules/rooms/rooms.routes.js';
import { createPublicSeatsRouter } from './modules/seats/seats.routes.js';
import { createPublicShowtimesRouter } from './modules/showtimes/showtimes.routes.js';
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
    res.json({ data: { status: 'ok', service: 'core' }, meta: { requestId: req.id } }),
  );
  app.get('/ready', async (req, res) => {
    try {
      await database.raw('select 1');
      res.json({ data: { status: 'ready', service: 'core' }, meta: { requestId: req.id } });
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
    '/api/v1/genres',
    ...withRouteBase('/api/v1/genres', createPublicGenresRouter({ database })),
  );
  // TV3 public showtime routes (manager routes await TV1 runtime authenticate/authorize/scopeToCinema middlewares).
  app.use('/api/v1', ...withRouteBase('/api/v1', createPublicShowtimesRouter({ database })));
  if (internalRouter) {
    app.use('/internal', ...withRouteBase('/internal', internalRouter));
  }
  app.use((req, res) =>
    res
      .status(404)
      .json({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: req.id } }),
  );
  app.use((error, req, res, _next) => {
    if (error?.isAppError) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? [],
          requestId: req.id,
        },
      });
    }
    req.log.error({ err: error }, 'request failed');
    res.setHeader('Cache-Control', 'no-store');
    if (error?.type === 'entity.parse.failed') {
      return res.status(400).json({
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid request',
          details: [],
          requestId: req.id,
        },
      });
    }
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Payload too large',
          details: [],
          requestId: req.id,
        },
      });
    }
    const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 500;
    return res.status(status).json({
      error: {
        code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
        message: status === 500 ? 'Internal server error' : 'Invalid request',
        requestId: req.id,
      },
    });
  });
  return app;
}
