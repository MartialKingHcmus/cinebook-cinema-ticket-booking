import { listCinemas } from '../features/cinemas/cinemas.api.js';
import { listCinemaRooms } from '../features/rooms/rooms.api.js';

const PAGE_SIZE = 100;

export function listManagerCinemas({ accessToken } = {}) {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An authenticated manager session is required.');
  }
  return listCinemas({ status: 'ACTIVE', page: 1, pageSize: PAGE_SIZE }, accessToken);
}

export function listManagerRooms(cinemaId, { accessToken } = {}) {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An authenticated manager session is required.');
  }
  return listCinemaRooms(cinemaId, { status: 'ACTIVE', page: 1, pageSize: PAGE_SIZE }, accessToken);
}
