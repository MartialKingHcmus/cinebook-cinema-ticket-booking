import {
  parseBody,
  parseParams,
  parseQuery,
  resolveActor,
  sendItem,
  sendPage,
} from '../pricing/pricing-http.js';
import {
  comboIdParamsSchema,
  createComboBodySchema,
  listCombosQuerySchema,
  updateComboBodySchema,
} from './combos.schema.js';

export function createCombosController({ service }) {
  return {
    async listCombos(req, res) {
      const query = parseQuery(listCombosQuerySchema, req.query);
      const actor = resolveActor(req);
      const pageData = await service.listCombos(query, actor);
      return sendPage(res, req, pageData, { noStore: actor.isAdmin });
    },

    async createCombo(req, res) {
      const body = parseBody(createComboBodySchema, req.body);
      const combo = await service.createCombo(body);
      return sendItem(res, req, combo, { status: 201, noStore: true });
    },

    async updateCombo(req, res) {
      const { comboId } = parseParams(comboIdParamsSchema, req.params);
      const body = parseBody(updateComboBodySchema, req.body);
      const combo = await service.updateCombo(comboId, body);
      return sendItem(res, req, combo, { noStore: true });
    },
  };
}

