import { fetchManagerShowtimes } from '../features/showtimes/showtimes.api.js';
import { listCinemas } from '../features/cinemas/cinemas.api.js';
import { listCinemaRooms } from '../features/rooms/rooms.api.js';

const PAGE_SIZE = 100;

export function listAdminCinemas({ accessToken } = {}) {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An authenticated manager session is required.');
  }
  return listCinemas({ status: 'ACTIVE', page: 1, pageSize: PAGE_SIZE }, accessToken);
}

export function listAdminRooms(cinemaId, { accessToken } = {}) {
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An authenticated manager session is required.');
  }
  return listCinemaRooms(cinemaId, { status: 'ACTIVE', page: 1, pageSize: PAGE_SIZE }, accessToken);
}

// Public catalog data only supplies labels. Core's manager list limits selectable IDs.
// Cinemas without showtimes require a dedicated scoped options endpoint.
async function managerCinemaIds(accessToken) {
  const ids = new Set();
  for (let page = 1; ; page++) {
    const { data, meta } = await fetchManagerShowtimes({ page, pageSize: PAGE_SIZE }, accessToken);
    if (
      !Array.isArray(data) ||
      meta?.page !== page ||
      !Number.isSafeInteger(meta.totalPages) ||
      meta.totalPages < 0
    )
      throw new Error('Invalid scoped showtime page');
    for (const item of data) if (item.cinemaId) ids.add(item.cinemaId);
    if (page >= meta.totalPages || !data.length) return ids;
  }
}
function requireSession(token) {
  if (typeof token !== 'string' || !token.trim())
    throw new TypeError('An authenticated manager session is required.');
}
export function listManagerCinemas({ accessToken } = {}) {
  requireSession(accessToken);
  return managerCinemaIds(accessToken).then(async (ids) => {
    if (!ids.size) return { data: [] };
    const { data } = await listAdminCinemas({ accessToken });
    return { data: data.filter((c) => ids.has(c.id)) };
  });
}
export function listManagerRooms(cinemaId, { accessToken } = {}) {
  requireSession(accessToken);
  return managerCinemaIds(accessToken).then((ids) => {
    if (!ids.has(cinemaId)) throw new Error('Cinema not present in scoped showtimes.');
    return listAdminRooms(cinemaId, { accessToken });
  });
}
