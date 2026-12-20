import { Router } from 'express';
import { asyncHandler, buildAdminGuards } from '../pricing/pricing-http.js';
import { createCombosController } from './combos.controller.js';
import { createCombosRepository } from './combos.repository.js';
import { createCombosService } from './combos.service.js';

export function createPublicCombosRouter({ database, service } = {}) {
  const combosService =
    service ?? createCombosService({ repository: createCombosRepository(database) });
  const controller = createCombosController({ service: combosService });
  const router = Router();

  router.get('/', asyncHandler(controller.listCombos));
  return router;
}

export function createAdminCombosRouter({ database, service, authenticate, authorize } = {}) {
  const combosService =
    service ?? createCombosService({ repository: createCombosRepository(database) });
  const controller = createCombosController({ service: combosService });
  const guards = buildAdminGuards({ authenticate, authorize });
  const router = Router();

  router.post('/combos', ...guards, asyncHandler(controller.createCombo));
  router.patch('/combos/:comboId', ...guards, asyncHandler(controller.updateCombo));
  return router;
}

