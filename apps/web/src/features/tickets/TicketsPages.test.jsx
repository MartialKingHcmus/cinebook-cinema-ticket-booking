// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { getSafePaymentContinuation } from './tickets.api.js';
import { MyBookingsPage } from './MyBookingsPage.jsx';
import { TicketDetailPage } from './TicketDetailPage.jsx';

const TEST_REQUEST_ID = '123e4567-e89b-42d3-a456-426614174000';

function canonicalApiResponse(payload, status = 200) {
  let body;
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'data')) {
    body = {
      ...payload,
      meta: { ...(payload.meta ?? {}), requestId: TEST_REQUEST_ID },
    };
  } else if (payload?.error && typeof payload.error === 'object') {
    body = { error: { ...payload.error, requestId: TEST_REQUEST_ID } };
  } else {
    throw new TypeError('Tickets fixture must use a canonical API envelope.');
  }

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': TEST_REQUEST_ID,
    },
  });
}

async function normalizeApiFixture(fixture) {
  if (fixture instanceof Response) {
    try {
      return canonicalApiResponse(await fixture.clone().json(), fixture.status);
    } catch {
      return fixture;
    }
  }

  if (!fixture || typeof fixture.json !== 'function') {
    throw new TypeError('Tickets fetch fixture must provide a JSON payload.');
  }
  return canonicalApiResponse(await fixture.json(), fixture.status ?? 200);
}

function mockApiFetch(implementation) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    return normalizeApiFixture(await implementation(...args));
  });
}

function requestHeader(options, name) {
  const headers = options?.headers;
  if (typeof headers?.get === 'function') return headers.get(name);
  return headers?.[name] ?? headers?.[name.toLowerCase()];
}

function renderWithProviders(routes, { initialEntry, accessToken = null } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const router = createMemoryRouter(routes, { initialEntries: [initialEntry] });

  return render(
    <AuthContext.Provider value={{ accessToken, setAccessToken: vi.fn() }}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

describe('TV4 tickets & customer history UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('prompts login on /account/bookings without calling API when unauthenticated', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderWithProviders([{ path: '/account/bookings', Component: MyBookingsPage }], {
      initialEntry: '/account/bookings',
      accessToken: null,
    });

    expect(screen.getByText(/Đăng nhập để xem lịch sử đơn đặt vé/i)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('loads filtered customer booking history and updates query params', async () => {
    const fetchSpy = mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            bookingId: '11111111-1111-4111-8111-111111111111',
            bookingCode: 'CBK9F4K2M8',
            status: 'CONFIRMED',
            refundStatus: 'NONE',
            paymentUrl: null,
            movieTitle: 'Địa Đạo: Mặt Trời Trong Bóng Tối',
            cinemaName: 'Cinebook Quận 1',
            roomName: 'Phòng 02',
            showtimeStartAt: '2026-12-26T12:30:00.000Z',
            seatCodes: ['C5', 'C6'],
            totalVnd: 220000,
            createdAt: '2026-12-25T10:00:00.000Z',
          },
        ],
        meta: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
      }),
    }));

    renderWithProviders([{ path: '/account/bookings', Component: MyBookingsPage }], {
      initialEntry: '/account/bookings?status=CONFIRMED&sort=showtimeStartAt&order=asc',
      accessToken: 'jwt-customer-token',
    });

    await waitFor(() => {
      expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
    });

    expect(screen.getByText('Địa Đạo: Mặt Trời Trong Bóng Tối')).toBeTruthy();
    expect(screen.getByText('C5, C6')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toContain('/users/me/bookings?');
    expect(url).toContain('status=CONFIRMED');
    expect(url).toContain('sort=showtimeStartAt');
    expect(url).toContain('order=asc');
    expect(requestHeader(options, 'Authorization')).toBe('Bearer jwt-customer-token');
  });

  it('displays customer ticket QR in memory only without persistent storage', async () => {
    mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: {
          ticketCode: 'TK9F4K2M8A',
          bookingCode: 'CBK9F4K2M8',
          status: 'VALID',
          seatCode: 'C5',
          seatType: 'VIP',
          qrToken: 'qr_ephemeral_signed_token_001',
          showtime: {
            movieTitle: 'Mưa Đỏ',
            cinemaName: 'Cinebook Bình Thạnh',
            roomName: 'Phòng 01',
            startAt: '2026-12-27T13:00:00.000Z',
          },
          checkedInAt: null,
        },
      }),
    }));

    renderWithProviders([{ path: '/tickets/:ticketCode', Component: TicketDetailPage }], {
      initialEntry: '/tickets/TK9F4K2M8A',
      accessToken: 'jwt-customer-token',
    });

    await waitFor(() => {
      expect(screen.getByTestId('ticket-qr-token').textContent).toBe(
        'qr_ephemeral_signed_token_001',
      );
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('verifies guest ticket via POST JSON body (never query string) and handles 503 QR outage', async () => {
    let responseIndex = 0;
    const responseFixtures = [
      {
        ok: false,
        status: 503,
        json: async () => ({
          error: { code: 'QR_SIGNING_UNAVAILABLE', message: 'Signing unavailable' },
        }),
      },
      {
        ok: true,
        json: async () => ({
          data: {
            ticketCode: 'TKABC12345',
            bookingCode: 'CBKABC1234',
            status: 'VALID',
            seatCode: 'A1',
            seatType: 'NORMAL',
            qrToken: 'qr_guest_memory_token',
            showtime: {
              movieTitle: 'Mai',
              cinemaName: 'Cinebook Thủ Đức',
              roomName: 'Phòng 03',
              startAt: '2026-12-28T11:00:00.000Z',
            },
            checkedInAt: null,
          },
        }),
      },
    ];
    const fetchSpy = mockApiFetch(async () => responseFixtures[responseIndex++]);

    renderWithProviders([{ path: '/tickets/:ticketCode', Component: TicketDetailPage }], {
      initialEntry: '/tickets/TKABC12345',
      accessToken: null,
    });

    fireEvent.change(screen.getByLabelText(/Mã đơn đặt vé/i), {
      target: { value: 'cbkabc1234' },
    });
    fireEvent.change(screen.getByLabelText(/Email đặt vé/i), {
      target: { value: 'Guest@Example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Mở vé & mã QR/i }));

    await waitFor(() => {
      expect(screen.getByText(/Hệ thống cấp mã QR tạm thời gián đoạn/i)).toBeTruthy();
    });

    const [firstUrl, firstOptions] = fetchSpy.mock.calls[0];
    expect(firstUrl).toMatch(/\/tickets\/TKABC12345\/access$/);
    expect(firstUrl).not.toContain('?');
    expect(firstOptions.method).toBe('POST');
    expect(JSON.parse(firstOptions.body)).toEqual({
      bookingCode: 'CBKABC1234',
      email: 'guest@example.com',
    });

    fireEvent.click(screen.getByRole('button', { name: /Mở vé & mã QR/i }));

    await waitFor(() => {
      expect(screen.getByTestId('ticket-qr-token').textContent).toBe('qr_guest_memory_token');
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('ignores stale guest ticket A response after navigating to ticket B and resets form', async () => {
    let resolveTicketA;
    const promiseA = new Promise((resolve) => {
      resolveTicketA = resolve;
    });

    mockApiFetch((url) => {
      if (url.includes('/tickets/TKAAAA1111/access')) {
        return promiseA;
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const router = createMemoryRouter(
      [{ path: '/tickets/:ticketCode', Component: TicketDetailPage }],
      {
        initialEntries: ['/tickets/TKAAAA1111'],
      },
    );

    render(
      <AuthContext.Provider value={{ accessToken: null, setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText(/Mã đơn đặt vé/i), {
      target: { value: 'CBKAAAA111' },
    });
    fireEvent.change(screen.getByLabelText(/Email đặt vé/i), {
      target: { value: 'alice@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Mở vé & mã QR/i }));

    // Navigate to ticket B before ticket A resolves.
    await router.navigate('/tickets/TKBBBB2222');

    await waitFor(() => {
      expect(screen.getByText(/Chi tiết vé TKBBBB2222/i)).toBeTruthy();
    });
    expect(screen.getByLabelText(/Mã đơn đặt vé/i).value).toBe('');
    expect(screen.getByLabelText(/Email đặt vé/i).value).toBe('');

    // Resolve ticket A late — QR token A MUST NOT appear on ticket B.
    resolveTicketA({
      ok: true,
      json: async () => ({
        data: {
          ticketCode: 'TKAAAA1111',
          bookingCode: 'CBKAAAA111',
          status: 'VALID',
          seatCode: 'B1',
          seatType: 'NORMAL',
          qrToken: 'qr_stale_ticket_a_secret',
          showtime: {
            movieTitle: 'Phim A',
            cinemaName: 'Cinebook A',
            roomName: 'Phòng A',
            startAt: '2026-12-28T11:00:00.000Z',
          },
          checkedInAt: null,
        },
      }),
    });

    await waitFor(() => {
      expect(screen.getByText(/Chi tiết vé TKBBBB2222/i)).toBeTruthy();
    });
    expect(screen.queryByTestId('ticket-qr-token')).toBeNull();
    expect(screen.queryByText(/qr_stale_ticket_a_secret/i)).toBeNull();
  });

  it('validates paymentUrl strictly against same-origin /payment/mock and valid UUID paymentId', () => {
    const validId = '01937651-9100-7b3a-9d22-112233445566';
    const origin = window.location.origin;

    expect(
      getSafePaymentContinuation(`${origin}/payment/mock?paymentId=${validId}&extra=ignored#frag`),
    ).toBe(`/payment/mock?paymentId=${validId}`);

    expect(
      getSafePaymentContinuation(`https://evil.example/payment/mock?paymentId=${validId}`),
    ).toBeNull();
    expect(
      getSafePaymentContinuation(
        `${origin.replace('://', '://user:pass@')}/payment/mock?paymentId=${validId}`,
      ),
    ).toBeNull();
    expect(
      getSafePaymentContinuation(
        `${origin}/payment/mock?paymentId=${validId}&paymentId=${validId}`,
      ),
    ).toBeNull();
    expect(getSafePaymentContinuation(`${origin}/other/path?paymentId=${validId}`)).toBeNull();
    expect(getSafePaymentContinuation(`${origin}/payment/mock?paymentId=not-a-uuid`)).toBeNull();
    expect(getSafePaymentContinuation(`${origin}/payment/mock`)).toBeNull();
    expect(getSafePaymentContinuation('/payment/result?bookingCode=CBK12345')).toBeNull();
    expect(getSafePaymentContinuation('javascript:alert(1)')).toBeNull();
  });

  it('renders payment continuation link only for canonical same-origin /payment/mock URLs', async () => {
    const validId = '01937651-9100-7b3a-9d22-112233445566';
    const origin = window.location.origin;

    mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            bookingId: '11111111-1111-4111-8111-111111111111',
            bookingCode: 'CBKVALID01',
            status: 'PENDING_PAYMENT',
            refundStatus: 'NONE',
            paymentUrl: `${origin}/payment/mock?paymentId=${validId}&ignored=1`,
            movieTitle: 'Phim Hợp Lệ',
            cinemaName: 'Cinebook Q1',
            roomName: 'Phòng 01',
            showtimeStartAt: '2026-12-26T12:30:00.000Z',
            seatCodes: ['A1'],
            totalVnd: 100000,
            createdAt: '2026-12-25T10:00:00.000Z',
          },
          {
            bookingId: '22222222-2222-4222-8222-222222222222',
            bookingCode: 'CBKEVIL002',
            status: 'PENDING_PAYMENT',
            refundStatus: 'NONE',
            paymentUrl: `https://evil.example/payment/mock?paymentId=${validId}`,
            movieTitle: 'Phim Ngoài Origin',
            cinemaName: 'Cinebook Q1',
            roomName: 'Phòng 02',
            showtimeStartAt: '2026-12-26T14:30:00.000Z',
            seatCodes: ['A2'],
            totalVnd: 100000,
            createdAt: '2026-12-25T10:05:00.000Z',
          },
          {
            bookingId: '33333333-3333-4333-8333-333333333333',
            bookingCode: 'CBKPATH003',
            status: 'PENDING_PAYMENT',
            refundStatus: 'NONE',
            paymentUrl: `${origin}/wrong/path?paymentId=${validId}`,
            movieTitle: 'Phim Sai Đường Dẫn',
            cinemaName: 'Cinebook Q1',
            roomName: 'Phòng 03',
            showtimeStartAt: '2026-12-26T16:30:00.000Z',
            seatCodes: ['A3'],
            totalVnd: 100000,
            createdAt: '2026-12-25T10:10:00.000Z',
          },
        ],
        meta: { page: 1, pageSize: 10, totalItems: 3, totalPages: 1 },
      }),
    }));

    renderWithProviders([{ path: '/account/bookings', Component: MyBookingsPage }], {
      initialEntry: '/account/bookings',
      accessToken: 'jwt-customer-token',
    });

    await waitFor(() => {
      expect(screen.getByText('CBKVALID01')).toBeTruthy();
    });

    const continueLinks = screen.getAllByRole('link', { name: /Thanh toán tiếp/i });
    expect(continueLinks).toHaveLength(1);
    expect(continueLinks[0].getAttribute('href')).toBe(
      `/payment/mock?paymentId=${validId}&bookingCode=CBKVALID01`,
    );
    expect(continueLinks[0].getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('isolates MyBookingsPage cache across user A -> logout -> user B without putting tokens in queryKey', async () => {
    let resolveUserB;
    const promiseUserB = new Promise((resolve) => {
      resolveUserB = resolve;
    });

    const fetchSpy = mockApiFetch((_url, options) => {
      if (requestHeader(options, 'Authorization') === 'Bearer jwt-user-a') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: [
              {
                bookingId: 'aaaa1111-1111-4111-8111-111111111111',
                bookingCode: 'CBKUSERA01',
                status: 'CONFIRMED',
                refundStatus: 'NONE',
                paymentUrl: null,
                movieTitle: 'Phim Riêng Của A',
                cinemaName: 'Cinebook Q1',
                roomName: 'Phòng 01',
                showtimeStartAt: '2026-12-26T12:30:00.000Z',
                seatCodes: ['A1'],
                totalVnd: 100000,
                createdAt: '2026-12-25T10:00:00.000Z',
              },
            ],
            meta: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
          }),
        });
      }
      return promiseUserB;
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const router = createMemoryRouter([{ path: '/account/bookings', Component: MyBookingsPage }], {
      initialEntries: ['/account/bookings?status=CONFIRMED'],
    });

    const { rerender } = render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-user-a',
          user: { id: 'user-a', roles: ['customer'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('CBKUSERA01')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Logout
    rerender(
      <AuthContext.Provider value={{ accessToken: null, user: null, setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(screen.queryByText('CBKUSERA01')).toBeNull();
    expect(screen.getByText(/Đăng nhập để xem lịch sử đơn đặt vé/i)).toBeTruthy();

    // Login as User B within 15s using identical filters (deferred response).
    rerender(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-user-b',
          user: { id: 'user-b', roles: ['customer'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    // While B is loading, A's booking MUST NOT be visible.
    expect(screen.queryByText('CBKUSERA01')).toBeNull();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    resolveUserB({
      ok: true,
      json: async () => ({
        data: [],
        meta: { page: 1, pageSize: 10, totalItems: 0, totalPages: 1 },
      }),
    });

    expect(await screen.findByText(/Chưa có đơn đặt vé phù hợp/i)).toBeTruthy();
    expect(screen.queryByText('CBKUSERA01')).toBeNull();

    const serializedKeys = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    );
    expect(serializedKeys).not.toContain('jwt-user-a');
    expect(serializedKeys).not.toContain('jwt-user-b');
  });

  it('isolates TicketDetailPage QR cache across user A -> logout -> user B without putting tokens in queryKey', async () => {
    let resolveUserB;
    const promiseUserB = new Promise((resolve) => {
      resolveUserB = resolve;
    });

    const fetchSpy = mockApiFetch((_url, options) => {
      if (requestHeader(options, 'Authorization') === 'Bearer jwt-ticket-a') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: {
              ticketCode: 'TKSHARED01',
              bookingCode: 'CBKUSERA01',
              status: 'VALID',
              seatCode: 'A1',
              seatType: 'VIP',
              qrToken: 'qr_secret_user_a',
              showtime: {
                movieTitle: 'Phim Của A',
                cinemaName: 'Cinebook Q1',
                roomName: 'Phòng 01',
                startAt: '2026-12-27T13:00:00.000Z',
              },
              checkedInAt: null,
            },
          }),
        });
      }
      return promiseUserB;
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const router = createMemoryRouter(
      [{ path: '/tickets/:ticketCode', Component: TicketDetailPage }],
      { initialEntries: ['/tickets/TKSHARED01'] },
    );

    const { rerender } = render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-ticket-a',
          user: { id: 'user-a', roles: ['customer'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ticket-qr-token').textContent).toBe('qr_secret_user_a');
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Logout clears QR immediately.
    rerender(
      <AuthContext.Provider value={{ accessToken: null, user: null, setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(screen.queryByTestId('ticket-qr-token')).toBeNull();
    expect(screen.queryByText(/qr_secret_user_a/i)).toBeNull();

    // Login as User B on the same ticketCode.
    rerender(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-ticket-b',
          user: { id: 'user-b', roles: ['customer'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(screen.queryByText(/qr_secret_user_a/i)).toBeNull();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    resolveUserB({
      ok: false,
      status: 404,
      json: async () => ({ error: { code: 'TICKET_NOT_FOUND', message: 'Not found' } }),
    });

    expect(await screen.findByText(/Không tìm thấy vé/i)).toBeTruthy();
    expect(screen.queryByText(/qr_secret_user_a/i)).toBeNull();

    const serializedKeys = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    );
    expect(serializedKeys).not.toContain('jwt-ticket-a');
    expect(serializedKeys).not.toContain('jwt-ticket-b');
  });

  it('renders a real scannable SVG QR code with download/print controls and no persistent storage leaks', async () => {
    mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: {
          ticketCode: 'TKREALQR01',
          bookingCode: 'CBKREALQR1',
          status: 'VALID',
          seatCode: 'D5',
          seatType: 'COUPLE',
          qrToken: 'CBK.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcDE',
          showtime: {
            movieTitle: 'Địa Đạo: Mặt Trời Trong Bóng Tối',
            cinemaName: 'Cinebook Quận 1',
            roomName: 'Phòng IMAX 01',
            startAt: '2026-12-30T12:30:00.000Z',
          },
          checkedInAt: null,
        },
      }),
    }));

    renderWithProviders([{ path: '/tickets/:ticketCode', Component: TicketDetailPage }], {
      initialEntry: '/tickets/TKREALQR01',
      accessToken: 'jwt-real-qr-token',
    });

    const qrSvg = await screen.findByTestId('ticket-qr-svg');
    expect(qrSvg.tagName.toLowerCase()).toBe('svg');
    expect(qrSvg.getAttribute('role')).toBe('img');
    const pathEl = qrSvg.querySelector('path');
    expect(pathEl).toBeTruthy();
    expect(pathEl.getAttribute('d')).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);

    expect(screen.getByTestId('ticket-qr-token').textContent).toBe(
      'CBK.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcDE',
    );
    expect(screen.getByRole('button', { name: /Sao chép mã QR/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tải ảnh QR/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /In vé/i })).toBeTruthy();

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('supports quick status filter pills synced with /account/bookings URL params', async () => {
    const fetchSpy = mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: [],
        meta: { page: 1, pageSize: 10, totalItems: 0, totalPages: 1 },
      }),
    }));

    renderWithProviders([{ path: '/account/bookings', Component: MyBookingsPage }], {
      initialEntry: '/account/bookings',
      accessToken: 'jwt-pills-token',
    });

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Đã xác nhận' }));

    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('status=CONFIRMED'))).toBe(
        true,
      );
    });
  });

  it('shows guest validation errors without the "Lỗi: " prefix', async () => {
    renderWithProviders([{ path: '/tickets/:ticketCode', Component: TicketDetailPage }], {
      initialEntry: '/tickets/TKPT1N1WTD',
      accessToken: null,
    });

    fireEvent.click(screen.getByRole('button', { name: /Mở vé & mã QR/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Mã đơn phải bắt đầu bằng CBK và gồm 7–16 ký tự chữ in hoa hoặc số\./i),
      ).toBeTruthy();
      expect(screen.getByText(/Vui lòng nhập email đã dùng khi đặt vé\./i)).toBeTruthy();
    });
    expect(screen.queryByText(/Lỗi:/i)).toBeNull();
  });

  it('renders a blurred movie backdrop when showtime artwork URL is provided', async () => {
    mockApiFetch(async () => ({
      ok: true,
      json: async () => ({
        data: {
          ticketCode: 'TKBGDEMO01',
          bookingCode: 'CBKBGDEMO1',
          status: 'VALID',
          seatCode: 'J07',
          seatType: 'COUPLE',
          qrToken: 'CBK.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcDE',
          showtime: {
            movieTitle: 'Avengers: Ngày Tận Thế',
            cinemaName: 'CGV Vincom Landmark 81',
            roomName: 'Phòng 01 - IMAX',
            startAt: '2026-12-30T11:00:00.000Z',
            backdropUrl: '/reference-medi-cine/backdrops/avengers.webp',
          },
          checkedInAt: null,
        },
      }),
    }));

    renderWithProviders([{ path: '/tickets/:ticketCode', Component: TicketDetailPage }], {
      initialEntry: '/tickets/TKBGDEMO01',
      accessToken: 'jwt-bg-token',
    });

    const backdropImg = await screen.findByTestId('ticket-movie-backdrop');
    expect(backdropImg.getAttribute('src')).toBe('/reference-medi-cine/backdrops/avengers.webp');
    expect(backdropImg.className).toContain('blur-[1.5px]');
  });
});
