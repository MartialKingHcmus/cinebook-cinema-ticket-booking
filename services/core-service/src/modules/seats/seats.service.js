import { randomUUID } from 'node:crypto';
import { AppError } from '../cinemas/tv2-http.js';

export function validateSeatLayoutPayload({ totalRows, totalCols, seats }) {
  const idSet = new Set();
  const codeSet = new Set();
  const rowNumSet = new Set();
  const posSet = new Set();
  const coupleGroups = new Map();

  for (let i = 0; i < seats.length; i += 1) {
    const seat = seats[i];

    if (seat.id) {
      const normalizedId = seat.id.toLowerCase();
      if (idSet.has(normalizedId)) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Duplicate seat id in room layout', [
          { path: `seats[${i}].id`, issue: `Seat id ${seat.id} is duplicated in payload` },
        ]);
      }
      idSet.add(normalizedId);
    }

    if (seat.positionX >= totalCols) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Seat positionX is out of room bounds', [
        { path: `seats[${i}].positionX`, issue: `positionX must be < totalCols (${totalCols})` },
      ]);
    }
    if (seat.positionY >= totalRows) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Seat positionY is out of room bounds', [
        { path: `seats[${i}].positionY`, issue: `positionY must be < totalRows (${totalRows})` },
      ]);
    }

    const codeKey = seat.seatCode.toUpperCase();
    if (codeSet.has(codeKey)) {
      throw new AppError(409, 'SEAT_CODE_CONFLICT', 'Duplicate seat code in room layout', [
        { path: `seats[${i}].seatCode`, issue: `Seat code ${seat.seatCode} is duplicated` },
      ]);
    }
    codeSet.add(codeKey);

    const rowNumKey = `${seat.rowLabel.toUpperCase()}:${seat.seatNumber}`;
    if (rowNumSet.has(rowNumKey)) {
      throw new AppError(
        409,
        'SEAT_CODE_CONFLICT',
        'Duplicate row and seat number in room layout',
        [
          {
            path: `seats[${i}].seatNumber`,
            issue: `Seat ${seat.rowLabel}${seat.seatNumber} is duplicated`,
          },
        ],
      );
    }
    rowNumSet.add(rowNumKey);

    const posKey = `${seat.positionX}:${seat.positionY}`;
    if (posSet.has(posKey)) {
      throw new AppError(409, 'SEAT_CODE_CONFLICT', 'Duplicate seat coordinates in room layout', [
        {
          path: `seats[${i}].positionX`,
          issue: `Position (${seat.positionX}, ${seat.positionY}) is already occupied`,
        },
      ]);
    }
    posSet.add(posKey);

    if (seat.seatTypeCode === 'COUPLE') {
      if (!seat.seatGroupId) {
        throw new AppError(
          422,
          'INVALID_COUPLE_GROUP',
          'COUPLE seats must belong to a valid seatGroupId',
          [{ path: `seats[${i}].seatGroupId`, issue: 'seatGroupId is required for COUPLE seat' }],
        );
      }
      const list = coupleGroups.get(seat.seatGroupId) ?? [];
      list.push({ seat, index: i });
      coupleGroups.set(seat.seatGroupId, list);
    } else if (seat.seatGroupId !== null && seat.seatGroupId !== undefined) {
      throw new AppError(
        422,
        'INVALID_COUPLE_GROUP',
        'Non-COUPLE seats must have seatGroupId set to null',
        [
          {
            path: `seats[${i}].seatGroupId`,
            issue: 'seatGroupId must be null for NORMAL/VIP seat',
          },
        ],
      );
    }
  }

  for (const [groupId, entries] of coupleGroups.entries()) {
    if (entries.length !== 2) {
      throw new AppError(
        422,
        'INVALID_COUPLE_GROUP',
        'Each COUPLE seat group must contain exactly 2 active/inactive matching seats in the same row',
        [
          {
            path: `seats[${entries[0].index}].seatGroupId`,
            issue: `Group ${groupId} has ${entries.length} seat(s) instead of 2`,
          },
        ],
      );
    }

    const [first, second] = entries;
    if (
      first.seat.rowLabel !== second.seat.rowLabel ||
      first.seat.positionY !== second.seat.positionY
    ) {
      throw new AppError(
        422,
        'INVALID_COUPLE_GROUP',
        'COUPLE seat pair must be in the same row and positionY',
        [
          {
            path: `seats[${second.index}].seatGroupId`,
            issue: `Group ${groupId} seats must share the same rowLabel and positionY`,
          },
        ],
      );
    }

    if (Math.abs(first.seat.positionX - second.seat.positionX) !== 1) {
      throw new AppError(
        422,
        'INVALID_COUPLE_GROUP',
        'COUPLE seat pair must be adjacent horizontally',
        [
          {
            path: `seats[${second.index}].positionX`,
            issue: `Group ${groupId} seats must have |positionX_1 - positionX_2| = 1`,
          },
        ],
      );
    }

    if (first.seat.status !== second.seat.status) {
      throw new AppError(
        422,
        'INVALID_COUPLE_GROUP',
        'COUPLE seat pair must have the same status',
        [
          {
            path: `seats[${second.index}].status`,
            issue: `Group ${groupId} seats must have matching status`,
          },
        ],
      );
    }
  }
}

export function createSeatsService({ repository }) {
  return {
    async getRoomSeats(roomId, actor) {
      const readLayout = async (trx) => {
        const room = await repository.findRoomWithHierarchy(roomId, trx);
        if (!room) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Room not found');
        }

        if (!actor.isAdmin && !actor.isManager) {
          if (
            room.roomStatus !== 'ACTIVE' ||
            room.cinemaStatus !== 'ACTIVE' ||
            room.clusterStatus !== 'ACTIVE'
          ) {
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Room not found');
          }
        } else if (actor.isManager && !actor.clusterIds.includes(room.clusterId)) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Room not found');
        }

        const seats = await repository.listSeatsByRoom(roomId, trx);
        return {
          roomId: room.id,
          layoutVersion: room.layoutVersion,
          totalRows: room.totalRows,
          totalCols: room.totalCols,
          seats,
        };
      };

      if (typeof repository.readSnapshot === 'function') {
        return repository.readSnapshot(readLayout);
      }
      return readLayout();
    },

    async replaceRoomSeats(roomId, body) {
      validateSeatLayoutPayload(body);

      return repository.transaction(async (trx) => {
        const room = await repository.findRoomForUpdate(roomId, trx);
        if (!room) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Room not found');
        }

        const hasPublishedShowtimes = await repository.hasPublishedUnfinishedShowtimes(roomId, trx);
        if (hasPublishedShowtimes) {
          throw new AppError(
            409,
            'SEAT_IN_USE',
            'Room has published unfinished showtimes and seat layout cannot be modified',
          );
        }

        const seatTypeMap = await repository.getSeatTypeMap(trx);
        for (let i = 0; i < body.seats.length; i += 1) {
          if (!seatTypeMap.has(body.seats[i].seatTypeCode)) {
            throw new AppError(422, 'REFERENCE_INVALID', 'Referenced seat type does not exist', [
              {
                path: `seats[${i}].seatTypeCode`,
                issue: `Unknown seatTypeCode ${body.seats[i].seatTypeCode}`,
              },
            ]);
          }
        }

        const existingSeats = await repository.listSeatsByRoom(roomId, trx);
        const existingById = new Map(existingSeats.map((s) => [s.id, s]));
        const referencedIds = await repository.getReferencedSeatIds(roomId, trx);

        const incomingById = new Map();
        for (let i = 0; i < body.seats.length; i += 1) {
          const s = body.seats[i];
          if (s.id) {
            if (!existingById.has(s.id)) {
              throw new AppError(422, 'REFERENCE_INVALID', 'Seat id does not belong to this room', [
                {
                  path: `seats[${i}].id`,
                  issue: `Seat id ${s.id} does not belong to room ${roomId}`,
                },
              ]);
            }
            incomingById.set(s.id, s);
          }
        }

        for (const refId of referencedIds) {
          const prev = existingById.get(refId);
          const next = incomingById.get(refId);
          if (!next) {
            throw new AppError(
              409,
              'SEAT_IN_USE',
              'Cannot remove seat that is referenced by showtime_seats',
            );
          }
          if (
            prev &&
            (prev.seatTypeCode !== next.seatTypeCode ||
              (prev.seatGroupId ?? null) !== (next.seatGroupId ?? null))
          ) {
            throw new AppError(
              409,
              'SEAT_IN_USE',
              'Cannot change seatTypeCode or seatGroupId for seat referenced by showtime_seats',
            );
          }
        }

        const keepIds = [];
        const seatRecords = body.seats.map((s) => {
          const id = s.id && existingById.has(s.id) ? s.id : randomUUID();
          if (existingById.has(id)) keepIds.push(id);
          return {
            id,
            room_id: roomId,
            seat_type_id: seatTypeMap.get(s.seatTypeCode),
            row_label: s.rowLabel,
            seat_number: s.seatNumber,
            seat_code: s.seatCode,
            display_order: s.displayOrder,
            position_x: s.positionX,
            position_y: s.positionY,
            seat_group_id: s.seatTypeCode === 'COUPLE' ? s.seatGroupId : null,
            status: s.status ?? 'ACTIVE',
          };
        });

        try {
          const updatedMeta = await repository.replaceRoomSeatsInTx(
            {
              roomId,
              totalRows: body.totalRows,
              totalCols: body.totalCols,
              seatRecords,
              keepIds,
            },
            trx,
          );
          const updatedSeats = await repository.listSeatsByRoom(roomId, trx);
          return {
            ...updatedMeta,
            seats: updatedSeats,
          };
        } catch (error) {
          if (error?.code === '23505') {
            throw new AppError(409, 'SEAT_CODE_CONFLICT', 'Seat code or position conflict');
          }
          if (error?.code === '23503') {
            throw new AppError(409, 'SEAT_IN_USE', 'Seat is referenced by existing records');
          }
          throw error;
        }
      });
    },
  };
}
