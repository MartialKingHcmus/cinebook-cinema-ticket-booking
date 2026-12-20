import { hasTable, toIsoString } from '../cinemas/tv2-http.js';

const ROOM_SORT_COLUMNS = {
  name: 'name',
  createdAt: 'created_at',
};

export function toRoomDto(row) {
  return {
    id: row.id,
    cinemaId: row.cinema_id,
    name: row.name,
    screenType: row.screen_type,
    supportedFormats: Array.isArray(row.supported_formats) ? [...row.supported_formats] : [],
    totalRows: Number(row.total_rows),
    totalCols: Number(row.total_cols),
    layoutVersion: Number(row.layout_version),
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function createRoomsRepository(database) {
  return {
    async findCinemaWithCluster(cinemaId, db = database) {
      const row = await db('cinemas as c')
        .join('cinema_clusters as cl', 'cl.id', 'c.cluster_id')
        .where('c.id', cinemaId)
        .first('c.id', 'c.cluster_id', 'c.status as cinema_status', 'cl.status as cluster_status');
      if (!row) return null;
      return {
        id: row.id,
        clusterId: row.cluster_id,
        cinemaStatus: row.cinema_status,
        clusterStatus: row.cluster_status,
      };
    },

    async listRoomsByCinema({ cinemaId, page, pageSize, sort, order, status, q }) {
      const sortColumn = ROOM_SORT_COLUMNS[sort] ?? 'name';
      const applyFilters = (qb) => {
        qb.where('cinema_id', cinemaId);
        if (status) qb.where('status', status);
        if (q) qb.whereILike('name', `%${q}%`);
      };

      const [{ count }] = await database('rooms').modify(applyFilters).count({ count: '*' });
      const rows = await database('rooms')
        .modify(applyFilters)
        .orderBy(sortColumn, order)
        .orderBy('id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return { items: rows.map(toRoomDto), totalItems: Number(count) };
    },

    async findRoomByIdForUpdate(roomId, trx) {
      const row = await trx('rooms').where({ id: roomId }).forUpdate().first();
      return row ? toRoomDto(row) : null;
    },

    async insertRoom(record, db = database) {
      const [row] = await db('rooms').insert(record).returning('*');
      return toRoomDto(row);
    },

    async updateRoom(roomId, patch, trx) {
      const [row] = await trx('rooms')
        .where({ id: roomId })
        .update({ ...patch, updated_at: trx.fn.now() })
        .returning('*');
      return row ? toRoomDto(row) : null;
    },

    async hasBlockingShowtimesForRoom(roomId, { removedFormats = null } = {}, trx) {
      if (!(await hasTable(trx, 'showtimes'))) return false;
      // Lock order per docs/06 §6.3: rooms (already locked FOR UPDATE) -> showtimes (id ASC).
      const query = trx('showtimes')
        .where({ room_id: roomId })
        .whereIn('status', ['draft', 'on_sale', 'started'])
        .andWhere('occupied_until_at', '>', trx.fn.now())
        .orderBy('id', 'asc')
        .forUpdate();

      if (Array.isArray(removedFormats) && removedFormats.length > 0) {
        query.whereIn('format', removedFormats);
      }

      const rows = await query.select('id');
      return rows.length > 0;
    },

    transaction(callback) {
      return database.transaction(callback);
    },
  };
}
