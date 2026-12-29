import {
  sendNoContent,
  sendPage,
  sendSuccess,
  validateBody,
  validateParams,
  validateQuery,
} from './catalog-http.js';
import {
  createMovieBodySchema,
  listAdminMoviesQuerySchema,
  listPublicMoviesQuerySchema,
  movieIdParamsSchema,
  patchMovieBodySchema,
  suggestMoviesQuerySchema,
} from './movies.schema.js';

export function createMoviesController({ service }) {
  return {
    async listPublicMovies(req, res) {
      const query = validateQuery(listPublicMoviesQuerySchema, req.query);
      const pageResult = await service.listPublicMovies(query);
      return sendPage(res, req, pageResult);
    },

    async suggestMovies(req, res) {
      const query = validateQuery(suggestMoviesQuerySchema, req.query);
      const { items, limit } = await service.suggestMovies(query);
      return res.status(200).json({
        data: items,
        meta: {
          limit,
          requestId: req.id,
        },
      });
    },

    async getPublicMovie(req, res) {
      const { movieId } = validateParams(movieIdParamsSchema, req.params);
      const movie = await service.getPublicMovie(movieId);
      return sendSuccess(res, req, movie);
    },

    async listAdminMovies(req, res) {
      const query = validateQuery(listAdminMoviesQuerySchema, req.query);
      const pageResult = await service.listAdminMovies(query);
      return sendPage(res, req, pageResult, { noStore: true });
    },

    async getAdminMovie(req, res) {
      const { movieId } = validateParams(movieIdParamsSchema, req.params);
      const movie = await service.getAdminMovie(movieId);
      return sendSuccess(res, req, movie, { noStore: true });
    },

    async createMovie(req, res) {
      const body = validateBody(createMovieBodySchema, req.body);
      const movie = await service.createMovie(body);
      return sendSuccess(res, req, movie, { status: 201, noStore: true });
    },

    async patchMovie(req, res) {
      const { movieId } = validateParams(movieIdParamsSchema, req.params);
      const body = validateBody(patchMovieBodySchema, req.body);
      const movie = await service.patchMovie(movieId, body);
      return sendSuccess(res, req, movie, { status: 200, noStore: true });
    },

    async deleteMovie(req, res) {
      const { movieId } = validateParams(movieIdParamsSchema, req.params);
      await service.deleteMovie(movieId);
      return sendNoContent(res, { noStore: true });
    },
  };
}
