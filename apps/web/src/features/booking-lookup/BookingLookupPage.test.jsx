// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { BookingLookupPage, getSafePaymentContinuation } from './index.js';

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
    throw new TypeError('Booking lookup fixture must use a canonical API envelope.');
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
    throw new TypeError('Booking lookup fetch fixture must provide a JSON payload.');
  }
  return canonicalApiResponse(await fixture.json(), fixture.status ?? 200);
}

function mockApiFetch(implementation) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    return normalizeApiFixture(await implementation(...args));
  });
}

const baseBooking = {
  bookingCode: 'CBK9F4K2M8',
  status: 'CONFIRMED',
  refundStatus: 'NONE',
  paymentUrl: null,
  showtime: {
    id: '01937650-1111-7000-8000-000000000001',
    movieTitle: 'Mưa Đỏ',
    cinemaName: 'Cinebook Nguyễn Trãi',
    roomName: 'Phòng 02',
    startAt: '2026-12-30T12:00:00.000Z',
    endAt: '2026-12-30T14:00:00.000Z',
  },
  contactMasked: { name: 'N*** A', email: '***@example.com', phone: null },
  seats: [{ seatCode: 'E05', seatType: 'VIP', priceVnd: 115000 }],
  combos: [],
  totalVnd: 115000,
  tickets: [{ ticketCode: 'TKCUST001', seatCode: 'E05', status: 'VALID' }],
  canCancel: true,
  expiresAt: '2026-12-25T10:15:00.000Z',
  confirmedAt: '2026-12-25T10:02:00.000Z',
};

function renderLookup(entry, { accessToken = null } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ accessToken, setAccessToken: vi.fn() }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/bookings" element={<BookingLookupPage />} />
            <Route path="/bookings/:bookingCode" element={<BookingLookupPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

describe('BookingLookupPage (T4-03)', () => {
  let originalShowModal;
  let originalClose;

  beforeEach(() => {
    originalShowModal = HTMLDialogElement.prototype.showModal;
    originalClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  });

  afterEach(() => {
    cleanup();
    if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
    else delete HTMLDialogElement.prototype.showModal;
    if (originalClose) HTMLDialogElement.prototype.close = originalClose;
    else delete HTMLDialogElement.prototype.close;
    vi.restoreAllMocks();
  });

  it('keeps the signed Sandbox URL intact when continuing from Lookup', async () => {
    const params = new URLSearchParams({
      vnp_ReturnUrl:
        window.location.origin + '/payment/result?bookingCode=' + baseBooking.bookingCode,
      vnp_TxnRef: 'a'.repeat(32),
      vnp_SecureHash: 'b'.repeat(128),
    });
    const paymentUrl = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?' + params;
    mockApiFetch(async () =>
      canonicalApiResponse({
        data: {
          ...baseBooking,
          paymentUrl,
          status: 'PENDING_PAYMENT',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      }),
    );

    renderLookup('/bookings/' + baseBooking.bookingCode);
    const link = await screen.findByRole('link', { name: 'Tiếp tục thanh toán' });
    expect(link.getAttribute('href')).toBe(paymentUrl);
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('displays masked booking summary and handles 202 MANUAL_REVIEW cancellation clearly', async () => {
    mockApiFetch(async (url, init = {}) => {
      if (init.method === 'POST' && url.endsWith('/bookings/CBK9F4K2M8/cancel')) {
        expect(JSON.parse(init.body)).toEqual({ email: 'guest@example.com' });
        return new Response(
          JSON.stringify({
            data: {
              bookingCode: 'CBK9F4K2M8',
              status: 'CONFIRMED',
              refundStatus: 'MANUAL_REVIEW',
              message: 'Refund requires manual reconciliation; automatic retry has stopped',
            },
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ data: baseBooking }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    renderLookup('/bookings/CBK9F4K2M8');
    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();
    expect(screen.getByText('***@example.com')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.change(screen.getByLabelText(/Email đã dùng khi đặt vé/i), {
      target: { value: 'guest@example.com' },
    });
    const continueButton = screen.getByRole('button', { name: /Tiếp tục hủy/i });
    continueButton.focus();
    fireEvent.click(continueButton);

    const dialog = await screen.findByRole('dialog', { name: /Xác nhận hủy toàn bộ đơn/i });
    const actions = within(dialog);
    expect(actions.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(actions.getByRole('button', { name: 'Đóng', exact: true }));
    expect(screen.queryByRole('dialog', { name: /Xác nhận hủy toàn bộ đơn/i })).toBeNull();
    expect(document.activeElement).toBe(continueButton);

    fireEvent.click(continueButton);
    fireEvent.click(await actions.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    expect(
      await screen.findByText(/đối soát thủ công; hệ thống đã dừng thử lại tự động/i),
    ).toBeTruthy();
    expect(screen.getByText(/liên hệ rạp và cung cấp mã đặt vé/i)).toBeTruthy();
    expect(screen.queryByText(/Refund requires manual reconciliation/i)).toBeNull();
  });

  it('refreshes booking state instead of replaying cancel on 409 REFUND_STATE_CONFLICT', async () => {
    let getCount = 0;
    let cancelCount = 0;
    mockApiFetch(async (_url, init = {}) => {
      if (init.method === 'POST') {
        cancelCount += 1;
        return new Response(
          JSON.stringify({
            error: { code: 'REFUND_STATE_CONFLICT', message: 'State changed' },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      getCount += 1;
      return new Response(JSON.stringify({ data: baseBooking }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    renderLookup('/bookings/CBK9F4K2M8', { accessToken: 'cust-jwt' });
    fireEvent.click(await screen.findByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    expect(await screen.findByText(/không tự gửi lại yêu cầu hủy/i)).toBeTruthy();
    await waitFor(() => expect(getCount).toBeGreaterThanOrEqual(2));
    expect(cancelCount).toBe(1);
  });

  it('isolates cancel feedback and email form when switching bookings mid-flight (including Back/Forward)', async () => {
    let resolveCancelA;
    const cancelPromiseA = new Promise((resolve) => {
      resolveCancelA = resolve;
    });
    const bookingB = {
      ...baseBooking,
      bookingCode: 'CBKBBBB111',
      showtime: { ...baseBooking.showtime, movieTitle: 'Địa Đạo' },
      contactMasked: { name: 'T*** B', email: 'b***@example.com', phone: null },
    };
    let getACount = 0;

    mockApiFetch(async (url, init = {}) => {
      if (init.method === 'POST' && url.endsWith('/bookings/CBK9F4K2M8/cancel')) {
        return cancelPromiseA;
      }
      if (url.endsWith('/bookings/CBKBBBB111')) {
        return new Response(JSON.stringify({ data: bookingB }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/bookings/CBK9F4K2M8')) {
        getACount += 1;
        return new Response(JSON.stringify({ data: baseBooking }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 404 });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ accessToken: null, setAccessToken: vi.fn() }}>
          <MemoryRouter initialEntries={['/bookings/CBK9F4K2M8']}>
            <Routes>
              <Route path="/bookings" element={<BookingLookupPage />} />
              <Route path="/bookings/:bookingCode" element={<BookingLookupPage />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();

    // Start cancellation for booking A with email.
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.change(screen.getByLabelText(/Email đã dùng khi đặt vé/i), {
      target: { value: 'alice@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Tiếp tục hủy/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    // Switch to booking B before booking A cancel response arrives.
    fireEvent.change(screen.getByLabelText(/Mã đặt chỗ/i), { target: { value: 'CBKBBBB111' } });
    fireEvent.click(screen.getByRole('button', { name: /Tra cứu/i }));

    expect(await screen.findByText('Địa Đạo')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByDisplayValue('alice@example.com')).toBeNull();

    // Opening cancel form on B must start with an empty email input.
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    expect(screen.getByLabelText(/Email đã dùng khi đặt vé/i).value).toBe('');

    // Resolve booking A late — feedback MUST NOT leak onto booking B.
    const getABefore = getACount;
    resolveCancelA(
      new Response(
        JSON.stringify({
          data: {
            bookingCode: 'CBK9F4K2M8',
            status: 'CANCELLED',
            refundStatus: 'SUCCEEDED',
            refundedAmountVnd: 115000,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['booking', 'CBK9F4K2M8'],
      });
    });
    expect(screen.queryByText(/Đã hủy đơn và hoàn tiền/i)).toBeNull();
    expect(screen.getByLabelText(/Email đã dùng khi đặt vé/i).value).toBe('');
    // Booking A's query key is invalidated (and inactive until visited), never B's.
    expect(getACount).toBe(getABefore);
  });

  it('resets search input and cancel form on browser Back/Forward navigation', async () => {
    const bookingB = {
      ...baseBooking,
      bookingCode: 'CBKBBBB111',
      showtime: { ...baseBooking.showtime, movieTitle: 'Địa Đạo' },
    };
    mockApiFetch(async (url) => {
      const payload = url.endsWith('/bookings/CBKBBBB111') ? bookingB : baseBooking;
      return new Response(JSON.stringify({ data: payload }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        { path: '/bookings', Component: BookingLookupPage },
        { path: '/bookings/:bookingCode', Component: BookingLookupPage },
      ],
      { initialEntries: ['/bookings/CBK9F4K2M8'] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ accessToken: null, setAccessToken: vi.fn() }}>
          <RouterProvider router={router} />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();
    await router.navigate('/bookings/CBKBBBB111');
    expect(await screen.findByText('Địa Đạo')).toBeTruthy();
    expect(screen.getByLabelText(/Mã đặt chỗ/i).value).toBe('CBKBBBB111');

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.change(screen.getByLabelText(/Email đã dùng khi đặt vé/i), {
      target: { value: 'bob@example.com' },
    });

    await router.navigate(-1);
    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();
    expect(screen.getByLabelText(/Mã đặt chỗ/i).value).toBe('CBK9F4K2M8');
    expect(screen.queryByLabelText(/Email đã dùng khi đặt vé/i)).toBeNull();
  });

  it('validates getSafePaymentContinuation strictly against same-origin /payment/mock and unique UUID paymentId', () => {
    const validId = '01937651-9100-7b3a-9d22-112233445566';
    const origin = window.location.origin;

    expect(
      getSafePaymentContinuation(`${origin}/payment/mock?paymentId=${validId}&extra=1#hash`),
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
    expect(getSafePaymentContinuation(`${origin}/payment/mock?paymentId=bad-id`)).toBeNull();
  });
});
