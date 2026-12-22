import { apiRequest } from '../../lib/api-client.js';
import { getAuthCacheScope } from '../cinemas/cinemas.api.js';

export const roomQueryKeys = {
  all: ['tv2-rooms'],
  byCinema: (cinemaId, params = {}, accessToken) => [
    'tv2-rooms',
    getAuthCacheScope(accessToken),
    cinemaId,
    params,
  ],
};

export function listCinemaRooms(cinemaId, params = {}, accessToken) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest(`/cinemas/${cinemaId}/rooms${suffix}`, { accessToken });
}

export function createRoom(cinemaId, body, accessToken) {
  return apiRequest(`/admin/cinemas/${cinemaId}/rooms`, { method: 'POST', body, accessToken });
}

export function updateRoom(roomId, body, accessToken) {
  return apiRequest(`/admin/rooms/${roomId}`, { method: 'PATCH', body, accessToken });
}
