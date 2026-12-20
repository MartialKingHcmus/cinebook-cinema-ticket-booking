import express from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  ROOM_IDS,
  SEAT_TYPE_IDS,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedPricingCombo } from '../src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seedMovieGenre } from '../src/db/seeds/05_tv3_movie_genre.js';
import { createManagerShowtimesRouter } from '../src/modules/showtimes/showtimes.routes.js';
import { createShowtimesService } from '../src/modules/showtimes/showtimes.service.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 11)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

const MOVIE_NOW_SHOWING_1 = '10000000-0000-4000-8000-000000000001'; // 120 min
const MOVIE_NOW_SHOWING_2 = '10000000-0000-4000-8000-000000000002'; // 99 min
const MOVIE_COMING_SOON = '10000000-0000-4000-8000-000000000007'; // 112 min
const MOVIE_HIDDEN = '10000000-0000-4000-8000-000000000011'; // 97 min

const USERS = {
  ADMIN: {
    id: '60000000-0000-4000-8000-000000000081',
    roles: ['admin'],
    clusterIds: [],
  },
  MANAGER_HCM: {
    id: '60000000-0000-4000-8000-000000000082',
    roles: ['manager'],
    clusterIds: [CLUSTER_IDS.HCM_CENTRAL],
  },
  MANAGER_HN: {
    id: '60000000-0000-4000-8000-000000000083',
    roles: ['manager'],
    clusterIds: [CLUSTER_IDS.HN_CENTRAL],
  },
  MANAGER_EMPTY: {
    id: '60000000-0000-4000-8000-000000000084',
    roles: ['manager'],
    clusterIds: [],
  },
};

function migrationOptions(schemaName) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => allMigrations,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildManagerApp({ database, actor, bookingReferenceAdapter, seatSetAdapter, hooks } = {}) {
  const app = express();
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const authenticate = () => (req, _res, next) => {
    req.user = actor;
    next();
  };
  const authorize = () => (_req, _res, next) => next();

  const service = createShowtimesService({
    database,
    bookingReferenceAdapter,
    seatSetAdapter,
    hooks,
  });

  app.use(
    '/api/v1/manager/showtimes',
    createManagerShowtimesRouter({
      database,
      service,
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
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id },
    });
  });

  return { app, service };
}

const runDb = Boolean(process.env.CORE_TEST_DATABASE_URL || process.env.CI);

describe.skipIf(!runDb)('Showtimes API PostgreSQL 17 integration & concurrency tests', () => {
  let testDb;
  let schema;
  let db;
  let publicApp;

  beforeAll(async () => {
    testDb = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv3_st_api_',
      requiredExtension: 'btree_gist',
    });
    schema = await testDb.createSchema();
    db = schema.db;

    await db.migrate.latest(migrationOptions(schema.name));
    await db('users').insert([
      {
        id: USERS.ADMIN.id,
        email: 'admin-st@example.test',
        full_name: 'Admin Showtime',
        password_hash: 'fixture-hash',
        status: 'ACTIVE',
      },
      {
        id: USERS.MANAGER_HCM.id,
        email: 'manager-hcm-st@example.test',
        full_name: 'Manager HCM',
        password_hash: 'fixture-hash',
        status: 'ACTIVE',
      },
      {
        id: USERS.MANAGER_HN.id,
        email: 'manager-hn-st@example.test',
        full_name: 'Manager HN',
        password_hash: 'fixture-hash',
        status: 'ACTIVE',
      },
      {
        id: USERS.MANAGER_EMPTY.id,
        email: 'manager-empty-st@example.test',
        full_name: 'Manager Empty',
        password_hash: 'fixture-hash',
        status: 'ACTIVE',
      },
    ]);
    await seedCinemaRoomSeat(db);
    await seedPricingCombo(db);
    await seedMovieGenre(db);

    publicApp = createApp({ database: db, settings: { webOrigin: 'http://localhost:5173' } });
  }, 60_000);

  beforeEach(async () => {
    await db('showtimes').del();
  });

  afterAll(async () => {
    await testDb?.close();
  });

  describe('OP-05..08 Public Showtime Endpoints', () => {
    it('filters by VN date/time window (including 00:30 VN = 17:30Z prev UTC day), format, status, hides drafts and hidden movies', async () => {
      const idMidnightVn = randomUUID();
      const idEveningVn = randomUUID();
      const idDraft = randomUUID();
      const idHiddenMovie = randomUUID();
      const idCompleted = randomUUID();

      await db('showtimes').insert([
        {
          id: idMidnightVn,
          movie_id: MOVIE_NOW_SHOWING_1,
          cinema_id: CINEMA_IDS.NGUYEN_TRAI,
          room_id: ROOM_IDS.NT_IMAX_01,
          format: 'IMAX',
          // 2029-06-15 00:30 +07:00 => 2029-06-14T17:30:00Z
          start_at: '2029-06-14T17:30:00.000Z',
          end_at: '2029-06-14T19:30:00.000Z',
          buffer_minutes: 15,
          occupied_until_at: '2029-06-14T19:45:00.000Z',
          sellable_seat_count: 10,
          status: 'on_sale',
          created_by: USERS.MANAGER_HCM.id,
        },
        {
          id: idEveningVn,
          movie_id: MOVIE_NOW_SHOWING_2,
          cinema_id: CINEMA_IDS.HOAN_KIEM,
          room_id: ROOM_IDS.HK_3D_01,
          format: '3D',
          // 2029-06-15 19:00 +07:00 => 2029-06-15T12:00:00Z
          start_at: '2029-06-15T12:00:00.000Z',
          end_at: '2029-06-15T13:39:00.000Z',
          buffer_minutes: 15,
          occupied_until_at: '2029-06-15T13:54:00.000Z',
          sellable_seat_count: 6,
          status: 'on_sale',
          created_by: USERS.MANAGER_HN.id,
        },
        {
          id: idDraft,
          movie_id: MOVIE_NOW_SHOWING_1,
          cinema_id: CINEMA_IDS.NGUYEN_TRAI,
          room_id: ROOM_IDS.NT_2D_02,
          format: '2D',
          start_at: '2029-06-15T11:00:00.000Z',
          end_at: '2029-06-15T13:00:00.000Z',
          buffer_minutes: 15,
          occupied_until_at: '2029-06-15T13:15:00.000Z',
          sellable_seat_count: null,
          status: 'draft',
          created_by: USERS.MANAGER_HCM.id,
        },
        {
          id: idHiddenMovie,
          movie_id: MOVIE_HIDDEN,
          cinema_id: CINEMA_IDS.NGUYEN_TRAI,
          room_id: ROOM_IDS.NT_2D_02,
          format: '2D',
          start_at: '2029-06-15T14:00:00.000Z',
          end_at: '2029-06-15T15:37:00.000Z',
          buffer_minutes: 15,
          occupied_until_at: '2029-06-15T15:52:00.000Z',
          sellable_seat_count: 6,
          status: 'on_sale',
          created_by: USERS.MANAGER_HCM.id,
        },
        {
          id: idCompleted,
          movie_id: MOVIE_NOW_SHOWING_1,
          cinema_id: CINEMA_IDS.NGUYEN_TRAI,
          room_id: ROOM_IDS.NT_IMAX_01,
          format: '2D',
          start_at: '2025-01-01T10:00:00.000Z',
          end_at: '2025-01-01T12:00:00.000Z',
          buffer_minutes: 15,
          occupied_until_at: '2025-01-01T12:15:00.000Z',
          sellable_seat_count: 10,
          status: 'completed',
          created_by: USERS.MANAGER_HCM.id,
        },
      ]);

      // OP-05: VN date 2029-06-15 returns both midnight VN and evening VN on_sale showtimes; excludes draft, hidden movie, completed
      const byDate = await request(publicApp).get('/api/v1/showtimes?date=2029-06-15');
      expect(byDate.status).toBe(200);
      expect(byDate.headers['cache-control']).toBe('no-store');
      expect(byDate.body.data.map((item) => item.id)).toEqual([idMidnightVn, idEveningVn]);
      expect(byDate.body.meta).toMatchObject({
        page: 1,
        pageSize: 20,
        totalItems: 2,
        totalPages: 1,
      });
      expect(byDate.body.data[0]).toMatchObject({
        id: idMidnightVn,
        format: 'IMAX',
        isBookable: true,
        unavailableReason: null,
      });
      expect(byDate.body.data[0]).not.toHaveProperty('bufferMinutes');

      // OP-05 with timeFrom/timeTo 00:00..02:00 VN matches only the 00:30 VN showtime
      const earlyMorning = await request(publicApp).get(
        '/api/v1/showtimes?date=2029-06-15&timeFrom=00:00&timeTo=02:00',
      );
      expect(earlyMorning.status).toBe(200);
      expect(earlyMorning.body.data.map((item) => item.id)).toEqual([idMidnightVn]);

      // OP-05 status=completed returns completed showtime with isBookable=false, unavailableReason=COMPLETED
      const completed = await request(publicApp).get('/api/v1/showtimes?status=completed');
      expect(completed.status).toBe(200);
      expect(completed.body.data).toHaveLength(1);
      expect(completed.body.data[0]).toMatchObject({
        id: idCompleted,
        isBookable: false,
        unavailableReason: 'COMPLETED',
      });

      // OP-06: Movie showtimes returns 200 for public movie, 404 for hidden movie
      const movieList = await request(publicApp).get(
        `/api/v1/movies/${MOVIE_NOW_SHOWING_1}/showtimes?format=IMAX`,
      );
      expect(movieList.status).toBe(200);
      expect(movieList.body.data.map((item) => item.id)).toEqual([idMidnightVn]);

      const hiddenMovieList = await request(publicApp).get(
        `/api/v1/movies/${MOVIE_HIDDEN}/showtimes`,
      );
      expect(hiddenMovieList.status).toBe(404);
      expect(hiddenMovieList.body.error.code).toBe('RESOURCE_NOT_FOUND');

      // OP-07: Cinema showtimes returns 200 for active cinema, 404 for unknown/inactive cinema
      const cinemaList = await request(publicApp).get(
        `/api/v1/cinemas/${CINEMA_IDS.HOAN_KIEM}/showtimes`,
      );
      expect(cinemaList.status).toBe(200);
      expect(cinemaList.body.data.map((item) => item.id)).toEqual([idEveningVn]);

      const missingCinema = await request(publicApp).get(
        `/api/v1/cinemas/${randomUUID()}/showtimes`,
      );
      expect(missingCinema.status).toBe(404);

      // OP-08: Public showtime detail returns 200 for on_sale public, 404 for draft and hidden-movie showtimes
      const detail = await request(publicApp).get(`/api/v1/showtimes/${idMidnightVn}`);
      expect(detail.status).toBe(200);
      expect(detail.headers['cache-control']).toBe('no-store');
      expect(detail.body.data.id).toBe(idMidnightVn);

      expect((await request(publicApp).get(`/api/v1/showtimes/${idDraft}`)).status).toBe(404);
      expect((await request(publicApp).get(`/api/v1/showtimes/${idHiddenMovie}`)).status).toBe(404);
    });
  });

  describe('OP-17..21 Manager/Admin CRUD, Scope, Publish & Lifecycle', () => {
    it('creates draft showtimes, enforces room-cinema mismatch, unsupported format, overlap, touching boundary, and cluster scope', async () => {
      const { app: hcmApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HCM });
      const { app: hnApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HN });
      const { app: emptyApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_EMPTY });
      const { app: adminApp } = buildManagerApp({ database: db, actor: USERS.ADMIN });

      // Create valid draft in HCM NT_IMAX_01 (120m movie + 15m buffer -> 12:00..14:15Z)
      const created = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: 'IMAX',
        startAt: '2029-06-15T19:00:00+07:00',
      });
      expect(created.status).toBe(201);
      expect(created.headers['cache-control']).toBe('no-store');
      expect(created.body.data).toMatchObject({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: 'IMAX',
        startAt: '2029-06-15T12:00:00.000Z',
        endAt: '2029-06-15T14:00:00.000Z',
        bufferMinutes: 15,
        occupiedUntilAt: '2029-06-15T14:15:00.000Z',
        status: 'draft',
        isBookable: false,
        unavailableReason: 'NOT_ON_SALE',
        createdBy: USERS.MANAGER_HCM.id,
      });

      // Overlap inside 15-minute buffer -> 409 SHOWTIME_OVERLAP
      const overlap = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-15T14:05:00.000Z',
      });
      expect(overlap.status).toBe(409);
      expect(overlap.body.error.code).toBe('SHOWTIME_OVERLAP');

      // Exact touching boundary at 14:15Z -> 201
      const touching = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-15T14:15:00.000Z',
      });
      expect(touching.status).toBe(201);

      // Room does not support IMAX (NT_2D_02 only supports 2D) -> 422 ROOM_FORMAT_UNSUPPORTED
      const badFormat = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: 'IMAX',
        startAt: '2029-06-15T12:00:00.000Z',
      });
      expect(badFormat.status).toBe(422);
      expect(badFormat.body.error.code).toBe('ROOM_FORMAT_UNSUPPORTED');

      // Admin sees room-cinema mismatch across clusters -> 422 ROOM_CINEMA_MISMATCH
      const mismatch = await request(adminApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.HK_3D_01,
        format: '2D',
        startAt: '2029-06-15T12:00:00.000Z',
      });
      expect(mismatch.status).toBe(422);
      expect(mismatch.body.error.code).toBe('ROOM_CINEMA_MISMATCH');

      // Manager HCM using HN room gets 404 anti-IDOR (NOT 422 ROOM_CINEMA_MISMATCH)
      const crossScopeCreate = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.HK_3D_01,
        format: '2D',
        startAt: '2029-06-15T12:00:00.000Z',
      });
      expect(crossScopeCreate.status).toBe(404);
      expect(crossScopeCreate.body.error.code).toBe('RESOURCE_NOT_FOUND');

      // Missing movie -> 422 REFERENCE_INVALID
      const missingMovie = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: randomUUID(),
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2029-06-15T12:00:00.000Z',
      });
      expect(missingMovie.status).toBe(422);
      expect(missingMovie.body.error.code).toBe('REFERENCE_INVALID');

      // Past startAt -> 422 VALIDATION_ERROR
      const pastStart = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2020-01-01T12:00:00.000Z',
      });
      expect(pastStart.status).toBe(422);
      expect(pastStart.body.error.code).toBe('VALIDATION_ERROR');

      // OP-17 Cluster scoping: HCM sees 2, HN sees 0, EMPTY sees 0, Admin sees 2
      expect((await request(hcmApp).get('/api/v1/manager/showtimes')).body.meta.totalItems).toBe(2);
      expect((await request(hnApp).get('/api/v1/manager/showtimes')).body.meta.totalItems).toBe(0);
      expect((await request(emptyApp).get('/api/v1/manager/showtimes')).body.meta.totalItems).toBe(
        0,
      );
      expect((await request(adminApp).get('/api/v1/manager/showtimes')).body.meta.totalItems).toBe(
        2,
      );

      // Explicit out-of-scope cinemaId/roomId filter -> 404
      expect(
        (await request(hnApp).get(`/api/v1/manager/showtimes?cinemaId=${CINEMA_IDS.NGUYEN_TRAI}`))
          .status,
      ).toBe(404);
      expect(
        (await request(hnApp).get(`/api/v1/manager/showtimes?roomId=${ROOM_IDS.NT_IMAX_01}`))
          .status,
      ).toBe(404);

      // OP-19 Out-of-scope detail -> 404
      const showtimeId = created.body.data.id;
      expect((await request(hnApp).get(`/api/v1/manager/showtimes/${showtimeId}`)).status).toBe(
        404,
      );
      expect((await request(hcmApp).get(`/api/v1/manager/showtimes/${showtimeId}`)).status).toBe(
        200,
      );
    });

    it('patches draft showtime (self-update, room move, overlap check, out-of-scope 404, TV4 booking lock)', async () => {
      let hasBookingRefs = false;
      const { app: hcmApp } = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        bookingReferenceAdapter: {
          hasShowtimeReferences: async () => hasBookingRefs,
        },
      });
      const { app: hnApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HN });

      const draft = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-16T10:00:00.000Z',
      });
      const showtimeId = draft.body.data.id;

      // Second showtime in NT_2D_02 at 10:30Z to test room-move overlap
      await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2029-06-16T10:30:00.000Z',
      });

      // Self-update slightly shifting startAt (overlaps old self window, allowed)
      const selfShift = await request(hcmApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ startAt: '2029-06-16T10:15:00.000Z', format: '3D' });
      expect(selfShift.status).toBe(200);
      expect(selfShift.body.data.startAt).toBe('2029-06-16T10:15:00.000Z');
      expect(selfShift.body.data.format).toBe('3D');

      // Moving to NT_2D_02 with 2D format overlaps existing 10:30Z showtime -> 409 SHOWTIME_OVERLAP
      const moveOverlap = await request(hcmApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ roomId: ROOM_IDS.NT_2D_02, format: '2D' });
      expect(moveOverlap.status).toBe(409);
      expect(moveOverlap.body.error.code).toBe('SHOWTIME_OVERLAP');

      // Out-of-scope manager cannot patch -> 404
      const foreignPatch = await request(hnApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ format: '2D' });
      expect(foreignPatch.status).toBe(404);

      // Moving into out-of-scope cinema/room -> 404
      const moveForeign = await request(hcmApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ cinemaId: CINEMA_IDS.HOAN_KIEM, roomId: ROOM_IDS.HK_3D_01 });
      expect(moveForeign.status).toBe(404);

      // TV4 booking reference adapter returns true -> 409 SHOWTIME_LOCKED
      hasBookingRefs = true;
      const lockedByRef = await request(hcmApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ format: '2D' });
      expect(lockedByRef.status).toBe(409);
      expect(lockedByRef.body.error.code).toBe('SHOWTIME_LOCKED');
    });

    it('publishes draft -> on_sale idempotently, validates format/movie/pricing/seats, and syncs lifecycle', async () => {
      const initSeatsSpy = vi.fn(async (_trx, { activeSeats }) => ({
        sellableSeatCount: activeSeats.length,
      }));
      const { app: hcmApp, service: hcmService } = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        seatSetAdapter: { initializeShowtimeSeats: initSeatsSpy },
      });
      const { app: hnApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HN });

      // 1. Draft for coming_soon movie -> publish succeeds and sets sellable_seat_count
      const draftRes = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_COMING_SOON,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: 'IMAX',
        startAt: '2029-06-17T12:00:00.000Z',
      });
      const showtimeId = draftRes.body.data.id;

      // Out-of-scope manager publish -> 404 (even before checking anything else)
      expect(
        (await request(hnApp).post(`/api/v1/manager/showtimes/${showtimeId}/publish`).send({}))
          .status,
      ).toBe(404);

      // Publish draft -> 200 on_sale
      const pub1 = await request(hcmApp)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({});
      expect(pub1.status).toBe(200);
      expect(pub1.body.data.status).toBe('on_sale');
      expect(pub1.body.data.isBookable).toBe(true);
      expect(initSeatsSpy).toHaveBeenCalledTimes(1);

      const dbRow1 = await db('showtimes').where({ id: showtimeId }).first();
      expect(dbRow1.sellable_seat_count).toBeGreaterThan(0);

      // Idempotent repeat publish -> 200, seatSetAdapter NOT called again, snapshot unchanged
      const pub2 = await request(hcmApp)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({});
      expect(pub2.status).toBe(200);
      expect(pub2.body.data.status).toBe('on_sale');
      expect(initSeatsSpy).toHaveBeenCalledTimes(1);
      const dbRow2 = await db('showtimes').where({ id: showtimeId }).first();
      expect(dbRow2.sellable_seat_count).toBe(dbRow1.sellable_seat_count);

      // Patching on_sale showtime -> 409 SHOWTIME_LOCKED
      const patchPublished = await request(hcmApp)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ format: '2D' });
      expect(patchPublished.status).toBe(409);
      expect(patchPublished.body.error.code).toBe('SHOWTIME_LOCKED');

      // 2. Hidden movie draft -> publish fails 409 MOVIE_NOT_PUBLIC
      const hiddenDraft = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_HIDDEN,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2029-06-17T12:00:00.000Z',
      });
      const hiddenPub = await request(hcmApp)
        .post(`/api/v1/manager/showtimes/${hiddenDraft.body.data.id}/publish`)
        .send({});
      expect(hiddenPub.status).toBe(409);
      expect(hiddenPub.body.error.code).toBe('MOVIE_NOT_PUBLIC');

      // 3. Room format removed after draft creation -> 422 ROOM_FORMAT_UNSUPPORTED with 0 side effects
      // NT_IMAX_01 has screen_type='IMAX' (must stay in supported_formats), so drop '3D'.
      const threeDDraft = await request(hcmApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '3D',
        startAt: '2029-06-18T12:00:00.000Z',
      });
      await db('rooms')
        .where({ id: ROOM_IDS.NT_IMAX_01 })
        .update({ supported_formats: ['2D', 'IMAX'] });
      try {
        // Anti-IDOR: out-of-scope HN manager STILL gets 404 (not 422 ROOM_FORMAT_UNSUPPORTED)
        const foreignFormatCheck = await request(hnApp)
          .post(`/api/v1/manager/showtimes/${threeDDraft.body.data.id}/publish`)
          .send({});
        expect(foreignFormatCheck.status).toBe(404);

        const removedFormatPub = await request(hcmApp)
          .post(`/api/v1/manager/showtimes/${threeDDraft.body.data.id}/publish`)
          .send({});
        expect(removedFormatPub.status).toBe(422);
        expect(removedFormatPub.body.error.code).toBe('ROOM_FORMAT_UNSUPPORTED');
        expect(initSeatsSpy).toHaveBeenCalledTimes(1);
      } finally {
        await db('rooms')
          .where({ id: ROOM_IDS.NT_IMAX_01 })
          .update({ supported_formats: ['2D', '3D', 'IMAX'] });
      }

      // 4. Missing pricing rule for an active seat type -> 409 SHOWTIME_NOT_SELLABLE
      await db('pricing_rules')
        .where({ seat_type_id: SEAT_TYPE_IDS.COUPLE })
        .update({ status: 'INACTIVE' });
      try {
        const noPricePub = await request(hcmApp)
          .post(`/api/v1/manager/showtimes/${threeDDraft.body.data.id}/publish`)
          .send({});
        expect(noPricePub.status).toBe(409);
        expect(noPricePub.body.error.code).toBe('SHOWTIME_NOT_SELLABLE');
      } finally {
        await db('pricing_rules')
          .where({ seat_type_id: SEAT_TYPE_IDS.COUPLE })
          .update({ status: 'ACTIVE' });
      }

      // 5. Lifecycle sync (O-07): on_sale -> started -> completed
      const startedSync = await hcmService.syncLifecycle({ now: '2029-06-17T12:30:00.000Z' });
      expect(startedSync.startedCount).toBe(1);
      expect((await db('showtimes').where({ id: showtimeId }).first()).status).toBe('started');

      // Publishing a started showtime -> 409 SHOWTIME_NOT_SELLABLE
      const pubStarted = await request(hcmApp)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({});
      expect(pubStarted.status).toBe(409);
      expect(pubStarted.body.error.code).toBe('SHOWTIME_NOT_SELLABLE');

      const completedSync = await hcmService.syncLifecycle({ now: '2029-06-17T14:30:00.000Z' });
      expect(completedSync.completedCount).toBe(1);
      expect((await db('showtimes').where({ id: showtimeId }).first()).status).toBe('completed');
    });
  });

  describe('Real HTTP concurrency & lock ordering regressions', () => {
    it('serializes two concurrent overlapping POST /manager/showtimes: 1x 201, 1x 409 SHOWTIME_OVERLAP, 1 DB row', async () => {
      const tx1Locked = createDeferred();
      const tx2WaitingForLock = createDeferred();
      const releaseTx1 = createDeferred();
      let lockAttempts = 0;

      const { app } = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        hooks: {
          beforeRoomLock: async () => {
            lockAttempts += 1;
            if (lockAttempts === 2) {
              tx2WaitingForLock.resolve();
            }
          },
          afterRoomLock: async () => {
            if (lockAttempts === 1) {
              tx1Locked.resolve();
              await releaseTx1.promise;
            }
          },
        },
      });

      const payload = {
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-20T12:00:00.000Z',
      };

      // Eagerly initiate HTTP request 1 via .then() (Supertest is a lazy thenable).
      const req1Promise = request(app)
        .post('/api/v1/manager/showtimes')
        .send(payload)
        .then((res) => res);

      await tx1Locked.promise;

      let req2Settled = false;
      const req2Promise = request(app)
        .post('/api/v1/manager/showtimes')
        .send({ ...payload, startAt: '2029-06-20T13:00:00.000Z' })
        .then((res) => {
          req2Settled = true;
          return res;
        });

      await tx2WaitingForLock.promise;
      await new Promise((resolve) => setTimeout(resolve, 60));
      // Request 2 must still be blocked on rooms FOR UPDATE while tx1 holds the lock.
      expect(req2Settled).toBe(false);

      releaseTx1.resolve();
      const [res1, res2] = await Promise.all([req1Promise, req2Promise]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      const conflictRes = res1.status === 409 ? res1 : res2;
      expect(conflictRes.body.error.code).toBe('SHOWTIME_OVERLAP');

      const [{ total }] = await db('showtimes').count('* as total');
      expect(Number(total)).toBe(1);
    });

    it('serializes concurrent POST /publish vs PATCH on same draft: publish 200, patch 409 SHOWTIME_LOCKED', async () => {
      const { app: setupApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HCM });
      const created = await request(setupApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-21T12:00:00.000Z',
      });
      const showtimeId = created.body.data.id;

      const publishLocked = createDeferred();
      const patchWaitingForLock = createDeferred();
      const releasePublish = createDeferred();

      const { app } = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        hooks: {
          beforeRoomLock: async ({ operation }) => {
            if (operation === 'patch') {
              patchWaitingForLock.resolve();
            }
          },
          afterRoomLock: async ({ operation }) => {
            if (operation === 'publish') {
              publishLocked.resolve();
              await releasePublish.promise;
            }
          },
        },
      });

      const publishPromise = request(app)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({})
        .then((res) => res);

      await publishLocked.promise;

      let patchSettled = false;
      const patchPromise = request(app)
        .patch(`/api/v1/manager/showtimes/${showtimeId}`)
        .send({ format: '3D' })
        .then((res) => {
          patchSettled = true;
          return res;
        });

      await patchWaitingForLock.promise;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(patchSettled).toBe(false);

      releasePublish.resolve();
      const [publishRes, patchRes] = await Promise.all([publishPromise, patchPromise]);

      expect(publishRes.status).toBe(200);
      expect(publishRes.body.data.status).toBe('on_sale');
      expect(patchRes.status).toBe(409);
      expect(patchRes.body.error.code).toBe('SHOWTIME_LOCKED');

      const row = await db('showtimes').where({ id: showtimeId }).first();
      expect(row.status).toBe('on_sale');
      expect(row.format).toBe('2D');
      expect(row.sellable_seat_count).toBeGreaterThan(0);
    });

    it('serializes two concurrent POST /publish on same draft: both 200, seatSetAdapter called strictly once', async () => {
      const { app: setupApp } = buildManagerApp({ database: db, actor: USERS.MANAGER_HCM });
      const created = await request(setupApp).post('/api/v1/manager/showtimes').send({
        movieId: MOVIE_NOW_SHOWING_1,
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_IMAX_01,
        format: '2D',
        startAt: '2029-06-22T12:00:00.000Z',
      });
      const showtimeId = created.body.data.id;

      const pub1Locked = createDeferred();
      const pub2WaitingForLock = createDeferred();
      const releasePub1 = createDeferred();
      let lockCount = 0;

      const seatInitSpy = vi.fn(async (_trx, { activeSeats }) => ({
        sellableSeatCount: activeSeats.length,
      }));

      const { app } = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        seatSetAdapter: { initializeShowtimeSeats: seatInitSpy },
        hooks: {
          beforeRoomLock: async () => {
            lockCount += 1;
            if (lockCount === 2) {
              pub2WaitingForLock.resolve();
            }
          },
          afterRoomLock: async () => {
            if (lockCount === 1) {
              pub1Locked.resolve();
              await releasePub1.promise;
            }
          },
        },
      });

      const req1Promise = request(app)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({})
        .then((res) => res);

      await pub1Locked.promise;

      let req2Settled = false;
      const req2Promise = request(app)
        .post(`/api/v1/manager/showtimes/${showtimeId}/publish`)
        .send({})
        .then((res) => {
          req2Settled = true;
          return res;
        });

      await pub2WaitingForLock.promise;
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(req2Settled).toBe(false);

      releasePub1.resolve();
      const [res1, res2] = await Promise.all([req1Promise, req2Promise]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(res1.body.data.status).toBe('on_sale');
      expect(res2.body.data.status).toBe('on_sale');
      expect(seatInitSpy).toHaveBeenCalledTimes(1);
    });
  });
});
