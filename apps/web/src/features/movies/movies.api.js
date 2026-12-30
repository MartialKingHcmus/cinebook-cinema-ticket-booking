import { apiRequest } from '../../lib/api-client.js';

export const PUBLIC_MOVIE_STATUSES = ['now_showing', 'coming_soon'];
export const ALL_MOVIE_STATUSES = ['now_showing', 'coming_soon', 'hidden'];
export const PUBLIC_MOVIE_SORT_FIELDS = ['releaseDate', 'title'];
export const ADMIN_MOVIE_SORT_FIELDS = ['releaseDate', 'title', 'createdAt', 'updatedAt'];
export const DEFAULT_MOVIE_PAGE_SIZE = 12;
export const DEFAULT_SUGGESTIONS_LIMIT = 8;

export const MOVIE_STATUS_LABELS = {
  now_showing: 'Đang chiếu',
  coming_soon: 'Sắp chiếu',
  hidden: 'Đang ẩn',
};

// DEFERRED (UI.5 Auth handoff): Pass a stable caller-supplied actor/session cacheScope
// from TV1 Auth context. Never hash raw JWTs as a cache isolation mechanism.
export function hasValidCatalogAuthContext(accessToken, cacheScope) {
  return (
    typeof accessToken === 'string' &&
    accessToken.trim().length > 0 &&
    typeof cacheScope === 'string' &&
    cacheScope.trim().length > 0
  );
}

export function normalizeCatalogCacheScope(cacheScope) {
  if (typeof cacheScope !== 'string' || cacheScope.trim().length === 0) {
    return 'unauthenticated';
  }
  return `session:${cacheScope.trim()}`;
}

export const movieQueryKeys = {
  all: () => ['tv3', 'movies'],
  list: (params = {}) => ['tv3', 'movies', 'public', 'list', params],
  detail: (movieId) => ['tv3', 'movies', 'public', 'detail', movieId],
  suggestions: (q, limit = DEFAULT_SUGGESTIONS_LIMIT) => [
    'tv3',
    'movies',
    'public',
    'suggestions',
    q,
    limit,
  ],
  adminList: (params = {}, cacheScope) => [
    'tv3',
    'movies',
    normalizeCatalogCacheScope(cacheScope),
    'admin-list',
    params,
  ],
  adminDetail: (movieId, cacheScope) => [
    'tv3',
    'movies',
    normalizeCatalogCacheScope(cacheScope),
    'admin-detail',
    movieId,
  ],
  genres: (params = {}) => ['tv3', 'genres', 'list', params],
};

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      qs.set(key, String(value));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export function parseMovieFiltersFromSearchParams(searchParams) {
  const rawStatus = searchParams.get('status') || '';
  const status = PUBLIC_MOVIE_STATUSES.includes(rawStatus) ? rawStatus : '';
  const rawSort = searchParams.get('sort') || 'releaseDate';
  const sort = PUBLIC_MOVIE_SORT_FIELDS.includes(rawSort) ? rawSort : 'releaseDate';
  const rawOrder = searchParams.get('order') || (sort === 'title' ? 'asc' : 'desc');
  const order = rawOrder === 'asc' || rawOrder === 'desc' ? rawOrder : 'desc';
  const rawPage = Number(searchParams.get('page') || '1');
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const q = (searchParams.get('q') || '').trim();
  const genreId = (searchParams.get('genreId') || '').trim();

  return { q, status, genreId, sort, order, page };
}

export function fetchPublicMovies({
  q,
  status,
  genreId,
  page = 1,
  pageSize = DEFAULT_MOVIE_PAGE_SIZE,
  sort = 'releaseDate',
  order = 'desc',
  signal,
} = {}) {
  return apiRequest(
    `/movies${buildQuery({
      q: q?.trim() || undefined,
      status: status || undefined,
      genreId: genreId || undefined,
      page,
      pageSize,
      sort,
      order,
    })}`,
    { signal },
  );
}

export function fetchMovieSuggestions({ q, limit = DEFAULT_SUGGESTIONS_LIMIT } = {}) {
  const trimmed = (q || '').trim();
  return apiRequest(`/movies/suggestions${buildQuery({ q: trimmed, limit })}`);
}

export function fetchPublicMovie(movieId) {
  return apiRequest(`/movies/${encodeURIComponent(movieId)}`);
}

export function fetchGenres({ page = 1, pageSize = 100, sort = 'name', order = 'asc' } = {}) {
  return apiRequest(`/genres${buildQuery({ page, pageSize, sort, order })}`);
}

export function fetchAdminMovies(
  { q, status, genreId, page = 1, pageSize = 20, sort = 'updatedAt', order = 'desc' } = {},
  accessToken,
) {
  return apiRequest(
    `/admin/movies${buildQuery({
      q: q?.trim() || undefined,
      status: status || undefined,
      genreId: genreId || undefined,
      page,
      pageSize,
      sort,
      order,
    })}`,
    { accessToken },
  );
}

export function fetchAdminMovie(movieId, accessToken) {
  return apiRequest(`/admin/movies/${encodeURIComponent(movieId)}`, { accessToken });
}

export function createAdminMovie(body, accessToken) {
  return apiRequest('/admin/movies', { method: 'POST', body, accessToken });
}

export function patchAdminMovie(movieId, body, accessToken) {
  return apiRequest(`/admin/movies/${encodeURIComponent(movieId)}`, {
    method: 'PATCH',
    body,
    accessToken,
  });
}

export function deleteAdminMovie(movieId, accessToken) {
  return apiRequest(`/admin/movies/${encodeURIComponent(movieId)}`, {
    method: 'DELETE',
    accessToken,
  });
}

export function createAdminGenre(body, accessToken) {
  return apiRequest('/admin/genres', { method: 'POST', body, accessToken });
}

export function patchAdminGenre(genreId, body, accessToken) {
  return apiRequest(`/admin/genres/${encodeURIComponent(genreId)}`, {
    method: 'PATCH',
    body,
    accessToken,
  });
}

export function deleteAdminGenre(genreId, accessToken) {
  return apiRequest(`/admin/genres/${encodeURIComponent(genreId)}`, {
    method: 'DELETE',
    accessToken,
  });
}
