import { Router } from 'express';
import { asyncHandler, buildAdminGuards } from './pricing-http.js';
import { createPricingController } from './pricing.controller.js';
import { createPricingRepository } from './pricing.repository.js';
import { createPricingService } from './pricing.service.js';

export function createPublicPricingRouter({ database, service, now } = {}) {
  const pricingService =
    service ?? createPricingService({ repository: createPricingRepository(database), now });
  const controller = createPricingController({ service: pricingService });
  const router = Router();

  router.post('/quote', asyncHandler(controller.quoteSeatPrices));
  return router;
}

export function createAdminPricingRouter({ database, service, authenticate, authorize, now } = {}) {
  const pricingService =
    service ?? createPricingService({ repository: createPricingRepository(database), now });
  const controller = createPricingController({ service: pricingService });
  const guards = buildAdminGuards({ authenticate, authorize });
  const router = Router();

  router.get('/pricing-rules', ...guards, asyncHandler(controller.listPricingRules));
  router.post('/pricing-rules', ...guards, asyncHandler(controller.createPricingRule));
  router.patch('/pricing-rules/:ruleId', ...guards, asyncHandler(controller.updatePricingRule));
  return router;
}

