export { MovieBackdrop } from './MovieBackdrop.jsx';
export { displayMovieDuration } from './movie-presentation.js';
export { GenresAdminPage } from './GenresAdminPage.jsx';
export { MovieCard } from './MovieCard.jsx';
export { MovieDetailPage } from './MovieDetailPage.jsx';
export { MoviesAdminPage } from './MoviesAdminPage.jsx';
export { MovieSearchBox } from './MovieSearchBox.jsx';
export { MoviesCatalogPage } from './MoviesCatalogPage.jsx';
export {
  ADMIN_MOVIE_SORT_FIELDS,
  ALL_MOVIE_STATUSES,
  DEFAULT_MOVIE_PAGE_SIZE,
  DEFAULT_SUGGESTIONS_LIMIT,
  MOVIE_STATUS_LABELS,
  PUBLIC_MOVIE_SORT_FIELDS,
  PUBLIC_MOVIE_STATUSES,
  createAdminGenre,
  createAdminMovie,
  deleteAdminGenre,
  deleteAdminMovie,
  fetchAdminMovie,
  fetchAdminMovies,
  fetchGenres,
  fetchMovieSuggestions,
  fetchPublicMovie,
  fetchPublicMovies,
  hasValidCatalogAuthContext,
  movieQueryKeys,
  normalizeCatalogCacheScope,
  parseMovieFiltersFromSearchParams,
  patchAdminGenre,
  patchAdminMovie,
} from './movies.api.js';

// Lazy route fragments exported for TV1 root router integration (UI.6 / docs/08 §7).
export const movieRoutes = [
  {
    path: 'movies',
    lazy: async () => ({
      Component: (await import('./MoviesCatalogPage.jsx')).MoviesCatalogPage,
    }),
  },
  {
    path: 'movies/:movieId',
    lazy: async () => ({
      Component: (await import('./MovieDetailPage.jsx')).MovieDetailPage,
    }),
  },
];

export const adminMovieRoutes = [
  {
    path: 'movies',
    lazy: async () => ({
      Component: (await import('./MoviesAdminPage.jsx')).MoviesAdminPage,
    }),
  },
  {
    path: 'genres',
    lazy: async () => ({
      Component: (await import('./GenresAdminPage.jsx')).GenresAdminPage,
    }),
  },
];
