import { randomUUID } from 'node:crypto';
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
import { createPublicShowtimesRouter } from './modules/showtimes/showtimes.routes.js';

export function createApp({ database, settings = loadConfig() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(pinoHttp({ logger, genReqId: (req) => req.id }));
  app.use(helmet());
  app.use(cors({ origin: settings.webOrigin, credentials: true }));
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
  // TV3 public showtime routes (OP-05..08). Manager routes stay unmounted until TV1 Auth/RBAC lands.
  app.use('/api/v1', createPublicShowtimesRouter({ database }));
  app.use((req, res) =>
    res
      .status(404)
      .json({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: req.id } }),
  );
  app.use((error, req, res, _next) => {
    if (error?.isAppError) {
      req.log.warn({ err: error, code: error.code }, 'application error');
      const status = error.statusCode ?? error.status ?? 500;
      res.setHeader('Cache-Control', 'no-store');
      return res.status(status).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          requestId: req.id,
        },
      });
    }
    if (error?.type === 'entity.too.large') {
      req.log.warn({ err: error }, 'payload too large');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload is too large',
          requestId: req.id,
        },
      });
    }
    req.log.error({ err: error }, 'request failed');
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
