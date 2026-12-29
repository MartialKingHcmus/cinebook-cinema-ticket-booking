// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, createMemoryRouter, RouterProvider } from 'react-router';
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
it('puts only the validated booking reference beside paymentId so continuation survives reload', async () => {
  const paymentId = '123e4567-e89b-42d3-a456-426614174000';
  apiRequest.mockResolvedValue(
    response('PENDING_PAYMENT', {
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      paymentUrl: window.location.origin + '/payment/mock?paymentId=' + paymentId,
    }),
  );
  page();
  const link = await screen.findByRole('link', { name: 'Tiếp tục thanh toán' });
  expect(link.getAttribute('href')).toBe(
    '/payment/mock?paymentId=' + paymentId + '&bookingCode=CBK9F4K2M8',
  );
  expect(link.getAttribute('href')).not.toContain('@');
  expect(link.getAttribute('href')).not.toContain('grant');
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

const path = '/payment/mock?paymentId=01937651-9100-7b3a-9d22-112233445566';
const url = window.location.origin + path;
const nextLink = () => screen.queryByRole('link', { name: 'Tiếp tục thanh toán' });
const future = () => new Date(Date.now() + 60000).toISOString();
it('uses only the Core destination and removes it at expiry without a refresh', async () => {
  vi.useFakeTimers();
  apiRequest.mockResolvedValue(
    response('PENDING_PAYMENT', {
      paymentUrl: url,
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    }),
  );
  page('CBK9F4K2M8&paymentUrl=https://other.example');
  await advance(100);
  expect(nextLink().getAttribute('href')).toBe(path + '&bookingCode=CBK9F4K2M8');
  await advance(900);
  expect(nextLink()).toBeNull();
  expect(apiRequest).toHaveBeenCalledTimes(1);
});
it.each([
  null,
  undefined,
  'javascript:alert(1)',
  '//other.example' + path,
  'https://other.example' + path,
  url.replace('://', '://user@'),
  url.replace('/mock', '/other'),
  url + '#fragment',
  url + '&next=/',
  url + '&paymentId=other',
  url.replace(/paymentId=.*/, 'paymentId=no'),
  path,
])('does not offer a noncanonical continuation %s', async (paymentUrl) => {
  apiRequest.mockResolvedValue(response('PENDING_PAYMENT', { paymentUrl, expiresAt: future() }));
  page('CBK9F4K2M8&paymentUrl=' + encodeURIComponent(url));
  await screen.findByText('Đang chờ thanh toán');
  expect(nextLink()).toBeNull();
});
it.each([
  ['PENDING_PAYMENT', null],
  ['PENDING_PAYMENT', '2020-01-01T00:00:00Z'],
  ['EXPIRED', future()],
  ['CONFIRMED', future()],
])('blocks continuation for %s with expiry %s', async (status, expiresAt) => {
  apiRequest.mockResolvedValue(response(status, { paymentUrl: url, expiresAt }));
  page();
  await screen.findByText('Phim thử');
  expect(nextLink()).toBeNull();
});
it('mounts the lazy route, drops the old booking and aborts in-flight lookup on navigation', async () => {
  const router = createMemoryRouter(routes, {
    initialEntries: ['/payment/result?bookingCode=CBK9F4K2M8'],
  });
  apiRequest
    .mockResolvedValueOnce(response('PENDING_PAYMENT', { paymentUrl: url, expiresAt: future() }))
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue(response('EXPIRED', { bookingCode: 'CBKFINAL' }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText('Tiếp tục thanh toán');
  await act(() => router.navigate('/payment/result?bookingCode=CBKWAIT'));
  expect(nextLink()).toBeNull();
  expect(screen.queryByText('CBK9F4K2M8')).toBeNull();
  const signal = apiRequest.mock.calls[1][1].signal;
  await act(() => router.navigate('/payment/result?bookingCode=CBKFINAL'));
  expect(signal.aborted).toBe(true);
  await screen.findByText('CBKFINAL');
});
it('stops after unmount and checks Core afresh on remount', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const mount = () =>
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/payment/result?bookingCode=CBK9F4K2M8']}>
          <PaymentResult />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  apiRequest.mockResolvedValue(
    response('PENDING_PAYMENT', { paymentUrl: url, expiresAt: future() }),
  );
  const first = mount();
  await advance(100);
  expect(nextLink()).toBeTruthy();
  first.unmount();
  await advance(60000);
  expect(apiRequest).toHaveBeenCalledTimes(1);
  apiRequest.mockResolvedValue(response('CONFIRMED'));
  mount();
  expect(nextLink()).toBeNull();
  await advance(10000);
  expect(screen.getByText('Đặt vé thành công')).toBeTruthy();
  expect(apiRequest).toHaveBeenCalledTimes(2);
});
