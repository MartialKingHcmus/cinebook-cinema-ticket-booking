import { describe, expect, it, vi } from 'vitest';
import { createRoomsService } from './rooms.service.js';
import { toRoomDto } from './rooms.repository.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CLUSTER_ID_2 = '20000000-0000-4000-8000-000000000002';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';

const sampleRoom = {
  id: ROOM_ID,
  cinemaId: CINEMA_ID,
  name: 'Phòng A',
  screenType: '3D',
  supportedFormats: ['2D', '3D'],
  totalRows: 8,
  totalCols: 10,
  layoutVersion: 1,
  status: 'ACTIVE',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

function makeMockRepo(overrides = {}) {
  return {
    findCinemaWithCluster: vi.fn().mockResolvedValue({
      id: CINEMA_ID,
      clusterId: CLUSTER_ID,
      cinemaStatus: 'ACTIVE',
      clusterStatus: 'ACTIVE',
    }),
    listRoomsByCinema: vi.fn().mockResolvedValue({ items: [sampleRoom], totalItems: 1 }),
    findRoomByIdForUpdate: vi.fn().mockResolvedValue(sampleRoom),
    insertRoom: vi.fn().mockImplementation(async (rec) => ({
      ...sampleRoom,
      id: rec.id,
      cinemaId: rec.cinema_id,
      name: rec.name,
      screenType: rec.screen_type,
      supportedFormats: rec.supported_formats,
      totalRows: rec.total_rows,
      totalCols: rec.total_cols,
      layoutVersion: rec.layout_version,
      status: rec.status,
    })),
    updateRoom: vi.fn().mockImplementation(async (_id, patch) => ({
      ...sampleRoom,
      name: patch.name ?? sampleRoom.name,
      screenType: patch.screen_type ?? sampleRoom.screenType,
      supportedFormats: patch.supported_formats ?? sampleRoom.supportedFormats,
      status: patch.status ?? sampleRoom.status,
    })),
    hasBlockingShowtimesForRoom: vi.fn().mockResolvedValue(false),
    transaction: vi.fn().mockImplementation(async (cb) => cb({})),
    ...overrides,
  };
}

describe('rooms module unit tests', () => {
  it('maps room DB row to camelCase DTO', () => {
    const dto = toRoomDto({
      id: ROOM_ID,
      cinema_id: CINEMA_ID,
      name: 'Phòng 01',
      screen_type: 'IMAX',
      supported_formats: ['2D', '3D', 'IMAX'],
      total_rows: 8,
      total_cols: 12,
      layout_version: 2,
      status: 'ACTIVE',
      created_at: '2026-12-02T00:00:00.000Z',
      updated_at: '2026-12-02T00:00:00.000Z',
    });
    expect(dto.supportedFormats).toEqual(['2D', '3D', 'IMAX']);
    expect(dto.layoutVersion).toBe(2);
  });

  it('defaults supportedFormats to [screenType] on create when omitted', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });

    const created = await service.createRoom(CINEMA_ID, {
      name: 'Phòng A',
      screenType: 'IMAX',
    });
    expect(created.supportedFormats).toEqual(['IMAX']);
  });

  it('rejects createRoom when supportedFormats does not contain screenType (0 DB writes)', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });

    await expect(
      service.createRoom(CINEMA_ID, {
        name: 'Phòng A',
        screenType: 'IMAX',
        supportedFormats: ['2D'],
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: [{ path: 'supportedFormats', issue: 'must contain screenType' }],
    });
    expect(repo.insertRoom).not.toHaveBeenCalled();
  });

  it('rejects patch screenType only when merged supportedFormats excludes it (0 DB writes)', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });

    await expect(service.updateRoom(ROOM_ID, { screenType: 'IMAX' })).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: [{ path: 'supportedFormats', issue: 'must contain screenType' }],
    });
    expect(repo.updateRoom).not.toHaveBeenCalled();
  });

  it('rejects patch supportedFormats only when merged screenType is excluded (0 DB writes)', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });

    await expect(service.updateRoom(ROOM_ID, { supportedFormats: ['2D'] })).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: [{ path: 'supportedFormats', issue: 'must contain screenType' }],
    });
    expect(repo.updateRoom).not.toHaveBeenCalled();
  });

  it('updates both screenType and supportedFormats together when valid', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });

    const updated = await service.updateRoom(ROOM_ID, {
      screenType: 'IMAX',
      supportedFormats: ['2D', 'IMAX'],
    });
    expect(updated.screenType).toBe('IMAX');
    expect(updated.supportedFormats).toEqual(['2D', 'IMAX']);
  });

  it('blocks room deactivation when active showtimes exist (409 ROOM_IN_USE)', async () => {
    const repo = makeMockRepo({
      hasBlockingShowtimesForRoom: vi.fn().mockResolvedValue(true),
    });
    const service = createRoomsService({ repository: repo });

    await expect(service.updateRoom(ROOM_ID, { status: 'INACTIVE' })).rejects.toMatchObject({
      status: 409,
      code: 'ROOM_IN_USE',
    });
    expect(repo.updateRoom).not.toHaveBeenCalled();
  });

  it('returns 404 RESOURCE_NOT_FOUND for public when cinema or cluster is INACTIVE', async () => {
    const repo = makeMockRepo({
      findCinemaWithCluster: vi.fn().mockResolvedValue({
        id: CINEMA_ID,
        clusterId: CLUSTER_ID,
        cinemaStatus: 'INACTIVE',
        clusterStatus: 'ACTIVE',
      }),
    });
    const service = createRoomsService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };

    await expect(
      service.listCinemaRooms(
        CINEMA_ID,
        { page: 1, pageSize: 20, sort: 'name', order: 'asc' },
        guest,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
  });

  it('returns 404 RESOURCE_NOT_FOUND for manager outside cluster scope', async () => {
    const repo = makeMockRepo();
    const service = createRoomsService({ repository: repo });
    const manager = {
      isAuthenticated: true,
      isAdmin: false,
      isManager: true,
      clusterIds: [CLUSTER_ID_2],
    };

    await expect(
      service.listCinemaRooms(
        CINEMA_ID,
        { page: 1, pageSize: 20, sort: 'name', order: 'asc' },
        manager,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
  });
});
