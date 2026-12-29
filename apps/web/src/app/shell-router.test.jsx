// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import '../../public/theme-bootstrap.js';
import { ThemeProvider } from './theme-provider.jsx';
import { appRoutes } from './route-config.jsx';
import { AppProviders } from './providers.jsx';
import { BackofficeShell } from './shell.jsx';
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
function mount(routes, path = '/') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <StrictMode>
      <ThemeProvider router={router}>
        <AppProviders initializeAuth={false}>
          <RouterProvider router={router} />
        </AppProviders>
      </ThemeProvider>
    </StrictMode>,
  );
  return router;
}
it('keeps the customer movie navigation active on a movie detail route', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
  mount(appRoutes, '/movies/movie-fixture');
  await waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 5000 });
  expect(screen.getByRole('status')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Phim' }).getAttribute('aria-current')).toBe('page');
});

const PUBLIC_GOOGLE_CAPABILITIES_PATH = '/api/v1/auth/google/capabilities';
const PUBLIC_CAPABILITIES_REQUEST_ID = '11111111-1111-4111-8111-111111111111';

function readFetchRequest(input, init = {}) {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const parsed = new URL(rawUrl, 'http://localhost:3001');
  const method = (
    init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
  ).toUpperCase();
  const headers = new Headers(
    init.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined),
  );
  return { rawUrl, parsed, method, headers };
}

function createPublicCapabilitiesFetchMock() {
  return vi.fn(async (input, init = {}) => {
    const { rawUrl, parsed, method, headers } = readFetchRequest(input, init);
    if (
      method !== 'GET' ||
      parsed.pathname !== PUBLIC_GOOGLE_CAPABILITIES_PATH ||
      parsed.search !== ''
    ) {
      throw new Error(`Unexpected fetch during unauthenticated guard test: ${method} ${rawUrl}`);
    }
    if (headers.has('authorization')) {
      throw new Error(`Unexpected Authorization header on public capabilities request: ${rawUrl}`);
    }
    return new Response(
      JSON.stringify({
        data: { enabled: false, signupEnabled: false, linkingEnabled: false },
        meta: { requestId: PUBLIC_CAPABILITIES_REQUEST_ID },
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-request-id': PUBLIC_CAPABILITIES_REQUEST_ID,
        },
      },
    );
  });
}

function expectOnlyPublicGoogleCapabilities(fetchMock) {
  for (const [input, init = {}] of fetchMock.mock.calls) {
    const { parsed, method, headers } = readFetchRequest(input, init);
    expect(method).toBe('GET');
    expect(parsed.pathname).toBe(PUBLIC_GOOGLE_CAPABILITIES_PATH);
    expect(parsed.search).toBe('');
    expect(headers.has('authorization')).toBe(false);
  }
}

it('requires a real authenticated session for user management without fetching private data', async () => {
  const fetchMock = createPublicCapabilitiesFetchMock();
  vi.stubGlobal('fetch', fetchMock);
  mount(appRoutes, '/admin/users');

  expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
  expectOnlyPublicGoogleCapabilities(fetchMock);
  expect(screen.queryByRole('heading', { name: 'Quản lý người dùng' })).toBeNull();
});

it('registers public movie, showtime, and payment-result routes from the member snapshots', async () => {
  const customer = appRoutes[0].children.find((route) => route.path === '/').children;
  expect(customer.map((route) => (route.index ? 'index' : route.path))).toEqual([
    'index',
    'movies',
    'movies/:movieId',
    'showtimes',
    'payment/result',
    'payment/mock',
    undefined, // One shared BookingLayout for SeatMap and Checkout.
    'bookings',
    'bookings/:bookingCode',
    'tickets/:ticketCode',
    'account/bookings',
    'login',
    'register',
    'auth/google/complete',
    'verify-email',
    'resend-verification',
    'forgot-password',
    'reset-password',
    'profile',
    'change-password',
    ...(import.meta.env.DEV ? ['__dev/shared-ui'] : []),
    '*',
  ]);

  for (const path of ['movies', 'movies/:movieId', 'showtimes', 'payment/result']) {
    const fragment = customer.find((route) => route.path === path);
    expect(typeof (await fragment.lazy()).Component).toBe('function');
  }

  expect(appRoutes[0].children.map((route) => route.path)).toEqual([
    '/',
    'admin',
    'manager',
    'staff',
  ]);
});

it('mounts public member routes under production providers and avoids fetching without a payment code', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));

  mount(appRoutes, '/movies');
  await waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 5000 });
  expect(screen.getByRole('status')).toBeTruthy();
  cleanup();

  const callsAfterMovies = fetch.mock.calls.length;
  mount(appRoutes, '/showtimes');
  await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(callsAfterMovies), {
    timeout: 5000,
  });
  expect(screen.getByRole('status')).toBeTruthy();
  cleanup();

  const callsBeforeInvalidPaymentUrl = fetch.mock.calls.length;
  mount(appRoutes, '/payment/result');
  expect(await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(callsBeforeInvalidPaymentUrl);
});

it('lazy-loads home and exposes active navigation and skip destination', async () => {
  mount(appRoutes);
  expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  expect(screen.getAllByRole('link', { name: 'Trang chủ' })[0].getAttribute('aria-current')).toBe(
    'page',
  );
  expect(screen.getByRole('link', { name: 'Đến nội dung chính' }).getAttribute('href')).toBe(
    '#main-content',
  );
  expect(document.getElementById('main-content').tabIndex).toBe(-1);
  const customerNav = document.querySelector('nav[aria-label="Menu chính"]');
  expect([...customerNav.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(
    expect.arrayContaining(['/', '/movies', '/showtimes', '/bookings']),
  );
  expect(document.querySelector('main a[href="/movies"]')).toBeTruthy();
  expect(document.querySelector('main a[href="/showtimes"]')).toBeTruthy();
});
it('preserves explicit preference and focuses main through protected and unknown transitions', async () => {
  localStorage.setItem('cinebook-theme', 'dark');
  const router = mount(appRoutes);
  await screen.findByRole('heading', { level: 1 });
  await router.navigate('/admin/cinemas');
  expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
  await waitFor(() => expect(document.activeElement.id).toBe('main-content'));
  expect(document.documentElement.dataset.theme).toBe('dark');
  await router.navigate('/unknown');
  expect(
    await screen.findByRole('heading', { name: 'Không tìm thấy trang' }, { timeout: 5000 }),
  ).toBeTruthy();
});
it('keeps the Admin area behind the real Auth guard', async () => {
  mount(appRoutes, '/admin/cinemas');
  expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Tạo rạp|Tạo phòng/ })).toBeNull();
});

it.each([
  '/admin/bookings',
  '/admin/reports',
  '/admin/movies',
  '/admin/genres',
  '/admin/showtimes',
  '/manager/bookings',
  '/manager/showtimes',
])(
  'requires Auth on newly integrated protected route %s without fetching feature data',
  async (path) => {
    const fetchMock = createPublicCapabilitiesFetchMock();
    vi.stubGlobal('fetch', fetchMock);
    mount(appRoutes, path);
    expect(
      await screen.findByRole('heading', { name: 'Đăng nhập' }, { timeout: 5000 }),
    ).toBeTruthy();
    expectOnlyPublicGoogleCapabilities(fetchMock);
  },
);

it.each([
  '/manager/reports',
  '/staff/check-ins',
  '/staff/showtimes/11111111-1111-4111-8111-111111111111/attendees',
])('keeps protected area %s behind its real Auth/role guard', async (path) => {
  mount(appRoutes, path);
  expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Tạo rạp|Tạo phòng/ })).toBeNull();
});
it('shows the root fallback during an initial delayed lazy route load', async () => {
  let release;
  const delayed = new Promise((resolve) => {
    release = resolve;
  });
  const warning = vi.spyOn(console, 'warn');
  mount([
    {
      ...appRoutes[0],
      children: [{ index: true, lazy: () => delayed }],
    },
  ]);
  expect((await screen.findByRole('status')).textContent).toBe('Đang mở trang…');
  expect(document.getElementById('main-content').classList.contains('bg-background')).toBe(true);
  expect(document.getElementById('main-content').classList.contains('text-foreground')).toBe(true);
  expect(screen.queryByRole('heading')).toBeNull();
  release({ Component: () => <h1>Initial route ready</h1> });
  expect(await screen.findByRole('heading', { name: 'Initial route ready' })).toBeTruthy();
  expect(warning.mock.calls.flat().join(' ')).not.toMatch(/No HydrateFallback element provided/);
});

it('announces pending state and recovers from a lazy route failure', async () => {
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  const router = mount([
    {
      ...appRoutes[0],
      children: [
        ...appRoutes[0].children,
        { path: '/slow', loader: () => slow, Component: () => <h1>Loaded</h1> },
        { path: '/fail', lazy: () => Promise.reject(Error('fixture error')) },
      ],
    },
  ]);
  await screen.findByRole('heading', { level: 1 });
  const navigation = router.navigate('/slow');
  expect(await screen.findByText('Đang chuyển trang…')).toBeTruthy();
  release(null);
  await navigation;
  expect(await screen.findByText('Loaded')).toBeTruthy();
  await router.navigate('/fail');
  expect(await screen.findByRole('alert')).toBeTruthy();
  await waitFor(() => expect(document.activeElement.id).toBe('main-content'));
  fireEvent.click(screen.getByRole('link', { name: /V? trang ch?/ }), { button: -1, detail: 0 });
  expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  await waitFor(() => expect(document.activeElement.id).toBe('main-content'));
});
it.each([
  ['admin', 'Rạp chiếu'],
  ['manager', 'Báo cáo'],
  ['staff', 'Soát vé'],
])('keeps %s navigation hidden until Auth/RBAC is verified', async (role, label) => {
  mount([
    {
      Component: () => <BackofficeShell role={role} />,
      children: [
        { path: '*', handle: { breadcrumb: 'Fixture' }, Component: () => <h1>Fixture</h1> },
      ],
    },
  ]);
  expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  expect(screen.queryByRole('link', { name: label })).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Đường dẫn' }).textContent).toContain('Fixture');
});

it('requires Auth for merged booking history without requesting private data', async () => {
  const fetchMock = createPublicCapabilitiesFetchMock();
  vi.stubGlobal('fetch', fetchMock);
  mount(appRoutes, '/account/bookings');
  expect(await screen.findByRole('heading', { name: 'Đăng nhập' }, { timeout: 5000 })).toBeTruthy();
  expectOnlyPublicGoogleCapabilities(fetchMock);
});

it('opens the merged guest ticket proof form without an authenticated ticket request', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  mount(appRoutes, '/tickets/TKABC123');
  expect(await screen.findByRole('heading', { name: 'Xác minh quyền sở hữu vé' })).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});
