import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  COUPLE_GROUP_IDS,
  ROOM_IDS,
  seed as seedCinemaRoomSeat,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import {
  createAdminCinemasRouter,
  createPublicCinemasRouter,
} from '../src/modules/cinemas/cinemas.routes.js';
import {
  createAdminRoomsRouter,
  createPublicRoomsRouter,
} from '../src/modules/rooms/rooms.routes.js';
import { createSeatsRepository } from '../src/modules/seats/seats.repository.js';
import { createSeatsService } from '../src/modules/seats/seats.service.js';
import {
  createAdminSeatsRouter,
  createPublicSeatsRouter,
} from '../src/modules/seats/seats.routes.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 11)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

function migrationOptions(schemaName, names = allMigrations) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => names,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);
const TV3_FIXTURE_USER_ID = '60000000-0000-4000-8000-000000000095';
const TV3_FIXTURE_MOVIE_ID = '10000000-0000-4000-8000-000000000095';

function createDbTestApp(database, actor = null) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_tv2_pg17';
    if (actor) req.user = actor;
    next();
  });
  app.use(express.json());
  app.use('/api/v1/cinemas', createPublicCinemasRouter({ database }));
  app.use('/api/v1', createPublicRoomsRouter({ database }));
  app.use('/api/v1', createPublicSeatsRouter({ database }));
  app.use('/api/v1/admin', createAdminCinemasRouter({ database }));
  app.use('/api/v1/admin', createAdminRoomsRouter({ database }));
  app.use('/api/v1/admin', createAdminSeatsRouter({ database }));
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
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id },
    });
  });
  return app;
}

async function waitForBlockedByPid(db, blockerPid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await db.raw(
      'SELECT 1 FROM pg_stat_activity WHERE pid <> ? AND ? = ANY(pg_blocking_pids(pid)) LIMIT 1',
      [blockerPid, blockerPid],
    );
    if (rows.length > 0) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV2 Cinema, Room & Seat API on PostgreSQL 17 (C01-C11)',
  () => {
    let context;
    let db;
    let schemaName;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv2_api_',
        requiredExtension: 'btree_gist',
        maxPool: 10,
      });
      ({ db, schemaName } = await context.createSchema());
      await db.migrate.latest(migrationOptions(schemaName));
      await seedCinemaRoomSeat(db);
      await db('users').insert({
        id: TV3_FIXTURE_USER_ID,
        email: 'tv2-c11-fixture@example.test',
        full_name: 'TV2 C11 Fixture',
        password_hash: 'fixture-hash',
        status: 'ACTIVE',
      });
      await db('movies').insert({
        id: TV3_FIXTURE_MOVIE_ID,
        title: 'Phim kiểm thử C11',
        slug: 'phim-kiem-thu-c11',
        duration_minutes: 120,
        status: 'now_showing',
      });
    });

    afterAll(async () => {
      await context?.close();
    });

    it('lists seeded cinemas with manager cluster scope and public ACTIVE filtering', async () => {
      const publicApp = createDbTestApp(db, null);
      const pubRes = await request(publicApp).get('/api/v1/cinemas');
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.meta.totalItems).toBe(2);

      const managerApp = createDbTestApp(db, {
        roles: ['MANAGER'],
        clusterIds: [CLUSTER_IDS.HCM_CENTRAL],
      });
      const mgrRes = await request(managerApp).get('/api/v1/cinemas');
      expect(mgrRes.status).toBe(200);
      expect(mgrRes.body.meta.totalItems).toBe(1);
      expect(mgrRes.body.data[0].id).toBe(CINEMA_IDS.NGUYEN_TRAI);

      const outOfScopeRooms = await request(managerApp).get(
        `/api/v1/cinemas/${CINEMA_IDS.HOAN_KIEM}/rooms`,
      );
      expect(outOfScopeRooms.status).toBe(404);
      expect(outOfScopeRooms.body.error.code).toBe('RESOURCE_NOT_FOUND');
    });

    it('creates cluster, cinema, room and enforces format & uniqueness constraints on PG17', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });

      const dupCluster = await request(adminApp).post('/api/v1/admin/cinema-clusters').send({
        code: ' hcm-central ',
        name: 'Duplicate HCM',
      });
      expect(dupCluster.status).toBe(409);
      expect(dupCluster.body.error.code).toBe('CLUSTER_CODE_CONFLICT');

      const createdCluster = await request(adminApp).post('/api/v1/admin/cinema-clusters').send({
        code: 'DN-CENTRAL',
        name: 'Cinebook Đà Nẵng',
        address: 'Hải Châu, Đà Nẵng',
      });
      expect(createdCluster.status).toBe(201);

      const createdCinema = await request(adminApp).post('/api/v1/admin/cinemas').send({
        clusterId: createdCluster.body.data.id,
        name: 'Cinebook Sông Hàn',
        address: '10 Bạch Đằng, Đà Nẵng',
      });
      expect(createdCinema.status).toBe(201);

      const createdRoom = await request(adminApp)
        .post(`/api/v1/admin/cinemas/${createdCinema.body.data.id}/rooms`)
        .send({ name: 'Phòng 01', screenType: 'IMAX' });
      expect(createdRoom.status).toBe(201);
      expect(createdRoom.body.data.supportedFormats).toEqual(['IMAX']);

      const badPatch = await request(adminApp)
        .patch(`/api/v1/admin/rooms/${createdRoom.body.data.id}`)
        .send({ supportedFormats: ['2D'] });
      expect(badPatch.status).toBe(422);
      expect(badPatch.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('replaces room seats atomically, increments layoutVersion, and rejects duplicate/foreign IDs', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });

      const initial = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);
      expect(initial.status).toBe(200);
      expect(initial.body.data.layoutVersion).toBe(1);
      const [seatA, seatB] = initial.body.data.seats;

      const replaced = await request(adminApp)
        .put(`/api/v1/admin/rooms/${ROOM_IDS.NT_2D_02}/seats`)
        .send({
          totalRows: 3,
          totalCols: 2,
          seats: [
            {
              id: seatA.id,
              seatCode: 'B01',
              rowLabel: 'B',
              seatNumber: 1,
              displayOrder: 2,
              positionX: 0,
              positionY: 1,
              seatTypeCode: 'NORMAL',
              seatGroupId: null,
              status: 'ACTIVE',
            },
            {
              id: seatB.id,
              seatCode: 'A01',
              rowLabel: 'A',
              seatNumber: 1,
              displayOrder: 1,
              positionX: 0,
              positionY: 0,
              seatTypeCode: 'VIP',
              seatGroupId: null,
              status: 'ACTIVE',
            },
            {
              seatCode: 'C01',
              rowLabel: 'C',
              seatNumber: 1,
              displayOrder: 3,
              positionX: 0,
              positionY: 2,
              seatTypeCode: 'COUPLE',
              seatGroupId: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
              status: 'ACTIVE',
            },
            {
              seatCode: 'C02',
              rowLabel: 'C',
              seatNumber: 2,
              displayOrder: 4,
              positionX: 1,
              positionY: 2,
              seatTypeCode: 'COUPLE',
              seatGroupId: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
              status: 'ACTIVE',
            },
          ],
        });

      expect(replaced.status).toBe(200);
      expect(replaced.body.data.layoutVersion).toBe(2);
      expect(replaced.body.data.seats).toHaveLength(4);
      expect(replaced.body.data.seats[0].seatCode).toBe('A01');
      expect(replaced.body.data.seats[0].id).toBe(seatB.id);

      const dupIdRes = await request(adminApp)
        .put(`/api/v1/admin/rooms/${ROOM_IDS.NT_2D_02}/seats`)
        .send({
          totalRows: 3,
          totalCols: 2,
          seats: [
            {
              id: seatB.id,
              seatCode: 'A01',
              rowLabel: 'A',
              seatNumber: 1,
              displayOrder: 1,
              positionX: 0,
              positionY: 0,
              seatTypeCode: 'COUPLE',
              seatGroupId: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
              status: 'ACTIVE',
            },
            {
              id: seatB.id,
              seatCode: 'A02',
              rowLabel: 'A',
              seatNumber: 2,
              displayOrder: 2,
              positionX: 1,
              positionY: 0,
              seatTypeCode: 'COUPLE',
              seatGroupId: COUPLE_GROUP_IDS.NT_IMAX_C1_C2,
              status: 'ACTIVE',
            },
          ],
        });
      expect(dupIdRes.status).toBe(422);
      expect(dupIdRes.body.error.code).toBe('VALIDATION_ERROR');

      const otherRoomSeats = await request(adminApp).get(
        `/api/v1/rooms/${ROOM_IDS.NT_IMAX_01}/seats`,
      );
      const foreignIdRes = await request(adminApp)
        .put(`/api/v1/admin/rooms/${ROOM_IDS.NT_2D_02}/seats`)
        .send({
          totalRows: 3,
          totalCols: 2,
          seats: [
            {
              id: otherRoomSeats.body.data.seats[0].id,
              seatCode: 'A01',
              rowLabel: 'A',
              seatNumber: 1,
              displayOrder: 1,
              positionX: 0,
              positionY: 0,
              seatTypeCode: 'NORMAL',
              seatGroupId: null,
              status: 'ACTIVE',
            },
          ],
        });
      expect(foreignIdRes.status).toBe(422);
      expect(foreignIdRes.body.error.code).toBe('REFERENCE_INVALID');

      const afterFailed = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);
      expect(afterFailed.body.data.layoutVersion).toBe(2);
      expect(afterFailed.body.data.seats).toHaveLength(4);
    });

    it('enforces CLUSTER_IN_USE, CINEMA_IN_USE, ROOM_IN_USE, and SEAT_IN_USE against real C11 showtimes', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });
      const showtimeId = randomUUID();
      const startAt = new Date(Date.now() + 2 * 3600_000).toISOString();
      const endAt = new Date(Date.now() + 4 * 3600_000).toISOString();
      const occupiedUntilAt = new Date(Date.now() + 4 * 3600_000 + 15 * 60_000).toISOString();

      await db('showtimes').insert({
        id: showtimeId,
        movie_id: TV3_FIXTURE_MOVIE_ID,
        cinema_id: CINEMA_IDS.HOAN_KIEM,
        room_id: ROOM_IDS.HK_3D_01,
        format: '3D',
        start_at: startAt,
        end_at: endAt,
        buffer_minutes: 15,
        occupied_until_at: occupiedUntilAt,
        sellable_seat_count: null,
        status: 'draft',
        created_by: TV3_FIXTURE_USER_ID,
      });

      const clusterInUse = await request(adminApp)
        .patch(`/api/v1/admin/cinema-clusters/${CLUSTER_IDS.HN_CENTRAL}`)
        .send({ status: 'INACTIVE' });
      expect(clusterInUse.status).toBe(409);
      expect(clusterInUse.body.error.code).toBe('CLUSTER_IN_USE');

      const cinemaDeactivate = await request(adminApp)
        .patch(`/api/v1/admin/cinemas/${CINEMA_IDS.HOAN_KIEM}`)
        .send({ status: 'INACTIVE' });
      expect(cinemaDeactivate.status).toBe(409);
      expect(cinemaDeactivate.body.error.code).toBe('CINEMA_IN_USE');

      const cinemaMove = await request(adminApp)
        .patch(`/api/v1/admin/cinemas/${CINEMA_IDS.HOAN_KIEM}`)
        .send({ clusterId: CLUSTER_IDS.HCM_CENTRAL });
      expect(cinemaMove.status).toBe(409);
      expect(cinemaMove.body.error.code).toBe('CINEMA_IN_USE');

      const roomDeactivate = await request(adminApp)
        .patch(`/api/v1/admin/rooms/${ROOM_IDS.HK_3D_01}`)
        .send({ status: 'INACTIVE' });
      expect(roomDeactivate.status).toBe(409);
      expect(roomDeactivate.body.error.code).toBe('ROOM_IN_USE');

      const roomRemoveFormat = await request(adminApp)
        .patch(`/api/v1/admin/rooms/${ROOM_IDS.HK_3D_01}`)
        .send({ screenType: '2D', supportedFormats: ['2D'] });
      expect(roomRemoveFormat.status).toBe(409);
      expect(roomRemoveFormat.body.error.code).toBe('ROOM_IN_USE');

      await db('showtimes')
        .where({ id: showtimeId })
        .update({ status: 'on_sale', sellable_seat_count: 2 });

      const currentLayout = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.HK_3D_01}/seats`);
      const seatInUse = await request(adminApp)
        .put(`/api/v1/admin/rooms/${ROOM_IDS.HK_3D_01}/seats`)
        .send({
          totalRows: currentLayout.body.data.totalRows,
          totalCols: currentLayout.body.data.totalCols,
          seats: currentLayout.body.data.seats,
        });
      expect(seatInUse.status).toBe(409);
      expect(seatInUse.body.error.code).toBe('SEAT_IN_USE');
    });

    it('serializes concurrent showtime creation/publish with updateCinema and replaceRoomSeats', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });
      const startAt = new Date(Date.now() + 6 * 3600_000).toISOString();
      const endAt = new Date(Date.now() + 8 * 3600_000).toISOString();
      const occupiedUntilAt = new Date(Date.now() + 8 * 3600_000 + 15 * 60_000).toISOString();

      // 1) Concurrent TV3 showtime creation (locks cinema/room FOR UPDATE) vs updateCinema(INACTIVE)
      let releaseCreateLock;
      let createLockAcquired;
      let createBlockerPid;
      const createLockPromise = new Promise((resolve) => {
        createLockAcquired = resolve;
      });
      const waitCreateRelease = new Promise((resolve) => {
        releaseCreateLock = resolve;
      });

      const tv3CreateTx = db.transaction(async (trx) => {
        const {
          rows: [{ pid }],
        } = await trx.raw('SELECT pg_backend_pid()::integer AS pid');
        createBlockerPid = pid;
        await trx('cinemas').where({ id: CINEMA_IDS.NGUYEN_TRAI }).forUpdate().first();
        await trx('rooms').where({ id: ROOM_IDS.NT_2D_02 }).forUpdate().first();
        createLockAcquired();
        await waitCreateRelease;
        await trx('showtimes').insert({
          id: randomUUID(),
          movie_id: TV3_FIXTURE_MOVIE_ID,
          cinema_id: CINEMA_IDS.NGUYEN_TRAI,
          room_id: ROOM_IDS.NT_2D_02,
          format: '2D',
          start_at: startAt,
          end_at: endAt,
          buffer_minutes: 15,
          occupied_until_at: occupiedUntilAt,
          sellable_seat_count: null,
          status: 'draft',
          created_by: TV3_FIXTURE_USER_ID,
        });
      });

      let cinemaSettled = false;
      let updateCinemaPromise;
      try {
        await createLockPromise;
        updateCinemaPromise = request(adminApp)
          .patch(`/api/v1/admin/cinemas/${CINEMA_IDS.NGUYEN_TRAI}`)
          .send({ status: 'INACTIVE' })
          .then((res) => {
            cinemaSettled = true;
            return res;
          });

        const cinemaLockBlocked = await waitForBlockedByPid(db, createBlockerPid);
        expect(cinemaLockBlocked).toBe(true);
        expect(cinemaSettled).toBe(false);
      } finally {
        releaseCreateLock?.();
      }

      const [, cinemaRes] = await Promise.all([tv3CreateTx, updateCinemaPromise]);
      expect(cinemaRes.status).toBe(409);
      expect(cinemaRes.body.error.code).toBe('CINEMA_IN_USE');

      // 2) Concurrent TV3 publish (locks room FOR UPDATE, sets on_sale) vs replaceRoomSeats
      const draftRow = await db('showtimes')
        .where({ room_id: ROOM_IDS.NT_2D_02, status: 'draft' })
        .first('id');
      const beforeLayout = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);

      let releasePublishLock;
      let publishLockAcquired;
      let publishBlockerPid;
      const publishLockPromise = new Promise((resolve) => {
        publishLockAcquired = resolve;
      });
      const waitPublishRelease = new Promise((resolve) => {
        releasePublishLock = resolve;
      });

      const tv3PublishTx = db.transaction(async (trx) => {
        const {
          rows: [{ pid }],
        } = await trx.raw('SELECT pg_backend_pid()::integer AS pid');
        publishBlockerPid = pid;
        await trx('rooms').where({ id: ROOM_IDS.NT_2D_02 }).forUpdate().first();
        publishLockAcquired();
        await waitPublishRelease;
        await trx('showtimes')
          .where({ id: draftRow.id })
          .update({ status: 'on_sale', sellable_seat_count: beforeLayout.body.data.seats.length });
      });

      let replaceSettled = false;
      let replacePromise;
      try {
        await publishLockPromise;
        replacePromise = request(adminApp)
          .put(`/api/v1/admin/rooms/${ROOM_IDS.NT_2D_02}/seats`)
          .send({
            totalRows: beforeLayout.body.data.totalRows,
            totalCols: beforeLayout.body.data.totalCols,
            seats: beforeLayout.body.data.seats,
          })
          .then((res) => {
            replaceSettled = true;
            return res;
          });

        const replaceLockBlocked = await waitForBlockedByPid(db, publishBlockerPid);
        expect(replaceLockBlocked).toBe(true);
        expect(replaceSettled).toBe(false);
      } finally {
        releasePublishLock?.();
      }

      const [, replaceRes] = await Promise.all([tv3PublishTx, replacePromise]);
      expect(replaceRes.status).toBe(409);
      expect(replaceRes.body.error.code).toBe('SEAT_IN_USE');

      const afterLayout = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);
      expect(afterLayout.body.data.layoutVersion).toBe(beforeLayout.body.data.layoutVersion);
    });

    it('guarantees getRoomSeats snapshot consistency when replaceRoomSeats commits mid-read', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });
      const roomRes = await request(adminApp)
        .post(`/api/v1/admin/cinemas/${CINEMA_IDS.NGUYEN_TRAI}/rooms`)
        .send({ name: 'Phòng Snapshot Test', screenType: '2D' });
      const snapRoomId = roomRes.body.data.id;

      await request(adminApp)
        .put(`/api/v1/admin/rooms/${snapRoomId}/seats`)
        .send({
          totalRows: 1,
          totalCols: 1,
          seats: [
            {
              seatCode: 'A01',
              rowLabel: 'A',
              seatNumber: 1,
              displayOrder: 1,
              positionX: 0,
              positionY: 0,
              seatTypeCode: 'NORMAL',
              seatGroupId: null,
              status: 'ACTIVE',
            },
          ],
        });

      const baseSeatRepo = createSeatsRepository(db);
      let metadataReadEntered;
      let releaseListSeats;
      const metadataReadPromise = new Promise((resolve) => {
        metadataReadEntered = resolve;
      });
      const waitListSeatsPromise = new Promise((resolve) => {
        releaseListSeats = resolve;
      });

      const instrumentedSeatsService = createSeatsService({
        repository: {
          ...baseSeatRepo,
          async findRoomWithHierarchy(roomId, trx) {
            const room = await baseSeatRepo.findRoomWithHierarchy(roomId, trx);
            metadataReadEntered();
            await waitListSeatsPromise;
            return room;
          },
        },
      });

      const instrumentedApp = express();
      instrumentedApp.use((req, _res, next) => {
        req.id = 'req_snapshot_test';
        next();
      });
      instrumentedApp.use(
        '/api/v1',
        createPublicSeatsRouter({ service: instrumentedSeatsService }),
      );

      let readPromise;
      try {
        readPromise = request(instrumentedApp)
          .get(`/api/v1/rooms/${snapRoomId}/seats`)
          .then((res) => res);

        await metadataReadPromise;

        const writeRes = await request(adminApp)
          .put(`/api/v1/admin/rooms/${snapRoomId}/seats`)
          .send({
            totalRows: 1,
            totalCols: 2,
            seats: [
              {
                seatCode: 'A01',
                rowLabel: 'A',
                seatNumber: 1,
                displayOrder: 1,
                positionX: 0,
                positionY: 0,
                seatTypeCode: 'VIP',
                seatGroupId: null,
                status: 'ACTIVE',
              },
              {
                seatCode: 'A02',
                rowLabel: 'A',
                seatNumber: 2,
                displayOrder: 2,
                positionX: 1,
                positionY: 0,
                seatTypeCode: 'VIP',
                seatGroupId: null,
                status: 'ACTIVE',
              },
            ],
          });
        expect(writeRes.status).toBe(200);
        expect(writeRes.body.data.layoutVersion).toBe(3);
      } finally {
        releaseListSeats?.();
      }

      const midReadRes = await readPromise;
      expect(midReadRes.status).toBe(200);
      expect(midReadRes.body.data.layoutVersion).toBe(2);
      expect(midReadRes.body.data.totalCols).toBe(1);
      expect(midReadRes.body.data.seats).toHaveLength(1);
      expect(midReadRes.body.data.seats[0].seatTypeCode).toBe('NORMAL');

      const postReadRes = await request(adminApp).get(`/api/v1/rooms/${snapRoomId}/seats`);
      expect(postReadRes.status).toBe(200);
      expect(postReadRes.body.data.layoutVersion).toBe(3);
      expect(postReadRes.body.data.totalCols).toBe(2);
      expect(postReadRes.body.data.seats).toHaveLength(2);
    });
  },
);
