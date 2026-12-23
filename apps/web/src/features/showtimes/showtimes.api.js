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
  MOVIE_NOT_PUBLIC: 'Phim ngừng chiếu',
  SHOWTIME_COMPLETED: 'Đã kết thúc',
  SHOWTIME_STARTED: 'Đã bắt đầu chiếu',
  SHOWTIME_NOT_ON_SALE: 'Chưa mở bán',
};

export function getShowtimeAuthScope(accessToken) {
  if (!accessToken || typeof accessToken !== 'string') return 'public';
  let hash = 0x811c9dc5;
  for (let i = 0; i < accessToken.length; i += 1) {
    hash ^= accessToken.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `auth:${(hash >>> 0).toString(16)}`;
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
  managerList: (params = {}, accessToken) => [
    'tv3',
    'showtimes',
    getShowtimeAuthScope(accessToken),
    'manager-list',
    params,
  ],
  publicCinemas: () => ['tv3', 'showtimes', 'public-cinemas'],
  cinemaRooms: (cinemaId) => ['tv3', 'showtimes', 'cinema-rooms', cinemaId],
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
  const labelFormatter = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  });
  const options = [];
  for (let offset = 0; offset < days; offset++) {
    const dt = new Date(baseDate.getTime() + offset * 24 * 60 * 60 * 1000);
    const value = formatter.format(dt);
    const label =
      offset === 0 ? `Hôm nay (${labelFormatter.format(dt)})` : labelFormatter.format(dt);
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

export function fetchMovieShowtimes(
  movieId,
  {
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

export function fetchRoomsByCinema(cinemaId) {
  return apiRequest(`/cinemas/${encodeURIComponent(cinemaId)}/rooms?page=1&pageSize=100`);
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
