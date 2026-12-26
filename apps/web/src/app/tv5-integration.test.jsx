// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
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

it('loads exactly one overview for the inclusive 31-day range and no broader cinema source', async () => {
  apiRequest.mockResolvedValue({ data: empty });
  mount('from=2026-12-01&to=2026-12-31');
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith(
    '/reports/overview',
    expect.objectContaining({ query: { from: '2026-12-01', to: '2026-12-31' }, cache: 'no-store' }),
  );
});

it('rejects a 32-day range before fetching options or report data', () => {
  mount('from=2026-12-01&to=2027-01-01');
  expect(screen.getByText(/tối đa 31 ngày/)).toBeTruthy();
  expect(apiRequest).not.toHaveBeenCalled();
});

it('keeps a valid cinema filter across empty periods and date changes', async () => {
  apiRequest.mockResolvedValue({ data: empty });
  mount('from=2026-12-01&to=2026-12-02&cinemaId=' + cinemaId);
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(screen.getByLabelText('Rạp').value).toBe(cinemaId);
  expect(apiRequest).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '2026-12-03' } });
  fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenLastCalledWith(
      '/reports/overview',
      expect.objectContaining({ query: { from: '2026-12-01', to: '2026-12-03', cinemaId } }),
    ),
  );
  expect(screen.getByLabelText('Rạp').value).toBe(cinemaId);
});

it('preserves the session cache on token refresh and isolates a later session in the same QueryClient', async () => {
  apiRequest.mockResolvedValue({ data: empty });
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
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(keys())).not.toContain('refreshed-A');
  const pending = Promise.withResolvers();
  apiRequest.mockReturnValue(pending.promise);
  changeSession('memory-B', 'scope-B');
  expect(screen.queryByText('Chưa có dữ liệu trong khoảng ngày này')).toBeNull();
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve({ data: empty }));
  await screen.findByText('Chưa có dữ liệu trong khoảng ngày này');
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/reports/overview',
    expect.objectContaining({ accessToken: 'memory-B' }),
  );
});
