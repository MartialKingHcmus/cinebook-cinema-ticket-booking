import { Router } from 'express';
import { createGenresController } from './genres.controller.js';
import { createGenresService } from './genres.service.js';

export function createPublicGenresRouter({ database, service } = {}) {
  const resolvedService = service ?? createGenresService({ database });
  const controller = createGenresController({ service: resolvedService });
  const router = Router();

  router.get('/', controller.listGenres);
  return router;
}

export function createAdminGenresRouter({ database, service, authenticate, authorize } = {}) {
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new Error(
      'Admin genres router requires TV1 authenticate and authorize middlewares before mounting.',
    );
  }
  const resolvedService = service ?? createGenresService({ database });
  const controller = createGenresController({ service: resolvedService });
  const router = Router();

  router.use(authenticate(), authorize('admin'));
  router.post('/', controller.createGenre);
  router.patch('/:genreId', controller.patchGenre);
  router.delete('/:genreId', controller.deleteGenre);
  return router;
}
