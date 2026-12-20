import { randomUUID } from 'node:crypto';
import { AppError } from '../pricing/pricing-http.js';

function mapComboPgError(error, name) {
  if (error?.code === '23505') {
    throw new AppError(409, 'COMBO_NAME_CONFLICT', 'Combo name already exists', [
      { path: 'name', issue: `Combo name ${name} is already in use` },
    ]);
  }
  throw error;
}

export function createCombosService({ repository }) {
  return {
    async listCombos(query, actor) {
      if (!actor.isAdmin) {
        if (query.status === 'INACTIVE') {
          throw new AppError(400, 'INVALID_REQUEST', 'Public users cannot query INACTIVE combos', [
            { path: 'status', issue: 'Only ACTIVE status is allowed for public access' },
          ]);
        }
        const result = await repository.listCombos({ ...query, status: 'ACTIVE' });
        return { ...result, page: query.page, pageSize: query.pageSize };
      }

      const result = await repository.listCombos(query);
      return { ...result, page: query.page, pageSize: query.pageSize };
    },

    async createCombo(body) {
      const comboId = randomUUID();
      const comboRecord = {
        id: comboId,
        name: body.name,
        description: body.description ?? null,
        price_vnd: body.priceVnd,
        image_url: body.imageUrl ?? null,
        status: body.status ?? 'ACTIVE',
      };
      const itemRecords = body.items.map((item) => ({
        id: randomUUID(),
        combo_id: comboId,
        item_name: item.itemName,
        quantity: item.quantity,
      }));

      try {
        return await repository.insertComboWithItems(comboRecord, itemRecords);
      } catch (error) {
        return mapComboPgError(error, body.name);
      }
    },

    async updateCombo(comboId, body) {
      const existing = await repository.findComboById(comboId);
      if (!existing) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Combo not found');
      }

      const patch = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.priceVnd !== undefined) patch.price_vnd = body.priceVnd;
      if (body.imageUrl !== undefined) patch.image_url = body.imageUrl;
      if (body.status !== undefined) patch.status = body.status;

      const itemRecords = body.items
        ? body.items.map((item) => ({
            id: randomUUID(),
            combo_id: comboId,
            item_name: item.itemName,
            quantity: item.quantity,
          }))
        : null;

      try {
        return await repository.updateComboWithItems(comboId, patch, itemRecords);
      } catch (error) {
        return mapComboPgError(error, body.name ?? existing.name);
      }
    },
  };
}

