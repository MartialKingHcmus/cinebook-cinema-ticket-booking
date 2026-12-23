// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { it, expect, vi, afterEach } from 'vitest';
import { apiRequest } from '../../lib/api-client.js';
import { paymentResultRoute } from './index.js';
vi.mock('../../lib/api-client.js', () => ({ apiRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function page(code = 'CBK9F4K2M8') {
  const Component = paymentResultRoute.Component;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/payment/result?status=CONFIRMED&bookingCode=' + code]}>
        <Component />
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
it('does not call Core for invalid codes', () => {
  page('../');
  expect(apiRequest).not.toHaveBeenCalled();
});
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
