// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { apiRequest } from '../../lib/api-client.js';
import { routes } from './index.js';
import { PaymentResult } from './payment-result.jsx';
vi.mock('../../lib/api-client.js', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
function page(code = 'CBK9F4K2M8') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/payment/result?status=CONFIRMED&bookingCode=' + code]}>
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function response(status, extra = {}) {
  return {
    data: {
      status,
      bookingCode: 'CBK9F4K2M8',
      refundStatus: 'NONE',
      totalVnd: 95000,
      seats: [{ seatCode: 'F05' }],
      showtime: {
        movieTitle: 'Phim thử',
        cinemaName: 'Rạp A',
        roomName: '01',
        startAt: '2026-11-29T13:00:00Z',
      },
      ...extra,
    },
  };
}
it.each([
  ['CONFIRMED', 'Đặt vé thành công'],
  ['PENDING_PAYMENT', 'Đang chờ thanh toán'],
  ['EXPIRED', 'Đã hết thời gian giữ ghế'],
  ['PAYMENT_FAILED', 'Thanh toán chưa thành công'],
  ['CANCELLED', 'Đơn đã hủy'],
])('uses Core for %s', async (status, text) => {
  apiRequest.mockResolvedValue(response(status, { qrToken: 'hidden-value' }));
  page();
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.queryByText('hidden-value')).toBeNull();
  expect(apiRequest.mock.calls[0][0]).toBe('/bookings/CBK9F4K2M8');
});
it('exports a lazy relative route for the customer shell', async () => {
  expect(routes[0].path).toBe('payment/result');
  expect((await routes[0].lazy()).Component).toBe(PaymentResult);
});
it.each(['../', '', 'CBK123', 'CBK12345678901234', 'CBK1234&bookingCode=CBK5678'])(
  'does not call Core for invalid code %s',
  (code) => {
    page(code);
    expect(screen.getByText('Thiếu mã đặt chỗ hợp lệ')).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalled();
  },
);
it('normalizes the code like Core and shows a safe 404 with recovery', async () => {
  apiRequest.mockRejectedValue({ status: 404, message: 'internal detail' });
  page('%20cbk1234%20');
  expect(screen.getByText('Đang kiểm tra đơn vé…')).toBeTruthy();
  expect(await screen.findByText('Không tìm thấy đơn vé.')).toBeTruthy();
  expect(screen.queryByText('internal detail')).toBeNull();
  expect(apiRequest).toHaveBeenCalledWith(
    '/bookings/CBK1234',
    expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
  );
  expect(screen.getByRole('link').getAttribute('href')).toBe('/');
});
it.each([{ totalVnd: 0 }, { status: 'PAID' }, { showtime: null }])(
  'rejects malformed success responses %o',
  async (extra) => {
    apiRequest.mockResolvedValue(response('CONFIRMED', extra));
    page();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Đặt vé thành công')).toBeNull();
  },
);
it.each([
  ['FAILED', 'Hoàn tiền chưa thành công'],
  ['SUCCEEDED', 'Đã hoàn tiền'],
  ['MANUAL_REVIEW', 'Khoản hoàn đang được đối soát'],
])('shows refund status %s', async (refundStatus, text) => {
  apiRequest.mockResolvedValue(response('EXPIRED', { refundStatus }));
  page();
  expect(await screen.findByText(text)).toBeTruthy();
});
async function advance(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
it('bounds automatic checks and still permits manual recovery', async () => {
  vi.useFakeTimers();
  apiRequest.mockResolvedValue(response('PENDING_PAYMENT'));
  page();
  await advance(100);
  await advance(90000);
  expect(apiRequest).toHaveBeenCalledTimes(12);
  apiRequest.mockResolvedValue(response('CONFIRMED'));
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại' }));
  await advance(100);
  expect(screen.getByText('Đặt vé thành công')).toBeTruthy();
  expect(apiRequest).toHaveBeenCalledTimes(13);
});
it.each([true, false])(
  'stops polling on a terminal refund or rate limit (limited=%s)',
  async (limited) => {
    vi.useFakeTimers();
    apiRequest.mockResolvedValueOnce(response('EXPIRED', { refundStatus: 'PENDING' }));
    if (limited) apiRequest.mockRejectedValue({ status: 429 });
    else apiRequest.mockResolvedValue(response('EXPIRED', { refundStatus: 'SUCCEEDED' }));
    page();
    await advance(100);
    await advance(30000);
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(limited ? screen.getByRole('alert') : screen.getByText('Đã hoàn tiền')).toBeTruthy();
  },
);
it('refuses another booking', async () => {
  apiRequest.mockResolvedValue(response('CONFIRMED', { bookingCode: 'CBKOTHER' }));
  page();
  expect(await screen.findByRole('alert')).toBeTruthy();
});
it('allows an explicit retry after rate limiting', async () => {
  apiRequest
    .mockRejectedValueOnce({ status: 429 })
    .mockResolvedValue(response('EXPIRED', { refundStatus: 'PENDING' }));
  page();
  fireEvent.click(await screen.findByText('Thử lại'));
  expect(await screen.findByText('Đang xử lý hoàn tiền')).toBeTruthy();
});
