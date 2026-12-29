import { randomUUID } from 'node:crypto';
import { AppError } from '../cinemas/tv2-http.js';

function assertScreenTypeSupported(screenType, supportedFormats) {
  if (!supportedFormats.includes(screenType)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'supportedFormats phải chứa screenType.', [
      { path: 'supportedFormats', issue: 'must contain screenType' },
    ]);
  }
}

function mapRoomPgError(error, name) {
  if (error?.code === '23505') {
    throw new AppError(409, 'ROOM_NAME_CONFLICT', 'Room name already exists in this cinema', [
      { path: 'name', issue: `Room name ${name} is already in use in this cinema` },
    ]);
  }
  if (error?.code === '23503') {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
  }
  throw error;
}

export function createRoomsService({ repository }) {
  return {
    async listCinemaRooms(cinemaId, query, actor) {
      const cinema = await repository.findCinemaWithCluster(cinemaId);
      if (!cinema) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
      }

      if (!actor.isAdmin && !actor.isManager) {
        if (query.status === 'INACTIVE') {
          throw new AppError(400, 'INVALID_REQUEST', 'Public users cannot query INACTIVE rooms', [
            { path: 'status', issue: 'Only ACTIVE status is allowed for public access' },
          ]);
        }
        if (cinema.cinemaStatus !== 'ACTIVE' || cinema.clusterStatus !== 'ACTIVE') {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
        }
        const result = await repository.listRoomsByCinema({
          ...query,
          cinemaId,
          status: 'ACTIVE',
        });
        return { ...result, page: query.page, pageSize: query.pageSize };
      }

      if (actor.isManager && !actor.clusterIds.includes(cinema.clusterId)) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
      }

      const result = await repository.listRoomsByCinema({ ...query, cinemaId });
      return { ...result, page: query.page, pageSize: query.pageSize };
    },

    async createRoom(cinemaId, body) {
      const supportedFormats = body.supportedFormats ?? [body.screenType];
      assertScreenTypeSupported(body.screenType, supportedFormats);

      const cinema = await repository.findCinemaWithCluster(cinemaId);
      if (!cinema) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema not found');
      }

      const record = {
        id: randomUUID(),
        cinema_id: cinemaId,
        name: body.name,
        screen_type: body.screenType,
        supported_formats: supportedFormats,
        total_rows: body.totalRows ?? 0,
        total_cols: body.totalCols ?? 0,
        layout_version: 1,
        status: body.status ?? 'ACTIVE',
      };

      try {
        return await repository.insertRoom(record);
      } catch (error) {
        return mapRoomPgError(error, body.name);
      }
    },

    async updateRoom(roomId, body) {
      return repository.transaction(async (trx) => {
        const existing = await repository.findRoomByIdForUpdate(roomId, trx);
        if (!existing) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Room not found');
        }

        const finalScreenType = body.screenType ?? existing.screenType;
        const finalSupportedFormats = body.supportedFormats ?? existing.supportedFormats;
        assertScreenTypeSupported(finalScreenType, finalSupportedFormats);

        const isDeactivating = body.status === 'INACTIVE' && existing.status !== 'INACTIVE';
        const removedFormats = existing.supportedFormats.filter(
          (fmt) => !finalSupportedFormats.includes(fmt),
        );

        if (isDeactivating) {
          const inUse = await repository.hasBlockingShowtimesForRoom(roomId, {}, trx);
          if (inUse) {
            throw new AppError(409, 'ROOM_IN_USE', 'Room has active or scheduled showtimes');
          }
        } else if (removedFormats.length > 0) {
          const inUse = await repository.hasBlockingShowtimesForRoom(
            roomId,
            { removedFormats },
            trx,
          );
          if (inUse) {
            throw new AppError(
              409,
              'ROOM_IN_USE',
              'Room has active or scheduled showtimes using removed formats',
            );
          }
        }

        const patch = {};
        if (body.name !== undefined) patch.name = body.name;
        if (body.screenType !== undefined) patch.screen_type = body.screenType;
        if (body.supportedFormats !== undefined) patch.supported_formats = body.supportedFormats;
        if (body.status !== undefined) patch.status = body.status;

        try {
          return await repository.updateRoom(roomId, patch, trx);
        } catch (error) {
          return mapRoomPgError(error, body.name ?? existing.name);
        }
      });
    },
  };
}
