import { cinemaIdParamsSchema } from '../cinemas/cinemas.schema.js';
import {
  parseBody,
  parseParams,
  parseQuery,
  resolveActor,
  sendItem,
  sendPage,
} from '../cinemas/tv2-http.js';
import {
  createRoomBodySchema,
  listCinemaRoomsQuerySchema,
  roomIdParamsSchema,
  updateRoomBodySchema,
} from './rooms.schema.js';

export function createRoomsController({ service }) {
  return {
    async listCinemaRooms(req, res) {
      const { cinemaId } = parseParams(cinemaIdParamsSchema, req.params);
      const query = parseQuery(listCinemaRoomsQuerySchema, req.query);
      const actor = resolveActor(req);
      const pageData = await service.listCinemaRooms(cinemaId, query, actor);
      return sendPage(res, req, pageData, { noStore: actor.isAdmin || actor.isManager });
    },

    async createRoom(req, res) {
      const { cinemaId } = parseParams(cinemaIdParamsSchema, req.params);
      const body = parseBody(createRoomBodySchema, req.body);
      const room = await service.createRoom(cinemaId, body);
      return sendItem(res, req, room, { status: 201, noStore: true });
    },

    async updateRoom(req, res) {
      const { roomId } = parseParams(roomIdParamsSchema, req.params);
      const body = parseBody(updateRoomBodySchema, req.body);
      const room = await service.updateRoom(roomId, body);
      return sendItem(res, req, room, { noStore: true });
    },
  };
}
