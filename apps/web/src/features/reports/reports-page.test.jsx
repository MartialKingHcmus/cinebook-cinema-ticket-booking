// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { apiRequest } from '../../lib/api-client.js';
import { reportsRoute } from './index.js';
import { ReportsPage } from './reports-page.jsx';
vi.mock('../../lib/api-client.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../../app/manager-showtimes-providers.js', () => ({
  listScopedCinemas: async () => ({
    data: [{ id: '55555555-5555-4555-8555-555555555555', name: 'Cinebook A' }],
  }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const id = '55555555-5555-4555-8555-555555555555';
const totals = { sold: 0, revenueVnd: -120000, occupancyPercent: null };
const data = {
  metadata: {
    coreReadAt: '2026-12-01T00:00:00Z',
    paymentConsistency: 'eventual',
    timeZone: 'Asia/Ho_Chi_Minh',
    revenueTime: 'occurredAt',
    attendanceTime: 'startAt',
  },
  totals,
  byCinema: [{ id, label: 'Cinebook A', ...totals }],
  byMovie: [],
  daily: [],
};
function page(token = 'test-session', query = 'from=2026-12-01&to=2026-12-31', widgets = false) {
  const client = new QueryClient();
  const tree = (accessToken) => (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={{ accessToken }}>
        <MemoryRouter initialEntries={['/manager/reports?' + query]}>
          <ReportsPage enableOperationalWidgets={widgets} />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(token));
  return { client, changeSession: (next) => rerender(tree(next)) };
}
it('loads one authorized overview and applies a cinema from the scoped options', async () => {
  expect((await reportsRoute.lazy()).Component).toBe(ReportsPage);
  apiRequest.mockResolvedValue({ data });
  const { client, changeSession } = page();
  await screen.findByRole('rowheader', { name: 'Cinebook A' });
  expect(apiRequest).toHaveBeenCalledTimes(1);
  const url = '/reports/overview';
  expect(apiRequest).toHaveBeenCalledWith(url, {
    accessToken: 'test-session',
    signal: expect.any(AbortSignal),
    cache: 'no-store',
    query: { from: '2026-12-01', to: '2026-12-31' },
  });
  fireEvent.change(screen.getByLabelText('Rạp'), { target: { value: id } });
  fireEvent.click(screen.getByText('Xem báo cáo'));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ query: { from: '2026-12-01', to: '2026-12-31', cinemaId: id } }),
    ),
  );
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ),
  ).not.toContain('test-session');
  changeSession(null);
  expect(screen.queryByText('Cinebook A')).toBeNull();
  expect(apiRequest).toHaveBeenCalledTimes(2);
});
it('rejects an inclusive date range over 31 days before loading any data', () => {
  page('token', 'from=2026-12-01&to=2027-01-01');
  expect(screen.getByText(/tối đa 31 ngày/)).toBeTruthy();
  expect(apiRequest).not.toHaveBeenCalled();
});
it.each([
  [401, /hết hạn/],
  [403, /không có quyền/],
])('handles HTTP %i', async (status, message) => {
  apiRequest.mockRejectedValue({ status });
  page();
  expect(await screen.findByText(message)).toBeTruthy();
});
it('rejects malformed metrics instead of displaying incorrect totals', async () => {
  apiRequest.mockResolvedValue({ data: { ...data, totals: { ...totals, sold: -1 } } });
  page();
  expect(await screen.findByText(/Chưa thể đối soát/)).toBeTruthy();
});

it('refreshes a submitted date range even when the filters are unchanged', async () => {
  apiRequest
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: { ...data, totals: { ...totals, revenueVnd: 230000 } } });
  page();
  await screen.findByRole('rowheader', { name: 'Cinebook A' });
  fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
  expect(await screen.findByText(/230\.000/)).toBeTruthy();
  expect(apiRequest).toHaveBeenCalledTimes(2);
  expect(apiRequest.mock.calls[1][0]).toBe(apiRequest.mock.calls[0][0]);
});

it('shows rate-limit message for HTTP 429 and retries cleanly after HTTP 503', async () => {
  apiRequest.mockRejectedValueOnce({ status: 429 });
  const first = page();
  expect(await screen.findByText(/quá nhiều yêu cầu/i)).toBeTruthy();
  cleanup();

  apiRequest.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({ data });
  page('test-session', 'from=2026-12-01&to=2026-12-31');
  expect(await screen.findByText(/Chưa thể đối soát dữ liệu báo cáo/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByRole('rowheader', { name: 'Cinebook A' })).toBeTruthy();
  expect(apiRequest).toHaveBeenCalledTimes(3);
  expect(first).toBeTruthy();
});

it('renders empty state when manager has no assigned cinemas or no activity in range', async () => {
  apiRequest.mockResolvedValue({
    data: {
      ...data,
      totals: { sold: 0, revenueVnd: 0, occupancyPercent: null },
      byCinema: [],
      byMovie: [],
      daily: [],
    },
  });
  page();
  expect(await screen.findByText('Chưa có dữ liệu trong khoảng ngày này')).toBeTruthy();
  expect(apiRequest).toHaveBeenCalledTimes(1);
});

it('lets Core reject an out-of-scope cinemaId and retains the filter without fallback', async () => {
  const outsideCinemaId = '99999999-9999-4999-8999-999999999999';
  apiRequest.mockImplementation((_url, options) =>
    options.query.cinemaId ? Promise.reject({ status: 404 }) : Promise.resolve({ data }),
  );
  page('manager-session', 'from=2026-12-01&to=2026-12-31&cinemaId=' + outsideCinemaId);
  const cinemaSelect = await screen.findByLabelText('Rạp', { selector: 'select' });
  await screen.findByText('Không tìm thấy dữ liệu trong phạm vi được phép.');
  expect(cinemaSelect.getAttribute('aria-invalid')).toBeNull();
  expect(cinemaSelect.value).toBe(outsideCinemaId);
  expect(cinemaSelect.selectedOptions[0].textContent).toBe('Bộ lọc rạp đã chọn');
  expect(apiRequest).toHaveBeenCalledTimes(2);
  expect(apiRequest).toHaveBeenCalledWith(
    '/reports/overview',
    expect.objectContaining({
      accessToken: 'manager-session',
      cache: 'no-store',
      query: { from: '2026-12-01', to: '2026-12-31', cinemaId: outsideCinemaId },
    }),
  );
});

it('includes bookings beyond the first 100 in operating cash flow', async () => {
  apiRequest.mockImplementation(async (url) => {
    if (url === '/reports/overview') return { data };
    if (!url.startsWith('/manager/bookings?')) return { data: [] };
    const second = url.includes('page=2');
    return {
      data: Array.from({ length: second ? 1 : 100 }, (_, i) => ({
        id: String(second ? 100 : i),
        status: 'CONFIRMED',
        totalVnd: 85000,
      })),
      meta: { page: second ? 2 : 1, totalPages: 2, totalItems: 101 },
    };
  });
  page('test-session', undefined, true);
  expect(await screen.findByText('101 đơn xác nhận')).toBeTruthy();
});
