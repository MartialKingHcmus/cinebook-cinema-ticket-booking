import { hasTable } from '../cinemas/tv2-http.js';

export function toSeatDto(row) {
  return {
    id: row.id,
    seatCode: row.seat_code,
    rowLabel: row.row_label,
    seatNumber: Number(row.seat_number),
    displayOrder: Number(row.display_order),
    positionX: Number(row.position_x),
    positionY: Number(row.position_y),
    seatTypeCode: row.seat_type_code,
    seatGroupId: row.seat_group_id ?? null,
    status: row.status,
  };
}

export function createSeatsRepository(database) {
  return {
    async findRoomWithHierarchy(roomId, db = database) {
      const row = await db('rooms as r')
        .join('cinemas as c', 'c.id', 'r.cinema_id')
        .join('cinema_clusters as cl', 'cl.id', 'c.cluster_id')
        .where('r.id', roomId)
        .first(
          'r.id',
          'r.cinema_id',
          'r.total_rows',
          'r.total_cols',
          'r.layout_version',
          'r.status as room_status',
          'c.cluster_id',
          'c.status as cinema_status',
          'cl.status as cluster_status',
        );
      if (!row) return null;
      return {
        id: row.id,
        cinemaId: row.cinema_id,
        clusterId: row.cluster_id,
        totalRows: Number(row.total_rows),
        totalCols: Number(row.total_cols),
        layoutVersion: Number(row.layout_version),
        roomStatus: row.room_status,
        cinemaStatus: row.cinema_status,
        clusterStatus: row.cluster_status,
      };
    },

    async findRoomForUpdate(roomId, trx) {
      const row = await trx('rooms').where({ id: roomId }).forUpdate().first();
      if (!row) return null;
      return {
        id: row.id,
        cinemaId: row.cinema_id,
        totalRows: Number(row.total_rows),
        totalCols: Number(row.total_cols),
        layoutVersion: Number(row.layout_version),
        status: row.status,
      };
    },

    async listSeatsByRoom(roomId, db = database) {
      const rows = await db('seats as s')
        .join('seat_types as st', 'st.id', 's.seat_type_id')
        .where('s.room_id', roomId)
        .select(
          's.id',
          's.seat_code',
          's.row_label',
          's.seat_number',
          's.display_order',
          's.position_x',
          's.position_y',
          's.seat_group_id',
          's.status',
          'st.code as seat_type_code',
        )
        .orderBy('s.display_order', 'asc')
        .orderBy('s.seat_number', 'asc')
        .orderBy('s.id', 'asc');
      return rows.map(toSeatDto);
    },

    async getSeatTypeMap(trx) {
      const rows = await trx('seat_types').select('id', 'code');
      return new Map(rows.map((r) => [r.code, r.id]));
    },

    async hasPublishedUnfinishedShowtimes(roomId, trx) {
      if (!(await hasTable(trx, 'showtimes'))) return false;
      // Lock order per docs/06 §6.3: rooms (already locked FOR UPDATE) -> showtimes (id ASC).
      const rows = await trx('showtimes')
        .where({ room_id: roomId })
        .whereIn('status', ['on_sale', 'started'])
        .andWhere('occupied_until_at', '>', trx.fn.now())
        .orderBy('id', 'asc')
        .forUpdate()
        .select('id');
      return rows.length > 0;
    },

    async getReferencedSeatIds(roomId, trx) {
      if (!(await hasTable(trx, 'showtime_seats'))) return new Set();
      const rows = await trx('showtime_seats as ss')
        .join('seats as s', 's.id', 'ss.seat_id')
        .where('s.room_id', roomId)
        .distinct('ss.seat_id');
      return new Set(rows.map((r) => r.seat_id));
    },

    async replaceRoomSeatsInTx({ roomId, totalRows, totalCols, seatRecords, keepIds }, trx) {
      if (keepIds.length === 0) {
        await trx('seats').where({ room_id: roomId }).del();
      } else {
        await trx('seats').where({ room_id: roomId }).whereNotIn('id', keepIds).del();
        const keptRecords = seatRecords.filter((rec) => keepIds.includes(rec.id));
        for (let idx = 0; idx < keptRecords.length; idx += 1) {
          const rec = keptRecords[idx];
          const offset = 1_000_000 + idx;
          await trx('seats')
            .where({ id: rec.id, room_id: roomId })
            .update({
              seat_code: `__tmp_${rec.id}`,
              row_label: `__tmp_${idx}`,
              seat_number: offset,
              position_x: offset,
              position_y: offset,
            });
        }
        for (const rec of keptRecords) {
          await trx('seats').where({ id: rec.id, room_id: roomId }).update({
            seat_type_id: rec.seat_type_id,
            row_label: rec.row_label,
            seat_number: rec.seat_number,
            seat_code: rec.seat_code,
            display_order: rec.display_order,
            position_x: rec.position_x,
            position_y: rec.position_y,
            seat_group_id: rec.seat_group_id,
            status: rec.status,
            updated_at: trx.fn.now(),
          });
        }
      }

      const toInsert = seatRecords.filter((rec) => !keepIds.includes(rec.id));
      if (toInsert.length > 0) {
        await trx('seats').insert(toInsert);
      }

      const [updatedRoom] = await trx('rooms')
        .where({ id: roomId })
        .update({
          total_rows: totalRows,
          total_cols: totalCols,
          layout_version: trx.raw('layout_version + 1'),
          updated_at: trx.fn.now(),
        })
        .returning(['id', 'total_rows', 'total_cols', 'layout_version']);

      return {
        roomId: updatedRoom.id,
        totalRows: Number(updatedRoom.total_rows),
        totalCols: Number(updatedRoom.total_cols),
        layoutVersion: Number(updatedRoom.layout_version),
      };
    },

    transaction(callback) {
      return database.transaction(callback);
    },

    readSnapshot(callback) {
      return database.transaction(async (trx) => {
        await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return callback(trx);
      });
    },
  };
}
