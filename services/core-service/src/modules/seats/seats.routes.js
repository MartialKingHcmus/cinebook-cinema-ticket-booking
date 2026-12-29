import { Router } from 'express';
import { asyncHandler, buildAdminGuards } from '../cinemas/tv2-http.js';
import { createSeatsController } from './seats.controller.js';
import { createSeatsRepository } from './seats.repository.js';
import { createSeatsService } from './seats.service.js';

export function createPublicSeatsRouter({ database, service } = {}) {
  const seatsService =
    service ?? createSeatsService({ repository: createSeatsRepository(database) });
  const controller = createSeatsController({ service: seatsService });
  const router = Router();

  router.get('/rooms/:roomId/seats', asyncHandler(controller.getRoomSeats));
  return router;
}

export function createAdminSeatsRouter({ database, service, authenticate, authorize } = {}) {
  const seatsService =
    service ?? createSeatsService({ repository: createSeatsRepository(database) });
  const controller = createSeatsController({ service: seatsService });
  const guards = buildAdminGuards({ authenticate, authorize });
  const router = Router();

  router.put('/rooms/:roomId/seats', ...guards, asyncHandler(controller.replaceRoomSeats));
  return router;
}
