import { toIsoString } from '../pricing/pricing-http.js';

const COMBO_SORT_COLUMNS = {
  name: 'name',
  priceVnd: 'price_vnd',
  createdAt: 'created_at',
};

export function toComboItemDto(row) {
  return {
    id: row.id,
    itemName: row.item_name,
    quantity: Number(row.quantity),
  };
}

export function toComboDto(row, items = []) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    priceVnd: Number(row.price_vnd),
    imageUrl: row.image_url ?? null,
    status: row.status,
    items,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function createCombosRepository(database) {
  async function loadItemsByComboIds(comboIds, db = database) {
    if (comboIds.length === 0) return new Map();
    const itemRows = await db('combo_items')
      .whereIn('combo_id', comboIds)
      .orderBy('item_name', 'asc')
      .orderBy('id', 'asc');

    const map = new Map();
    for (const row of itemRows) {
      const list = map.get(row.combo_id) ?? [];
      list.push(toComboItemDto(row));
      map.set(row.combo_id, list);
    }
    return map;
  }

  return {
    async listCombos({ page, pageSize, sort, order, status, q }) {
      const sortColumn = COMBO_SORT_COLUMNS[sort] ?? 'name';
      const applyFilters = (qb) => {
        if (status) qb.where('status', status);
        if (q) {
          qb.where((inner) => {
            inner.whereILike('name', `%${q}%`).orWhereILike('description', `%${q}%`);
          });
        }
      };

      return database.transaction(async (trx) => {
        await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const [{ count }] = await trx('combos').modify(applyFilters).count({ count: '*' });
        const rows = await trx('combos')
          .modify(applyFilters)
          .orderBy(sortColumn, order)
          .orderBy('id', 'asc')
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        const itemsMap = await loadItemsByComboIds(
          rows.map((r) => r.id),
          trx,
        );
        return {
          items: rows.map((row) => toComboDto(row, itemsMap.get(row.id) ?? [])),
          totalItems: Number(count),
        };
      });
    },

    async findComboById(comboId, db = database) {
      const row = await db('combos').where({ id: comboId }).first();
      if (!row) return null;
      const itemsMap = await loadItemsByComboIds([row.id], db);
      return toComboDto(row, itemsMap.get(row.id) ?? []);
    },

    async insertComboWithItems(comboRecord, itemRecords) {
      return database.transaction(async (trx) => {
        const [row] = await trx('combos').insert(comboRecord).returning('*');
        const insertedItems =
          itemRecords.length > 0 ? await trx('combo_items').insert(itemRecords).returning('*') : [];
        return toComboDto(row, insertedItems.map(toComboItemDto));
      });
    },

    async updateComboWithItems(comboId, patch, itemRecords = null) {
      return database.transaction(async (trx) => {
        const existing = await trx('combos').where({ id: comboId }).forUpdate().first();
        if (!existing) return null;

        let row = existing;
        if (Object.keys(patch).length > 0) {
          [row] = await trx('combos')
            .where({ id: comboId })
            .update({ ...patch, updated_at: trx.fn.now() })
            .returning('*');
        }

        let items;
        if (Array.isArray(itemRecords)) {
          await trx('combo_items').where({ combo_id: comboId }).del();
          const inserted =
            itemRecords.length > 0
              ? await trx('combo_items').insert(itemRecords).returning('*')
              : [];
          items = inserted.map(toComboItemDto);
        } else {
          const itemsMap = await loadItemsByComboIds([comboId], trx);
          items = itemsMap.get(comboId) ?? [];
        }

        return toComboDto(row, items);
      });
    },
  };
}
