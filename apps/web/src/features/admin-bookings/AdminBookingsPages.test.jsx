// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { ManagerBookingsPage } from './ManagerBookingsPage.jsx';

const BOOKING_ID = '33333333-3333-4333-8333-333333333333';
const CINEMA_ID = '44444444-4444-4444-8444-444444444444';
const SHOWTIME_ID = '55555555-5555-4555-8555-555555555555';
const TEST_REQUEST_ID = '123e4567-e89b-42d3-a456-426614174000';

function apiResponse(payload, status = 200) {
  let body;
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'data')) {
    body = {
      ...payload,
      meta: { ...(payload.meta ?? {}), requestId: TEST_REQUEST_ID },
    };
  } else if (payload?.error && typeof payload.error === 'object') {
    body = { error: { ...payload.error, requestId: TEST_REQUEST_ID } };
  } else {
    throw new TypeError('Admin bookings fixture must use a canonical API envelope.');
  }

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': TEST_REQUEST_ID,
    },
  });
}

function mockApiFetch(implementation) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    const fixture = await implementation(...args);
    if (!fixture || typeof fixture.json !== 'function') {
      throw new TypeError('Admin bookings fetch fixture must provide a JSON payload.');
    }
    return apiResponse(await fixture.json(), fixture.status ?? 200);
  });
}

function requestHeader(options, name) {
  const headers = options?.headers;
  if (typeof headers?.get === 'function') return headers.get(name);
  return headers?.[name] ?? headers?.[name.toLowerCase()];
}

function renderPage(options = {}) {
  const initialEntry = options.initialEntry ?? '/manager/bookings';
  const user = Object.prototype.hasOwnProperty.call(options, 'user')
    ? options.user
    : { roles: ['admin'] };
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const router = createMemoryRouter(
    [
      { path: '/manager/bookings', Component: ManagerBookingsPage },
      { path: '/admin/bookings', Component: ManagerBookingsPage },
    ],
    { initialEntries: [initialEntry] },
  );

  return render(
    <AuthContext.Provider value={{ accessToken: 'jwt-ops-token', user, setAccessToken: vi.fn() }}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

describe('TV4 manager/admin bookings UI', () => {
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

  it('loads redacted bookings list, opens detail, and handles 202 MANUAL_REVIEW cancel', async () => {
    const fetchSpy = mockApiFetch(async (url, options) => {
      if (options?.method === 'POST' && url.includes(`/admin/bookings/${BOOKING_ID}/cancel`)) {
        return {
          ok: true,
          status: 202,
          json: async () => ({
            data: {
              bookingCode: 'CBK9F4K2M8',
              status: 'CONFIRMED',
              refundStatus: 'MANUAL_REVIEW',
              message: 'Refund escalated for manual reconciliation',
            },
          }),
        };
      }
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['E5', 'E6'],
              combos: [{ name: 'Combo Đôi', quantity: 1, unitPriceVnd: 90000 }],
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        }),
      };
    });

    renderPage({ initialEntry: '/admin/bookings?status=CONFIRMED', user: { roles: ['admin'] } });

    await waitFor(() => {
      expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
    });

    expect(screen.queryByText('Không có')).toBeNull();
    fireEvent.click(screen.getByText('CBK9F4K2M8'));
    expect(screen.getByRole('button', { name: 'Thu gọn', expanded: true })).toBeTruthy();
    fireEvent.click(screen.getByText(/Suất chiếu:/i));
    expect(screen.queryByRole('region', { name: 'Chi tiết đơn đặt vé' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết', expanded: false }));

    await waitFor(() => {
      expect(screen.getByText('E5, E6')).toBeTruthy();
    });
    expect(screen.queryByText('Không có')).toBeNull();
    fireEvent.click(screen.getByText(/Combo Đôi/i));
    expect(screen.getAllByRole('button', { name: 'Thu gọn', exact: true })).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(/Lý do hủy đơn/i, { selector: 'select' }), {
      target: { value: 'CUSTOMER_REQUEST' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    await waitFor(() => {
      expect(screen.getByText(/đối soát thủ công \(202\)/i)).toBeTruthy();
      expect(screen.getByText(/Kiểm tra giao dịch với bộ phận thanh toán/i)).toBeTruthy();
      expect(screen.queryByText(/Refund escalated for manual reconciliation/i)).toBeNull();
    });

    const cancelCall = fetchSpy.mock.calls.find(
      ([url, options]) =>
        options?.method === 'POST' && url.includes(`/admin/bookings/${BOOKING_ID}/cancel`),
    );
    expect(cancelCall).toBeTruthy();
    expect(JSON.parse(cancelCall[1].body)).toEqual({ reason: 'CUSTOMER_REQUEST' });
  });

  it('requires explicit Sandbox consent and sends only the decision for the displayed attempt', async () => {
    const row = {
      id: BOOKING_ID,
      bookingCode: 'CBK9F4K2M8',
      cinemaId: CINEMA_ID,
      showtimeId: SHOWTIME_ID,
      startAt: '2026-12-27T13:00:00.000Z',
      status: 'CONFIRMED',
      refundStatus: 'MANUAL_REVIEW',
      totalVnd: 250000,
      createdAt: '2026-12-25T09:00:00.000Z',
      seatCodes: ['E5'],
      combos: [],
    };
    let decision;
    mockApiFetch(async (url, options) => {
      if (url.includes('/refund-review')) {
        if (options.method === 'POST') decision = JSON.parse(options.body);
        return apiResponse({
          data: {
            method: 'MANUAL_SIMULATED',
            attempt: 2,
            enabled: true,
            status: 'PENDING',
            sentToProvider: true,
            amountVnd: 250000,
            requestedAt: row.createdAt,
          },
        });
      }
      return url.includes(BOOKING_ID)
        ? apiResponse({ data: row })
        : apiResponse({
            data: [row],
            meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
          });
    });
    renderPage({ initialEntry: '/admin/bookings', user: { roles: ['ADMIN'] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Chi tiết' }));
    const review = await screen.findByRole('button', { name: 'Đối soát hoàn tiền' });
    expect(screen.getAllByText('Cần đối soát thủ công')).toHaveLength(2);
    const reviewDialog = screen.getByText('Giao dịch gốc').closest('dialog');
    expect(reviewDialog.open).toBe(false);
    fireEvent.click(review);
    expect(reviewDialog.open).toBe(true);
    expect(screen.queryByRole('button', { name: /Hủy đơn vận hành/i })).toBeNull();
    const submit = screen.getByRole('button', { name: 'Xác nhận hoàn tiền' });
    expect(screen.queryByLabelText('Lý do khác')).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: /^Lý do hoàn tiền/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Khác' }));
    fireEvent.click(submit);
    await screen.findByText(/Hãy nhập lý do hoàn tiền/);
    fireEvent.change(screen.getByLabelText('Lý do khác'), {
      target: { value: 'Sandbox test' },
    });
    fireEvent.click(submit);
    await screen.findByText('Vui lòng xác nhận trước khi tiếp tục');
    expect(decision).toBeUndefined();
    expect(screen.getByText(/Không chuyển tiền qua VNPAY/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Tôi xác nhận hủy vé/ }));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(decision).toEqual({
        decision: 'APPROVE',
        attempt: 2,
        note: 'Sandbox test',
        acknowledgeSimulation: true,
      }),
    );
  });
  it('refreshes authoritative state without replaying cancel on 409 REFUND_STATE_CONFLICT', async () => {
    let cancelCalls = 0;
    let listCalls = 0;

    mockApiFetch(async (url, options) => {
      if (options?.method === 'POST' && url.includes(`/admin/bookings/${BOOKING_ID}/cancel`)) {
        cancelCalls += 1;
        return {
          ok: false,
          status: 409,
          json: async () => ({
            error: {
              code: 'REFUND_STATE_CONFLICT',
              message: 'Concurrent refund state conflict',
            },
          }),
        };
      }
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: cancelCalls ? 'PENDING' : 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['E5'],
              combos: [],
            },
          }),
        };
      }
      listCalls += 1;
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: listCalls > 1 ? 'PENDING' : 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        }),
      };
    });

    renderPage({ initialEntry: '/admin/bookings', user: { roles: ['ADMIN'] } });

    await waitFor(() => {
      expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));
    await waitFor(() => {
      expect(screen.getByText('E5')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    await waitFor(() => {
      expect(screen.getByText(/không tự gửi lại yêu cầu hủy/i)).toBeTruthy();
    });

    await waitFor(() => {
      expect(listCalls).toBeGreaterThanOrEqual(2);
    });
    expect(cancelCalls).toBe(1);
  });

  it('hides admin cancel control for MANAGER read-only role', async () => {
    mockApiFetch(async (url) => {
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['E5'],
              combos: [],
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        }),
      };
    });

    renderPage({ initialEntry: '/manager/bookings', user: { roles: ['manager'] } });

    await waitFor(() => {
      expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));
    await waitFor(() => {
      expect(screen.getByText('E5')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /Hủy đơn vận hành/i })).toBeNull();
  });

  it.each([
    ['missing user', undefined],
    ['missing roles array', {}],
    ['legacy singular role string only', { role: 'ADMIN' }],
    ['empty roles array', { roles: [] }],
  ])('hides admin cancel control when %s (fail closed)', async (_label, userValue) => {
    mockApiFetch(async (url) => {
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['E5'],
              combos: [],
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBK9F4K2M8',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        }),
      };
    });

    renderPage({ initialEntry: '/admin/bookings', user: userValue });

    await waitFor(() => {
      expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));
    await waitFor(() => {
      expect(screen.getByText('E5')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: /Hủy đơn vận hành/i })).toBeNull();
  });

  it('isolates cancel feedback and resets cancelReason when switching detail drawer from booking A to B', async () => {
    const BOOKING_B_ID = '66666666-6666-4666-8666-666666666666';
    let resolveCancelA;
    const cancelPromiseA = new Promise((resolve) => {
      resolveCancelA = resolve;
    });

    mockApiFetch(async (url, options) => {
      if (options?.method === 'POST' && url.includes(`/admin/bookings/${BOOKING_ID}/cancel`)) {
        return cancelPromiseA;
      }
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBKAAAA111',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['A1'],
              combos: [],
            },
          }),
        };
      }
      if (url.includes(`/manager/bookings/${BOOKING_B_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_B_ID,
              bookingCode: 'CBKBBBB222',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T15:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 180000,
              createdAt: '2026-12-25T09:10:00.000Z',
              seatCodes: ['B2'],
              combos: [],
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBKAAAA111',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 250000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
            {
              id: BOOKING_B_ID,
              bookingCode: 'CBKBBBB222',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T15:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 180000,
              createdAt: '2026-12-25T09:10:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 2, totalPages: 1 },
        }),
      };
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const router = createMemoryRouter(
      [{ path: '/admin/bookings', Component: ManagerBookingsPage }],
      {
        initialEntries: ['/admin/bookings'],
      },
    );

    render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-ops-token',
          user: { roles: ['admin'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    await waitFor(() => expect(screen.getByText('CBKAAAA111')).toBeTruthy());
    const detailButtons = screen.getAllByRole('button', { name: 'Chi tiết' });
    fireEvent.click(detailButtons[0]);
    await waitFor(() => expect(screen.getByText('A1')).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/Lý do hủy đơn/i, { selector: 'select' }), {
      target: { value: 'CUSTOMER_REQUEST' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận hủy đơn/i }));

    // Switch drawer to booking B before booking A cancel response arrives.
    fireEvent.click(detailButtons[1]);
    await waitFor(() => expect(screen.getByText('B2')).toBeTruthy());
    expect(screen.getByLabelText(/Lý do hủy đơn/i, { selector: 'select' }).value).toBe(
      'OPERATIONAL_ISSUE',
    );

    resolveCancelA({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          bookingCode: 'CBKAAAA111',
          status: 'CANCELLED',
          refundStatus: 'SUCCEEDED',
          refundedAmountVnd: 250000,
          cancelledAt: '2026-12-25T10:00:00.000Z',
        },
      }),
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['tv4-admin-bookings'] });
    });
    expect(screen.queryByText(/Đã hủy và hoàn tiền thành công/i)).toBeNull();
    expect(screen.getByLabelText(/Lý do hủy đơn/i, { selector: 'select' }).value).toBe(
      'OPERATIONAL_ISSUE',
    );
  });

  it('syncs filterDraft inputs with URL params during Back/Forward navigation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse({
        data: [],
        meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 },
      }),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{ path: '/manager/bookings', Component: ManagerBookingsPage }],
      { initialEntries: ['/manager/bookings?bookingCode=CBKFIRST1'] },
    );

    render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-ops-token',
          user: { roles: ['manager'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByDisplayValue('CBKFIRST1')).toBeTruthy();
    await router.navigate('/manager/bookings?bookingCode=CBKSECOND2');
    expect(await screen.findByDisplayValue('CBKSECOND2')).toBeTruthy();
    await router.navigate(-1);
    expect(await screen.findByDisplayValue('CBKFIRST1')).toBeTruthy();
  });

  it('isolates list and detail drawer cache across manager A -> logout -> manager B without putting tokens in queryKey', async () => {
    let resolveManagerB;
    const promiseManagerB = new Promise((resolve) => {
      resolveManagerB = resolve;
    });

    const fetchSpy = mockApiFetch((url, options) => {
      if (requestHeader(options, 'Authorization') === 'Bearer jwt-manager-a') {
        if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: {
                id: BOOKING_ID,
                bookingCode: 'CBKCLUSTERA1',
                cinemaId: CINEMA_ID,
                showtimeId: SHOWTIME_ID,
                startAt: '2026-12-27T13:00:00.000Z',
                status: 'CONFIRMED',
                refundStatus: 'NONE',
                totalVnd: 250000,
                createdAt: '2026-12-25T09:00:00.000Z',
                seatCodes: ['G1', 'G2'],
                combos: [],
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: [
              {
                id: BOOKING_ID,
                bookingCode: 'CBKCLUSTERA1',
                cinemaId: CINEMA_ID,
                showtimeId: SHOWTIME_ID,
                startAt: '2026-12-27T13:00:00.000Z',
                status: 'CONFIRMED',
                refundStatus: 'NONE',
                totalVnd: 250000,
                createdAt: '2026-12-25T09:00:00.000Z',
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
          }),
        });
      }
      return promiseManagerB;
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const router = createMemoryRouter(
      [{ path: '/manager/bookings', Component: ManagerBookingsPage }],
      { initialEntries: ['/manager/bookings?status=CONFIRMED'] },
    );

    const { rerender } = render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-manager-a',
          user: { id: 'mgr-a', roles: ['manager'], clusterIds: ['cluster-a'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('CBKCLUSTERA1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(await screen.findByText('G1, G2')).toBeTruthy();

    // Logout clears list and closes drawer immediately.
    rerender(
      <AuthContext.Provider value={{ accessToken: null, user: null, setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(screen.queryByText('CBKCLUSTERA1')).toBeNull();
    expect(screen.queryByText('G1, G2')).toBeNull();

    // Login as Manager B (different cluster) within 10s using identical filters.
    const callsBeforeB = fetchSpy.mock.calls.length;
    rerender(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-manager-b',
          user: { id: 'mgr-b', roles: ['manager'], clusterIds: ['cluster-b'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    // While B is loading, A's booking and drawer MUST NOT be visible.
    expect(screen.queryByText('CBKCLUSTERA1')).toBeNull();
    expect(screen.queryByText('G1, G2')).toBeNull();
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBe(callsBeforeB + 1));

    resolveManagerB({
      ok: true,
      json: async () => ({
        data: [],
        meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 },
      }),
    });

    expect(await screen.findByText(/Không tìm thấy đơn đặt vé phù hợp/i)).toBeTruthy();
    expect(screen.queryByText('CBKCLUSTERA1')).toBeNull();
    expect(screen.queryByText('G1, G2')).toBeNull();

    const serializedKeys = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    );
    expect(serializedKeys).not.toContain('jwt-manager-a');
    expect(serializedKeys).not.toContain('jwt-manager-b');
  });

  it('resets drawer and isolates cache when clusterIds scope changes within the same token', async () => {
    const fetchSpy = mockApiFetch(async (url) => {
      if (url.includes(`/manager/bookings/${BOOKING_ID}`)) {
        return {
          ok: true,
          json: async () => ({
            data: {
              id: BOOKING_ID,
              bookingCode: 'CBKSCOPE01',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 200000,
              createdAt: '2026-12-25T09:00:00.000Z',
              seatCodes: ['C1'],
              combos: [],
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: BOOKING_ID,
              bookingCode: 'CBKSCOPE01',
              cinemaId: CINEMA_ID,
              showtimeId: SHOWTIME_ID,
              startAt: '2026-12-27T13:00:00.000Z',
              status: 'CONFIRMED',
              refundStatus: 'NONE',
              totalVnd: 200000,
              createdAt: '2026-12-25T09:00:00.000Z',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        }),
      };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{ path: '/manager/bookings', Component: ManagerBookingsPage }],
      { initialEntries: ['/manager/bookings'] },
    );

    const { rerender } = render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-same-token',
          user: { id: 'mgr-1', roles: ['manager'], clusterIds: ['cluster-a'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('CBKSCOPE01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));
    expect(await screen.findByText('C1')).toBeTruthy();

    const callsBeforeScopeChange = fetchSpy.mock.calls.length;
    rerender(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-same-token',
          user: { id: 'mgr-1', roles: ['manager'], clusterIds: ['cluster-b'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.queryByText('C1')).toBeNull();
    });
    await waitFor(() => {
      expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsBeforeScopeChange);
    });
  });
});
