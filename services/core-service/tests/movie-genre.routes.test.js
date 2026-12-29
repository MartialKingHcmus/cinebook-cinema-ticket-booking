import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createAdminGenresRouter } from '../src/modules/genres/genres.routes.js';
import { CatalogHttpError } from '../src/modules/movies/catalog-http.js';
import { createAdminMoviesRouter } from '../src/modules/movies/movies.routes.js';

const settings = { webOrigin: 'http://localhost:5173' };
const movieId = '10000000-0000-4000-8000-000000000001';
const genreId = '20000000-0000-4000-8000-000000000001';

// Test-only auth stub simulating TV1's authenticate/authorize middleware contract.
// Never mounted in production app.js.
function createTestAuthMiddlewares() {
  const authenticate = () => (req, _res, next) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return next(
        new CatalogHttpError({
          status: 401,
          code: 'UNAUTHENTICATED',
          message: 'Vui lòng đăng nhập.',
        }),
      );
    }
    const role = auth.slice('Bearer '.length).trim();
    req.user = { id: randomUUID(), roles: [role], clusterIds: [], sessionId: randomUUID() };
    return next();
  };

  const authorize =
    (...allowedRoles) =>
    (req, _res, next) => {
      const roles = req.user?.roles ?? [];
      if (!roles.some((r) => allowedRoles.includes(r))) {
        return next(
          new CatalogHttpError({
            status: 403,
            code: 'FORBIDDEN',
            message: 'Bạn không có quyền thực hiện thao tác này.',
          }),
        );
      }
      return next();
    };

  return { authenticate, authorize };
}

function createAdminTestApp({ moviesService, genresService }) {
  const app = express();
  app.use((req, res, next) => {
    req.id = 'req_test_admin';
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  const { authenticate, authorize } = createTestAuthMiddlewares();
  app.use(
    '/api/v1/admin/movies',
    createAdminMoviesRouter({ service: moviesService, authenticate, authorize }),
  );
  app.use(
    '/api/v1/admin/genres',
    createAdminGenresRouter({ service: genresService, authenticate, authorize }),
  );
  app.use((error, req, res, _next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (error?.isAppError) {
      return res.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? [],
          requestId: req.id,
        },
      });
    }
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal error', details: [], requestId: req.id },
    });
  });
  return app;
}

describe('Movie & Genre HTTP routes contract (no-DB Supertest)', () => {
  it('exposes public and admin TV3 catalog paths in /openapi.json while keeping admin HTTP routes unmounted without authConfig', async () => {
    const app = createApp({ database: { raw: async () => [] }, settings });
    const openapiRes = await request(app).get('/openapi.json');
    expect(openapiRes.status).toBe(200);
    expect(openapiRes.body.paths['/api/v1/movies']?.get?.operationId).toBe('listMovies');
    expect(openapiRes.body.paths['/api/v1/movies/suggestions']?.get?.operationId).toBe(
      'suggestMovies',
    );
    expect(openapiRes.body.paths['/api/v1/movies/{movieId}']?.get?.operationId).toBe('getMovie');
    expect(openapiRes.body.paths['/api/v1/genres']?.get?.operationId).toBe('listGenres');
    expect(openapiRes.body.paths['/api/v1/admin/movies']?.get?.operationId).toBe('listAdminMovies');
    expect(openapiRes.body.paths['/api/v1/admin/movies']?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(openapiRes.body.paths['/api/v1/admin/genres']?.post?.operationId).toBe('createGenre');
    expect(openapiRes.body.paths['/api/v1/admin/genres']?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);

    // Admin routes must NOT be mounted without TV1 runtime auth
    const adminProbe = await request(app).get('/api/v1/admin/movies');
    expect(adminProbe.status).toBe(404);
  });

  it('rejects invalid public movie/genre queries with 400 INVALID_REQUEST and Cache-Control: no-store', async () => {
    const app = createApp({ database: {}, settings });

    const pageSizeRes = await request(app).get('/api/v1/movies?pageSize=101');
    expect(pageSizeRes.status).toBe(400);
    expect(pageSizeRes.headers['cache-control']).toBe('no-store');
    expect(pageSizeRes.body.error).toMatchObject({
      code: 'INVALID_REQUEST',
      requestId: expect.any(String),
    });
    expect(pageSizeRes.body.error.details[0].path).toBe('pageSize');

    const hiddenRes = await request(app).get('/api/v1/movies?status=hidden');
    expect(hiddenRes.status).toBe(400);
    expect(hiddenRes.body.error.code).toBe('INVALID_REQUEST');

    const dupKeyRes = await request(app).get('/api/v1/genres?page=1&page=2');
    expect(dupKeyRes.status).toBe(400);
    expect(dupKeyRes.body.error.code).toBe('INVALID_REQUEST');

    const suggestShortRes = await request(app).get('/api/v1/movies/suggestions?q=a');
    expect(suggestShortRes.status).toBe(400);
    expect(suggestShortRes.body.error.details[0].path).toBe('q');

    const badIdRes = await request(app).get('/api/v1/movies/not-a-uuid');
    expect(badIdRes.status).toBe(400);
    expect(badIdRes.body.error.code).toBe('INVALID_REQUEST');
  });

  it('enforces 401/403/422/204 and Cache-Control: no-store on admin routers with TV1 middleware contract', async () => {
    const moviesService = {
      listAdminMovies: vi.fn().mockResolvedValue({
        items: [],
        page: 1,
        pageSize: 20,
        totalItems: 0,
      }),
      getAdminMovie: vi.fn().mockResolvedValue({ id: movieId }),
      createMovie: vi.fn().mockResolvedValue({ id: movieId }),
      patchMovie: vi.fn().mockResolvedValue({ id: movieId }),
      deleteMovie: vi.fn().mockResolvedValue(undefined),
    };
    const genresService = {
      createGenre: vi.fn().mockResolvedValue({ id: genreId, name: 'A', slug: 'a' }),
      patchGenre: vi.fn().mockResolvedValue({ id: genreId, name: 'B', slug: 'a' }),
      deleteGenre: vi.fn().mockResolvedValue(undefined),
    };
    const app = createAdminTestApp({ moviesService, genresService });

    // 401 unauthenticated
    const unauth = await request(app).get('/api/v1/admin/movies');
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe('UNAUTHENTICATED');

    // 403 non-admin (manager cannot manage catalog)
    const manager = await request(app)
      .post('/api/v1/admin/genres')
      .set('Authorization', 'Bearer manager')
      .send({ name: 'Hành động', slug: 'hanh-dong' });
    expect(manager.status).toBe(403);
    expect(manager.body.error.code).toBe('FORBIDDEN');

    // 422 empty PATCH body
    const emptyPatch = await request(app)
      .patch(`/api/v1/admin/movies/${movieId}`)
      .set('Authorization', 'Bearer admin')
      .send({});
    expect(emptyPatch.status).toBe(422);
    expect(emptyPatch.body.error.code).toBe('VALIDATION_ERROR');

    // 200 admin list with Cache-Control: no-store
    const okList = await request(app)
      .get('/api/v1/admin/movies')
      .set('Authorization', 'Bearer admin');
    expect(okList.status).toBe(200);
    expect(okList.headers['cache-control']).toBe('no-store');
    expect(okList.body.meta).toEqual({
      page: 1,
      pageSize: 20,
      totalItems: 0,
      totalPages: 0,
      requestId: 'req_test_admin',
    });

    // 204 delete has no body
    const delMovie = await request(app)
      .delete(`/api/v1/admin/movies/${movieId}`)
      .set('Authorization', 'Bearer admin');
    expect(delMovie.status).toBe(204);
    expect(delMovie.text).toBe('');

    const delGenre = await request(app)
      .delete(`/api/v1/admin/genres/${genreId}`)
      .set('Authorization', 'Bearer admin');
    expect(delGenre.status).toBe(204);
    expect(delGenre.text).toBe('');
  });
});
