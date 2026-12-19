import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import * as catalog from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as links from '../src/db/migrations/202612140010_create_movie_genres.js';
import { seed } from '../src/db/seeds/05_tv3_movie_genre.js';
import { createAdminGenresRouter } from '../src/modules/genres/genres.routes.js';
import { CatalogHttpError } from '../src/modules/movies/catalog-http.js';
import { createAdminMoviesRouter } from '../src/modules/movies/movies.routes.js';
import * as showtimesMigration from '../src/modules/showtimes/migrations/202612140011_create_showtimes.js';
import { shouldRunTv3DbTests, startEphemeralPostgres } from './helpers/pg-container.js';

const settings = { webOrigin: 'http://localhost:5173' };

const fixtureMovie1 = '10000000-0000-4000-8000-000000000001';
const fixtureHiddenMovie = '10000000-0000-4000-8000-000000000011';
const fixtureGenreAction = '20000000-0000-4000-8000-000000000001';
const fixtureGenreDrama = '20000000-0000-4000-8000-000000000002';

// Test-only auth adapter matching TV1's middleware interface.
function createTestAuth() {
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
    (...allowed) =>
    (req, _res, next) => {
      if (!req.user?.roles?.some((role) => allowed.includes(role))) {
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

function createAdminIntegrationApp(database) {
  const app = express();
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  const { authenticate, authorize } = createTestAuth();
  app.use('/api/v1/admin/movies', createAdminMoviesRouter({ database, authenticate, authorize }));
  app.use('/api/v1/admin/genres', createAdminGenresRouter({ database, authenticate, authorize }));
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
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        details: [],
        requestId: req.id,
      },
    });
  });
  return app;
}

describe.skipIf(!shouldRunTv3DbTests)(
  'TV3 PostgreSQL 17 – Movie & Genre API Integration (12 ops)',
  () => {
    let pg, db, publicApp, adminApp;

    beforeAll(async () => {
      pg = await startEphemeralPostgres();
      db = pg.db;
      await catalog.up(db);
      await links.up(db);
      await seed(db);
      publicApp = createApp({ database: db, settings });
      adminApp = createAdminIntegrationApp(db);
    }, 180000);

    afterAll(async () => {
      await pg?.stop();
    }, 30000);

    describe('Public endpoints (OP-01..OP-04)', () => {
      it('OP-01: lists public movies excluding hidden, supports filter/search/pagination/sort and escapes LIKE/SQL injection', async () => {
        const res = await request(publicApp).get('/api/v1/movies');
        expect(res.status).toBe(200);
        expect(res.headers['x-request-id']).toBe(res.body.meta.requestId);
        expect(res.body.meta).toMatchObject({
          page: 1,
          pageSize: 20,
          totalItems: 10,
          totalPages: 1,
        });
        expect(res.body.data).toHaveLength(10);
        expect(res.body.data.every((m) => m.status !== 'hidden')).toBe(true);
        expect(res.body.data[0]).not.toHaveProperty('createdAt');
        expect(res.body.data[0]).not.toHaveProperty('synopsis');

        // Filter by status=coming_soon
        const comingSoon = await request(publicApp).get('/api/v1/movies?status=coming_soon');
        expect(comingSoon.status).toBe(200);
        expect(comingSoon.body.meta.totalItems).toBe(4);

        // Filter by genreId
        const byGenre = await request(publicApp).get(
          `/api/v1/movies?genreId=${fixtureGenreAction}`,
        );
        expect(byGenre.status).toBe(200);
        expect(byGenre.body.meta.totalItems).toBe(3);
        expect(
          byGenre.body.data.every((m) => m.genres.some((g) => g.id === fixtureGenreAction)),
        ).toBe(true);

        // Search case-insensitive keeping Vietnamese diacritics
        const search = await request(publicApp).get(
          `/api/v1/movies?q=${encodeURIComponent('chuyến tàu')}`,
        );
        expect(search.status).toBe(200);
        expect(search.body.meta.totalItems).toBe(2);

        // LIKE wildcards % and _ are treated literally, and SQL injection payload returns 0 rows safely
        const wildcard = await request(publicApp).get(
          `/api/v1/movies?q=${encodeURIComponent('%')}`,
        );
        expect(wildcard.status).toBe(200);
        expect(wildcard.body.meta.totalItems).toBe(0);

        const sqli = await request(publicApp).get(
          `/api/v1/movies?q=${encodeURIComponent("' OR 1=1 --")}`,
        );
        expect(sqli.status).toBe(200);
        expect(sqli.body.meta.totalItems).toBe(0);

        // Page beyond totalPages returns 200 with empty data and real totalItems/totalPages
        const beyond = await request(publicApp).get('/api/v1/movies?page=99&pageSize=5');
        expect(beyond.status).toBe(200);
        expect(beyond.body.data).toEqual([]);
        expect(beyond.body.meta).toMatchObject({
          page: 99,
          pageSize: 5,
          totalItems: 10,
          totalPages: 2,
        });
      });

      it('OP-02: returns limited public movie suggestions ordered by title asc', async () => {
        const res = await request(publicApp).get(
          `/api/v1/movies/suggestions?q=${encodeURIComponent('Chuyến')}&limit=1`,
        );
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.meta).toMatchObject({ limit: 1, requestId: expect.any(String) });
        expect(Object.keys(res.body.data[0]).sort()).toEqual(['id', 'posterUrl', 'slug', 'title']);

        // Hidden movie is never suggested
        const hiddenRes = await request(publicApp).get(
          `/api/v1/movies/suggestions?q=${encodeURIComponent('Góc phố cũ')}`,
        );
        expect(hiddenRes.status).toBe(200);
        expect(hiddenRes.body.data).toEqual([]);
      });

      it('OP-03: returns MovieDetail for public movie and 404 for hidden or unknown movie', async () => {
        const ok = await request(publicApp).get(`/api/v1/movies/${fixtureMovie1}`);
        expect(ok.status).toBe(200);
        expect(ok.body.data).toMatchObject({
          id: fixtureMovie1,
          title: 'Chuyến tàu cuối cùng',
          slug: 'chuyen-tau-cuoi-cung',
          durationMinutes: 120,
          releaseDate: '2026-12-01',
          status: 'now_showing',
          director: 'Đạo diễn mẫu',
          castNames: ['Diễn viên mẫu'],
          trailerUrl: null,
        });
        expect(ok.body.data).not.toHaveProperty('createdAt');

        const hidden = await request(publicApp).get(`/api/v1/movies/${fixtureHiddenMovie}`);
        expect(hidden.status).toBe(404);
        expect(hidden.body.error.code).toBe('RESOURCE_NOT_FOUND');

        const missing = await request(publicApp).get(`/api/v1/movies/${randomUUID()}`);
        expect(missing.status).toBe(404);
        expect(missing.body.error.code).toBe('RESOURCE_NOT_FOUND');
      });

      it('OP-04: lists genres paginated with deterministic ordering', async () => {
        const res = await request(publicApp).get(
          '/api/v1/genres?page=1&pageSize=5&sort=name&order=asc',
        );
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(5);
        expect(res.body.meta).toMatchObject({ page: 1, pageSize: 5, totalItems: 8, totalPages: 2 });
        expect(Object.keys(res.body.data[0]).sort()).toEqual(['id', 'name', 'slug']);
      });
    });

    describe('Admin Genre CRUD (OP-14..OP-16)', () => {
      let createdGenreId;

      it('creates, conflicts on slug/normalized name, patches and deletes unused genre; blocks deleting in-use genre', async () => {
        const createRes = await request(adminApp)
          .post('/api/v1/admin/genres')
          .set('Authorization', 'Bearer admin')
          .send({ name: '  Tài liệu  ', slug: 'tai-lieu' });
        expect(createRes.status).toBe(201);
        expect(createRes.headers['cache-control']).toBe('no-store');
        expect(createRes.body.data).toMatchObject({ name: 'Tài liệu', slug: 'tai-lieu' });
        createdGenreId = createRes.body.data.id;

        // Duplicate slug -> 409 SLUG_CONFLICT
        const dupSlug = await request(adminApp)
          .post('/api/v1/admin/genres')
          .set('Authorization', 'Bearer admin')
          .send({ name: 'Thể loại mới', slug: 'tai-lieu' });
        expect(dupSlug.status).toBe(409);
        expect(dupSlug.body.error.code).toBe('SLUG_CONFLICT');

        // Duplicate normalized name -> 409 GENRE_NAME_CONFLICT
        const dupName = await request(adminApp)
          .post('/api/v1/admin/genres')
          .set('Authorization', 'Bearer admin')
          .send({ name: '  tài liệu ', slug: 'tai-lieu-2' });
        expect(dupName.status).toBe(409);
        expect(dupName.body.error.code).toBe('GENRE_NAME_CONFLICT');

        // Patch genre -> 200
        const patchRes = await request(adminApp)
          .patch(`/api/v1/admin/genres/${createdGenreId}`)
          .set('Authorization', 'Bearer admin')
          .send({ name: 'Phim tài liệu' });
        expect(patchRes.status).toBe(200);
        expect(patchRes.body.data).toEqual({
          id: createdGenreId,
          name: 'Phim tài liệu',
          slug: 'tai-lieu',
        });

        // Delete linked genre -> 409 GENRE_IN_USE
        const delInUse = await request(adminApp)
          .delete(`/api/v1/admin/genres/${fixtureGenreAction}`)
          .set('Authorization', 'Bearer admin');
        expect(delInUse.status).toBe(409);
        expect(delInUse.body.error.code).toBe('GENRE_IN_USE');

        // Delete unused genre -> 204 no body
        const delOk = await request(adminApp)
          .delete(`/api/v1/admin/genres/${createdGenreId}`)
          .set('Authorization', 'Bearer admin');
        expect(delOk.status).toBe(204);
        expect(delOk.text).toBe('');
      });
    });

    describe('Admin Movie CRUD & Lifecycle Guards (OP-09..OP-13)', () => {
      it('lists/gets hidden movies, creates atomically, patches nullable/genres, and enforces DELETE rules', async () => {
        const listRes = await request(adminApp)
          .get('/api/v1/admin/movies?pageSize=20')
          .set('Authorization', 'Bearer admin');
        expect(listRes.status).toBe(200);
        expect(listRes.headers['cache-control']).toBe('no-store');
        expect(listRes.body.meta.totalItems).toBe(12);
        expect(listRes.body.data[0]).toHaveProperty('createdAt');
        expect(listRes.body.data[0]).toHaveProperty('updatedAt');

        // Invalid genreId rolls back createMovie cleanly with 422 REFERENCE_INVALID
        const badRef = await request(adminApp)
          .post('/api/v1/admin/movies')
          .set('Authorization', 'Bearer admin')
          .send({
            title: 'Phim lỗi tham chiếu',
            slug: 'phim-loi-tham-chieu',
            durationMinutes: 100,
            status: 'coming_soon',
            genreIds: [randomUUID()],
          });
        expect(badRef.status).toBe(422);
        expect(badRef.body.error.code).toBe('REFERENCE_INVALID');
        expect(await db('movies').where({ slug: 'phim-loi-tham-chieu' })).toHaveLength(0);

        // Create valid movie
        const createRes = await request(adminApp)
          .post('/api/v1/admin/movies')
          .set('Authorization', 'Bearer admin')
          .send({
            title: 'Đêm cuối tháng mười hai',
            slug: 'dem-cuoi-thang-muoi-hai',
            durationMinutes: 110,
            status: 'now_showing',
            synopsis: 'Mô tả mẫu.',
            director: 'Đạo diễn X',
            castNames: ['Diễn viên 1', 'Diễn viên 2'],
            posterUrl: 'https://example.com/p.jpg',
            trailerUrl: 'https://example.com/t.mp4',
            ageRating: 'T16',
            releaseDate: '2026-12-31',
            genreIds: [fixtureGenreAction, fixtureGenreDrama],
          });
        expect(createRes.status).toBe(201);
        const createdId = createRes.body.data.id;
        expect(createRes.body.data.releaseDate).toBe('2026-12-31');
        expect(createRes.body.data.genres).toHaveLength(2);

        // Duplicate slug -> 409 SLUG_CONFLICT
        const dupSlug = await request(adminApp)
          .post('/api/v1/admin/movies')
          .set('Authorization', 'Bearer admin')
          .send({
            title: 'Trùng slug',
            slug: 'dem-cuoi-thang-muoi-hai',
            durationMinutes: 90,
            status: 'hidden',
          });
        expect(dupSlug.status).toBe(409);
        expect(dupSlug.body.error.code).toBe('SLUG_CONFLICT');

        // DELETE visible movie -> 409 MOVIE_DELETE_NOT_ALLOWED
        const delVisible = await request(adminApp)
          .delete(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin');
        expect(delVisible.status).toBe(409);
        expect(delVisible.body.error.code).toBe('MOVIE_DELETE_NOT_ALLOWED');

        // PATCH to hidden + clear trailerUrl, keep genres -> DELETE still blocked with MOVIE_IN_USE
        const hideRes = await request(adminApp)
          .patch(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin')
          .send({ status: 'hidden', trailerUrl: null });
        expect(hideRes.status).toBe(200);
        expect(hideRes.body.data.status).toBe('hidden');
        expect(hideRes.body.data.trailerUrl).toBeNull();
        expect(hideRes.body.data.genres).toHaveLength(2);

        const delWithGenres = await request(adminApp)
          .delete(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin');
        expect(delWithGenres.status).toBe(409);
        expect(delWithGenres.body.error.code).toBe('MOVIE_IN_USE');

        // Explicit PATCH genreIds: [] unlinks genres, then DELETE succeeds with 204
        const clearGenres = await request(adminApp)
          .patch(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin')
          .send({ genreIds: [] });
        expect(clearGenres.status).toBe(200);
        expect(clearGenres.body.data.genres).toEqual([]);

        const delOk = await request(adminApp)
          .delete(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin');
        expect(delOk.status).toBe(204);
        expect(delOk.text).toBe('');

        const getAfterDel = await request(adminApp)
          .get(`/api/v1/admin/movies/${createdId}`)
          .set('Authorization', 'Bearer admin');
        expect(getAfterDel.status).toBe(404);
      });

      it('enforces MOVIE_IN_USE against real C11 showtimes table when changing duration, slug, hiding, or deleting', async () => {
        // Provision prerequisite targets + btree_gist + C11 in this isolated DB to test real cross-table guard.
        await db.raw(`
        CREATE EXTENSION IF NOT EXISTS btree_gist;
        CREATE TABLE users (id uuid PRIMARY KEY);
        CREATE TABLE cinemas (id uuid PRIMARY KEY);
        CREATE TABLE rooms (
          id uuid PRIMARY KEY,
          cinema_id uuid NOT NULL REFERENCES cinemas(id),
          CONSTRAINT uq_rooms_id_cinema UNIQUE (id, cinema_id)
        );
      `);
        await showtimesMigration.up(db);

        const userId = randomUUID();
        const cinemaId = randomUUID();
        const roomId = randomUUID();
        await db('users').insert({ id: userId });
        await db('cinemas').insert({ id: cinemaId });
        await db('rooms').insert({ id: roomId, cinema_id: cinemaId });

        // Future on_sale showtime referencing fixtureMovie1
        const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000);
        const futureEnd = new Date(futureStart.getTime() + 120 * 60 * 1000);
        const futureOccupied = new Date(futureEnd.getTime() + 15 * 60 * 1000);
        await db('showtimes').insert({
          id: randomUUID(),
          movie_id: fixtureMovie1,
          cinema_id: cinemaId,
          room_id: roomId,
          format: '2D',
          start_at: futureStart.toISOString(),
          end_at: futureEnd.toISOString(),
          buffer_minutes: 15,
          occupied_until_at: futureOccupied.toISOString(),
          sellable_seat_count: 50,
          status: 'on_sale',
          created_by: userId,
        });

        // Changing durationMinutes or slug -> 409 MOVIE_IN_USE
        const changeDuration = await request(adminApp)
          .patch(`/api/v1/admin/movies/${fixtureMovie1}`)
          .set('Authorization', 'Bearer admin')
          .send({ durationMinutes: 135 });
        expect(changeDuration.status).toBe(409);
        expect(changeDuration.body.error.code).toBe('MOVIE_IN_USE');

        const changeSlug = await request(adminApp)
          .patch(`/api/v1/admin/movies/${fixtureMovie1}`)
          .set('Authorization', 'Bearer admin')
          .send({ slug: 'new-slug-blocked' });
        expect(changeSlug.status).toBe(409);
        expect(changeSlug.body.error.code).toBe('MOVIE_IN_USE');

        // Hiding movie with future active showtime -> 409 MOVIE_IN_USE
        const hideWithFuture = await request(adminApp)
          .patch(`/api/v1/admin/movies/${fixtureMovie1}`)
          .set('Authorization', 'Bearer admin')
          .send({ status: 'hidden' });
        expect(hideWithFuture.status).toBe(409);
        expect(hideWithFuture.body.error.code).toBe('MOVIE_IN_USE');

        // Updating title/synopsis is still allowed (200)
        const editTitle = await request(adminApp)
          .patch(`/api/v1/admin/movies/${fixtureMovie1}`)
          .set('Authorization', 'Bearer admin')
          .send({ title: 'Chuyến tàu cuối cùng – bản đặc biệt' });
        expect(editTitle.status).toBe(200);
        expect(editTitle.body.data.title).toBe('Chuyến tàu cuối cùng – bản đặc biệt');
      });
    });
  },
);
