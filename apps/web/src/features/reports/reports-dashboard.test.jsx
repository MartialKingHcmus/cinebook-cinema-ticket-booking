// @vitest-environment jsdom
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { keepPreviousData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { ReportsDashboard } from './index.js';
afterEach(cleanup);
const row = { id: 'one', label: 'Rạp thử', sold: 4, occupancyPercent: null, revenueVnd: -95000 };
const report = { totals: row, byMovie: [], byCinema: [row], daily: [] };
function page(loadReport, scopeKey = 'session', query = 'from=2026-12-01&to=2026-12-02') {
  return dashboard({ scopeKey, loadReport }, query);
}
function dashboard(initial, query = 'from=2026-12-01&to=2026-12-02') {
  const client = new QueryClient({
    defaultOptions: { queries: { placeholderData: keepPreviousData } },
  });
  const view = (props) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/?' + query]}>
        <ReportsDashboard {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(view(initial));
  return (props) => rerender(view({ ...initial, ...props }));
}
it('shows a negative total and unknown capacity', async () => {
  page(async () => report);
  expect(await screen.findAllByText('Rạp thử')).not.toHaveLength(0);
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
it('accepts the inclusive 31-day maximum', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  page(fn, 'manager', 'from=2026-12-01&to=2026-12-31');
  await screen.findAllByText('Rạp thử');
  expect(fn).toHaveBeenCalledExactlyOnceWith(
    { from: '2026-12-01', to: '2026-12-31' },
    expect.any(AbortSignal),
  );
});
it('rejects an inclusive 32-day range before requesting scoped options or a report', () => {
  const fn = vi.fn();
  page(fn, 'manager', 'from=2026-12-01&to=2027-01-01');
  expect(fn).not.toHaveBeenCalled();
  expect(screen.getByText(/không được vượt quá 31 ngày/)).toBeTruthy();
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
  await screen.findAllByText('Rạp thử');
  expect(fn.mock.calls[0][0]).toEqual({ from: '2026-12-01', to: '2026-12-02' });
});
it('loads only scoped cinema options for a malformed cinema URL value', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  page(fn, 'user', 'cinemaId=invalid&from=2026-10-01&to=2026-10-01');
  await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
  expect(fn.mock.calls[0][0]).toEqual({ from: '2026-10-01', to: '2026-10-01' });
  expect(fn.mock.calls[0][0]).not.toHaveProperty('cinemaId');
});
it('preserves scoped movie and cinema filters on reload', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  const cinemaId = crypto.randomUUID(),
    movieId = crypto.randomUUID();
  dashboard(
    {
      loadReport: fn,
      scopeKey: 'manager',
      cinemas: [{ id: cinemaId, name: 'Rạp trong phạm vi' }],
      movies: [{ id: movieId, name: 'Phim trong phạm vi' }],
    },
    'from=2026-10-01&to=2026-10-01&cinemaId=' + cinemaId + '&movieId=' + movieId,
  );
  await screen.findAllByText('Rạp thử');
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(cinemaId);
  expect(screen.getByRole('combobox', { name: 'Phim' }).value).toBe(movieId);
  expect(fn.mock.calls[0][0]).toMatchObject({ cinemaId, movieId });
});
it('applies changed dates only on submission', async () => {
  const fn = vi.fn().mockResolvedValue(report);
  page(fn);
  await screen.findAllByText('Rạp thử');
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

it.each(['cinemaId', 'movieId'])(
  'keeps an unavailable %s from the URL and waits for explicit correction',
  async (field) => {
    const id = crypto.randomUUID();
    const label = field === 'cinemaId' ? 'Rạp' : 'Phim';
    const loadReport = vi.fn().mockResolvedValue(report);
    dashboard(
      { scopeKey: 'manager', loadReport, cinemas: field === 'cinemaId' ? [] : undefined },
      'from=2026-12-01&to=2026-12-02&' + field + '=' + id,
    );
    const control = screen.getByRole('combobox', { name: label });
    expect(control.value).toBe(id);
    expect(control.selectedOptions[0].textContent).toBe('Lựa chọn hiện không khả dụng');
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(control.getAttribute('aria-describedby')).textContent).toContain(
      label,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
    await waitFor(() => expect(loadReport).toHaveBeenCalledTimes(field === 'cinemaId' ? 0 : 1));
    fireEvent.change(control, { target: { value: '' } });
    expect(loadReport).toHaveBeenCalledTimes(field === 'cinemaId' ? 0 : 1);
    fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
    await screen.findAllByText('Rạp thử');
    expect(loadReport).toHaveBeenCalledTimes(1);
    expect(loadReport.mock.calls.some(([filters]) => filters[field] === id)).toBe(false);
  },
);

it('loads once the option carried by the URL becomes available', async () => {
  const id = crypto.randomUUID();
  const loadReport = vi
    .fn()
    .mockResolvedValueOnce({
      ...report,
      byCinema: [{ id, label: 'Rạp được máy chủ cấp trong phạm vi' }],
    })
    .mockResolvedValueOnce(report);
  dashboard({ scopeKey: 'manager', loadReport }, 'from=2026-12-01&to=2026-12-02&cinemaId=' + id);
  await waitFor(() => expect(loadReport).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(id));
  await waitFor(() => expect(loadReport).toHaveBeenCalledTimes(2));
  expect(loadReport.mock.calls[0][0]).toEqual({ from: '2026-12-01', to: '2026-12-02' });
  expect(loadReport).toHaveBeenLastCalledWith(
    { from: '2026-12-01', to: '2026-12-02', cinemaId: id },
    expect.any(AbortSignal),
  );
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(id);
});

it('preserves and requests a valid cinema filter absent from an empty overview breakdown', async () => {
  const cinemaId = crypto.randomUUID();
  const empty = { ...report, byCinema: [], daily: [], byMovie: [] };
  const loadReport = vi.fn().mockResolvedValue(empty);
  page(loadReport, 'manager', 'from=2026-12-01&to=2026-12-02&cinemaId=' + cinemaId);
  await screen.findByText(/Chưa có dữ liệu/);
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(cinemaId);
  expect(screen.getByRole('combobox', { name: 'Rạp' }).getAttribute('aria-invalid')).toBeNull();
  expect(loadReport).toHaveBeenLastCalledWith(
    { from: '2026-12-01', to: '2026-12-02', cinemaId },
    expect.any(AbortSignal),
  );
  fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '2026-12-03' } });
  fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
  await waitFor(() =>
    expect(loadReport).toHaveBeenLastCalledWith(
      { from: '2026-12-01', to: '2026-12-03', cinemaId },
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(cinemaId);
});

it('keeps an out-of-scope cinema filter on 404 without loading an alternate scope', async () => {
  const cinemaId = crypto.randomUUID();
  const loadReport = vi
    .fn()
    .mockImplementation((filters) =>
      filters.cinemaId
        ? Promise.reject(Object.assign(new Error('Not found'), { status: 404 }))
        : Promise.resolve({ ...report, byCinema: [] }),
    );
  page(loadReport, 'manager', 'from=2026-12-01&to=2026-12-02&cinemaId=' + cinemaId);
  await screen.findByText('Chưa thể đối soát dữ liệu báo cáo.');
  expect(loadReport).toHaveBeenCalledTimes(2);
  expect(loadReport.mock.calls[1][0].cinemaId).toBe(cinemaId);
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(cinemaId);
});

it('discloses independent Core and Payment update times and shows the supplied Core timestamp', async () => {
  const time = '2026-12-20T04:15:00Z';
  page(async () => ({ ...report, metadata: { coreReadAt: time, paymentConsistency: 'eventual' } }));
  expect(
    screen.getByText(/Core và Payment có thể cập nhật ở các thời điểm khác nhau/),
  ).toBeTruthy();
  await screen.findByText(/Core đọc dữ liệu lúc/);
  const timeLabel = document.querySelector('time');
  expect(timeLabel.getAttribute('datetime')).toBe(time);
  expect(timeLabel.textContent).toMatch(/11:15/);
});

it.each([undefined, { coreReadAt: 'invalid' }])(
  'does not display a timestamp absent from the response %o',
  async (metadata) => {
    page(async () => ({ ...report, metadata }));
    await screen.findAllByText('Rạp thử');
    expect(document.querySelector('time')).toBeNull();
  },
);

it('associates an invalid date range with the affected control on submit', async () => {
  const loadReport = vi.fn().mockResolvedValue(report);
  page(loadReport);
  await screen.findAllByText('Rạp thử');
  const to = screen.getByLabelText('Đến ngày');
  fireEvent.change(to, { target: { value: '2026-11-30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Xem báo cáo' }));
  const issue = await screen.findByText('Ngày kết thúc phải từ ngày bắt đầu trở đi.');
  expect(to.getAttribute('aria-invalid')).toBe('true');
  expect(to.getAttribute('aria-describedby')).toBe(issue.id);
  expect(screen.getByLabelText('Từ ngày').getAttribute('aria-invalid')).toBeNull();
  expect(loadReport).toHaveBeenCalledTimes(1);
});

function namedReport(label) {
  return { ...report, byCinema: [{ ...row, label }] };
}

it('ignores a late response from scope A after switching to scope B with the same QueryClient', async () => {
  const pendingA = Promise.withResolvers();
  const pendingB = Promise.withResolvers();
  const loaderA = vi.fn(() => pendingA.promise);
  const loaderB = vi.fn(() => pendingB.promise);
  const update = dashboard({ scopeKey: 'scope-a', loadReport: loaderA });
  await waitFor(() => expect(loaderA).toHaveBeenCalledTimes(1));
  const signal = loaderA.mock.calls[0][1];
  update({ scopeKey: 'scope-b', loadReport: loaderB });
  await waitFor(() => expect(loaderB).toHaveBeenCalledTimes(1));
  expect(signal.aborted).toBe(true);
  await act(async () => pendingA.resolve(namedReport('Dữ liệu của A')));
  expect(screen.queryByText('Dữ liệu của A')).toBeNull();
  await act(async () => pendingB.resolve(namedReport('Dữ liệu của B')));
  expect(await screen.findAllByText('Dữ liệu của B')).not.toHaveLength(0);
  expect(screen.queryByText('Dữ liệu của A')).toBeNull();
});

it('removes already displayed results at a scope change while the new report is pending', async () => {
  const pendingB = Promise.withResolvers();
  const update = dashboard({
    scopeKey: 'scope-a',
    loadReport: async () => namedReport('Dữ liệu của A'),
  });
  await screen.findAllByText('Dữ liệu của A');
  update({ scopeKey: 'scope-b', loadReport: () => pendingB.promise });
  expect(screen.queryByText('Dữ liệu của A')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Đang tải danh sách rạp');
  await act(async () => pendingB.resolve(namedReport('Dữ liệu của B')));
  expect(await screen.findAllByText('Dữ liệu của B')).not.toHaveLength(0);
});

it('hides a pending report on logout even if its loader ignores abort', async () => {
  const pending = Promise.withResolvers();
  const loadReport = vi.fn(() => pending.promise);
  const update = dashboard({ scopeKey: 'scope-a', loadReport });
  await waitFor(() => expect(loadReport).toHaveBeenCalledTimes(1));
  const signal = loadReport.mock.calls[0][1];
  update({ scopeKey: null });
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(namedReport('Báo cáo đến sau logout')));
  expect(screen.queryByText('Báo cáo đến sau logout')).toBeNull();
  expect(screen.getByText('Báo cáo chưa khả dụng trong phiên làm việc này.')).toBeTruthy();
});

it('cancels an in-flight report if its applied option disappears from the scoped options', async () => {
  const id = crypto.randomUUID();
  const pending = Promise.withResolvers();
  const loadReport = vi.fn(() => pending.promise);
  const update = dashboard(
    { scopeKey: 'manager', loadReport, cinemas: [{ id, name: 'Rạp cũ' }] },
    'from=2026-12-01&to=2026-12-02&cinemaId=' + id,
  );
  await waitFor(() => expect(loadReport).toHaveBeenCalledTimes(1));
  const signal = loadReport.mock.calls[0][1];
  update({ cinemas: [{ id: crypto.randomUUID(), name: 'Rạp còn quyền' }] });
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(namedReport('Báo cáo của rạp cũ')));
  expect(screen.queryByText('Báo cáo của rạp cũ')).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Rạp' }).value).toBe(id);
  expect(loadReport).toHaveBeenCalledTimes(1);
});
