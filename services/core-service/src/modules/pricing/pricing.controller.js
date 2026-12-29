import { parseBody, parseParams, parseQuery, sendItem, sendPage } from './pricing-http.js';
import {
  createPricingRuleBodySchema,
  listPricingRulesQuerySchema,
  quoteSeatPricesBodySchema,
  ruleIdParamsSchema,
  updatePricingRuleBodySchema,
} from './pricing.schema.js';

export function createPricingController({ service }) {
  return {
    async listPricingRules(req, res) {
      const query = parseQuery(listPricingRulesQuerySchema, req.query);
      const pageData = await service.listPricingRules(query);
      return sendPage(res, req, pageData, { noStore: true });
    },

    async createPricingRule(req, res) {
      const body = parseBody(createPricingRuleBodySchema, req.body);
      const rule = await service.createPricingRule(body);
      return sendItem(res, req, rule, { status: 201, noStore: true });
    },

    async updatePricingRule(req, res) {
      const { ruleId } = parseParams(ruleIdParamsSchema, req.params);
      const body = parseBody(updatePricingRuleBodySchema, req.body);
      const rule = await service.updatePricingRule(ruleId, body);
      return sendItem(res, req, rule, { noStore: true });
    },

    async quoteSeatPrices(req, res) {
      const body = parseBody(quoteSeatPricesBodySchema, req.body);
      const quote = await service.quoteSeatPrices(body);
      return sendItem(res, req, quote, { status: 200, noStore: true });
    },
  };
}
