import { randomUUID } from 'node:crypto';
import { AppError } from './tv2-http.js';

function mapClusterPgError(error, code) {
  if (error?.code === '23505') {
    throw new AppError(409, 'CLUSTER_CODE_CONFLICT', 'Cluster code already exists', [
      { path: 'code', issue: `Cluster code ${code} is already in use` },
    ]);
  }
  throw error;
}

function mapCinemaPgError(error, name) {
  if (error?.code === '23505') {
    throw new AppError(409, 'CINEMA_NAME_CONFLICT', 'Cinema name already exists in this cluster', [
      { path: 'name', issue: `Cinema name ${name} is already in use in this cluster` },
    ]);
  }
  if (error?.code === '23503') {
    throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cluster does not exist', [
      { path: 'clusterId', issue: 'Cluster does not exist' },
    ]);
  }
  throw error;
}

export function createCinemasService({ repository }) {
  return {
    async listAdminClusters(query) {
      const result = await repository.listClusters(query);
      return { ...result, page: query.page, pageSize: query.pageSize };
    },

    async getAdminCluster(clusterId) {
      const cluster = await repository.findClusterById(clusterId);
      if (!cluster) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema cluster not found');
      }
      return cluster;
    },

    async createCluster(body) {
      const record = {
        id: randomUUID(),
        code: body.code,
        name: body.name,
        address: body.address ?? null,
        status: body.status ?? 'ACTIVE',
      };
      try {
        return await repository.insertCluster(record);
      } catch (error) {
        return mapClusterPgError(error, body.code);
      }
    },

    async updateCluster(clusterId, body) {
      return repository.transaction(async (trx) => {
        const existing = await repository.findClusterByIdForUpdate(clusterId, trx);
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema cluster not found');
        }

        if (body.status === 'INACTIVE' && existing.status !== 'INACTIVE') {
          const inUse = await repository.hasBlockingShowtimesForCluster(clusterId, trx);
          if (inUse) {
            throw new AppError(
              409,
              'CLUSTER_IN_USE',
              'Cluster has active or scheduled showtimes and cannot be deactivated',
            );
          }
        }

        const patch = {};
        if (body.code !== undefined) patch.code = body.code;
        if (body.name !== undefined) patch.name = body.name;
        if (body.address !== undefined) patch.address = body.address;
        if (body.status !== undefined) patch.status = body.status;

        try {
          return await repository.updateCluster(clusterId, patch, trx);
        } catch (error) {
          return mapClusterPgError(error, body.code ?? existing.code);
        }
      });
    },

    async listCinemas(query, actor) {
      if (!actor.isAdmin && !actor.isManager) {
        if (query.status === 'INACTIVE') {
          throw new AppError(400, 'INVALID_REQUEST', 'Public users cannot query INACTIVE cinemas', [
            { path: 'status', issue: 'Only ACTIVE status is allowed for public access' },
          ]);
        }
        const result = await repository.listCinemas({
          ...query,
          requireActiveParent: true,
        });
        return { ...result, page: query.page, pageSize: query.pageSize };
      }

      if (actor.isManager) {
        const result = await repository.listCinemas({
          ...query,
          allowedClusterIds: actor.clusterIds,
          requireActiveParent: false,
        });
        return { ...result, page: query.page, pageSize: query.pageSize };
      }

      const result = await repository.listCinemas({
        ...query,
        requireActiveParent: false,
      });
      return { ...result, page: query.page, pageSize: query.pageSize };
    },

    async createCinema(body) {
      const cluster = await repository.findClusterById(body.clusterId);
      if (!cluster) {
        throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cluster does not exist', [
          { path: 'clusterId', issue: 'Cluster does not exist' },
        ]);
      }

      const record = {
        id: randomUUID(),
        cluster_id: body.clusterId,
        name: body.name,
        address: body.address,
        phone: body.phone ?? null,
        status: body.status ?? 'ACTIVE',
      };
      try {
        return await repository.insertCinema(record);
      } catch (error) {
        return mapCinemaPgError(error, body.name);
      }
    },

    async updateCinema(cinemaId, body) {
      return repository.transaction(async (trx) => {
        const existing = await repository.findCinemaByIdForUpdate(cinemaId, trx);
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
        }

        const isChangingCluster =
          body.clusterId !== undefined && body.clusterId !== existing.clusterId;
        const isDeactivating = body.status === 'INACTIVE' && existing.status !== 'INACTIVE';

        if (isChangingCluster) {
          const targetCluster = await repository.findClusterById(body.clusterId, trx);
          if (!targetCluster) {
            throw new AppError(422, 'REFERENCE_INVALID', 'Referenced cluster does not exist', [
              { path: 'clusterId', issue: 'Target cluster does not exist' },
            ]);
          }
        }

        if (isChangingCluster || isDeactivating) {
          const inUse = await repository.hasBlockingShowtimesForCinema(cinemaId, trx);
          if (inUse) {
            throw new AppError(
              409,
              'CINEMA_IN_USE',
              'Cinema has active or scheduled showtimes and cannot be modified',
            );
          }
        }

        const patch = {};
        if (body.clusterId !== undefined) patch.cluster_id = body.clusterId;
        if (body.name !== undefined) patch.name = body.name;
        if (body.address !== undefined) patch.address = body.address;
        if (body.phone !== undefined) patch.phone = body.phone;
        if (body.status !== undefined) patch.status = body.status;

        try {
          return await repository.updateCinema(cinemaId, patch, trx);
        } catch (error) {
          return mapCinemaPgError(error, body.name ?? existing.name);
        }
      });
    },
  };
}
