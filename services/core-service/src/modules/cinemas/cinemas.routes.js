import { Router } from 'express';
import { createCinemasController } from './cinemas.controller.js';
import { createCinemasRepository } from './cinemas.repository.js';
import { createCinemasService } from './cinemas.service.js';
import { asyncHandler, buildAdminGuards } from './tv2-http.js';

export function createPublicCinemasRouter({ database, service } = {}) {
  const cinemasService =
    service ?? createCinemasService({ repository: createCinemasRepository(database) });
  const controller = createCinemasController({ service: cinemasService });
  const router = Router();

  router.get('/', asyncHandler(controller.listCinemas));
  return router;
}

export function createAdminCinemasRouter({ database, service, authenticate, authorize } = {}) {
  const cinemasService =
    service ?? createCinemasService({ repository: createCinemasRepository(database) });
  const controller = createCinemasController({ service: cinemasService });
  const guards = buildAdminGuards({ authenticate, authorize });
  const router = Router();

  router.get('/cinema-clusters', ...guards, asyncHandler(controller.listAdminClusters));
  router.post('/cinema-clusters', ...guards, asyncHandler(controller.createCluster));
  router.get('/cinema-clusters/:clusterId', ...guards, asyncHandler(controller.getAdminCluster));
  router.patch('/cinema-clusters/:clusterId', ...guards, asyncHandler(controller.updateCluster));
  router.post('/cinemas', ...guards, asyncHandler(controller.createCinema));
  router.patch('/cinemas/:cinemaId', ...guards, asyncHandler(controller.updateCinema));

  return router;
}
