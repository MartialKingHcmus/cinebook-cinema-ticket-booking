import { backendPid, withShowtimeRace } from './support/showtimes-race.js';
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
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[01][0-9]_*.js',
        '../src/db/migrations/20261227000[12]_*.js',
      ],
      { eager: true },
    ),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => !name.startsWith('20261214') || Number(name.slice(10, 12)) <= 16)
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
    clusterIdsByRole: { manager: [CLUSTER_IDS.HCM_CENTRAL] },
    clusterIds: [CLUSTER_IDS.HCM_CENTRAL],
  },
  MANAGER_HN: {
    id: '60000000-0000-4000-8000-000000000083',
    roles: ['manager'],
    clusterIdsByRole: { manager: [CLUSTER_IDS.HN_CENTRAL] },
    clusterIds: [CLUSTER_IDS.HN_CENTRAL],
  },
  MANAGER_EMPTY: {
    id: '60000000-0000-4000-8000-000000000084',
    roles: ['manager'],
    clusterIdsByRole: { manager: [] },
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
    bookingReferenceAdapter: bookingReferenceAdapter ?? {
      hasShowtimeReferences: async () => false,
    },
    seatSetAdapter: seatSetAdapter ?? {
      initializeShowtimeSeats: async (_trx, { activeSeats }) => ({
        sellableSeatCount: activeSeats.length,
      }),
    },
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

  describe('Exact HTTP blocker/waiter regressions', () => {
    const payload = {
      movieId: MOVIE_NOW_SHOWING_1,
      cinemaId: CINEMA_IDS.NGUYEN_TRAI,
      roomId: ROOM_IDS.NT_IMAX_01,
      format: '2D',
      startAt: '2029-06-20T12:00:00.000Z',
    };

    async function pair(race, firstAction, secondAction, options = {}) {
      const held = race.gate();
      const release = race.gate();
      const waiting = race.gate();
      const first = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        ...options,
        hooks: {
          afterRoomLock: async ({ trx }) => {
            held.resolve(await backendPid(trx));
            await release.promise;
          },
        },
      }).app;
      const second = buildManagerApp({
        database: db,
        actor: USERS.MANAGER_HCM,
        ...options,
        hooks: { transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)) },
      }).app;
      const firstTask = race.track(firstAction(request(first)).then((res) => res));
      const blocker = await race.ready(held, firstTask);
      const secondTask = race.track(secondAction(request(second)).then((res) => res));
      const waiter = await race.ready(waiting, secondTask);
      await race.blocked(blocker, waiter);
      release.resolve();
      return Promise.all([firstTask, secondTask]);
    }

    it('serializes overlapping creates and proves their exact PostgreSQL wait', async () => {
      await withShowtimeRace(db, async (race) => {
        const [a, b] = await pair(
          race,
          (r) => r.post('/api/v1/manager/showtimes').send(payload),
          (r) => r.post('/api/v1/manager/showtimes').send(payload),
        );
        expect([a.status, b.status]).toEqual([201, 409]);
        expect(b.body.error.code).toBe('SHOWTIME_OVERLAP');
        expect(Number((await db('showtimes').count('* as total'))[0].total)).toBe(1);
      });
    });

    it('serializes publish before PATCH and rechecks status after the room lock', async () => {
      const { service } = buildManagerApp({ database: db, actor: USERS.MANAGER_HCM });
      const created = await service.createShowtime(USERS.MANAGER_HCM, payload);
      await withShowtimeRace(db, async (race) => {
        const [published, patched] = await pair(
          race,
          (r) => r.post('/api/v1/manager/showtimes/' + created.id + '/publish').send({}),
          (r) => r.patch('/api/v1/manager/showtimes/' + created.id).send({ format: '3D' }),
        );
        expect(published.status).toBe(200);
        expect(patched.status).toBe(409);
        expect(patched.body.error.code).toBe('SHOWTIME_LOCKED');
        expect((await db('showtimes').where({ id: created.id }).first()).format).toBe('2D');
      });
    });

    it('initializes capacity once for concurrent repeat publish', async () => {
      const { service } = buildManagerApp({ database: db, actor: USERS.MANAGER_HCM });
      const created = await service.createShowtime(USERS.MANAGER_HCM, payload);
      const initializeShowtimeSeats = vi.fn(async (_trx, { activeSeats }) => ({
        sellableSeatCount: activeSeats.length,
      }));
      await withShowtimeRace(db, async (race) => {
        const action = (r) =>
          r.post('/api/v1/manager/showtimes/' + created.id + '/publish').send({});
        const [a, b] = await pair(race, action, action, {
          seatSetAdapter: { initializeShowtimeSeats },
        });
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(initializeShowtimeSeats).toHaveBeenCalledTimes(1);
      });
    });
  });
});
