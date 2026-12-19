import { hasTable, toIsoString } from './tv2-http.js';

const CLUSTER_SORT_COLUMNS = {
  code: 'code',
  name: 'name',
  createdAt: 'created_at',
};

const CINEMA_SORT_COLUMNS = {
  name: 'c.name',
  createdAt: 'c.created_at',
};

export function toClusterDto(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address ?? null,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function toCinemaDto(row) {
  return {
    id: row.id,
    clusterId: row.cluster_id,
    name: row.name,
    address: row.address,
    phone: row.phone ?? null,
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function createCinemasRepository(database) {
  return {
    async listClusters({ page, pageSize, sort, order, status, q }) {
      const sortColumn = CLUSTER_SORT_COLUMNS[sort] ?? 'created_at';
      const applyFilters = (qb) => {
        if (status) qb.where('status', status);
        if (q) {
          qb.where((inner) => {
            inner.whereILike('code', `%${q}%`).orWhereILike('name', `%${q}%`);
          });
        }
      };

      const [{ count }] = await database('cinema_clusters')
        .modify(applyFilters)
        .count({ count: '*' });
      const rows = await database('cinema_clusters')
        .modify(applyFilters)
        .orderBy(sortColumn, order)
        .orderBy('id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return { items: rows.map(toClusterDto), totalItems: Number(count) };
    },

    async findClusterById(clusterId, db = database) {
      const row = await db('cinema_clusters').where({ id: clusterId }).first();
      return row ? toClusterDto(row) : null;
    },

    async insertCluster(record, db = database) {
      const [row] = await db('cinema_clusters').insert(record).returning('*');
      return toClusterDto(row);
    },

    async updateCluster(clusterId, patch, db = database) {
      const [row] = await db('cinema_clusters')
        .where({ id: clusterId })
        .update({ ...patch, updated_at: db.fn.now() })
        .returning('*');
      return row ? toClusterDto(row) : null;
    },

    async hasBlockingShowtimesForCluster(clusterId, db = database) {
      if (!(await hasTable(db, 'showtimes'))) return false;
      const row = await db('showtimes as s')
        .join('cinemas as c', 'c.id', 's.cinema_id')
        .where('c.cluster_id', clusterId)
        .whereIn('s.status', ['draft', 'on_sale', 'started'])
        .andWhere('s.occupied_until_at', '>', db.fn.now())
        .first('s.id');
      return Boolean(row);
    },

    async listCinemas({
      page,
      pageSize,
      sort,
      order,
      status,
      clusterId,
      q,
      allowedClusterIds,
      requireActiveParent,
    }) {
      const sortColumn = CINEMA_SORT_COLUMNS[sort] ?? 'c.name';
      const applyFilters = (qb) => {
        if (requireActiveParent) {
          qb.join('cinema_clusters as cl', 'cl.id', 'c.cluster_id')
            .where('cl.status', 'ACTIVE')
            .where('c.status', 'ACTIVE');
        } else if (status) {
          qb.where('c.status', status);
        }
        if (Array.isArray(allowedClusterIds)) {
          if (allowedClusterIds.length === 0) {
            qb.whereRaw('1 = 0');
          } else {
            qb.whereIn('c.cluster_id', allowedClusterIds);
          }
        }
        if (clusterId) qb.where('c.cluster_id', clusterId);
        if (q) {
          qb.where((inner) => {
            inner.whereILike('c.name', `%${q}%`).orWhereILike('c.address', `%${q}%`);
          });
        }
      };

      const [{ count }] = await database('cinemas as c')
        .modify(applyFilters)
        .count({ count: 'c.id' });
      const rows = await database('cinemas as c')
        .select('c.*')
        .modify(applyFilters)
        .orderBy(sortColumn, order)
        .orderBy('c.id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return { items: rows.map(toCinemaDto), totalItems: Number(count) };
    },

    async findCinemaById(cinemaId, db = database) {
      const row = await db('cinemas').where({ id: cinemaId }).first();
      return row ? toCinemaDto(row) : null;
    },

    async insertCinema(record, db = database) {
      const [row] = await db('cinemas').insert(record).returning('*');
      return toCinemaDto(row);
    },

    async updateCinema(cinemaId, patch, db = database) {
      const [row] = await db('cinemas')
        .where({ id: cinemaId })
        .update({ ...patch, updated_at: db.fn.now() })
        .returning('*');
      return row ? toCinemaDto(row) : null;
    },

    async hasBlockingShowtimesForCinema(cinemaId, db = database) {
      if (!(await hasTable(db, 'showtimes'))) return false;
      const row = await db('showtimes')
        .where({ cinema_id: cinemaId })
        .whereIn('status', ['draft', 'on_sale', 'started'])
        .andWhere('occupied_until_at', '>', db.fn.now())
        .first('id');
      return Boolean(row);
    },

    transaction(callback) {
      return database.transaction(callback);
    },
  };
}
