import { Router } from 'express';
import { asyncHandler, buildAdminGuards } from '../cinemas/tv2-http.js';
import { createRoomsController } from './rooms.controller.js';
import { createRoomsRepository } from './rooms.repository.js';
import { createRoomsService } from './rooms.service.js';

export function createPublicRoomsRouter({ database, service } = {}) {
  const roomsService =
    service ?? createRoomsService({ repository: createRoomsRepository(database) });
  const controller = createRoomsController({ service: roomsService });
  const router = Router();

  router.get('/cinemas/:cinemaId/rooms', asyncHandler(controller.listCinemaRooms));
  return router;
}

export function createAdminRoomsRouter({ database, service, authenticate, authorize } = {}) {
  const roomsService =
    service ?? createRoomsService({ repository: createRoomsRepository(database) });
  const controller = createRoomsController({ service: roomsService });
  const guards = buildAdminGuards({ authenticate, authorize });
  const router = Router();

  router.post('/cinemas/:cinemaId/rooms', ...guards, asyncHandler(controller.createRoom));
  router.patch('/rooms/:roomId', ...guards, asyncHandler(controller.updateRoom));
  return router;
}
