// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { AuthContext } from './auth-context.js';
import { ReportsRoute } from './reports-route.jsx';
import { ReportsPage } from '../features/reports/reports-page.jsx';
import { apiRequest } from '../lib/api-client.js';
import { appRoutes } from './route-config.jsx';

vi.mock('../lib/api-client.js', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const cinemaId = '123e4567-e89b-42d3-a456-426614174000';
const totals = { sold: 0, revenueVnd: 0, occupancyPercent: null };
const empty = {
  metadata: {
    coreReadAt: '2026-12-26T12:00:00Z',
    paymentConsistency: 'eventual',
    timeZone: 'Asia/Ho_Chi_Minh',
    revenueTime: 'occurredAt',
    attendanceTime: 'startAt',
  },
  totals,
  byCinema: [],
  byMovie: [],
  daily: [],
};
const optionsResponse = (data) => ({ data, meta: { page: 1, totalPages: 1 } });
const optionCalls = () => apiRequest.mock.calls.filter(([path]) => path === '/manager/cinemas');
const overviewCalls = () => apiRequest.mock.calls.filter(([path]) => path === '/reports/overview');

beforeEach(() => {
  apiRequest.mockImplementation((path) =>
    Promise.resolve(path === '/manager/cinemas' ? optionsResponse([]) : { data: empty }),
  );
});

function mount(query, token = 'memory-A', scope = 'scope-A') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (accessToken, sessionScope) => (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={{ accessToken, sessionScope }}>
        <MemoryRouter initialEntries={['/manager/reports?' + query]}>
          <ReportsRoute />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(token, scope));
  return {
    client,
    changeSession: (accessToken, sessionScope) => rerender(tree(accessToken, sessionScope)),
  };
}

it('reuses the single TV5 Reports page and registers each payment/reports route only once', () => {
  expect(ReportsRoute).toBe(ReportsPage);
  const paths = [];
  function walk(routes, prefix = '') {
    for (const route of routes) {
      const next = (prefix + '/' + (route.path ?? '')).replace(/\/+/g, '/').replace(/\/$/, '');
      if (route.path) paths.push(next);
      if (route.children) walk(route.children, next);
    }
  }
  walk(appRoutes);
  for (const path of ['/payment/mock', '/payment/result', '/manager/reports', '/admin/reports'])
    expect(paths.filter((item) => item === path)).toHaveLength(1);
});

it('loads one overview and a scoped cinema without showtimes for an empty period', async () => {
  apiRequest.mockImplementation((path) =>
    Promise.resolve(
      path === '/manager/cinemas'
        ? optionsResponse([{ id: cinemaId, name: 'Rạp chưa có suất chiếu' }])
        : { data: empty },
    ),
  );
  mount('from=2026-12-01&to=2026-12-31');
  fireEvent.click(await screen.findByRole('combobox', { name: /^Rạp:/ }));
  await screen.findByRole('option', { name: 'Rạp chưa có suất chiếu' });
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(optionCalls()).toHaveLength(1);
  expect(overviewCalls()).toEqual([
    [
      '/reports/overview',
      expect.objectContaining({
        query: { from: '2026-12-01', to: '2026-12-31' },
        cache: 'no-store',
      }),
    ],
  ]);
});

it('rejects a 32-day range before fetching report data', () => {
  mount('from=2026-12-01&to=2027-01-01');
  expect(screen.getByText(/tối đa 31 ngày/)).toBeTruthy();
  expect(overviewCalls()).toHaveLength(0);
});

it('keeps a valid cinema filter across empty periods and date changes', async () => {
  mount('from=2026-12-01&to=2026-12-02&cinemaId=' + cinemaId);
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(screen.getByLabelText('Rạp').value).toBe(cinemaId);
  expect(overviewCalls()).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '2026-12-03' } });
  fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
  await waitFor(() =>
    expect(overviewCalls().at(-1)).toEqual([
      '/reports/overview',
      expect.objectContaining({ query: { from: '2026-12-01', to: '2026-12-03', cinemaId } }),
    ]),
  );
  expect(screen.getByLabelText('Rạp').value).toBe(cinemaId);
});

it('preserves the session cache on token refresh and isolates a later session in the same QueryClient', async () => {
  const { client, changeSession } = mount('from=2026-12-01&to=2026-12-02');
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  const keys = () =>
    client
      .getQueryCache()
      .getAll()
      .filter((q) => q.queryKey[1] !== 'disabled')
      .map((q) => q.queryKey);
  expect(JSON.stringify(keys())).toContain('scope-A');
  changeSession('refreshed-A', 'scope-A');
  expect(overviewCalls()).toHaveLength(1);
  expect(JSON.stringify(keys())).not.toContain('refreshed-A');
  const pending = Promise.withResolvers();
  apiRequest.mockImplementation((path) =>
    path === '/manager/cinemas' ? Promise.resolve(optionsResponse([])) : pending.promise,
  );
  changeSession('memory-B', 'scope-B');
  expect(screen.queryByText('Chưa có dữ liệu trong khoảng ngày này')).toBeNull();
  await waitFor(() => expect(overviewCalls()).toHaveLength(2));
  await act(async () => pending.resolve({ data: empty }));
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(overviewCalls().at(-1)).toEqual([
    '/reports/overview',
    expect.objectContaining({ accessToken: 'memory-B' }),
  ]);
});

it('clears options across sessions and never derives options from report breakdowns', async () => {
  const oldOptions = Promise.withResolvers();
  apiRequest.mockImplementation((path, { accessToken }) => {
    if (path === '/manager/cinemas') {
      if (accessToken === 'memory-A') return oldOptions.promise;
      return Promise.reject({ status: 503 });
    }
    return Promise.resolve({
      data: { ...empty, byCinema: [{ id: cinemaId, label: 'Chỉ có trong báo cáo', ...totals }] },
    });
  });

  const { changeSession } = mount('from=2026-12-01&to=2026-12-02');
  await waitFor(() => expect(optionCalls()).toHaveLength(1));
  const requestFromA = optionCalls()[0][1];
  changeSession('memory-B', 'scope-B');
  await screen.findByText('Chưa tải được danh sách rạp trong phạm vi được phép.');
  expect(requestFromA.signal.aborted).toBe(true);
  await act(async () =>
    oldOptions.resolve(optionsResponse([{ id: cinemaId, name: 'Rạp phiên A' }])),
  );
  expect(screen.queryByRole('option', { name: 'Rạp phiên A' })).toBeNull();
  expect(screen.queryByRole('option', { name: 'Chỉ có trong báo cáo' })).toBeNull();
});
