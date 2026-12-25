// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { ReportsDashboard } from './index.js';
afterEach(cleanup);
const row = { id: 'one', label: 'Rạp thử', sold: 4, occupancyPercent: null, revenueVnd: -95000 };
const report = { totals: row, byMovie: [], byCinema: [row], daily: [] };
function page(loadReport, scopeKey = 'session', query = 'from=2026-12-01&to=2026-12-02') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/?' + query]}>
        <ReportsDashboard scopeKey={scopeKey} loadReport={loadReport} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
it('shows a negative total and unknown capacity', async () => {
  page(async () => report);
  expect(await screen.findByText('Rạp thử')).toBeTruthy();
  expect(screen.getAllByText('Chưa xác định')).toHaveLength(2);
  expect(screen.getAllByText(/-95\.000/)).toHaveLength(2);
});
it('does not fetch outside a session', () => {
  const fn = vi.fn();
  page(fn, null);
  expect(fn).not.toHaveBeenCalled();
});
it('rejects reversed dates in URLs', () => {
  const fn = vi.fn();
  page(fn, 'session', 'from=2026-12-02&to=2026-12-01');
  expect(fn).not.toHaveBeenCalled();
});
it('distinguishes empty data from failed reconciliation', async () => {
  const fn = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue({ ...report, byCinema: [] });
  page(fn);
  fireEvent.click(await screen.findByText('Thử lại'));
  expect(await screen.findByText(/Chưa có dữ liệu/)).toBeTruthy();
});
it('submits URL dates without injecting empty UUIDs or scope', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  page(fn);
  await screen.findByText('Rạp thử');
  expect(fn.mock.calls[0][0]).toEqual({ from: '2026-12-01', to: '2026-12-02' });
});
it('blocks malformed cinema filters', () => {
  const fn = vi.fn();
  page(fn, 'user', 'cinemaId=invalid&from=2026-10-01&to=2026-10-01');
  expect(fn).not.toHaveBeenCalled();
});
it('preserves scoped movie and cinema filters on reload', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  const cinemaId = crypto.randomUUID(),
    movieId = crypto.randomUUID();
  page(fn, 'manager', 'from=2026-10-01&to=2026-10-01&cinemaId=' + cinemaId + '&movieId=' + movieId);
  await screen.findByText('Rạp thử');
  expect(fn.mock.calls[0][0]).toMatchObject({ cinemaId, movieId });
});
it('applies changed dates only on submission', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  page(fn);
  await screen.findByText('Rạp thử');
  fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '2026-12-25' } });
  expect(fn).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Xem báo cáo'));
  await waitFor(() => expect(fn.mock.calls.at(-1)[0].to).toBe('2026-12-25'));
});
it('shows sparse transaction and attendance dates with independent metrics', async () => {
  page(async () => ({
    ...report,
    daily: [
      { day: '2026-12-01', sold: 0, occupancyPercent: null, revenueVnd: -95000 },
      { day: '2026-12-03', sold: 4, occupancyPercent: 50, revenueVnd: 0 },
    ],
  }));
  const summary = await screen.findByText('Xem số liệu từng ngày');
  fireEvent.click(summary);
  const daily = screen.getByRole('table', { name: 'Số liệu theo ngày, giờ Việt Nam' });
  const { getByRole, queryByRole, getAllByRole } = within(daily);
  expect(getByRole('columnheader', { name: 'Doanh thu theo ngày giao dịch' })).toBeTruthy();
  expect(getByRole('columnheader', { name: 'Vé bán theo ngày chiếu' })).toBeTruthy();
  const [, refund, attendance] = getAllByRole('row');
  expect(within(refund).getByText(/-95\.000/)).toBeTruthy();
  expect(within(refund).getByText('Chưa xác định')).toBeTruthy();
  expect(within(attendance).getByText('4')).toBeTruthy();
  expect(within(attendance).getByText('50%')).toBeTruthy();
  expect(queryByRole('rowheader', { name: '2026-12-02' })).toBeNull();
});
