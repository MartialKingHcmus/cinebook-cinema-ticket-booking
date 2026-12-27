export { ShowtimeChip } from './ShowtimeChip.jsx';
export { ShowtimesDiscoverySection } from './ShowtimesDiscoverySection.jsx';
export { ShowtimesManagerPage } from './ShowtimesManagerPage.jsx';
export { ShowtimesPage } from './ShowtimesPage.jsx';
export {
  ALL_SHOWTIME_STATUSES,
  DEFAULT_SHOWTIME_PAGE_SIZE,
  PUBLIC_SHOWTIME_STATUSES,
  SHOWTIME_FORMATS,
  SHOWTIME_STATUS_LABELS,
  UNAVAILABLE_REASON_LABELS,
  createManagerShowtime,
  fetchCinemaShowtimes,
  fetchManagerCinemas,
  fetchManagerRooms,
  fetchManagerShowtimes,
  fetchMovieShowtimes,
  fetchPublicCinemasForFilter,
  fetchPublicShowtime,
  fetchPublicShowtimes,
  fetchRoomsByCinema,
  getVietnamDateKey,
  getVietnamDateOptions,
  hasValidShowtimeAuthContext,
  normalizeAuthCacheScope,
  patchManagerShowtime,
  publishManagerShowtime,
  showtimeQueryKeys,
  validateTimeWindow,
} from './showtimes.api.js';

// Lazy route fragments exported for TV1 root router integration (UI.6 / docs/08 §7).
export const showtimeRoutes = [
  {
    path: 'showtimes',
    lazy: async () => ({
      Component: (await import('./ShowtimesPage.jsx')).ShowtimesPage,
    }),
  },
];

export const managerShowtimeRoutes = [
  {
    path: 'showtimes',
    lazy: async () => ({
      Component: (await import('./ShowtimesManagerPage.jsx')).ShowtimesManagerPage,
    }),
  },
];
