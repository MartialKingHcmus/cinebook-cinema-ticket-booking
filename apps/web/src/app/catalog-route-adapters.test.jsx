// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from './auth-context.js';
import { AdminMoviesRoute, AdminGenresRoute } from './catalog-route-adapters.jsx';

vi.mock('../features/movies/MoviesAdminPage.jsx', () => ({
  MoviesAdminPage: (props) => <output data-testid="movies">{JSON.stringify(props)}</output>,
}));
vi.mock('../features/movies/GenresAdminPage.jsx', () => ({
  GenresAdminPage: (props) => <output data-testid="genres">{JSON.stringify(props)}</output>,
}));
afterEach(cleanup);

it('forwards the current memory token and opaque session scope to both catalog pages', () => {
  const fixture = (session) => (
    <AuthContext.Provider value={session}>
      <AdminMoviesRoute />
      <AdminGenresRoute />
    </AuthContext.Provider>
  );
  const view = render(fixture({ accessToken: 'token-A', sessionScope: 'scope-A' }));
  for (const id of ['movies', 'genres']) {
    expect(JSON.parse(screen.getByTestId(id).textContent)).toEqual({
      accessToken: 'token-A',
      cacheScope: 'scope-A',
    });
  }
  view.rerender(fixture({ accessToken: 'token-B', sessionScope: 'scope-B' }));
  for (const id of ['movies', 'genres']) {
    expect(JSON.parse(screen.getByTestId(id).textContent)).toEqual({
      accessToken: 'token-B',
      cacheScope: 'scope-B',
    });
  }
  view.rerender(fixture({ accessToken: null, sessionScope: null }));
  for (const id of ['movies', 'genres']) {
    expect(JSON.parse(screen.getByTestId(id).textContent)).toEqual({
      accessToken: null,
      cacheScope: null,
    });
  }
});
