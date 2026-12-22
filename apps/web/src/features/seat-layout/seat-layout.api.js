import { apiRequest } from '../../lib/api-client.js';
import { getAuthCacheScope } from '../cinemas/cinemas.api.js';

export const seatLayoutQueryKeys = {
  all: ['tv2-seat-layout'],
  room: (roomId, accessToken) => ['tv2-seat-layout', getAuthCacheScope(accessToken), roomId],
};

export function getRoomSeats(roomId, accessToken) {
  return apiRequest(`/rooms/${roomId}/seats`, { accessToken });
}

export function replaceRoomSeats(roomId, body, accessToken) {
  return apiRequest(`/admin/rooms/${roomId}/seats`, { method: 'PUT', body, accessToken });
}
