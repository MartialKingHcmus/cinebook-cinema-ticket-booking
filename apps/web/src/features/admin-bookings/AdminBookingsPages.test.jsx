// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { ManagerBookingsPage } from './ManagerBookingsPage.jsx';

const BOOKING_ID = '33333333-3333-4333-8333-333333333333';
const CINEMA_ID = '44444444-4444-4444-8444-444444444444';
const SHOWTIME_ID = '55555555-5555-4555-8555-555555555555';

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
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('loads redacted bookings list, opens detail, and handles 202 MANUAL_REVIEW cancel', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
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

    fireEvent.click(screen.getByRole('button', { name: 'Chi tiết' }));

    await waitFor(() => {
      expect(screen.getByText('E5, E6')).toBeTruthy();
    });
    expect(screen.getByText(/Combo Đôi/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    fireEvent.change(screen.getByLabelText(/Lý do hủy đơn/i), {
      target: { value: 'CUSTOMER_REQUEST' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy đơn/i }));

    await waitFor(() => {
      expect(screen.getByText(/đối soát thủ công \(202\)/i)).toBeTruthy();
    });

    const cancelCall = fetchSpy.mock.calls.find(
      ([url, options]) =>
        options?.method === 'POST' && url.includes(`/admin/bookings/${BOOKING_ID}/cancel`),
    );
    expect(cancelCall).toBeTruthy();
    expect(JSON.parse(cancelCall[1].body)).toEqual({ reason: 'CUSTOMER_REQUEST' });
  });

  it('refreshes authoritative state without replaying cancel on 409 REFUND_STATE_CONFLICT', async () => {
    let cancelCalls = 0;
    let listCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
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
              refundStatus: 'PENDING',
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
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy đơn/i }));

    await waitFor(() => {
      expect(screen.getByText(/không tự gửi lại yêu cầu hủy/i)).toBeTruthy();
    });

    await waitFor(() => {
      expect(listCalls).toBeGreaterThanOrEqual(2);
    });
    expect(cancelCalls).toBe(1);
  });

  it('hides admin cancel control for MANAGER read-only role', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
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
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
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

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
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

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    fireEvent.change(screen.getByLabelText(/Lý do hủy đơn/i), {
      target: { value: 'CUSTOMER_REQUEST' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy đơn/i }));

    // Switch drawer to booking B before booking A cancel response arrives.
    fireEvent.click(detailButtons[1]);
    await waitFor(() => expect(screen.getByText('B2')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn vận hành/i }));
    expect(screen.getByLabelText(/Lý do hủy đơn/i).value).toBe('OPERATIONAL_ISSUE');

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
    expect(screen.getByLabelText(/Lý do hủy đơn/i).value).toBe('OPERATIONAL_ISSUE');
  });

  it('syncs filterDraft inputs with URL params during Back/Forward navigation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [],
        meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 },
      }),
    });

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
});
