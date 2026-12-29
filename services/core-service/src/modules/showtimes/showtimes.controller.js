import {
  sendShowtimePage,
  sendShowtimeSuccess,
  validateBody,
  validateParams,
  validateQuery,
} from './showtimes.http.js';
import {
  cinemaIdParamsSchema,
  createShowtimeBodySchema,
  listCinemaShowtimesQuerySchema,
  listManagerShowtimesQuerySchema,
  listMovieShowtimesQuerySchema,
  listPublicShowtimesQuerySchema,
  movieIdParamsSchema,
  patchShowtimeBodySchema,
  publishShowtimeBodySchema,
  showtimeIdParamsSchema,
} from './showtimes.schema.js';

export function createShowtimesController({ service }) {
  return {
    async listPublicShowtimes(req, res) {
      const query = validateQuery(listPublicShowtimesQuerySchema, req.query);
      const pageResult = await service.listPublicShowtimes(query);
      return sendShowtimePage(res, req, pageResult);
    },

    async listMovieShowtimes(req, res) {
      const { movieId } = validateParams(movieIdParamsSchema, req.params);
      const query = validateQuery(listMovieShowtimesQuerySchema, req.query);
      const pageResult = await service.listMovieShowtimes(movieId, query);
      return sendShowtimePage(res, req, pageResult);
    },

    async listCinemaShowtimes(req, res) {
      const { cinemaId } = validateParams(cinemaIdParamsSchema, req.params);
      const query = validateQuery(listCinemaShowtimesQuerySchema, req.query);
      const pageResult = await service.listCinemaShowtimes(cinemaId, query);
      return sendShowtimePage(res, req, pageResult);
    },

    async getPublicShowtime(req, res) {
      const { showtimeId } = validateParams(showtimeIdParamsSchema, req.params);
      const showtime = await service.getPublicShowtime(showtimeId);
      return sendShowtimeSuccess(res, req, showtime);
    },

    async listManagerShowtimes(req, res) {
      const query = validateQuery(listManagerShowtimesQuerySchema, req.query);
      const pageResult = await service.listManagerShowtimes(req.user, query);
      return sendShowtimePage(res, req, pageResult);
    },

    async getManagerShowtime(req, res) {
      const { showtimeId } = validateParams(showtimeIdParamsSchema, req.params);
      const showtime = await service.getManagerShowtime(req.user, showtimeId);
      return sendShowtimeSuccess(res, req, showtime);
    },

    async createShowtime(req, res) {
      const body = validateBody(createShowtimeBodySchema, req.body);
      const showtime = await service.createShowtime(req.user, body);
      return sendShowtimeSuccess(res, req, showtime, { status: 201 });
    },

    async patchShowtime(req, res) {
      const { showtimeId } = validateParams(showtimeIdParamsSchema, req.params);
      const body = validateBody(patchShowtimeBodySchema, req.body);
      const showtime = await service.patchShowtime(req.user, showtimeId, body);
      return sendShowtimeSuccess(res, req, showtime, { status: 200 });
    },

    async publishShowtime(req, res) {
      const { showtimeId } = validateParams(showtimeIdParamsSchema, req.params);
      validateBody(publishShowtimeBodySchema, req.body);
      const showtime = await service.publishShowtime(req.user, showtimeId);
      return sendShowtimeSuccess(res, req, showtime, { status: 200 });
    },
  };
}
