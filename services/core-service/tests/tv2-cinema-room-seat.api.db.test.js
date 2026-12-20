import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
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
import {
  createAdminSeatsRouter,
  createPublicSeatsRouter,
} from '../src/modules/seats/seats.routes.js';

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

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

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV2 Cinema, Room & Seat API on PostgreSQL 17',
  () => {
    let context;
    let db;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv2_api_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());
      await mC04.up(db);
      await mC06.up(db);
      await mC07.up(db);
      await mC08.up(db);
      await seedCinemaRoomSeat(db);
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

    it('replaces room seats atomically, increments layoutVersion, and supports seat swapping', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });

      const initial = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);
      expect(initial.status).toBe(200);
      expect(initial.body.data.layoutVersion).toBe(1);
      const [seatA, seatB] = initial.body.data.seats;

      // Swap existing seat positions + add a COUPLE pair in the same transaction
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

      // Duplicate existing seat IDs in COUPLE pair must be rejected without mutating layoutVersion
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

      // Seat ID belonging to another room must be rejected with 422 REFERENCE_INVALID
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

      // Confirm previous layout and layoutVersion remain untouched
      const afterFailed = await request(adminApp).get(`/api/v1/rooms/${ROOM_IDS.NT_2D_02}/seats`);
      expect(afterFailed.body.data.layoutVersion).toBe(2);
      expect(afterFailed.body.data.seats).toHaveLength(4);
    });
  },
);
