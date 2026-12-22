import { Router } from 'express';
import { createMoviesController } from './movies.controller.js';
import { createMoviesService } from './movies.service.js';

export function createPublicMoviesRouter({ database, service } = {}) {
  const resolvedService = service ?? createMoviesService({ database });
  const controller = createMoviesController({ service: resolvedService });
  const router = Router();

  router.get('/', controller.listPublicMovies);
  // Static route /suggestions MUST be registered before /:movieId.
  router.get('/suggestions', controller.suggestMovies);
  router.get('/:movieId', controller.getPublicMovie);
  return router;
}

export function createAdminMoviesRouter({ database, service, authenticate, authorize } = {}) {
  if (typeof authenticate !== 'function' || typeof authorize !== 'function') {
    throw new Error(
      'Admin movies router requires TV1 authenticate and authorize middlewares before mounting.',
    );
  }
  const resolvedService = service ?? createMoviesService({ database });
  const controller = createMoviesController({ service: resolvedService });
  const router = Router();

  router.use(authenticate(), authorize('admin'));
  router.get('/', controller.listAdminMovies);
  router.post('/', controller.createMovie);
  router.get('/:movieId', controller.getAdminMovie);
  router.patch('/:movieId', controller.patchMovie);
  router.delete('/:movieId', controller.deleteMovie);
  return router;
}
