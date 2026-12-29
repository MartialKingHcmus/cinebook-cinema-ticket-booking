import { describe, expect, it, vi } from 'vitest';
import { createSeatsService, validateSeatLayoutPayload } from './seats.service.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CLUSTER_ID_2 = '20000000-0000-4000-8000-000000000002';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const GROUP_ID = '01937640-5555-7000-8000-000000000099';
const SEAT_1 = '50000000-0000-4000-8000-000000000001';

const validSeats = [
  {
    id: SEAT_1,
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
  {
    seatCode: 'C01',
    rowLabel: 'C',
    seatNumber: 1,
    displayOrder: 2,
    positionX: 0,
    positionY: 2,
    seatTypeCode: 'COUPLE',
    seatGroupId: GROUP_ID,
    status: 'ACTIVE',
  },
  {
    seatCode: 'C02',
    rowLabel: 'C',
    seatNumber: 2,
    displayOrder: 3,
    positionX: 1,
    positionY: 2,
    seatTypeCode: 'COUPLE',
    seatGroupId: GROUP_ID,
    status: 'ACTIVE',
  },
];

function makeMockRepo(overrides = {}) {
  return {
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
    listSeatsByRoom: vi.fn().mockResolvedValue(validSeats),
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
    readSnapshot: vi.fn().mockImplementation(async (cb) => cb({ snapshot: true })),
    ...overrides,
  };
}

describe('seats module unit tests', () => {
  it('accepts a valid layout with NORMAL seats and adjacent COUPLE pair', () => {
    expect(() =>
      validateSeatLayoutPayload({ totalRows: 3, totalCols: 4, seats: validSeats }),
    ).not.toThrow();
  });

  it('rejects out-of-bounds seat coordinates with 422 VALIDATION_ERROR', () => {
    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 2,
        totalCols: 2,
        seats: [{ ...validSeats[0], positionX: 2, positionY: 0 }],
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'VALIDATION_ERROR' }));
  });

  it('rejects duplicate seat codes or positions with 409 SEAT_CODE_CONFLICT', () => {
    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 3,
        totalCols: 4,
        seats: [
          validSeats[0],
          {
            ...validSeats[0],
            id: undefined,
            seatCode: 'A02',
            seatNumber: 2,
            positionX: 0,
            positionY: 0,
          },
        ],
      }),
    ).toThrowError(expect.objectContaining({ status: 409, code: 'SEAT_CODE_CONFLICT' }));
  });

  it('rejects NORMAL seat with non-null seatGroupId (422 INVALID_COUPLE_GROUP)', () => {
    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 3,
        totalCols: 4,
        seats: [{ ...validSeats[0], seatGroupId: GROUP_ID }],
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));
  });

  it('rejects orphan COUPLE seat (count 1 instead of 2) with 422 INVALID_COUPLE_GROUP', () => {
    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 3,
        totalCols: 4,
        seats: [validSeats[1]],
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));
  });

  it('rejects non-adjacent or mismatched-status COUPLE seats with 422 INVALID_COUPLE_GROUP', () => {
    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 3,
        totalCols: 4,
        seats: [validSeats[1], { ...validSeats[2], positionX: 3 }],
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));

    expect(() =>
      validateSeatLayoutPayload({
        totalRows: 3,
        totalCols: 4,
        seats: [validSeats[1], { ...validSeats[2], status: 'INACTIVE' }],
      }),
    ).toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_COUPLE_GROUP' }));
  });

  it('blocks layout replace when room has published unfinished showtimes (409 SEAT_IN_USE)', async () => {
    const repo = makeMockRepo({
      hasPublishedUnfinishedShowtimes: vi.fn().mockResolvedValue(true),
    });
    const service = createSeatsService({ repository: repo });

    await expect(
      service.replaceRoomSeats(ROOM_ID, { totalRows: 3, totalCols: 4, seats: validSeats }),
    ).rejects.toMatchObject({ status: 409, code: 'SEAT_IN_USE' });
    expect(repo.replaceRoomSeatsInTx).not.toHaveBeenCalled();
  });

  it('blocks removing a seat referenced by showtime_seats (409 SEAT_IN_USE)', async () => {
    const repo = makeMockRepo({
      getReferencedSeatIds: vi.fn().mockResolvedValue(new Set([SEAT_1])),
    });
    const service = createSeatsService({ repository: repo });

    await expect(
      service.replaceRoomSeats(ROOM_ID, {
        totalRows: 3,
        totalCols: 4,
        seats: [validSeats[1], validSeats[2]],
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SEAT_IN_USE' });
  });

  it('enforces manager cluster scope on getRoomSeats (404 RESOURCE_NOT_FOUND)', async () => {
    const repo = makeMockRepo();
    const service = createSeatsService({ repository: repo });
    const manager = {
      isAuthenticated: true,
      isAdmin: false,
      isManager: true,
      clusterIds: [CLUSTER_ID_2],
    };

    await expect(service.getRoomSeats(ROOM_ID, manager)).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('replaces room seats atomically and returns incremented layoutVersion', async () => {
    const repo = makeMockRepo();
    const service = createSeatsService({ repository: repo });

    const res = await service.replaceRoomSeats(ROOM_ID, {
      totalRows: 3,
      totalCols: 4,
      seats: validSeats,
    });
    expect(res.layoutVersion).toBe(3);
    expect(res.seats).toHaveLength(3);
    expect(repo.replaceRoomSeatsInTx).toHaveBeenCalledTimes(1);
  });

  it('returns 404 on getRoomSeats when room hierarchy is INACTIVE for public', async () => {
    const repo = makeMockRepo({
      findRoomWithHierarchy: vi.fn().mockResolvedValue({
        id: ROOM_ID,
        cinemaId: CINEMA_ID,
        clusterId: CLUSTER_ID,
        totalRows: 3,
        totalCols: 4,
        layoutVersion: 2,
        roomStatus: 'INACTIVE',
        cinemaStatus: 'ACTIVE',
        clusterStatus: 'ACTIVE',
      }),
    });
    const service = createSeatsService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };

    await expect(service.getRoomSeats(ROOM_ID, guest)).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('rejects duplicate seat IDs in COUPLE pair before any DB write (422 VALIDATION_ERROR)', async () => {
    const repo = makeMockRepo();
    const service = createSeatsService({ repository: repo });

    await expect(
      service.replaceRoomSeats(ROOM_ID, {
        totalRows: 3,
        totalCols: 4,
        seats: [
          { ...validSeats[1], id: SEAT_1, seatCode: 'A01', rowLabel: 'A', positionY: 0 },
          { ...validSeats[2], id: SEAT_1, seatCode: 'A02', rowLabel: 'A', positionY: 0 },
        ],
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ path: 'seats[1].id' })],
    });
    expect(repo.replaceRoomSeatsInTx).not.toHaveBeenCalled();
  });

  it('rejects seat ID belonging to another room before any DB write (422 REFERENCE_INVALID)', async () => {
    const repo = makeMockRepo();
    const service = createSeatsService({ repository: repo });
    const foreignSeatId = '50000000-0000-4000-8000-000000000099';

    await expect(
      service.replaceRoomSeats(ROOM_ID, {
        totalRows: 3,
        totalCols: 4,
        seats: [{ ...validSeats[0], id: foreignSeatId }],
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'REFERENCE_INVALID',
      details: [expect.objectContaining({ path: 'seats[0].id' })],
    });
    expect(repo.replaceRoomSeatsInTx).not.toHaveBeenCalled();
  });

  it('reads room metadata and seats inside a single readSnapshot transaction', async () => {
    const snapshotTrx = { id: 'snap_1' };
    const repo = makeMockRepo({
      readSnapshot: vi.fn().mockImplementation(async (cb) => cb(snapshotTrx)),
    });
    const service = createSeatsService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };

    const layout = await service.getRoomSeats(ROOM_ID, guest);
    expect(layout.layoutVersion).toBe(2);
    expect(repo.readSnapshot).toHaveBeenCalledTimes(1);
    expect(repo.findRoomWithHierarchy).toHaveBeenCalledWith(ROOM_ID, snapshotTrx);
    expect(repo.listSeatsByRoom).toHaveBeenCalledWith(ROOM_ID, snapshotTrx);
  });
});
