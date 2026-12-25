// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { ShowtimeAttendeesPage } from './ShowtimeAttendeesPage.jsx';
import { StaffCheckInPage } from './StaffCheckInPage.jsx';

const SHOWTIME_ID = '22222222-2222-4222-8222-222222222222';

function renderWithProviders(routes, { initialEntry, accessToken = 'jwt-staff-token' } = {}) {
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

describe('TV4 staff check-in & attendees UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('submits check-in successfully, clears qrToken input, and handles conflict/window errors', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            ticketCode: 'TK9F4K2M8A',
            bookingCode: 'CBK9F4K2M8',
            seatCode: 'C5',
            customerName: 'Nguyễn Văn A',
            status: 'CHECKED_IN',
            checkedInAt: '2026-12-26T12:15:00.000Z',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          error: { code: 'TICKET_ALREADY_USED', message: 'Ticket already checked in' },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 422,
        json: async () => ({
          error: { code: 'CHECKIN_WINDOW_CLOSED', message: 'Check-in window closed' },
        }),
      });

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    const qrInput = screen.getByLabelText(/Mã QR vé/i);
    fireEvent.change(qrInput, { target: { value: 'qr_valid_ticket_1' } });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận check-in/i }));

    await waitFor(() => {
      expect(screen.getByText(/Check-in thành công/i)).toBeTruthy();
    });
    expect(screen.getByText('Nguyễn Văn A')).toBeTruthy();
    expect(qrInput.value).toBe('');

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/\/staff\/check-ins$/);
    expect(JSON.parse(options.body)).toEqual({
      showtimeId: SHOWTIME_ID,
      qrToken: 'qr_valid_ticket_1',
    });

    fireEvent.change(qrInput, { target: { value: 'qr_valid_ticket_1' } });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận check-in/i }));
    await waitFor(() => {
      expect(screen.getByText(/Vé đã được sử dụng/i)).toBeTruthy();
    });

    fireEvent.change(qrInput, { target: { value: 'qr_late_ticket' } });
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận check-in/i }));
    await waitFor(() => {
      expect(screen.getByText(/Ngoài khung giờ check-in/i)).toBeTruthy();
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('shows attendees table filtered via URL params without leaking qrToken', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            ticketCode: 'TK1111AAAA',
            bookingCode: 'CBK1111AAA',
            bookingStatus: 'CONFIRMED',
            ticketStatus: 'VALID',
            seatCode: 'D4',
            seatType: 'VIP',
            customerName: 'Trần Thị B',
            checkedInAt: null,
          },
        ],
        meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
      }),
    });

    renderWithProviders(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntry: `/staff/showtimes/${SHOWTIME_ID}/attendees?status=VALID&q=D4` },
    );

    await waitFor(() => {
      expect(screen.getByText('Trần Thị B')).toBeTruthy();
    });

    expect(screen.getByText('TK1111AAAA')).toBeTruthy();
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain(`/staff/showtimes/${SHOWTIME_ID}/attendees?`);
    expect(url).toContain('status=VALID');
    expect(url).toContain('q=D4');
  });

  it('handles 403 cluster scope denial clearly on attendees page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        error: { code: 'FORBIDDEN', message: 'Outside assigned cluster' },
      }),
    });

    renderWithProviders(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntry: `/staff/showtimes/${SHOWTIME_ID}/attendees` },
    );

    await waitFor(() => {
      expect(screen.getByText(/Không có quyền truy cập cụm rạp/i)).toBeTruthy();
    });
  });
});
