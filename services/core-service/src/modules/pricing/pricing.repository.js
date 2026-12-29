import { toIsoString } from './pricing-http.js';

const SORT_COLUMNS = {
  priority: 'pr.priority',
  priceVnd: 'pr.price_vnd',
  createdAt: 'pr.created_at',
};

export function toPricingRuleDto(row) {
  return {
    id: row.id,
    name: row.name,
    scopeType: row.scope_type,
    scopeId: row.scope_id ?? null,
    seatTypeCode: row.seat_type_code,
    format: row.format ?? null,
    priceVnd: Number(row.price_vnd),
    validFrom: toIsoString(row.valid_from),
    validTo: toIsoString(row.valid_to),
    priority: Number(row.priority),
    status: row.status,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function createPricingRepository(database) {
  return {
    isPostgresPricingRepository: true,
    async listPricingRules({
      page,
      pageSize,
      sort,
      order,
      status,
      scopeType,
      scopeId,
      seatTypeCode,
      format,
      q,
    }) {
      const sortColumn = SORT_COLUMNS[sort] ?? 'pr.priority';
      const applyFilters = (qb) => {
        qb.join('seat_types as st', 'st.id', 'pr.seat_type_id');
        if (status) qb.where('pr.status', status);
        if (scopeType) qb.where('pr.scope_type', scopeType);
        if (scopeId) qb.where('pr.scope_id', scopeId);
        if (seatTypeCode) qb.where('st.code', seatTypeCode);
        if (format) qb.where('pr.format', format);
        if (q) qb.whereILike('pr.name', `%${q}%`);
      };

      const [{ count }] = await database('pricing_rules as pr')
        .modify(applyFilters)
        .count({ count: 'pr.id' });

      const rows = await database('pricing_rules as pr')
        .select('pr.*', 'st.code as seat_type_code')
        .modify(applyFilters)
        .orderBy(sortColumn, order)
        .orderBy('pr.created_at', 'desc')
        .orderBy('pr.id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return { items: rows.map(toPricingRuleDto), totalItems: Number(count) };
    },

    async findPricingRuleById(ruleId, db = database) {
      const row = await db('pricing_rules as pr')
        .join('seat_types as st', 'st.id', 'pr.seat_type_id')
        .where('pr.id', ruleId)
        .first('pr.*', 'st.code as seat_type_code');
      return row ? toPricingRuleDto(row) : null;
    },

    async findPricingRuleByIdForUpdate(ruleId, trx) {
      const row = await trx('pricing_rules').where({ id: ruleId }).forUpdate().first();
      if (!row) return null;
      const seatType = await trx('seat_types').where({ id: row.seat_type_id }).first('code');
      return toPricingRuleDto({ ...row, seat_type_code: seatType?.code });
    },

    async findSeatTypeIdByCode(code, db = database) {
      const row = await db('seat_types').where({ code }).first('id');
      return row ? row.id : null;
    },

    async clusterExists(clusterId, db = database) {
      const row = await db('cinema_clusters').where({ id: clusterId }).first('id');
      return Boolean(row);
    },

    async findCinemaScope(cinemaId, db = database) {
      const row = await db('cinemas').where({ id: cinemaId }).first('id', 'cluster_id', 'status');
      return row ? { id: row.id, clusterId: row.cluster_id, status: row.status } : null;
    },

    async insertPricingRule(record, seatTypeCode, db = database) {
      const [row] = await db('pricing_rules').insert(record).returning('*');
      return toPricingRuleDto({ ...row, seat_type_code: seatTypeCode });
    },

    async updatePricingRule(ruleId, patch, seatTypeCode, db = database) {
      const [row] = await db('pricing_rules')
        .where({ id: ruleId })
        .update({ ...patch, updated_at: db.fn.now() })
        .returning('*');
      return row ? toPricingRuleDto({ ...row, seat_type_code: seatTypeCode }) : null;
    },

    async findCandidateQuoteRules(
      { cinemaId, clusterId, format, seatTypeCodes, atTime },
      db = database,
    ) {
      const rows = await db('pricing_rules as pr')
        .join('seat_types as st', 'st.id', 'pr.seat_type_id')
        .select('pr.*', 'st.code as seat_type_code')
        .where('pr.status', 'ACTIVE')
        .whereIn('st.code', seatTypeCodes)
        .andWhere((qb) => {
          qb.where('pr.format', format).orWhereNull('pr.format');
        })
        .andWhere((qb) => {
          qb.where((c) => c.where('pr.scope_type', 'CINEMA').andWhere('pr.scope_id', cinemaId))
            .orWhere((cl) =>
              cl.where('pr.scope_type', 'CLUSTER').andWhere('pr.scope_id', clusterId),
            )
            .orWhere((g) => g.where('pr.scope_type', 'GLOBAL').whereNull('pr.scope_id'));
        })
        .andWhere((qb) => {
          qb.whereNull('pr.valid_from').orWhere('pr.valid_from', '<=', atTime);
        })
        .andWhere((qb) => {
          qb.whereNull('pr.valid_to').orWhere('pr.valid_to', '>', atTime);
        });

      return rows.map(toPricingRuleDto);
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
