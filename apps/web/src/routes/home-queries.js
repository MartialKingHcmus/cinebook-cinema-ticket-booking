import { fetchPublicMovies, movieQueryKeys } from '../features/movies/movies.api.js';

export function homeMoviesQuery(status) {
  const options = {
    status,
    pageSize: 50,
    page: 1,
    sort: 'releaseDate',
    order: status === 'coming_soon' ? 'asc' : 'desc',
  };
  return {
    queryKey: movieQueryKeys.list(options),
    queryFn: ({ signal }) => fetchPublicMovies({ ...options, signal }),
    staleTime: 30_000,
  };
}
