// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { CheckoutPage, SeatMapPage, bookingRoutes } from './index.js';
import {
  computeSeatSubtotal,
  formatCountdown,
  getBookingErrorMessage,
  isSeatSelectable,
  resolveSafePaymentPath,
  toggleSeatSelection,
} from './booking.helpers.js';

const SHOWTIME_ID = '01937650-1111-7000-8000-000000000001';
const SEAT_A1 = '01937650-2222-7000-8000-000000000001';
const SEAT_C1 = '01937650-2222-7000-8000-000000000002';
const SEAT_C2 = '01937650-2222-7000-8000-000000000003';
const SEAT_B1 = '01937650-2222-7000-8000-000000000004';
const GROUP_C = '01937650-3333-7000-8000-000000000001';
const HOLD_ID = '01937650-4444-7000-8000-000000000001';
const COMBO_ID = '01937650-5555-7000-8000-000000000001';

const seatMapPayload = {
  data: {
    showtime: {
      id: SHOWTIME_ID,
      movieTitle: 'Chuyến Tàu Cuối Cùng',
      cinemaId: '01937640-1111-7000-8000-000000000001',
      cinemaName: 'Cinebook Nguyễn Trãi',
      roomId: '01937640-2222-7000-8000-000000000001',
      roomName: 'Phòng 01',
      format: 'IMAX',
      startAt: '2026-12-30T12:00:00.000Z',
      endAt: '2026-12-30T14:00:00.000Z',
      status: 'on_sale',
    },
    seatMap: {
      serverTime: '2026-12-25T10:00:00.000Z',
      seats: [
        {
          seatId: SEAT_A1,
          seatCode: 'A01',
          rowLabel: 'A',
          seatNumber: 1,
          positionX: 0,
          positionY: 0,
          seatType: 'VIP',
          seatGroupId: null,
          physicalStatus: 'ACTIVE',
          priceVnd: 115000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_B1,
          seatCode: 'B01',
          rowLabel: 'B',
          seatNumber: 1,
          positionX: 0,
          positionY: 1,
          seatType: 'NORMAL',
          seatGroupId: null,
          physicalStatus: 'ACTIVE',
          priceVnd: 85000,
          status: 'BOOKED',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_C1,
          seatCode: 'C01',
          rowLabel: 'C',
          seatNumber: 1,
          positionX: 0,
          positionY: 2,
          seatType: 'COUPLE',
          seatGroupId: GROUP_C,
          physicalStatus: 'ACTIVE',
          priceVnd: 100000,
          groupPriceVnd: 200001,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_C2,
          seatCode: 'C02',
          rowLabel: 'C',
          seatNumber: 2,
          positionX: 1,
          positionY: 2,
          seatType: 'COUPLE',
          seatGroupId: GROUP_C,
          physicalStatus: 'ACTIVE',
          priceVnd: 100001,
          groupPriceVnd: 200001,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
      ],
    },
  },
  meta: { requestId: '01937650-9999-7000-8000-000000000001' },
};

function renderBookingApp(initialEntry, { accessToken = null } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const BookingLayout = bookingRoutes[0].Component;
  const routeComponents = {
    'showtimes/:showtimeId/seats': SeatMapPage,
    checkout: CheckoutPage,
  };
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ accessToken, setAccessToken: vi.fn() }}>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route element={<BookingLayout />}>
                {bookingRoutes[0].children.map((child) => {
                  const ChildComponent = child.Component ?? routeComponents[child.path];
                  return <Route key={child.path} path={child.path} element={<ChildComponent />} />;
                })}
              </Route>
              <Route path="/payment/result" element={<div>Payment Result</div>} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

describe('booking.helpers', () => {
  it('selects and deselects couple seats as an atomic pair and computes groupPriceVnd', () => {
    const seats = seatMapPayload.data.seatMap.seats;
    const coupleSeat = seats[2];
    const added = toggleSeatSelection([], coupleSeat, seats, new Set());
    expect(added.error).toBeNull();
    expect(added.nextIds).toEqual([SEAT_C1, SEAT_C2]);
    expect(computeSeatSubtotal(added.nextIds, seats)).toBe(200001);

    const removed = toggleSeatSelection(added.nextIds, coupleSeat, seats, new Set());
    expect(removed.nextIds).toEqual([]);
  });

  it('formats countdowns and allows only canonical same-origin payment continuation paths', () => {
    expect(
      formatCountdown('2026-12-25T10:07:00.000Z', Date.parse('2026-12-25T10:00:00.000Z')),
    ).toEqual({
      remainingMs: 420000,
      label: '07:00',
      expired: false,
    });
    expect(
      resolveSafePaymentPath('https://evil.example/payment/mock?paymentId=123', 'CBK12345'),
    ).toBe('/payment/result?bookingCode=CBK12345');

    const validId = '01937651-9100-7b3a-9d22-112233445566';
    const origin = window.location.origin;
    expect(resolveSafePaymentPath(`${origin}/payment/mock?paymentId=${validId}`, 'CBK12345')).toBe(
      `/payment/mock?paymentId=${validId}`,
    );
    expect(
      resolveSafePaymentPath(
        `${origin.replace('://', '://user:pass@')}/payment/mock?paymentId=${validId}`,
        'CBK12345',
      ),
    ).toBe('/payment/result?bookingCode=CBK12345');
    expect(
      resolveSafePaymentPath(
        `${origin}/payment/mock?paymentId=${validId}&paymentId=${validId}`,
        'CBK12345',
      ),
    ).toBe('/payment/result?bookingCode=CBK12345');
    expect(resolveSafePaymentPath(`${origin}/wrong/path?paymentId=${validId}`, 'CBK12345')).toBe(
      '/payment/result?bookingCode=CBK12345',
    );
    expect(resolveSafePaymentPath(`${origin}/payment/mock?paymentId=bad-uuid`, 'CBK12345')).toBe(
      '/payment/result?bookingCode=CBK12345',
    );
  });

  it('sums both couple seat priceVnd values when groupPriceVnd is absent', () => {
    const seats = [
      { seatId: SEAT_C1, seatType: 'COUPLE', seatGroupId: GROUP_C, priceVnd: 100001 },
      { seatId: SEAT_C2, seatType: 'COUPLE', seatGroupId: GROUP_C, priceVnd: 100000 },
    ];
    expect(computeSeatSubtotal([SEAT_C1, SEAT_C2], seats)).toBe(200001);
  });
});

describe('TV4 Booking UI flow', () => {
  let originalShowModal;
  let originalClose;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    originalShowModal = HTMLDialogElement.prototype.showModal;
    originalClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
    else delete HTMLDialogElement.prototype.showModal;
    if (originalClose) HTMLDialogElement.prototype.close = originalClose;
    else delete HTMLDialogElement.prototype.close;
  });

  it('renders seat map, toggles couple pair, creates hold with UUIDv4 Idempotency-Key, and submits checkout without persisting tokens', async () => {
    const fetchMock = vi.fn(async (url, init = {}) => {
      if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
        return new Response(JSON.stringify(seatMapPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: 'W/"seat-v1"' },
        });
      }
      if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
        expect(new Headers(init.headers).get('Idempotency-Key')).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        return new Response(
          JSON.stringify({
            meta: seatMapPayload.meta,
            data: {
              holdId: HOLD_ID,
              holdToken: 'hld_v1.secret-token-value-123456',
              showtimeId: SHOWTIME_ID,
              seatIds: [SEAT_C1, SEAT_C2],
              expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/bookings/payment-options')) {
        return new Response(
          JSON.stringify({
            meta: seatMapPayload.meta,
            data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/combos?status=ACTIVE')) {
        return new Response(
          JSON.stringify({
            meta: seatMapPayload.meta,
            data: [
              {
                id: COMBO_ID,
                name: 'Combo Bắp Nước',
                description: '1 bắp + 1 nước',
                priceVnd: 65000,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/bookings') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        expect(body.holdId).toBe(HOLD_ID);
        expect(body.acceptedTotalVnd).toBe(265001);
        expect(body.comboItems).toEqual([{ comboId: COMBO_ID, quantity: 1 }]);
        expect(body.contact).toEqual({
          guestName: 'Nguyễn Văn A',
          guestEmail: 'guest@example.com',
          guestPhone: '0901234567',
        });
        expect(new Headers(init.headers).get('X-Hold-Token')).toBe(
          'hld_v1.secret-token-value-123456',
        );
        return new Response(
          JSON.stringify({
            meta: seatMapPayload.meta,
            data: {
              bookingId: '01937650-6666-7000-8000-000000000001',
              bookingCode: 'CBK9F4K2M8',
              payment: {
                paymentId: '01937650-7777-7000-8000-000000000001',
                paymentUrl: 'https://external.invalid/pay',
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);

    expect(await screen.findByText('Chuyến Tàu Cuối Cùng')).toBeTruthy();
    expect(screen.getByRole('region', { name: /Bản đồ ghế có thể cuộn ngang/i })).toBeTruthy();
    const legend = screen.getByRole('list', { name: /Chú giải trạng thái ghế/i });
    for (const label of [
      'Còn trống',
      'Đã chọn',
      'Bạn đang giữ',
      'Người khác đang giữ',
      'Đã đặt',
      'Không khả dụng',
    ]) {
      expect(legend.textContent).toContain(label);
    }
    const bookedButton = screen.getByRole('button', { name: /Ghế B01/i });
    expect(bookedButton.hasAttribute('disabled')).toBe(true);

    // Clicking the unified couple seat selects both seats atomically.
    const coupleButton = screen.getByRole('button', { name: /Ghế C01–C02/i });
    fireEvent.click(coupleButton);
    expect(coupleButton.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    const proceedBtn = await screen.findByRole('button', { name: /Tiếp tục thanh toán/i });

    // Hold token must never touch persistent storage.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    fireEvent.click(proceedBtn);
    expect(await screen.findByText('Hoàn tất đơn đặt vé')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Tăng Combo Bắp Nước/i }));

    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Nguyễn Văn A' } });
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'guest@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });

    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => {
      expect(screen.getByText('Payment Result')).toBeTruthy();
    });
  });

  it('shows conflict error clearly when hold creation fails with SEAT_CONFLICT', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              error: {
                requestId: seatMapPayload.meta.requestId,
                code: 'SEAT_CONFLICT',
                message: 'Seat already held',
              },
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/vừa có người giữ hoặc đặt/i);
    const summaryCard = screen.getByLabelText('Tóm tắt chọn ghế');
    expect(alert.closest('aside')).not.toBeNull();
    expect(
      summaryCard.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('reuses the exact Idempotency-Key when retrying hold after a lost response and rotates when seats change', async () => {
    const holdKeys = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          holdKeys.push(new Headers(init.headers).get('Idempotency-Key'));
          throw new TypeError('Network response lost');
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));

    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    await waitFor(() => expect(holdKeys).toHaveLength(1));

    // Retry with identical seats must reuse the exact same key.
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    await waitFor(() => expect(holdKeys).toHaveLength(2));
    expect(holdKeys[1]).toBe(holdKeys[0]);

    // Changing selected seats must rotate to a new Idempotency-Key.
    fireEvent.click(screen.getByRole('button', { name: /Ghế C01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    await waitFor(() => expect(holdKeys).toHaveLength(3));
    expect(holdKeys[2]).not.toBe(holdKeys[0]);
  });

  it('reuses the exact Idempotency-Key when retrying checkout after a lost response and rotates when business data changes', async () => {
    const checkoutKeys = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.secret-token-value-123456',
                showtimeId: SHOWTIME_ID,
                seatIds: [SEAT_A1],
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos?status=ACTIVE')) {
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: [
                {
                  id: COMBO_ID,
                  name: 'Combo Bắp Nước',
                  description: '1 bắp + 1 nước',
                  priceVnd: 65000,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings') && init.method === 'POST') {
          checkoutKeys.push(new Headers(init.headers).get('Idempotency-Key'));
          throw new TypeError('Network response lost');
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục thanh toán/i }));

    expect(await screen.findByText('Hoàn tất đơn đặt vé')).toBeTruthy();
    await screen.findByRole('button', { name: /Tăng Combo Bắp Nước/i });

    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Nguyễn Văn A' } });
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'guest@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });

    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(checkoutKeys).toHaveLength(1));

    // Retry with identical data must reuse the exact same key.
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(checkoutKeys).toHaveLength(2));
    expect(checkoutKeys[1]).toBe(checkoutKeys[0]);

    // Changing combo quantity must rotate to a new Idempotency-Key.
    fireEvent.click(screen.getByRole('button', { name: /Tăng Combo Bắp Nước/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(checkoutKeys).toHaveLength(3));
    expect(checkoutKeys[2]).not.toBe(checkoutKeys[0]);

    // Changing contact email must also rotate to a new Idempotency-Key.
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'other@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(checkoutKeys).toHaveLength(4));
    expect(checkoutKeys[3]).not.toBe(checkoutKeys[2]);
  });

  it('shows dual-provider radio selector, sends selected paymentProvider, and rotates Idempotency-Key when toggled', async () => {
    const capturedCalls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.dual',
                showtimeId: SHOWTIME_ID,
                seatIds: [SEAT_A1],
                seatCodes: ['A01'],
                subtotalVnd: 95000,
                totalVnd: 95000,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
              meta: { requestId: 'req-hold-dual' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos?')) {
          return new Response(JSON.stringify({ data: [], meta: { totalItems: 0 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK', 'VNPAY'], defaultProvider: 'MOCK' },
              meta: { requestId: 'req-opts' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings') && init.method === 'POST') {
          capturedCalls.push({
            key: new Headers(init.headers).get('Idempotency-Key'),
            body: JSON.parse(init.body),
          });
          throw new TypeError('Network response lost');
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục thanh toán/i }));

    expect(await screen.findByText('Phương thức thanh toán')).toBeTruthy();
    const mockRadio = screen.getByRole('radio', { name: /Thanh toán giả lập/i });
    const vnpayRadio = screen.getByRole('radio', { name: /VNPay Sandbox/i });
    expect(mockRadio.checked).toBe(true);
    expect(screen.getByText(/Đơn hủy có thể cần đối soát thủ công/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Nguyễn Văn A' } });
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'guest@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });

    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(capturedCalls).toHaveLength(1));
    expect(capturedCalls[0].body.paymentProvider).toBe('MOCK');

    fireEvent.click(vnpayRadio);
    fireEvent.click(screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i }));
    await waitFor(() => expect(capturedCalls).toHaveLength(2));
    expect(capturedCalls[1].body.paymentProvider).toBe('VNPAY');
    expect(capturedCalls[1].key).not.toBe(capturedCalls[0].key);
  });

  it('fails closed on payment-options error (with retry) and empty providers list', async () => {
    let optionsMode = 'error';
    const submitted = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.failclosed',
                showtimeId: SHOWTIME_ID,
                seatIds: [SEAT_A1],
                seatCodes: ['A01'],
                subtotalVnd: 95000,
                totalVnd: 95000,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
              meta: { requestId: 'req-hold-fc' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos?')) {
          return new Response(JSON.stringify({ data: [], meta: { totalItems: 0 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/bookings/payment-options')) {
          if (optionsMode === 'error') {
            return new Response(
              JSON.stringify({
                error: { code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r-opt-err' },
              }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (optionsMode === 'empty') {
            return new Response(
              JSON.stringify({
                data: { providers: [], defaultProvider: null },
                meta: { requestId: 'r-opt-empty' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              data: { providers: ['VNPAY'], defaultProvider: 'VNPAY' },
              meta: { requestId: 'r-opt-vnpay' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings') && init.method === 'POST') {
          submitted.push(JSON.parse(init.body));
          return new Response(null, { status: 503 });
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục thanh toán/i }));

    expect(await screen.findByText('Không tải được phương thức thanh toán khả dụng.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }).disabled).toBe(true);
    expect(screen.queryByRole('radio')).toBeNull();

    optionsMode = 'empty';
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại phương thức thanh toán' }));
    expect(
      await screen.findByText(
        'Hiện chưa có phương thức thanh toán khả dụng. Vui lòng thử lại sau.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }).disabled).toBe(true);
    expect(submitted).toHaveLength(0);
  });

  it('keeps explicit VNPAY attempt locked (provider + key + body) across MOCK-only, empty, and error refetches until base fields change', async () => {
    let optionsMode = 'both';
    const capturedCalls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.vnpay-lock',
                showtimeId: SHOWTIME_ID,
                seatIds: [SEAT_A1],
                seatCodes: ['A01'],
                subtotalVnd: 95000,
                totalVnd: 95000,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
              meta: { requestId: 'req-hold-vnpay-lock' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos?')) {
          return new Response(JSON.stringify({ data: [], meta: { totalItems: 0 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/bookings/payment-options')) {
          if (optionsMode === 'error') {
            return new Response(
              JSON.stringify({
                error: { code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r-opt-err-lock' },
              }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (optionsMode === 'empty') {
            return new Response(
              JSON.stringify({
                data: { providers: [], defaultProvider: null },
                meta: { requestId: 'r-opt-empty-lock' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (optionsMode === 'mock-only') {
            return new Response(
              JSON.stringify({
                data: { providers: ['MOCK'], defaultProvider: 'MOCK' },
                meta: { requestId: 'r-opt-mock-lock' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              data: { providers: ['MOCK', 'VNPAY'], defaultProvider: 'MOCK' },
              meta: { requestId: 'r-opt-both-lock' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings') && init.method === 'POST') {
          capturedCalls.push({
            key: new Headers(init.headers).get('Idempotency-Key'),
            body: JSON.parse(init.body),
          });
          throw new TypeError('Network response lost');
        }
        return new Response(null, { status: 404 });
      }),
    );

    const { queryClient } = renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục thanh toán/i }));

    fireEvent.click(await screen.findByRole('radio', { name: /VNPay Sandbox/i }));
    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Nguyễn Văn A' } });
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'guest@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });

    fireEvent.click(screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i }));
    await waitFor(() => expect(capturedCalls).toHaveLength(1));
    expect(capturedCalls[0].body.paymentProvider).toBe('VNPAY');

    // 1) Refetch returns MOCK-only -> keep VNPAY locked and replay with exact same key & body
    optionsMode = 'mock-only';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['booking', 'payment-options'] });
    });
    expect(
      await screen.findByText(/Đang giữ nguyên lựa chọn và mã yêu cầu của lượt gửi trước/i),
    ).toBeTruthy();
    expect(screen.getByText(/Đơn hủy có thể cần đối soát thủ công/)).toBeTruthy();
    const mockOnlyRetryBtn = screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i });
    expect(mockOnlyRetryBtn.disabled).toBe(false);
    fireEvent.click(mockOnlyRetryBtn);
    await waitFor(() => expect(capturedCalls).toHaveLength(2));
    expect(capturedCalls[1]).toEqual(capturedCalls[0]);

    // 2) Refetch returns empty [] -> still allow safe replay of VNPAY with exact same key & body
    optionsMode = 'empty';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['booking', 'payment-options'] });
    });
    expect(
      await screen.findByText(
        'Hiện chưa có phương thức thanh toán khả dụng. Vui lòng thử lại sau.',
      ),
    ).toBeTruthy();
    const emptyRetryBtn = screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i });
    expect(emptyRetryBtn.disabled).toBe(false);
    fireEvent.click(emptyRetryBtn);
    await waitFor(() => expect(capturedCalls).toHaveLength(3));
    expect(capturedCalls[2]).toEqual(capturedCalls[0]);

    // 3) Refetch returns 500 error -> options retry button visible AND safe replay stays enabled
    optionsMode = 'error';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['booking', 'payment-options'] });
    });
    expect(await screen.findByText('Không tải được phương thức thanh toán khả dụng.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại phương thức thanh toán' })).toBeTruthy();
    const errRetryBtn = screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i });
    expect(errRetryBtn.disabled).toBe(false);
    fireEvent.click(errRetryBtn);
    await waitFor(() => expect(capturedCalls).toHaveLength(4));
    expect(capturedCalls[3]).toEqual(capturedCalls[0]);

    // 4) Changing base field (contact) releases replay lock -> fails closed while options errored
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0907654321' } });
    expect(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }).disabled).toBe(true);
  });

  it('still falls back to newly available MOCK for a brand-new booking before any submit', async () => {
    let optionsMode = 'both';
    const capturedCalls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return new Response(
            JSON.stringify({
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.new-booking',
                showtimeId: SHOWTIME_ID,
                seatIds: [SEAT_A1],
                seatCodes: ['A01'],
                subtotalVnd: 95000,
                totalVnd: 95000,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
              meta: { requestId: 'req-hold-new-booking' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/combos?')) {
          return new Response(JSON.stringify({ data: [], meta: { totalItems: 0 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/bookings/payment-options')) {
          return new Response(
            JSON.stringify({
              data:
                optionsMode === 'both'
                  ? { providers: ['MOCK', 'VNPAY'], defaultProvider: 'MOCK' }
                  : optionsMode === 'vnpay-only'
                    ? { providers: ['VNPAY'], defaultProvider: 'VNPAY' }
                    : { providers: ['MOCK'], defaultProvider: 'MOCK' },
              meta: { requestId: 'r-opt-new-booking' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/bookings') && init.method === 'POST') {
          capturedCalls.push(JSON.parse(init.body));
          throw new TypeError('Network response lost');
        }
        return new Response(null, { status: 404 });
      }),
    );

    const { queryClient } = renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Tiếp tục thanh toán/i }));

    fireEvent.click(await screen.findByRole('radio', { name: /VNPay Sandbox/i }));
    expect(screen.getByRole('button', { name: /Thanh toán qua VNPay Sandbox/i })).toBeTruthy();

    optionsMode = 'vnpay-only';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['booking', 'payment-options'] });
    });
    expect(await screen.findByText('Đơn hủy có thể cần đối soát thủ công.')).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    optionsMode = 'mock-only';
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['booking', 'payment-options'] });
    });
    expect(await screen.findByRole('button', { name: /Tạo đơn & Thanh toán/i })).toBeTruthy();
    expect(screen.queryByText(/Đơn hủy có thể cần đối soát thủ công/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Nguyễn Văn B' } });
    fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
      target: { value: 'newguest@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Số điện thoại'), { target: { value: '0901234567' } });
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn & Thanh toán/i }));
    await waitFor(() => expect(capturedCalls).toHaveLength(1));
    expect(capturedCalls[0].paymentProvider).toBe('MOCK');
  });

  it('ignores stale hold response from showtime A after navigating to showtime B', async () => {
    const SHOWTIME_B = '01937650-1111-7000-8000-000000000002';
    let resolveHoldA;
    const holdPromiseA = new Promise((resolve) => {
      resolveHoldA = resolve;
    });
    const payloadB = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        showtime: {
          ...seatMapPayload.data.showtime,
          id: SHOWTIME_B,
          movieTitle: 'Suất Chiếu B',
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(JSON.stringify(seatMapPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_B}/seats`)) {
          return new Response(JSON.stringify(payloadB), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          return holdPromiseA;
        }
        return new Response(null, { status: 404 });
      }),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const BookingLayout = bookingRoutes[0].Component;
    const router = createMemoryRouter(
      [
        {
          element: <BookingLayout />,
          children: bookingRoutes[0].children.map((child) => ({
            path: child.path,
            ...(child.Component ? { Component: child.Component } : { lazy: child.lazy }),
          })),
        },
      ],
      { initialEntries: [`/showtimes/${SHOWTIME_ID}/seats`] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ accessToken: null, setAccessToken: vi.fn() }}>
          <RouterProvider router={router} />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));

    await router.navigate(`/showtimes/${SHOWTIME_B}/seats`);
    expect(await screen.findByText('Suất Chiếu B')).toBeTruthy();

    resolveHoldA(
      new Response(
        JSON.stringify({
          error: {
            requestId: seatMapPayload.meta.requestId,
            code: 'SEAT_CONFLICT',
            message: 'Stale conflict from A',
          },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await waitFor(() => expect(screen.getByText('Suất Chiếu B')).toBeTruthy());
    expect(screen.queryByText(/vừa có người giữ hoặc đặt/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Tiếp tục thanh toán/i })).toBeNull();
  });

  it('renders server-reported CURRENT_HOLD seats with CURRENT_HOLD indicator state', async () => {
    const serverHeldPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: [
            ...seatMapPayload.data.seatMap.seats,
            {
              seatId: '01937650-2222-7000-8000-000000000099',
              seatCode: 'D01',
              rowLabel: 'D',
              seatNumber: 1,
              positionX: 0,
              positionY: 3,
              seatType: 'VIP',
              seatGroupId: null,
              physicalStatus: 'ACTIVE',
              priceVnd: 115000,
              status: 'CURRENT_HOLD',
              holdExpiresAt: new Date(Date.now() + 300_000).toISOString(),
            },
          ],
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify(serverHeldPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    const seatBtn = await screen.findByRole('button', { name: /Ghế D01/i });
    expect(seatBtn.textContent).toContain('Bạn đang giữ');
  });

  it('renders ACTIVE seat with status=BLOCKED as unavailable and prevents selection', async () => {
    const blockedSeat = {
      seatId: '01937650-2222-7000-8000-000000000088',
      seatCode: 'D02',
      rowLabel: 'D',
      seatNumber: 2,
      positionX: 1,
      positionY: 3,
      seatType: 'NORMAL',
      seatGroupId: null,
      physicalStatus: 'ACTIVE',
      priceVnd: 85000,
      status: 'BLOCKED',
      holdExpiresAt: null,
    };

    expect(isSeatSelectable(blockedSeat, new Set())).toBe(false);
    expect(toggleSeatSelection([], blockedSeat, [blockedSeat], new Set())).toEqual({
      nextIds: [],
      error: null,
    });

    const blockedPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: [...seatMapPayload.data.seatMap.seats, blockedSeat],
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify(blockedPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    const seatBtn = await screen.findByRole('button', { name: /Ghế D02/i });
    expect(seatBtn.textContent).toContain('Không khả dụng');
    expect(seatBtn.textContent).not.toContain('Còn trống');
    expect(seatBtn.getAttribute('aria-label')).toContain('Ngưng bán');
    expect(seatBtn.hasAttribute('disabled')).toBe(true);
    expect(seatBtn.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(seatBtn);
    expect(screen.getByText('0 / 8')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('updates Seat POV preview on seat focus, supports modal zoom, and leaves seat selection unchanged', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify(seatMapPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    const seatA01 = await screen.findByRole('button', { name: /Ghế A01/i });
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('---');

    fireEvent.click(seatA01);
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A01');
    expect(seatA01.getAttribute('aria-pressed')).toBe('true');

    const zoomBtn = screen.getByRole('button', { name: /Phóng to mô phỏng góc nhìn từ ghế/i });
    expect(screen.queryByText(/Phóng to 3D/i)).toBeNull();
    zoomBtn.focus();
    fireEvent.click(zoomBtn);
    const dialog = screen.getByRole('dialog', { name: /Ghế A01/i });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.hasAttribute('open')).toBe(true);

    const viewport = screen.getByTestId('pov-modal-viewport');
    fireEvent.keyDown(viewport, { key: 'ArrowRight' });
    expect(Number(viewport.dataset.lookX)).toBeGreaterThan(0);

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Ghế A01/i })).toBeNull();
    });
    expect(document.activeElement).toBe(zoomBtn);
    expect(seatA01.getAttribute('aria-pressed')).toBe('true');
  });

  it('prunes unheld seat after AVAILABLE -> BLOCKED on refresh and allows holding valid seats only', async () => {
    let getCount = 0;
    const postedSeatIds = [];
    const refreshedPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: seatMapPayload.data.seatMap.seats.map((seat) =>
            seat.seatId === SEAT_A1
              ? { ...seat, physicalStatus: 'ACTIVE', status: 'BLOCKED' }
              : seat,
          ),
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          getCount += 1;
          return new Response(JSON.stringify(getCount === 1 ? seatMapPayload : refreshedPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          const body = JSON.parse(init.body);
          postedSeatIds.push(body.seatIds);
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.after-refresh-token-123456',
                showtimeId: SHOWTIME_ID,
                seatIds: body.seatIds,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    expect(screen.getByText('1 / 8')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }).hasAttribute('disabled'),
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /Làm mới/i }));

    await waitFor(() => {
      const a01 = screen.getByRole('button', { name: /Ghế A01/i });
      expect(a01.hasAttribute('disabled')).toBe(true);
      expect(a01.getAttribute('aria-disabled')).toBe('true');
      expect(a01.getAttribute('aria-pressed')).toBe('false');
      expect(a01.textContent).toContain('Không khả dụng');
      expect(a01.textContent).not.toContain('Đã chọn');
      expect(a01.getAttribute('aria-label')).toContain('Ngưng bán');
    });

    expect(screen.getByRole('alert').textContent).toMatch(/A01.*không còn khả dụng/i);
    expect(screen.getByText('0 / 8')).toBeTruthy();
    expect(screen.getByText(/^0\s*₫$/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }).hasAttribute('disabled'),
    ).toBe(true);
    expect(postedSeatIds).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Ghế C01/i }));
    expect(screen.getByText('2 / 8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));

    await waitFor(() => expect(postedSeatIds).toHaveLength(1));
    expect(postedSeatIds[0]).toEqual([SEAT_C1, SEAT_C2]);
    expect(postedSeatIds[0]).not.toContain(SEAT_A1);
  });

  it('prunes the entire couple pair atomically on refresh while keeping valid selected seats', async () => {
    let getCount = 0;
    const postedSeatIds = [];
    const refreshedPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: seatMapPayload.data.seatMap.seats.map((seat) =>
            seat.seatId === SEAT_C1
              ? { ...seat, physicalStatus: 'ACTIVE', status: 'BLOCKED' }
              : seat,
          ),
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          getCount += 1;
          return new Response(JSON.stringify(getCount === 1 ? seatMapPayload : refreshedPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          const body = JSON.parse(init.body);
          postedSeatIds.push(body.seatIds);
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.keep-a01-token-123456',
                showtimeId: SHOWTIME_ID,
                seatIds: body.seatIds,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ghế C01/i }));
    expect(screen.getByText('3 / 8')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Làm mới/i }));

    await waitFor(() => {
      expect(screen.getByText('1 / 8')).toBeTruthy();
      expect(
        screen.getByRole('button', { name: /Ghế C01–C02/i }).getAttribute('aria-pressed'),
      ).toBe('false');
      expect(screen.getByRole('button', { name: /Ghế A01/i }).getAttribute('aria-pressed')).toBe(
        'true',
      );
    });

    expect(screen.getByRole('alert').textContent).toMatch(/C01, C02.*không còn khả dụng/i);
    expect(screen.getByText(/^115\.000\s*₫$/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));
    await waitFor(() => expect(postedSeatIds).toHaveLength(1));
    expect(postedSeatIds[0]).toEqual([SEAT_A1]);
  });

  it('preserves seats held by the current session on refresh while pruning newly blocked unheld seats', async () => {
    let getCount = 0;
    const heldAndBlockedPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: seatMapPayload.data.seatMap.seats.map((seat) => {
            if (seat.seatId === SEAT_A1) {
              return { ...seat, status: 'HELD' };
            }
            if (seat.seatId === SEAT_C1) {
              return { ...seat, physicalStatus: 'ACTIVE', status: 'BLOCKED' };
            }
            return seat;
          }),
        },
      },
    };

    const heldOnlyPayload = {
      ...seatMapPayload,
      data: {
        ...seatMapPayload.data,
        seatMap: {
          ...seatMapPayload.data.seatMap,
          seats: seatMapPayload.data.seatMap.seats.map((seat) =>
            seat.seatId === SEAT_A1 ? { ...seat, status: 'HELD' } : seat,
          ),
        },
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          getCount += 1;
          if (getCount === 1) {
            return new Response(JSON.stringify(seatMapPayload), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (getCount === 2) {
            return new Response(JSON.stringify(heldOnlyPayload), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify(heldAndBlockedPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seat-holds`) && init.method === 'POST') {
          const body = JSON.parse(init.body);
          return new Response(
            JSON.stringify({
              meta: seatMapPayload.meta,
              data: {
                holdId: HOLD_ID,
                holdToken: 'hld_v1.current-session-hold-1234',
                showtimeId: SHOWTIME_ID,
                seatIds: body.seatIds,
                expiresAt: new Date(Date.now() + 7 * 60_000).toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    fireEvent.click(await screen.findByRole('button', { name: /Ghế A01/i }));
    fireEvent.click(screen.getByRole('button', { name: /Giữ ghế \(7 phút\)/i }));

    await screen.findByRole('button', { name: /Tiếp tục thanh toán/i });

    fireEvent.click(screen.getByRole('button', { name: /Ghế C01/i }));
    expect(screen.getByText('3 / 8')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Làm mới/i }));

    await waitFor(() => {
      expect(screen.getByText('1 / 8')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Tiếp tục thanh toán/i })).toBeTruthy();
    });

    const a01 = screen.getByRole('button', { name: /Ghế A01/i });
    expect(a01.getAttribute('aria-pressed')).toBe('true');
    expect(a01.textContent).toContain('Đã chọn');
    expect(screen.getByRole('alert').textContent).toMatch(/C01, C02.*không còn khả dụng/i);
  });

  it('maps ORPHAN_SEAT_NOT_ALLOWED to a clear Vietnamese validation message', () => {
    expect(getBookingErrorMessage({ code: 'ORPHAN_SEAT_NOT_ALLOWED' })).toContain('ghế trống lẻ');
  });

  it('renders aisle breaks only for real positionX coordinate gaps', async () => {
    const aisleSeats = [
      // Row A: 8 contiguous seats (positionX 0..7) — no fake center aisle
      ...Array.from({ length: 8 }, (_, idx) => ({
        seatId: `50000000-0000-4000-8000-${String(101 + idx).padStart(12, '0')}`,
        seatCode: `A0${idx + 1}`,
        rowLabel: 'A',
        seatNumber: idx + 1,
        positionX: idx,
        positionY: 0,
        seatType: 'NORMAL',
        seatGroupId: null,
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
        priceVnd: 80000,
      })),
      // Row B: real aisle gap missing positionX=4 (0,1,2,3 | 5,6,7,8)
      ...[0, 1, 2, 3, 5, 6, 7, 8].map((posX, idx) => ({
        seatId: `50000000-0000-4000-8000-${String(201 + idx).padStart(12, '0')}`,
        seatCode: `B0${idx + 1}`,
        rowLabel: 'B',
        seatNumber: idx + 1,
        positionX: posX,
        positionY: 1,
        seatType: 'NORMAL',
        seatGroupId: null,
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
        priceVnd: 80000,
      })),
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (url.endsWith(`/showtimes/${SHOWTIME_ID}/seats`)) {
          return new Response(
            JSON.stringify({
              ...seatMapPayload,
              data: {
                ...seatMapPayload.data,
                seatMap: { ...seatMapPayload.data.seatMap, seats: aisleSeats },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    renderBookingApp(`/showtimes/${SHOWTIME_ID}/seats`);
    await screen.findByRole('button', { name: /Ghế A01/i });

    for (let i = 1; i <= 8; i += 1) {
      const btn = screen.getByRole('button', { name: new RegExp(`Ghế A0${i}`, 'i') });
      expect(btn.parentElement?.getAttribute('data-aisle-break')).toBeNull();
    }

    for (let i = 1; i <= 8; i += 1) {
      const btn = screen.getByRole('button', { name: new RegExp(`Ghế B0${i}`, 'i') });
      expect(btn.parentElement?.getAttribute('data-aisle-break')).toBe(i === 5 ? 'true' : null);
    }
  });
});
