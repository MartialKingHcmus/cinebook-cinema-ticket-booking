import express from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createManagerShowtimesRouter } from '../src/modules/showtimes/showtimes.routes.js';

const settings = { webOrigin: 'http://localhost:5173' };
const stubDatabase = { raw: async () => [{ '?column?': 1 }] };

function createManagerTestHarness({ actor = null } = {}) {
  const app = express();
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  const authenticate = () => (req, res, next) => {
    if (!actor) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication required', requestId: req.id },
      });
    }
    req.user = actor;
    return next();
  };

  const authorize =
    (...roles) =>
    (req, res, next) => {
      const userRoles = req.user?.roles ?? [];
      if (!roles.some((role) => userRoles.includes(role))) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(403).json({
          error: { code: 'FORBIDDEN', message: 'Insufficient role', requestId: req.id },
        });
      }
      return next();
    };

  const stubService = {
    listManagerShowtimes: async () => ({ items: [], page: 1, pageSize: 20, totalItems: 0 }),
    getManagerShowtime: async () => ({}),
    createShowtime: async () => ({}),
    patchShowtime: async () => ({}),
    publishShowtime: async () => ({}),
  };

  app.use(
    '/api/v1/manager/showtimes',
    createManagerShowtimesRouter({
      service: stubService,
      authenticate,
      authorize,
    }),
  );

  app.use((error, req, res, _next) => {
    if (error?.isAppError) {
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
      res.setHeader('Cache-Control', 'no-store');
      return res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload is too large',
          requestId: req.id,
        },
      });
    }
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id },
    });
  });

  return app;
}

describe('Showtimes public app wiring & HTTP validation (non-DB)', () => {
  it('exposes public and manager showtime paths in /openapi.json while keeping manager HTTP routes unmounted without authConfig', async () => {
    const app = createApp({ database: stubDatabase, settings });
    const openapiRes = await request(app).get('/openapi.json');

    expect(openapiRes.status).toBe(200);
    expect(openapiRes.body.paths['/api/v1/showtimes']?.get).toBeDefined();
    expect(openapiRes.body.paths['/api/v1/showtimes/{showtimeId}']?.get).toBeDefined();
    expect(openapiRes.body.paths['/api/v1/movies/{movieId}/showtimes']?.get).toBeDefined();
    expect(openapiRes.body.paths['/api/v1/cinemas/{cinemaId}/showtimes']?.get).toBeDefined();

    // Manager operations are documented in shared OpenAPI 3.1 with bearerAuth security (mounted when Auth runtime is enabled).
    expect(openapiRes.body.paths['/api/v1/manager/showtimes']?.get).toBeDefined();
    expect(openapiRes.body.paths['/api/v1/manager/showtimes']?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(openapiRes.body.paths['/api/v1/manager/showtimes/{showtimeId}']?.patch).toBeDefined();
    expect(
      openapiRes.body.paths['/api/v1/manager/showtimes/{showtimeId}/publish']?.post,
    ).toBeDefined();

    // Without authConfig, protected manager HTTP routes remain fail-closed / unmounted.
    const managerProbe = await request(app).get('/api/v1/manager/showtimes');
    expect(managerProbe.status).toBe(404);
    expect(managerProbe.body.error.code).toBe('NOT_FOUND');
  });

  it('rejects duplicate, unknown, or invalid public query params with 400 INVALID_REQUEST and Cache-Control: no-store', async () => {
    const app = createApp({ database: stubDatabase, settings });

    const dup = await request(app).get('/api/v1/showtimes?format=2D&format=3D');
    expect(dup.status).toBe(400);
    expect(dup.headers['cache-control']).toBe('no-store');
    expect(dup.body.error.code).toBe('INVALID_REQUEST');
    expect(dup.body.error.details[0].path).toBe('format');

    const unknown = await request(app).get('/api/v1/showtimes?foo=bar');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('INVALID_REQUEST');

    const badTime = await request(app).get('/api/v1/showtimes?timeFrom=18:00');
    expect(badTime.status).toBe(400);
    expect(badTime.body.error.code).toBe('INVALID_REQUEST');

    const redundantMovieId = await request(app).get(
      '/api/v1/movies/10000000-0000-4000-8000-000000000001/showtimes?movieId=10000000-0000-4000-8000-000000000001',
    );
    expect(redundantMovieId.status).toBe(400);
    expect(redundantMovieId.body.error.code).toBe('INVALID_REQUEST');

    const badUuid = await request(app).get('/api/v1/showtimes/not-a-uuid');
    expect(badUuid.status).toBe(400);
    expect(badUuid.headers['cache-control']).toBe('no-store');
    expect(badUuid.body.error.code).toBe('INVALID_REQUEST');
  });

  it('enforces 401/403/422/413 on manager router with test-only TV1 auth stub', async () => {
    const unauthApp = createManagerTestHarness({ actor: null });
    const unauthRes = await request(unauthApp).get('/api/v1/manager/showtimes');
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.error.code).toBe('UNAUTHORIZED');

    const customerApp = createManagerTestHarness({
      actor: { id: '60000000-0000-4000-8000-000000000009', roles: ['customer'], clusterIds: [] },
    });
    const forbiddenRes = await request(customerApp).get('/api/v1/manager/showtimes');
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');

    const managerApp = createManagerTestHarness({
      actor: { id: '60000000-0000-4000-8000-000000000001', roles: ['manager'], clusterIds: [] },
    });
    const badCreate = await request(managerApp).post('/api/v1/manager/showtimes').send({
      format: '2D',
      startAt: '2029-06-15T19:00:00',
    });
    expect(badCreate.status).toBe(422);
    expect(badCreate.headers['cache-control']).toBe('no-store');
    expect(badCreate.body.error.code).toBe('VALIDATION_ERROR');

    const badPublish = await request(managerApp)
      .post('/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001/publish')
      .send({ status: 'on_sale' });
    expect(badPublish.status).toBe(422);
    expect(badPublish.body.error.code).toBe('VALIDATION_ERROR');

    const hugePayload = await request(managerApp)
      .post('/api/v1/manager/showtimes')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ padding: 'x'.repeat(20_000) }));
    expect(hugePayload.status).toBe(413);
    expect(hugePayload.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
