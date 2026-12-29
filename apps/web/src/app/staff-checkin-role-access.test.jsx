// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import '../../public/theme-bootstrap.js';
import { AuthContext } from './auth-context.js';
import { AuthRuntimeContext } from '../features/auth/auth-runtime-context.jsx';
import { ThemeProvider } from './theme-provider.jsx';
import { appRoutes } from './route-config.jsx';

vi.mock('../routes/festival-scene.jsx', () => ({ FestivalScene: () => null }));

const SHOWTIME_ID = '11111111-1111-4111-8111-111111111111';

function createApiFetchMock({ expectProtectedCalls = true } = {}) {
  return vi.fn(async (input) => {
    const url = String(input);
    if (url.includes('/auth/google/capabilities')) {
      return new Response(
        JSON.stringify({
          data: { enabled: false, linkEnabled: false, signupEnabled: false },
          meta: { requestId: '11111111-1111-4111-8111-111111111112' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (!expectProtectedCalls) {
      throw new Error(`Unexpected protected fetch: ${url}`);
    }
    if (url.includes('/staff/showtimes/') && url.includes('/attendees')) {
      return new Response(
        JSON.stringify({
          data: [],
          meta: {
            page: 1,
            pageSize: 20,
            totalItems: 0,
            totalPages: 1,
            requestId: '11111111-1111-4111-8111-111111111113',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/showtimes')) {
      return new Response(
        JSON.stringify({
          data: [],
          meta: {
            page: 1,
            pageSize: 20,
            totalItems: 0,
            totalPages: 1,
            requestId: '11111111-1111-4111-8111-111111111114',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        data: [],
        meta: {
          page: 1,
          pageSize: 20,
          totalItems: 0,
          totalPages: 1,
          requestId: '11111111-1111-4111-8111-111111111115',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
}

function mountAuthenticatedRoutes(path, { roles = null, status = 'authenticated' } = {}) {
  const isAuthenticated = Boolean(roles);
  const user = isAuthenticated
    ? {
        id: '01937650-0000-7000-8000-000000000099',
        email: 'actor@example.test',
        fullName: 'Test Actor',
        roles,
        status: 'ACTIVE',
      }
    : null;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider router={router}>
        <AuthContext.Provider
          value={{
            accessToken: isAuthenticated ? 'tok-test' : null,
            sessionScope: isAuthenticated ? 'scope-test' : null,
            user,
            isAuthenticated,
            authStatus: isAuthenticated ? status : 'anonymous',
            setAccessToken: vi.fn(),
            refreshAccessToken: vi.fn(),
            startSession: vi.fn(),
            endSession: vi.fn(),
          }}
        >
          <AuthRuntimeContext.Provider
            value={{
              user,
              accessToken: isAuthenticated ? 'tok-test' : null,
              sessionScope: isAuthenticated ? 'scope-test' : null,
              isAuthenticated,
              status: isAuthenticated ? status : 'anonymous',
            }}
          >
            <RouterProvider router={router} />
          </AuthRuntimeContext.Provider>
        </AuthContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router };
}

describe('Staff Check-in RequireStaff + StaffShell router RBAC integration', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      label: 'staff-only',
      roles: ['staff'],
      expectedArea: 'Nhân viên',
      expectedLink: '/staff/check-ins',
      forbiddenLink: '/manager/reports',
    },
    {
      label: 'manager-only',
      roles: ['manager'],
      expectedArea: 'Quản lý',
      expectedLink: '/manager/reports',
      forbiddenLink: '/admin/users',
    },
    {
      label: 'admin-only',
      roles: ['admin'],
      expectedArea: 'Quản trị',
      expectedLink: '/admin/users',
      forbiddenLink: '/manager/reports',
    },
    {
      label: 'admin + manager (prioritizes admin shell)',
      roles: ['admin', 'manager'],
      expectedArea: 'Quản trị',
      expectedLink: '/admin/users',
      forbiddenLink: '/manager/reports',
    },
  ])(
    'mounts /staff/check-ins and attendees with correct shell and breadcrumb for $label',
    async ({ roles, expectedArea, expectedLink, forbiddenLink }) => {
      const fetchMock = createApiFetchMock({ expectProtectedCalls: true });
      vi.stubGlobal('fetch', fetchMock);

      const { container } = mountAuthenticatedRoutes('/staff/check-ins', { roles });
      expect(
        await screen.findByRole('heading', { name: /Soát vé/i }, { timeout: 5000 }),
      ).toBeTruthy();

      const breadcrumb = screen.getByRole('navigation', { name: 'Đường dẫn' });
      expect(breadcrumb.textContent).toContain(expectedArea);
      expect(breadcrumb.textContent).toContain('Soát vé');

      const sidebar = container.querySelector('aside.cine-sidebar');
      const nav = within(sidebar).getByRole('navigation', { name: 'Menu chính' });
      const links = within(nav)
        .getAllByRole('link')
        .map((el) => el.getAttribute('href'));
      expect(links.filter((href) => href === '/staff/check-ins')).toHaveLength(1);
      expect(links).toContain(expectedLink);
      expect(links).not.toContain(forbiddenLink);

      cleanup();

      mountAuthenticatedRoutes(`/staff/showtimes/${SHOWTIME_ID}/attendees`, { roles });
      expect(
        await screen.findByRole(
          'heading',
          { name: /Khách tham dự suất chiếu/i },
          { timeout: 5000 },
        ),
      ).toBeTruthy();
      expect(screen.getByRole('navigation', { name: 'Đường dẫn' }).textContent).toContain(
        expectedArea,
      );
      await waitFor(() => {
        expect(
          fetchMock.mock.calls.some(([url]) =>
            String(url).includes(`/staff/showtimes/${SHOWTIME_ID}/attendees`),
          ),
        ).toBe(true);
      });
    },
    15_000,
  );

  it('blocks customer on both check-in and attendees routes without calling protected APIs', async () => {
    const fetchMock = createApiFetchMock({ expectProtectedCalls: false });
    vi.stubGlobal('fetch', fetchMock);

    mountAuthenticatedRoutes('/staff/check-ins', { roles: ['customer'] });
    expect(await screen.findByText('Không đủ quyền', {}, { timeout: 5000 })).toBeTruthy();
    cleanup();

    mountAuthenticatedRoutes(`/staff/showtimes/${SHOWTIME_ID}/attendees`, {
      roles: ['customer'],
    });
    expect(await screen.findByText('Không đủ quyền', {}, { timeout: 5000 })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/staff/'))).toBe(false);
  });

  it('redirects guest to /login on both check-in and attendees routes without calling protected APIs', async () => {
    const fetchMock = createApiFetchMock({ expectProtectedCalls: false });
    vi.stubGlobal('fetch', fetchMock);

    mountAuthenticatedRoutes('/staff/check-ins', { roles: null });
    expect(
      await screen.findByRole('heading', { name: 'Đăng nhập' }, { timeout: 5000 }),
    ).toBeTruthy();
    cleanup();

    mountAuthenticatedRoutes(`/staff/showtimes/${SHOWTIME_ID}/attendees`, { roles: null });
    expect(
      await screen.findByRole('heading', { name: 'Đăng nhập' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/staff/'))).toBe(false);
  });
});
