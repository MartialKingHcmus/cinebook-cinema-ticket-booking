import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { createApp } from '../src/app.js';
import {
  createAdminCinemasRouter,
  createPublicCinemasRouter,
} from '../src/modules/cinemas/cinemas.routes.js';
import { registerAdminCinemaOpenApi } from '../src/modules/cinemas/cinemas.schema.js';
import { createCinemasService } from '../src/modules/cinemas/cinemas.service.js';
import {
  createAdminRoomsRouter,
  createPublicRoomsRouter,
} from '../src/modules/rooms/rooms.routes.js';
import { registerAdminRoomOpenApi } from '../src/modules/rooms/rooms.schema.js';
import { createRoomsService } from '../src/modules/rooms/rooms.service.js';
import {
  createAdminSeatsRouter,
  createPublicSeatsRouter,
} from '../src/modules/seats/seats.routes.js';
import { registerAdminSeatOpenApi } from '../src/modules/seats/seats.schema.js';
import { createSeatsService } from '../src/modules/seats/seats.service.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const COUPLE_GROUP_ID = '01937640-5555-7000-8000-000000000099';

function buildTestApp({ actor = null, cinemaRepo, roomRepo, seatRepo } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_tv2_test';
    if (actor) req.user = actor;
    next();
  });
  app.use(express.json());

  const cinemasService = createCinemasService({ repository: cinemaRepo });
  const roomsService = createRoomsService({ repository: roomRepo });
  const seatsService = createSeatsService({ repository: seatRepo });

  app.use('/api/v1/cinemas', createPublicCinemasRouter({ service: cinemasService }));
  app.use('/api/v1', createPublicRoomsRouter({ service: roomsService }));
  app.use('/api/v1', createPublicSeatsRouter({ service: seatsService }));
  app.use('/api/v1/admin', createAdminCinemasRouter({ service: cinemasService }));
  app.use('/api/v1/admin', createAdminRoomsRouter({ service: roomsService }));
  app.use('/api/v1/admin', createAdminSeatsRouter({ service: seatsService }));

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

function defaultRepos() {
  const cluster = {
    id: CLUSTER_ID,
    code: 'HCM-CENTRAL',
    name: 'Cinebook HCM',
    address: 'Q1',
    status: 'ACTIVE',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };
  const cinema = {
    id: CINEMA_ID,
    clusterId: CLUSTER_ID,
    name: 'Cinebook Nguyễn Trãi',
    address: '123 Nguyễn Trãi',
    phone: '02838123456',
    status: 'ACTIVE',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };
  const room = {
    id: ROOM_ID,
    cinemaId: CINEMA_ID,
    name: 'Phòng A',
    screenType: '3D',
    supportedFormats: ['2D', '3D'],
    totalRows: 3,
    totalCols: 4,
    layoutVersion: 2,
    status: 'ACTIVE',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };
  const seats = [
    {
      id: '50000000-0000-4000-8000-000000000001',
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
  ];

  return {
    cinemaRepo: {
      listClusters: vi.fn().mockResolvedValue({ items: [cluster], totalItems: 1 }),
      findClusterById: vi.fn().mockResolvedValue(cluster),
      findClusterByIdForUpdate: vi.fn().mockResolvedValue(cluster),
      insertCluster: vi.fn().mockImplementation(async (rec) => ({ ...cluster, ...rec })),
      updateCluster: vi.fn().mockImplementation(async (_id, patch) => ({ ...cluster, ...patch })),
      hasBlockingShowtimesForCluster: vi.fn().mockResolvedValue(false),
      listCinemas: vi.fn().mockResolvedValue({ items: [cinema], totalItems: 1 }),
      findCinemaById: vi.fn().mockResolvedValue(cinema),
      findCinemaByIdForUpdate: vi.fn().mockResolvedValue(cinema),
      insertCinema: vi.fn().mockImplementation(async (rec) => ({
        ...cinema,
        id: rec.id,
        clusterId: rec.cluster_id,
        name: rec.name,
        address: rec.address,
      })),
      updateCinema: vi.fn().mockImplementation(async (_id, patch) => ({
        ...cinema,
        name: patch.name ?? cinema.name,
        status: patch.status ?? cinema.status,
      })),
      hasBlockingShowtimesForCinema: vi.fn().mockResolvedValue(false),
      transaction: vi.fn().mockImplementation(async (cb) => cb({})),
    },
    roomRepo: {
      findCinemaWithCluster: vi.fn().mockResolvedValue({
        id: CINEMA_ID,
        clusterId: CLUSTER_ID,
        cinemaStatus: 'ACTIVE',
        clusterStatus: 'ACTIVE',
      }),
      listRoomsByCinema: vi.fn().mockResolvedValue({ items: [room], totalItems: 1 }),
      findRoomByIdForUpdate: vi.fn().mockResolvedValue(room),
      insertRoom: vi.fn().mockImplementation(async (rec) => ({
        ...room,
        id: rec.id,
        name: rec.name,
        screenType: rec.screen_type,
        supportedFormats: rec.supported_formats,
      })),
      updateRoom: vi.fn().mockImplementation(async (_id, patch) => ({
        ...room,
        screenType: patch.screen_type ?? room.screenType,
        supportedFormats: patch.supported_formats ?? room.supportedFormats,
      })),
      hasBlockingShowtimesForRoom: vi.fn().mockResolvedValue(false),
      transaction: vi.fn().mockImplementation(async (cb) => cb({})),
    },
    seatRepo: {
      findRoomWithHierarchy: vi.fn().mockResolvedValue({
        id: ROOM_ID,
        cinemaId: CINEMA_ID,
        clusterId: CLUSTER_ID,
        totalRows: 3,
        totalCols: 4,
        layoutVersion: 2,
        roomStatus: 'ACTIVE',
        cinemaStatus: 'ACTIVE',
        clusterStatus: 'ACTIVE',
      }),
      findRoomForUpdate: vi.fn().mockResolvedValue({
        id: ROOM_ID,
        cinemaId: CINEMA_ID,
        totalRows: 3,
        totalCols: 4,
        layoutVersion: 2,
        status: 'ACTIVE',
      }),
      listSeatsByRoom: vi.fn().mockResolvedValue(seats),
      getSeatTypeMap: vi.fn().mockResolvedValue(
        new Map([
          ['NORMAL', '51000000-0000-4000-8000-000000000001'],
          ['VIP', '51000000-0000-4000-8000-000000000002'],
          ['COUPLE', '51000000-0000-4000-8000-000000000003'],
        ]),
      ),
      hasPublishedUnfinishedShowtimes: vi.fn().mockResolvedValue(false),
      getReferencedSeatIds: vi.fn().mockResolvedValue(new Set()),
      replaceRoomSeatsInTx: vi.fn().mockResolvedValue({
        roomId: ROOM_ID,
        totalRows: 3,
        totalCols: 4,
        layoutVersion: 3,
      }),
      transaction: vi.fn().mockImplementation(async (cb) => cb({})),
    },
  };
}

describe('TV2 Cinema, Room & Seat routes (Supertest)', () => {
  it('enforces 401 UNAUTHENTICATED and 403 FORBIDDEN on admin endpoints', async () => {
    const guestApp = buildTestApp({ actor: null, ...defaultRepos() });
    const res401 = await request(guestApp).get('/api/v1/admin/cinema-clusters');
    expect(res401.status).toBe(401);
    expect(res401.body.error.code).toBe('UNAUTHENTICATED');
    expect(res401.headers['cache-control']).toBe('no-store');

    const managerApp = buildTestApp({
      actor: {
        roles: ['MANAGER'],
        clusterIdsByRole: { manager: [CLUSTER_ID] },
        clusterIds: [CLUSTER_ID],
      },
      ...defaultRepos(),
    });
    const res403 = await request(managerApp).post('/api/v1/admin/cinemas').send({
      clusterId: CLUSTER_ID,
      name: 'New',
      address: 'Addr',
    });
    expect(res403.status).toBe(403);
    expect(res403.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects pageSize > 100 and invalid UUID path params with 400 INVALID_REQUEST', async () => {
    const app = buildTestApp({ actor: null, ...defaultRepos() });

    const resPage = await request(app).get('/api/v1/cinemas?pageSize=101');
    expect(resPage.status).toBe(400);
    expect(resPage.body.error.code).toBe('INVALID_REQUEST');
    expect(resPage.body.error.details[0]).toHaveProperty('issue');

    const resUuid = await request(app).get('/api/v1/cinemas/not-a-uuid/rooms');
    expect(resUuid.status).toBe(400);
    expect(resUuid.body.error.code).toBe('INVALID_REQUEST');
  });

  it('serves public listCinemas, listCinemaRooms, and getRoomSeats with contract envelope', async () => {
    const app = buildTestApp({ actor: null, ...defaultRepos() });

    const cinemasRes = await request(app).get('/api/v1/cinemas');
    expect(cinemasRes.status).toBe(200);
    expect(cinemasRes.body.meta).toMatchObject({
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
      requestId: 'req_tv2_test',
    });

    const roomsRes = await request(app).get(`/api/v1/cinemas/${CINEMA_ID}/rooms`);
    expect(roomsRes.status).toBe(200);
    expect(roomsRes.body.data[0].screenType).toBe('3D');

    const seatsRes = await request(app).get(`/api/v1/rooms/${ROOM_ID}/seats`);
    expect(seatsRes.status).toBe(200);
    expect(seatsRes.body.data.layoutVersion).toBe(2);
    expect(seatsRes.body.data.seats).toHaveLength(1);
  });

  it('handles Admin cluster, cinema, room, and seat endpoints including room format guards', async () => {
    const repos = defaultRepos();
    const adminApp = buildTestApp({ actor: { roles: ['ADMIN'] }, ...repos });

    const createCluster = await request(adminApp).post('/api/v1/admin/cinema-clusters').send({
      code: 'DN-CENTRAL',
      name: 'Cinebook Đà Nẵng',
    });
    expect(createCluster.status).toBe(201);
    expect(createCluster.headers['cache-control']).toBe('no-store');

    const listClusters = await request(adminApp).get('/api/v1/admin/cinema-clusters');
    expect(listClusters.status).toBe(200);

    const getCluster = await request(adminApp).get(`/api/v1/admin/cinema-clusters/${CLUSTER_ID}`);
    expect(getCluster.status).toBe(200);

    const patchCluster = await request(adminApp)
      .patch(`/api/v1/admin/cinema-clusters/${CLUSTER_ID}`)
      .send({ name: 'Cinebook HCM Updated' });
    expect(patchCluster.status).toBe(200);

    const createCinema = await request(adminApp).post('/api/v1/admin/cinemas').send({
      clusterId: CLUSTER_ID,
      name: 'Cinebook Quận 7',
      address: '99 Nguyễn Văn Linh',
    });
    expect(createCinema.status).toBe(201);

    const patchCinema = await request(adminApp)
      .patch(`/api/v1/admin/cinemas/${CINEMA_ID}`)
      .send({ name: 'Cinebook Nguyễn Trãi 2' });
    expect(patchCinema.status).toBe(200);

    const createRoomMismatch = await request(adminApp)
      .post(`/api/v1/admin/cinemas/${CINEMA_ID}/rooms`)
      .send({ name: 'Phòng A', screenType: 'IMAX', supportedFormats: ['2D'] });
    expect(createRoomMismatch.status).toBe(422);
    expect(createRoomMismatch.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'supportedFormats', issue: 'must contain screenType' }],
    });

    const patchRoomBoth = await request(adminApp)
      .patch(`/api/v1/admin/rooms/${ROOM_ID}`)
      .send({ screenType: 'IMAX', supportedFormats: ['2D', 'IMAX'] });
    expect(patchRoomBoth.status).toBe(200);
    expect(patchRoomBoth.body.data.screenType).toBe('IMAX');

    const badCouple = await request(adminApp)
      .put(`/api/v1/admin/rooms/${ROOM_ID}/seats`)
      .send({
        totalRows: 3,
        totalCols: 4,
        seats: [
          {
            seatCode: 'C01',
            rowLabel: 'C',
            seatNumber: 1,
            displayOrder: 1,
            positionX: 0,
            positionY: 2,
            seatTypeCode: 'COUPLE',
            seatGroupId: COUPLE_GROUP_ID,
            status: 'ACTIVE',
          },
        ],
      });
    expect(badCouple.status).toBe(422);
    expect(badCouple.body.error.code).toBe('INVALID_COUPLE_GROUP');
  });

  it('exposes TV2 public paths in live /openapi.json and generates valid Admin OpenAPI', async () => {
    const app = createApp({
      database: { raw: vi.fn().mockResolvedValue({ rows: [1] }) },
      settings: { webOrigin: 'http://localhost:5173' },
    });
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.paths).toHaveProperty('/api/v1/cinemas');
    expect(res.body.paths).toHaveProperty('/api/v1/cinemas/{cinemaId}/rooms');
    expect(res.body.paths).toHaveProperty('/api/v1/rooms/{roomId}/seats');

    const adminRegistry = new OpenAPIRegistry();
    registerAdminCinemaOpenApi(adminRegistry);
    registerAdminRoomOpenApi(adminRegistry);
    registerAdminSeatOpenApi(adminRegistry);
    const adminDoc = new OpenApiGeneratorV31(adminRegistry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'TV2 Admin Check', version: '0.1.0' },
    });
    expect(adminDoc.paths).toHaveProperty('/api/v1/admin/cinema-clusters');
    expect(adminDoc.paths).toHaveProperty('/api/v1/admin/cinemas/{cinemaId}/rooms');
    expect(adminDoc.paths).toHaveProperty('/api/v1/admin/rooms/{roomId}/seats');

    const malformedJsonRes = await request(app)
      .post('/api/v1/unknown')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.body.error.code).toBe('INVALID_REQUEST');
    expect(malformedJsonRes.headers['cache-control']).toBe('no-store');
  });
});
