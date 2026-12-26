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
function page(token = 'test-session', query = 'from=2026-12-01&to=2026-12-31') {
  const client = new QueryClient();
  const tree = (accessToken) => (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={{ accessToken }}>
        <MemoryRouter initialEntries={['/manager/reports?' + query]}>
          <ReportsPage />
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
  const url = '/reports/overview?from=2026-12-01&to=2026-12-31';
  expect(apiRequest).toHaveBeenCalledWith(url, {
    accessToken: 'test-session',
    signal: expect.any(AbortSignal),
    cache: 'no-store',
  });
  fireEvent.change(screen.getByLabelText('Rạp'), { target: { value: id } });
  fireEvent.click(screen.getByText('Xem báo cáo'));
  await waitFor(() =>
    expect(apiRequest).toHaveBeenCalledWith(url + '&cinemaId=' + id, expect.anything()),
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
