import { parseBody, parseParams, resolveActor, sendItem } from '../cinemas/tv2-http.js';
import { roomIdParamsSchema } from '../rooms/rooms.schema.js';
import { replaceRoomSeatsBodySchema } from './seats.schema.js';

export function createSeatsController({ service }) {
  return {
    async getRoomSeats(req, res) {
      const { roomId } = parseParams(roomIdParamsSchema, req.params);
      const actor = resolveActor(req);
      const layout = await service.getRoomSeats(roomId, actor);
      return sendItem(res, req, layout, { noStore: actor.isAdmin || actor.isManager });
    },

    async replaceRoomSeats(req, res) {
      const { roomId } = parseParams(roomIdParamsSchema, req.params);
      const body = parseBody(replaceRoomSeatsBodySchema, req.body);
      const layout = await service.replaceRoomSeats(roomId, body);
      return sendItem(res, req, layout, { noStore: true });
    },
  };
}
