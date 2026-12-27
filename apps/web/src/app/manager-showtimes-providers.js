import { apiRequest } from '../lib/api-client.js';

const PAGE_SIZE = 100;

async function listOptions(path, { accessToken, signal, status } = {}) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) {
    throw new TypeError('An authenticated manager or admin session is required.');
  }

  const items = new Map();
  for (let page = 1; ; page++) {
    const { data, meta } = await apiRequest(path, {
      accessToken,
      cache: 'no-store',
      signal,
      query: { page, pageSize: PAGE_SIZE, status },
    });

    if (
      !Array.isArray(data) ||
      meta?.page !== page ||
      !Number.isSafeInteger(meta.totalPages) ||
      meta.totalPages < 0 ||
      (page < meta.totalPages && !data.length)
    ) {
      throw new Error('Invalid scoped catalog page.');
    }

    for (const item of data) items.set(item.id, item);
    if (page >= meta.totalPages) return { data: [...items.values()] };
  }
}

export function listScopedCinemas(session) {
  return listOptions('/manager/cinemas', session);
}

export function listManagerCinemas(session) {
  return listScopedCinemas({ ...session, status: 'ACTIVE' });
}

export function listManagerRooms(cinemaId, session) {
  return listOptions(`/manager/cinemas/${encodeURIComponent(cinemaId)}/rooms`, {
    ...session,
    status: 'ACTIVE',
  });
}
