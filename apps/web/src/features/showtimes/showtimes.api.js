import { formatVietnamDate } from '../../lib/format.js';
import { apiRequest } from '../../lib/api-client.js';

export const SHOWTIME_FORMATS = ['2D', '3D', 'IMAX'];
export const PUBLIC_SHOWTIME_STATUSES = ['on_sale', 'started', 'completed'];
export const ALL_SHOWTIME_STATUSES = ['draft', 'on_sale', 'started', 'completed'];
export const DEFAULT_SHOWTIME_PAGE_SIZE = 20;

export const SHOWTIME_STATUS_LABELS = {
  draft: 'Nháp (Draft)',
  on_sale: 'Đang mở bán',
  started: 'Đang chiếu',
  completed: 'Đã kết thúc',
};

export const UNAVAILABLE_REASON_LABELS = {
  CATALOG_UNAVAILABLE: 'Phim ngừng chiếu',
  COMPLETED: 'Đã kết thúc',
  STARTED: 'Đã bắt đầu chiếu',
  NOT_ON_SALE: 'Chưa mở bán',
};

// DEFERRED (UI.5 Auth handoff): Pass a stable caller-supplied actor/session cacheScope
// from TV1 Auth context. Never hash raw JWTs as a cache isolation mechanism.
export function hasValidShowtimeAuthContext(accessToken, cacheScope) {
  return (
    typeof accessToken === 'string' &&
    accessToken.trim().length > 0 &&
    typeof cacheScope === 'string' &&
    cacheScope.trim().length > 0
  );
}

export function normalizeAuthCacheScope(cacheScope) {
  if (typeof cacheScope !== 'string' || cacheScope.trim().length === 0) {
    return 'unauthenticated';
  }
  return `session:${cacheScope.trim()}`;
}

export const showtimeQueryKeys = {
  all: () => ['tv3', 'showtimes'],
  list: (params = {}) => ['tv3', 'showtimes', 'public', 'list', params],
  byMovie: (movieId, params = {}) => ['tv3', 'showtimes', 'public', 'by-movie', movieId, params],
  byCinema: (cinemaId, params = {}) => [
    'tv3',
    'showtimes',
    'public',
    'by-cinema',
    cinemaId,
    params,
  ],
  detail: (showtimeId) => ['tv3', 'showtimes', 'public', 'detail', showtimeId],
  managerList: (params = {}, cacheScope) => [
    'tv3',
    'showtimes',
    normalizeAuthCacheScope(cacheScope),
    'manager-list',
    params,
  ],
  managerCinemas: (cacheScope) => [
    'tv3',
    'showtimes',
    normalizeAuthCacheScope(cacheScope),
    'manager-cinemas',
  ],
  managerRooms: (cinemaId, cacheScope) => [
    'tv3',
    'showtimes',
    normalizeAuthCacheScope(cacheScope),
    'manager-rooms',
    cinemaId,
  ],
  publicCinemas: () => ['tv3', 'showtimes', 'public-cinemas'],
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

export function getVietnamDateOptions(days = 7, baseDate = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const labelOptions = {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  };
  const options = [];
  for (let offset = 0; offset < days; offset++) {
    const dt = new Date(baseDate.getTime() + offset * 24 * 60 * 60 * 1000);
    const value = formatter.format(dt);
    const formatted = formatVietnamDate(dt, labelOptions);
    const label = offset === 0 ? `Hôm nay (${formatted})` : formatted;
    options.push({ value, label });
  }
  return options;
}

export function validateTimeWindow({ date, timeFrom, timeTo }) {
  if ((timeFrom || timeTo) && !date) {
    return 'Vui lòng chọn ngày chiếu trước khi lọc theo khung giờ.';
  }
  if (timeFrom && timeTo && timeFrom >= timeTo) {
    return 'Giờ kết thúc phải lớn hơn giờ bắt đầu trong cùng ngày.';
  }
  return null;
}

export function fetchPublicShowtimes({
  movieId,
  cinemaId,
  date,
  format,
  timeFrom,
  timeTo,
  status = 'on_sale',
  page = 1,
  pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
  sort = 'startAt',
  order = 'asc',
} = {}) {
  return apiRequest(
    `/showtimes${buildQuery({
      movieId: movieId || undefined,
      cinemaId: cinemaId || undefined,
      date: date || undefined,
      format: format || undefined,
      timeFrom: date && timeFrom ? timeFrom : undefined,
      timeTo: date && timeTo ? timeTo : undefined,
      status: status || 'on_sale',
      page,
      pageSize,
      sort,
      order,
    })}`,
  );
}

export function getVietnamDateKey(isoValue) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(isoValue));
}

export function fetchMovieShowtimes(
  movieId,
  {
    cinemaId,
    date,
    format,
    timeFrom,
    timeTo,
    status = 'on_sale',
    page = 1,
    pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
    sort = 'startAt',
    order = 'asc',
  } = {},
) {
  return apiRequest(
    `/movies/${encodeURIComponent(movieId)}/showtimes${buildQuery({
      cinemaId: cinemaId || undefined,
      date: date || undefined,
      format: format || undefined,
      timeFrom: date && timeFrom ? timeFrom : undefined,
      timeTo: date && timeTo ? timeTo : undefined,
      status: status || 'on_sale',
      page,
      pageSize,
      sort,
      order,
    })}`,
  );
}

export function fetchCinemaShowtimes(
  cinemaId,
  {
    movieId,
    date,
    format,
    timeFrom,
    timeTo,
    status = 'on_sale',
    page = 1,
    pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
    sort = 'startAt',
    order = 'asc',
  } = {},
) {
  return apiRequest(
    `/cinemas/${encodeURIComponent(cinemaId)}/showtimes${buildQuery({
      movieId: movieId || undefined,
      date: date || undefined,
      format: format || undefined,
      timeFrom: date && timeFrom ? timeFrom : undefined,
      timeTo: date && timeTo ? timeTo : undefined,
      status: status || 'on_sale',
      page,
      pageSize,
      sort,
      order,
    })}`,
  );
}

export function fetchPublicShowtime(showtimeId) {
  return apiRequest(`/showtimes/${encodeURIComponent(showtimeId)}`);
}

export function fetchPublicCinemasForFilter() {
  return apiRequest('/cinemas?page=1&pageSize=100');
}

// Role-scoped Manager/Admin cinema & room endpoints exposed by TV1 runtime assembly (PR #84).
// Cluster scope is derived strictly on the server from the authenticated actor; never pass clusterIds.
export function fetchManagerCinemas(accessToken, { page = 1, pageSize = 100, status } = {}) {
  return apiRequest(
    `/manager/cinemas${buildQuery({
      page,
      pageSize,
      status: status || undefined,
    })}`,
    { accessToken },
  );
}

export function fetchManagerRooms(
  cinemaId,
  accessToken,
  { page = 1, pageSize = 100, status } = {},
) {
  return apiRequest(
    `/manager/cinemas/${encodeURIComponent(cinemaId)}/rooms${buildQuery({
      page,
      pageSize,
      status: status || undefined,
    })}`,
    { accessToken },
  );
}

// Public cinema rooms helper preserved for backward compatibility; Manager flows MUST use fetchManagerRooms.
export function fetchRoomsByCinema(cinemaId, { accessToken } = {}) {
  return apiRequest(`/cinemas/${encodeURIComponent(cinemaId)}/rooms?page=1&pageSize=100`, {
    accessToken,
  });
}

export function fetchManagerShowtimes(
  {
    movieId,
    cinemaId,
    roomId,
    date,
    format,
    status,
    page = 1,
    pageSize = DEFAULT_SHOWTIME_PAGE_SIZE,
    sort = 'startAt',
    order = 'asc',
  } = {},
  accessToken,
) {
  return apiRequest(
    `/manager/showtimes${buildQuery({
      movieId: movieId || undefined,
      cinemaId: cinemaId || undefined,
      roomId: roomId || undefined,
      date: date || undefined,
      format: format || undefined,
      status: status || undefined,
      page,
      pageSize,
      sort,
      order,
    })}`,
    { accessToken },
  );
}

export function createManagerShowtime(body, accessToken) {
  return apiRequest('/manager/showtimes', { method: 'POST', body, accessToken });
}

export function patchManagerShowtime(showtimeId, body, accessToken) {
  return apiRequest(`/manager/showtimes/${encodeURIComponent(showtimeId)}`, {
    method: 'PATCH',
    body,
    accessToken,
  });
}

export function publishManagerShowtime(showtimeId, accessToken) {
  return apiRequest(`/manager/showtimes/${encodeURIComponent(showtimeId)}/publish`, {
    method: 'POST',
    body: {},
    accessToken,
  });
}
