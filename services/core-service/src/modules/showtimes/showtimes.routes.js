import { Router } from 'express';
import { createShowtimesController } from './showtimes.controller.js';
import { findRoomWithCinema, findShowtimeScopeRow } from './showtimes.repository.js';
import { createShowtimesService } from './showtimes.service.js';
import { UUID_REGEX } from './showtimes.http.js';

export function createShowtimeScopeResolver(database) {
  return async (req) => {
    const showtimeId = req.params?.showtimeId;
    if (typeof showtimeId !== 'string' || !UUID_REGEX.test(showtimeId)) return null;
    const row = await findShowtimeScopeRow(database, showtimeId);
    if (!row) return null;
    return { cinemaId: row.cinema_id, resourceId: row.id };
  };
}

export function createRoomCinemaScopeResolver(database) {
  return async (req) => {
    const roomId = req.body?.roomId;
    if (typeof roomId !== 'string' || !UUID_REGEX.test(roomId)) return null;
    const row = await findRoomWithCinema(database, roomId);
    if (!row) return null;
    return { cinemaId: row.cinema_id, resourceId: row.id };
  };
}

export function createPublicShowtimesRouter({ database, service } = {}) {
  const resolvedService = service ?? createShowtimesService({ database });
  const controller = createShowtimesController({ service: resolvedService });
  const router = Router();

  router.get('/showtimes', controller.listPublicShowtimes);
  router.get('/showtimes/:showtimeId', controller.getPublicShowtime);
  router.get('/movies/:movieId/showtimes', controller.listMovieShowtimes);
  router.get('/cinemas/:cinemaId/showtimes', controller.listCinemaShowtimes);
  return router;
}

export function createManagerShowtimesRouter({
  database,
  service,
  authenticate,
  authorize,
  scopeToCinema,
} = {}) {
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new Error(
      'Manager showtimes router requires TV1 authenticate and authorize middlewares before mounting.',
    );
  }
  const resolvedService = service ?? createShowtimesService({ database });
  const controller = createShowtimesController({ service: resolvedService });
  const router = Router();

  router.use(authenticate(), authorize('manager', 'admin'));

  const scopeShowtime =
    typeof scopeToCinema === 'function' && database
      ? [scopeToCinema(createShowtimeScopeResolver(database), { outsideScopeStatus: 404 })]
      : [];

  router.get('/', controller.listManagerShowtimes);
  router.post('/', controller.createShowtime);
  router.get('/:showtimeId', ...scopeShowtime, controller.getManagerShowtime);
  router.patch('/:showtimeId', ...scopeShowtime, controller.patchShowtime);
  router.post('/:showtimeId/publish', ...scopeShowtime, controller.publishShowtime);
  return router;
}
