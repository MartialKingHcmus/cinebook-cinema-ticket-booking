// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AuthContext } from '../../app/auth-context.js';
import { BookingContext } from './booking-context.js';
import { CheckoutPage } from './CheckoutPage.jsx';

const HOLD_FIXTURE = {
  holdId: '01937650-0000-7000-8000-000000000111',
  holdToken: 'hld_v1.customer-test-token',
  showtimeId: '01937650-0000-7000-8000-000000000222',
  expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
  seatTotalVnd: 95000,
  seatsSnapshot: [{ seatId: 's1', seatCode: 'A01', seatType: 'NORMAL', priceVnd: 95000 }],
  showtime: {
    movieTitle: 'Phim Test Checkout',
    cinemaName: 'Cinebook Central',
    roomName: 'Phòng 01',
    startAt: '2026-12-30T12:30:00.000Z',
  },
};

function renderCheckout({
  accessToken = null,
  sessionScope = null,
  user = null,
  state = {
    activeHold: HOLD_FIXTURE,
    comboQuantities: {},
    checkoutIdempotencyKey: null,
    checkoutRequestFingerprint: null,
  },
  dispatch = vi.fn(),
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
} = {}) {
  return {
    queryClient,
    dispatch,
    ...render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ accessToken, sessionScope, user, setAccessToken: vi.fn() }}>
          <BookingContext.Provider value={{ state, dispatch }}>
            <MemoryRouter initialEntries={['/checkout']}>
              <Routes>
                <Route path="/checkout" element={<CheckoutPage />} />
                <Route path="/payment/result" element={<div>Payment Result</div>} />
              </Routes>
            </MemoryRouter>
          </BookingContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

describe('CheckoutPage authenticated customer information', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('displays read-only full name, email, and phone from profile API for logged-in customer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(JSON.stringify({ data: [], meta: { requestId: 'req-combos' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/users/me')) {
          return new Response(
            JSON.stringify({
              data: {
                id: '01937650-0000-7000-8000-000000000999',
                fullName: 'Nguyễn Văn An',
                email: 'nguyenvanan@example.com',
                phone: '0901234567',
                roles: ['customer'],
                status: 'ACTIVE',
              },
              meta: { requestId: 'req-me' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderCheckout({
      accessToken: 'tok-customer-1',
      sessionScope: 'session-1',
      user: { fullName: 'Nguyễn Văn An', email: 'nguyenvanan@example.com', roles: ['customer'] },
    });

    expect(await screen.findByText('0901234567')).toBeTruthy();
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.getByText('nguyenvanan@example.com')).toBeTruthy();
    expect(screen.queryByLabelText('Họ và tên')).toBeNull();
    expect(screen.queryByLabelText('Email nhận vé QR')).toBeNull();
    expect(screen.queryByLabelText('Số điện thoại')).toBeNull();
    expect(screen.queryByRole('button', { name: /chỉnh sửa/i })).toBeNull();
  });

  it('shows "Chưa cập nhật" when customer phone is missing and wraps long email safely', async () => {
    const longEmail = 'nguyen.thi.anh.tuyet.cinema.customer.very.long.address@example-domain.test';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(JSON.stringify({ data: [], meta: { requestId: 'req-combos' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/users/me')) {
          return new Response(
            JSON.stringify({
              data: {
                id: '01937650-0000-7000-8000-000000000999',
                fullName: 'Nguyễn Thị Ánh Tuyết',
                email: longEmail,
                phone: null,
                roles: ['customer'],
                status: 'ACTIVE',
              },
              meta: { requestId: 'req-me' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderCheckout({
      accessToken: 'tok-customer-2',
      sessionScope: 'session-2',
      user: { fullName: 'Nguyễn Thị Ánh Tuyết', email: longEmail, roles: ['customer'] },
    });

    expect(await screen.findByText('Chưa cập nhật')).toBeTruthy();
    const emailNode = screen.getByText(longEmail);
    expect(emailNode.className).toContain('break-all');
  });

  it('falls back to auth user info, allows retry, and keeps checkout working when profile API fails', async () => {
    let profileCalls = 0;
    let bookingPayload = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'c1', name: 'Combo Bắp Nước', priceVnd: 55000, status: 'ACTIVE' }],
              meta: { requestId: 'req-combos' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/users/me')) {
          profileCalls += 1;
          if (profileCalls <= 2) {
            return new Response(
              JSON.stringify({
                error: { code: 'INTERNAL_ERROR', message: 'Temporary error', requestId: 'r1' },
              }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              data: {
                id: 'u1',
                fullName: 'Khách Thành Viên',
                email: 'member@example.com',
                phone: '0987654321',
                roles: ['customer'],
                status: 'ACTIVE',
              },
              meta: { requestId: 'req-me-2' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/bookings') && init?.method === 'POST') {
          bookingPayload = JSON.parse(init.body);
          return new Response(
            JSON.stringify({
              data: {
                bookingCode: 'CBK1234567',
                payment: { paymentUrl: '/payment/result?bookingCode=CBK1234567' },
              },
              meta: { requestId: 'req-book' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderCheckout({
      accessToken: 'tok-customer-3',
      sessionScope: 'session-3',
      user: { fullName: 'Khách Thành Viên', email: 'member@example.com', roles: ['customer'] },
      state: {
        activeHold: HOLD_FIXTURE,
        comboQuantities: { c1: 1 },
        checkoutIdempotencyKey: null,
        checkoutRequestFingerprint: null,
      },
    });

    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Khách Thành Viên')).toBeTruthy();
    expect(screen.getByText('member@example.com')).toBeTruthy();
    expect(screen.getByText(/Còn \d{2}:\d{2}/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('0987654321')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Thanh toán/i }));
    await waitFor(() => expect(bookingPayload).not.toBeNull());
    expect(bookingPayload.contact).toBeUndefined();
    expect(bookingPayload.guestName).toBeUndefined();
    expect(bookingPayload.guestEmail).toBeUndefined();
    expect(bookingPayload.guestPhone).toBeUndefined();
    expect(bookingPayload.comboItems).toEqual([{ comboId: 'c1', quantity: 1 }]);
    expect(bookingPayload.acceptedTotalVnd).toBe(150000);
  });

  it('allows submitting checkout even when /users/me stays failing', async () => {
    let bookingPayload = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'c1', name: 'Combo Bắp Nước', priceVnd: 55000, status: 'ACTIVE' }],
              meta: { requestId: 'req-combos' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/users/me')) {
          return new Response(
            JSON.stringify({
              error: { code: 'INTERNAL_ERROR', message: 'Profile down', requestId: 'r-down' },
            }),
            { status: 500, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/bookings') && init?.method === 'POST') {
          bookingPayload = JSON.parse(init.body);
          return new Response(
            JSON.stringify({
              data: {
                bookingCode: 'CBK9998887',
                payment: { paymentUrl: '/payment/result?bookingCode=CBK9998887' },
              },
              meta: { requestId: 'req-book-down' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderCheckout({
      accessToken: 'tok-customer-down',
      sessionScope: 'session-down',
      user: { fullName: 'Khách Dự Phòng', email: 'fallback@example.com', roles: ['customer'] },
      state: {
        activeHold: HOLD_FIXTURE,
        comboQuantities: { c1: 1 },
        checkoutIdempotencyKey: null,
        checkoutRequestFingerprint: null,
      },
    });

    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thanh toán/i }));
    await waitFor(() => expect(bookingPayload).not.toBeNull());
    expect(bookingPayload.contact).toBeUndefined();
    expect(bookingPayload.guestName).toBeUndefined();
    expect(bookingPayload.guestEmail).toBeUndefined();
    expect(bookingPayload.guestPhone).toBeUndefined();
    expect(bookingPayload.acceptedTotalVnd).toBe(150000);
  });

  it('keeps the guest contact form and avoids /users/me when unauthenticated', async () => {
    const fetchMock = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('/bookings/payment-options')) {
        return new Response(
          JSON.stringify({
            data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
            meta: { requestId: 'req-opts' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/combos')) {
        return new Response(JSON.stringify({ data: [], meta: { requestId: 'req-combos' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderCheckout({ accessToken: null, sessionScope: null, user: null });

    expect(screen.getByText('Thông tin nhận vé (Khách)')).toBeTruthy();
    expect(screen.getByLabelText('Họ và tên')).toBeTruthy();
    expect(screen.getByLabelText('Email nhận vé QR')).toBeTruthy();
    expect(screen.getByLabelText('Số điện thoại')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/users/me'))).toBe(false);
  });

  it('isolates cached customer profile when switching sessions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(JSON.stringify({ data: [], meta: { requestId: 'req-combos' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/users/me')) {
          const authHeader = init?.headers?.Authorization || init?.headers?.get?.('Authorization');
          const isSecond = String(authHeader).includes('tok-b');
          return new Response(
            JSON.stringify({
              data: {
                id: isSecond ? 'user-b' : 'user-a',
                fullName: isSecond ? 'Khách B' : 'Khách A',
                email: isSecond ? 'b@example.com' : 'a@example.com',
                phone: isSecond ? '0911111112' : '0911111111',
                roles: ['customer'],
                status: 'ACTIVE',
              },
              meta: { requestId: 'req-me' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderCheckout({
      accessToken: 'tok-a',
      sessionScope: 'scope-a',
      user: { fullName: 'Khách A', email: 'a@example.com', roles: ['customer'] },
      queryClient: sharedClient,
    });
    expect(await screen.findByText('Khách A')).toBeTruthy();
    expect(await screen.findByText('0911111111')).toBeTruthy();
    first.unmount();

    renderCheckout({
      accessToken: 'tok-b',
      sessionScope: 'scope-b',
      user: { fullName: 'Khách B', email: 'b@example.com', roles: ['customer'] },
      queryClient: sharedClient,
    });
    expect(await screen.findByText('Khách B')).toBeTruthy();
    expect(await screen.findByText('0911111112')).toBeTruthy();
    expect(screen.queryByText('Khách A')).toBeNull();
    expect(screen.queryByText('0911111111')).toBeNull();
  });

  it('keeps the hold countdown running while profile request is pending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.includes('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos')) {
          return new Response(JSON.stringify({ data: [], meta: { requestId: 'req-combos' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/users/me')) {
          return new Promise(() => {});
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderCheckout({
      accessToken: 'tok-slow',
      sessionScope: 'scope-slow',
      user: { fullName: 'Khách Đang Tải', email: 'slow@example.com', roles: ['customer'] },
    });

    expect(screen.getByText('Đang tải hồ sơ…')).toBeTruthy();
    expect(screen.getByText('Khách Đang Tải')).toBeTruthy();
    expect(screen.getByText(/Còn \d{2}:\d{2}/)).toBeTruthy();
  });
});
