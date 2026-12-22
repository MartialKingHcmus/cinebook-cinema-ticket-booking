import { describe, expect, it, vi } from 'vitest';
import { createCinemasService } from './cinemas.service.js';
import { toCinemaDto, toClusterDto } from './cinemas.repository.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CLUSTER_ID_2 = '20000000-0000-4000-8000-000000000002';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';

const sampleCluster = {
  id: CLUSTER_ID,
  code: 'HCM-CENTRAL',
  name: 'Cinebook TP.HCM Trung Tâm',
  address: 'Quận 1, TP.HCM',
  status: 'ACTIVE',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

const sampleCinema = {
  id: CINEMA_ID,
  clusterId: CLUSTER_ID,
  name: 'Cinebook Nguyễn Trãi',
  address: '123 Nguyễn Trãi, Q1',
  phone: '02838123456',
  status: 'ACTIVE',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

function makeMockRepo(overrides = {}) {
  return {
    listClusters: vi.fn().mockResolvedValue({ items: [sampleCluster], totalItems: 1 }),
    findClusterById: vi.fn().mockResolvedValue(sampleCluster),
    findClusterByIdForUpdate: vi.fn().mockResolvedValue(sampleCluster),
    insertCluster: vi.fn().mockImplementation(async (rec) => ({
      ...sampleCluster,
      ...rec,
    })),
    updateCluster: vi.fn().mockImplementation(async (_id, patch) => ({
      ...sampleCluster,
      ...patch,
    })),
    hasBlockingShowtimesForCluster: vi.fn().mockResolvedValue(false),
    listCinemas: vi.fn().mockResolvedValue({ items: [sampleCinema], totalItems: 1 }),
    findCinemaById: vi.fn().mockResolvedValue(sampleCinema),
    findCinemaByIdForUpdate: vi.fn().mockResolvedValue(sampleCinema),
    insertCinema: vi.fn().mockImplementation(async (rec) => ({
      ...sampleCinema,
      id: rec.id,
      clusterId: rec.cluster_id,
      name: rec.name,
      address: rec.address,
      phone: rec.phone,
      status: rec.status,
    })),
    updateCinema: vi.fn().mockImplementation(async (_id, patch) => ({
      ...sampleCinema,
      clusterId: patch.cluster_id ?? sampleCinema.clusterId,
      name: patch.name ?? sampleCinema.name,
      status: patch.status ?? sampleCinema.status,
    })),
    hasBlockingShowtimesForCinema: vi.fn().mockResolvedValue(false),
    transaction: vi.fn().mockImplementation(async (cb) => cb({})),
    ...overrides,
  };
}

describe('cinemas module unit tests', () => {
  it('maps snake_case DB rows to camelCase DTOs', () => {
    const cluster = toClusterDto({
      id: CLUSTER_ID,
      code: 'HCM-CENTRAL',
      name: 'HCM',
      address: null,
      status: 'ACTIVE',
      created_at: new Date('2026-12-02T00:00:00.000Z'),
      updated_at: new Date('2026-12-02T00:00:00.000Z'),
    });
    expect(cluster.createdAt).toBe('2026-12-02T00:00:00.000Z');
    expect(cluster.address).toBeNull();

    const cinema = toCinemaDto({
      id: CINEMA_ID,
      cluster_id: CLUSTER_ID,
      name: 'Nguyễn Trãi',
      address: '123 NT',
      phone: null,
      status: 'ACTIVE',
      created_at: '2026-12-02T00:00:00.000Z',
      updated_at: '2026-12-02T00:00:00.000Z',
    });
    expect(cinema.clusterId).toBe(CLUSTER_ID);
    expect(cinema.phone).toBeNull();
  });

  it('creates a cluster and maps 23505 to 409 CLUSTER_CODE_CONFLICT', async () => {
    const repo = makeMockRepo({
      insertCluster: vi.fn().mockRejectedValue({ code: '23505' }),
    });
    const service = createCinemasService({ repository: repo });

    await expect(
      service.createCluster({ code: 'HCM-CENTRAL', name: 'Dup', status: 'ACTIVE' }),
    ).rejects.toMatchObject({ status: 409, code: 'CLUSTER_CODE_CONFLICT' });
  });

  it('throws 404 RESOURCE_NOT_FOUND when cluster does not exist', async () => {
    const repo = makeMockRepo({ findClusterById: vi.fn().mockResolvedValue(null) });
    const service = createCinemasService({ repository: repo });

    await expect(service.getAdminCluster(CLUSTER_ID)).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('blocks cluster deactivation when blocking showtimes exist (409 CLUSTER_IN_USE)', async () => {
    const repo = makeMockRepo({
      hasBlockingShowtimesForCluster: vi.fn().mockResolvedValue(true),
    });
    const service = createCinemasService({ repository: repo });

    await expect(service.updateCluster(CLUSTER_ID, { status: 'INACTIVE' })).rejects.toMatchObject({
      status: 409,
      code: 'CLUSTER_IN_USE',
    });
    expect(repo.updateCluster).not.toHaveBeenCalled();
  });

  it('rejects public query for INACTIVE cinemas with 400 INVALID_REQUEST', async () => {
    const repo = makeMockRepo();
    const service = createCinemasService({ repository: repo });
    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };

    await expect(
      service.listCinemas(
        { page: 1, pageSize: 20, sort: 'name', order: 'asc', status: 'INACTIVE' },
        guest,
      ),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
  });

  it('scopes manager listCinemas to assigned clusterIds before counting', async () => {
    const repo = makeMockRepo();
    const service = createCinemasService({ repository: repo });
    const manager = {
      isAuthenticated: true,
      isAdmin: false,
      isManager: true,
      clusterIds: [CLUSTER_ID],
    };

    const res = await service.listCinemas(
      { page: 1, pageSize: 20, sort: 'name', order: 'asc' },
      manager,
    );
    expect(res.items).toHaveLength(1);
    expect(repo.listCinemas).toHaveBeenCalledWith(
      expect.objectContaining({ allowedClusterIds: [CLUSTER_ID], requireActiveParent: false }),
    );
  });

  it('rejects createCinema with unknown clusterId as 422 REFERENCE_INVALID', async () => {
    const repo = makeMockRepo({ findClusterById: vi.fn().mockResolvedValue(null) });
    const service = createCinemasService({ repository: repo });

    await expect(
      service.createCinema({
        clusterId: CLUSTER_ID,
        name: 'Rạp mới',
        address: '123 Đường A',
        status: 'ACTIVE',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'REFERENCE_INVALID' });
  });

  it('blocks cinema cluster reassignment when active showtimes exist (409 CINEMA_IN_USE)', async () => {
    const repo = makeMockRepo({
      hasBlockingShowtimesForCinema: vi.fn().mockResolvedValue(true),
    });
    const service = createCinemasService({ repository: repo });

    await expect(
      service.updateCinema(CINEMA_ID, { clusterId: CLUSTER_ID_2 }),
    ).rejects.toMatchObject({ status: 409, code: 'CINEMA_IN_USE' });
    expect(repo.updateCinema).not.toHaveBeenCalled();
  });

  it('maps cinema duplicate name 23505 to 409 CINEMA_NAME_CONFLICT', async () => {
    const repo = makeMockRepo({
      insertCinema: vi.fn().mockRejectedValue({ code: '23505' }),
    });
    const service = createCinemasService({ repository: repo });

    await expect(
      service.createCinema({
        clusterId: CLUSTER_ID,
        name: 'Cinebook Nguyễn Trãi',
        address: '123 NT',
        status: 'ACTIVE',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CINEMA_NAME_CONFLICT' });
  });

  it('lists clusters, updates cluster, lists cinemas for public/admin, and updates cinema', async () => {
    const repo = makeMockRepo();
    const service = createCinemasService({ repository: repo });

    const clustersPage = await service.listAdminClusters({
      page: 1,
      pageSize: 20,
      sort: 'code',
      order: 'asc',
    });
    expect(clustersPage.totalItems).toBe(1);

    const updatedCluster = await service.updateCluster(CLUSTER_ID, {
      name: 'Updated Cluster',
      address: 'New Addr',
      status: 'INACTIVE',
    });
    expect(updatedCluster.name).toBe('Updated Cluster');

    const guest = { isAuthenticated: false, isAdmin: false, isManager: false, clusterIds: [] };
    const pubPage = await service.listCinemas(
      { page: 1, pageSize: 20, sort: 'name', order: 'asc' },
      guest,
    );
    expect(pubPage.items).toHaveLength(1);

    const admin = { isAuthenticated: true, isAdmin: true, isManager: false, clusterIds: [] };
    const adminPage = await service.listCinemas(
      { page: 1, pageSize: 20, sort: 'name', order: 'asc', status: 'INACTIVE' },
      admin,
    );
    expect(adminPage.items).toHaveLength(1);

    const updatedCinema = await service.updateCinema(CINEMA_ID, {
      clusterId: CLUSTER_ID_2,
      name: 'Renamed Cinema',
      address: 'New Street',
      phone: '0289999999',
      status: 'INACTIVE',
    });
    expect(updatedCinema.name).toBe('Renamed Cinema');
  });
});
