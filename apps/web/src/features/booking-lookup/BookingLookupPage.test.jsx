// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { BookingLookupPage } from './index.js';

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
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('displays masked booking summary and handles 202 MANUAL_REVIEW cancellation clearly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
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
      }),
    );

    renderLookup('/bookings/CBK9F4K2M8');
    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();
    expect(screen.getByText('***@example.com')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.change(screen.getByLabelText(/Email đã dùng khi đặt vé/i), {
      target: { value: 'guest@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy/i }));

    expect(await screen.findByText(/automatic retry has stopped/i)).toBeTruthy();
  });

  it('refreshes booking state instead of replaying cancel on 409 REFUND_STATE_CONFLICT', async () => {
    let getCount = 0;
    let cancelCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init = {}) => {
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
      }),
    );

    renderLookup('/bookings/CBK9F4K2M8', { accessToken: 'cust-jwt' });
    fireEvent.click(await screen.findByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy/i }));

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

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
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
      }),
    );

    renderLookup('/bookings/CBK9F4K2M8');
    expect(await screen.findByText('Mưa Đỏ')).toBeTruthy();

    // Start cancellation for booking A with email.
    fireEvent.click(screen.getByRole('button', { name: /Hủy đơn & Hoàn tiền/i }));
    fireEvent.change(screen.getByLabelText(/Email đã dùng khi đặt vé/i), {
      target: { value: 'alice@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận hủy/i }));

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
      // Wait for microtask flush; B must still show zero feedback from A.
      expect(screen.getByText('Địa Đạo')).toBeTruthy();
    });
    expect(screen.queryByText(/Đã hủy đơn và hoàn tiền/i)).toBeNull();
    expect(screen.getByLabelText(/Email đã dùng khi đặt vé/i).value).toBe('');
    // Booking A's query key is invalidated (and inactive until visited), never B's.
    expect(getACount).toBe(getABefore);
  });
});
