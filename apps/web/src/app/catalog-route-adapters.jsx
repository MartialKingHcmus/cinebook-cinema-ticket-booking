import { useAuth } from './auth-context.js';
import { MoviesAdminPage } from '../features/movies/MoviesAdminPage.jsx';
import { GenresAdminPage } from '../features/movies/GenresAdminPage.jsx';

export function AdminMoviesRoute() {
  const { accessToken, sessionScope } = useAuth();
  return <MoviesAdminPage accessToken={accessToken} cacheScope={sessionScope} />;
}

export function AdminGenresRoute() {
  const { accessToken, sessionScope } = useAuth();
  return <GenresAdminPage accessToken={accessToken} cacheScope={sessionScope} />;
}
