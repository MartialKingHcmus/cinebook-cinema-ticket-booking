// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import '../../public/theme-bootstrap.js';
import { ThemeProvider } from './theme-provider.jsx';
import { AppProviders } from './providers.jsx';
import { appRoutes } from './route-config.jsx';

const movieId = '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4';
const detailPath = `/movies/${movieId}`;
const movie = {
  id: movieId,
  title: 'Public movie',
  durationMinutes: 100,
  status: 'now_showing',
  releaseDate: '2026-12-01',
  genres: [],
};
const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (locks) Object.defineProperty(navigator, 'locks', locks);
  else delete navigator.locks;
});

function json(data) {
  return Response.json({
    data,
    meta: {
      requestId: 'req_public_01',
      ...(Array.isArray(data) ? { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 } : {}),
    },
  });
}

function start(initialPath = detailPath) {
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      close() {}
      postMessage() {}
    },
  );
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name, _options, callback) => callback() },
  });
  const refresh = Promise.withResolvers();
  const reads = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      const route = new URL(url).pathname.replace(/^\/api\/v1/, '');
      if (route === '/auth/refresh') return refresh.promise;
      reads.push({ route, auth: new Headers(options?.headers).has('Authorization') });
      if (route === detailPath) return json(movie);
      if (route === '/movies') return json([movie]);
      if (route === '/genres' || route === '/cinemas' || route === '/showtimes') return json([]);
      if (route === `${detailPath}/showtimes`) return json([]);
      throw new Error(`Unexpected public request: ${route}`);
    }),
  );
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialPath] });
  render(
    <StrictMode>
      <ThemeProvider router={router}>
        <AppProviders>
          <RouterProvider router={router} />
        </AppProviders>
      </ThemeProvider>
    </StrictMode>,
  );
  return { refresh, reads };
}

function resolveRefresh(refresh, role) {
  return act(async () => {
    refresh.resolve(
      role === 'anonymous'
        ? Response.json(
            {
              error: { code: 'UNAUTHORIZED', message: 'No session', requestId: 'req_public_01' },
            },
            { status: 401 },
          )
        : json({
            accessToken: 'fixture',
            tokenType: 'Bearer',
            expiresIn: 900,
            user: {
              id: '96d0f13c-3c2e-456e-b6bb-2116ff851af9',
              email: 'user@example.test',
              fullName: 'Test User',
              status: 'ACTIVE',
              roles: [role],
            },
          }),
    );
  });
}

describe('PublicOutlet cold bootstrap query stability', () => {
  it.each(['admin', 'customer', 'anonymous'])(
    'loads /movies/:movieId public reads once during cold %s bootstrap',
    async (role) => {
      const { refresh, reads } = start(detailPath);
      await screen.findByRole('link', { name: 'Phim' });
      await resolveRefresh(refresh, role);
      if (role !== 'anonymous') await screen.findByRole('button', { name: 'Đăng xuất' });
      await screen.findByRole('heading', { level: 1, name: movie.title });
      await waitFor(() =>
        expect(reads.some((r) => r.route === `${detailPath}/showtimes`)).toBe(true),
      );
      expect(reads.every((r) => !r.auth)).toBe(true);
      expect(reads.map((r) => r.route).sort()).toEqual(
        [detailPath, '/cinemas', `${detailPath}/showtimes`].sort(),
      );
    },
  );

  it.each([
    ['/movies', 'Chọn phim cho bạn.', ['/genres', '/movies']],
    ['/showtimes', 'Lịch chiếu theo rạp', ['/cinemas', '/showtimes']],
  ])(
    'loads %s discovery reads once during cold customer bootstrap without bearer token',
    async (routePath, heading, expectedReads) => {
      const { refresh, reads } = start(routePath);
      await screen.findByRole('link', { name: 'Phim' });
      expect(reads).toEqual([]);
      await resolveRefresh(refresh, 'customer');
      await screen.findByRole('button', { name: 'Đăng xuất' });
      await screen.findByRole('heading', { level: 1, name: heading });
      await waitFor(() => expect(reads.length).toBe(expectedReads.length));
      expect(reads.every((r) => !r.auth)).toBe(true);
      expect(reads.map((r) => r.route).sort()).toEqual([...expectedReads].sort());
    },
  );

  it.each(['/movies', '/showtimes'])('shows anonymous %s after failed refresh', async (route) => {
    const { refresh, reads } = start(route);
    await act(async () => {
      refresh.reject(new TypeError('Network unavailable'));
    });
    await waitFor(() => expect(reads.filter((r) => r.route === route)).toHaveLength(1));
    expect(reads.every((r) => !r.auth)).toBe(true);
  });

  it('keeps public detail available even when refresh never settles', async () => {
    start(detailPath);
    await screen.findByRole('heading', { level: 1, name: movie.title }, { timeout: 2500 });
  });
});
