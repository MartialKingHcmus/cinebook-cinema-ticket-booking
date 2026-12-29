import {
  sendNoContent,
  sendPage,
  sendSuccess,
  validateBody,
  validateParams,
  validateQuery,
} from '../movies/catalog-http.js';
import {
  createGenreBodySchema,
  genreIdParamsSchema,
  listGenresQuerySchema,
  patchGenreBodySchema,
} from './genres.schema.js';

export function createGenresController({ service }) {
  return {
    async listGenres(req, res) {
      const query = validateQuery(listGenresQuerySchema, req.query);
      const pageResult = await service.listGenres(query);
      return sendPage(res, req, pageResult);
    },

    async createGenre(req, res) {
      const body = validateBody(createGenreBodySchema, req.body);
      const genre = await service.createGenre(body);
      return sendSuccess(res, req, genre, { status: 201, noStore: true });
    },

    async patchGenre(req, res) {
      const { genreId } = validateParams(genreIdParamsSchema, req.params);
      const body = validateBody(patchGenreBodySchema, req.body);
      const genre = await service.patchGenre(genreId, body);
      return sendSuccess(res, req, genre, { status: 200, noStore: true });
    },

    async deleteGenre(req, res) {
      const { genreId } = validateParams(genreIdParamsSchema, req.params);
      await service.deleteGenre(genreId);
      return sendNoContent(res, { noStore: true });
    },
  };
}
