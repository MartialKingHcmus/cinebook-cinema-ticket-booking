// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { QrCameraScanner } from './QrCameraScanner.jsx';
import { ShowtimeAttendeesPage } from './ShowtimeAttendeesPage.jsx';
import { ShowtimePickerDialog } from './ShowtimePickerDialog.jsx';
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
  let originalShowModal;
  let originalClose;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('verifies ticket first (pending confirmation), admits on confirm, clears qrToken, and handles conflict/window errors', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TK9F4K2M8A',
              bookingCode: 'CBK9F4K2M8',
              seatCode: 'C5',
              customerName: 'Nguyễn Văn A',
              showtimeId: SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T12:30:00.000Z',
              showtimeEndAt: '2026-12-26T14:30:00.000Z',
            },
          },
          200,
        ),
      )
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              ticketCode: 'TK9F4K2M8A',
              bookingCode: 'CBK9F4K2M8',
              seatCode: 'C5',
              customerName: 'Nguyễn Văn A',
              status: 'CHECKED_IN',
              checkedInAt: '2026-12-26T12:15:00.000Z',
            },
          },
          200,
        ),
      )
      .mockResolvedValueOnce(
        apiResponse(
          {
            error: { code: 'TICKET_ALREADY_USED', message: 'Ticket already checked in' },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        apiResponse(
          {
            error: { code: 'CHECKIN_WINDOW_CLOSED', message: 'Check-in window closed' },
          },
          422,
        ),
      );

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    const qrInput = screen.getByLabelText(/Mã QR vé/i);
    fireEvent.change(qrInput, { target: { value: 'qr_valid_ticket_1' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));

    await waitFor(() => {
      expect(screen.getByText(/Vé hợp lệ/i)).toBeTruthy();
    });
    expect(screen.getByText('Nguyễn Văn A')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Xác nhận vào rạp/i }));

    await waitFor(() => {
      expect(screen.getByText(/Check-in thành công/i)).toBeTruthy();
    });
    expect(qrInput.value).toBe('');
    expect(screen.getByText(/Vừa cho vào rạp \(1\)/i)).toBeTruthy();

    const [verifyUrl, verifyOpts] = fetchSpy.mock.calls[0];
    expect(verifyUrl).toMatch(/\/staff\/check-ins\/verify$/);
    expect(JSON.parse(verifyOpts.body)).toEqual({
      showtimeId: SHOWTIME_ID,
      qrToken: 'qr_valid_ticket_1',
    });

    const [checkInUrl, checkInOpts] = fetchSpy.mock.calls[1];
    expect(checkInUrl).toMatch(/\/staff\/check-ins$/);
    expect(JSON.parse(checkInOpts.body)).toEqual({
      showtimeId: SHOWTIME_ID,
      qrToken: 'qr_valid_ticket_1',
    });

    fireEvent.change(qrInput, { target: { value: 'qr_valid_ticket_1' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Vé đã được sử dụng/i)).toBeTruthy();
    });

    fireEvent.change(qrInput, { target: { value: 'qr_late_ticket' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Ngoài khung giờ check-in/i)).toBeTruthy();
    });

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('shows attendees table filtered via URL params without leaking qrToken', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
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
        },
        200,
      ),
    );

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

  it('handles 403 role denial clearly on attendees page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
          error: { code: 'FORBIDDEN', message: 'Staff, manager, or admin role required' },
        },
        403,
      ),
    );

    renderWithProviders(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntry: `/staff/showtimes/${SHOWTIME_ID}/attendees` },
    );

    await waitFor(() => {
      expect(screen.getByText(/Không có quyền thực hiện thao tác/i)).toBeTruthy();
    });
  });

  it('handles 404 SHOWTIME_NOT_FOUND uniformly for out-of-cluster or missing showtimes on attendees page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
          error: { code: 'SHOWTIME_NOT_FOUND', message: 'Showtime not found' },
        },
        404,
      ),
    );

    renderWithProviders(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntry: `/staff/showtimes/${SHOWTIME_ID}/attendees` },
    );

    await waitFor(() => {
      expect(screen.getByText(/Không tìm thấy suất chiếu/i)).toBeTruthy();
    });
  });

  it('handles 404 SHOWTIME_NOT_FOUND uniformly when verifying a ticket for an out-of-cluster showtime', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
          error: { code: 'SHOWTIME_NOT_FOUND', message: 'Showtime not found' },
        },
        404,
      ),
    );

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), {
      target: { value: 'CBK.ValidFormatToken_0123456789abcdef' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra vé' }));

    await waitFor(() => {
      expect(screen.getByText(/Không tìm thấy suất chiếu/i)).toBeTruthy();
    });
  });

  it('ignores stale check-in response from showtime A after navigating to showtime B and invalidates attendees cache on success', async () => {
    const SHOWTIME_B = '99999999-9999-4999-8999-999999999999';
    let resolveCheckInA;
    const promiseA = new Promise((resolve) => {
      resolveCheckInA = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
      const body = options?.body ? JSON.parse(options.body) : {};
      if (String(url).endsWith('/staff/check-ins/verify')) {
        return Promise.resolve(
          apiResponse(
            {
              data: {
                eligible: true,
                status: 'PENDING_CONFIRMATION',
                ticketCode: 'TKAAAA1111',
                bookingCode: 'CBKAAAA111',
                seatCode: 'A1',
                customerName: 'Khách A Cũ',
                showtimeId: body.showtimeId,
                showtimeStartAt: '2026-12-26T12:30:00.000Z',
                showtimeEndAt: '2026-12-26T14:30:00.000Z',
              },
            },
            200,
          ),
        );
      }
      if (body.showtimeId === SHOWTIME_ID) {
        return promiseA;
      }
      return Promise.resolve(
        apiResponse(
          {
            data: {
              ticketCode: 'TKBBBB2222',
              bookingCode: 'CBKBBBB222',
              seatCode: 'B2',
              customerName: 'Khách B',
              status: 'CHECKED_IN',
              checkedInAt: '2026-12-26T12:20:00.000Z',
            },
          },
          200,
        ),
      );
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const router = createMemoryRouter([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntries: [`/staff/check-ins?showtimeId=${SHOWTIME_ID}`],
    });

    render(
      <AuthContext.Provider value={{ accessToken: 'jwt-staff-token', setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), { target: { value: 'qr_showtime_a' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Xác nhận vào rạp/i }));

    await router.navigate(`/staff/check-ins?showtimeId=${SHOWTIME_B}`);
    await waitFor(() => {
      expect(screen.getByLabelText(/ID suất chiếu/i).value).toBe(SHOWTIME_B);
    });
    expect(screen.getByLabelText(/Mã QR vé/i).value).toBe('');

    // Resolve stale check-in A — must NOT show on B, but invalidates A's attendees cache.
    resolveCheckInA(
      apiResponse(
        {
          data: {
            ticketCode: 'TKAAAA1111',
            bookingCode: 'CBKAAAA111',
            seatCode: 'A1',
            customerName: 'Khách A Cũ',
            status: 'CHECKED_IN',
            checkedInAt: '2026-12-26T12:15:00.000Z',
          },
        },
        200,
      ),
    );

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['tv4-staff-check-in', 'attendees', SHOWTIME_ID],
      });
    });
    expect(screen.queryByText('Khách A Cũ')).toBeNull();
  });

  it('locks QR, showtime, camera, and picker while POST /staff/check-ins is pending and renders CHECKED_IN for the confirmed ticket', async () => {
    const OTHER_SHOWTIME = '99999999-9999-4999-8999-999999999999';
    const pendingCheckIn = Promise.withResolvers();
    const checkInRequests = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/staff/check-ins/verify')) {
        return Promise.resolve(
          apiResponse(
            {
              data: {
                eligible: true,
                status: 'PENDING_CONFIRMATION',
                ticketCode: 'TKLOCK1111',
                bookingCode: 'CBKLOCK111',
                seatCode: 'C7',
                customerName: 'Khách Đang Vào Rạp',
                showtimeId: SHOWTIME_ID,
                showtimeStartAt: '2026-12-26T12:30:00.000Z',
                showtimeEndAt: '2026-12-26T14:30:00.000Z',
              },
            },
            200,
          ),
        );
      }
      if (path.endsWith('/staff/check-ins')) {
        checkInRequests.push(JSON.parse(options.body));
        return pendingCheckIn.promise;
      }
      return Promise.resolve(apiResponse({ data: [] }));
    });

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    const showtimeInput = screen.getByLabelText(/ID suất chiếu/i);
    const qrInput = screen.getByLabelText(/Mã QR vé/i);

    fireEvent.change(qrInput, { target: { value: 'qr_confirmed_ticket' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    const confirmButton = await screen.findByRole('button', { name: /Xác nhận vào rạp/i });

    fireEvent.click(confirmButton);
    await waitFor(() => expect(checkInRequests).toHaveLength(1));

    // All mutation-affecting inputs and launchers must be disabled while pending.
    expect(showtimeInput.disabled).toBe(true);
    expect(qrInput.disabled).toBe(true);
    for (const pickerButton of screen.getAllByRole('button', { name: /Đổi suất/i })) {
      expect(pickerButton.disabled).toBe(true);
      fireEvent.click(pickerButton);
    }
    const cameraButton = screen.getByRole('button', { name: /Quét mã QR/i });
    expect(cameraButton.disabled).toBe(true);
    fireEvent.click(cameraButton);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText(/Chọn ảnh chứa mã QR vé/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Đang xác nhận/i }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Kiểm tra vé/i }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Hủy/i }).disabled).toBe(true);

    // Attempt programmatic edits while POST /staff/check-ins is in flight.
    fireEvent.change(qrInput, { target: { value: 'qr_other_ticket' } });
    fireEvent.change(showtimeInput, { target: { value: OTHER_SHOWTIME } });
    expect(qrInput.value).toBe('qr_confirmed_ticket');
    expect(showtimeInput.value).toBe(SHOWTIME_ID);
    expect(screen.queryByText(/Check-in thành công/i)).toBeNull();
    expect(screen.getByText(/Vé hợp lệ/i)).toBeTruthy();

    await act(async () => {
      pendingCheckIn.resolve(
        apiResponse(
          {
            data: {
              ticketCode: 'TKLOCK1111',
              bookingCode: 'CBKLOCK111',
              seatCode: 'C7',
              customerName: 'Khách Đang Vào Rạp',
              status: 'CHECKED_IN',
              checkedInAt: '2026-12-26T12:15:00.000Z',
            },
          },
          200,
        ),
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/Check-in thành công/i)).toBeTruthy();
    });
    expect(screen.getAllByText('Khách Đang Vào Rạp').length).toBeGreaterThan(0);
    expect(screen.getAllByText('C7').length).toBeGreaterThan(0);
    expect(qrInput.value).toBe('');
    expect(showtimeInput.value).toBe(SHOWTIME_ID);
    expect(showtimeInput.disabled).toBe(false);
    expect(qrInput.disabled).toBe(false);
    expect(cameraButton.disabled).toBe(false);
    expect(checkInRequests).toEqual([{ showtimeId: SHOWTIME_ID, qrToken: 'qr_confirmed_ticket' }]);
  });

  it.each(['picker', 'showtime round trip', 'QR round trip', 'camera upload'])(
    'discards an in-flight verification after a %s and only admits the next verified ticket',
    async (inputChange) => {
      const otherShowtime = '99999999-9999-4999-8999-999999999999';
      const pending = Promise.withResolvers();
      const verified = (showtimeId, customerName) =>
        apiResponse({
          data: {
            eligible: true,
            status: 'PENDING_CONFIRMATION',
            ticketCode: 'TKAAAA1111',
            bookingCode: 'CBKAAAA111',
            seatCode: 'A1',
            customerName,
            showtimeId,
            showtimeStartAt: '2026-12-26T12:30:00.000Z',
          },
        });
      const verifyRequests = [];
      const admitRequests = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/staff/check-ins/verify')) {
          const body = JSON.parse(options.body);
          verifyRequests.push(body);
          return verifyRequests.length === 1
            ? pending.promise
            : Promise.resolve(verified(body.showtimeId, 'Khách mới'));
        }
        if (path.endsWith('/staff/check-ins')) {
          admitRequests.push(JSON.parse(options.body));
          return Promise.resolve(
            apiResponse({ data: { status: 'CHECKED_IN', customerName: 'Khách mới' } }),
          );
        }
        const items = String(url).includes('/showtimes?status=on_sale')
          ? [
              {
                id: otherShowtime,
                movieId: 'movie-2',
                cinemaId: 'cinema-2',
                roomId: 'room-2',
                startAt: '2026-12-26T12:30:00.000Z',
                endAt: '2026-12-26T14:30:00.000Z',
                status: 'on_sale',
              },
            ]
          : [];
        return Promise.resolve(apiResponse({ data: items }));
      });

      renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
        initialEntry: '/staff/check-ins?showtimeId=' + SHOWTIME_ID,
      });

      const qr = screen.getByLabelText(/Mã QR vé/i);
      const showtime = screen.getByLabelText(/ID suất chiếu/i);
      fireEvent.change(qr, { target: { value: 'old-qr' } });
      fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
      await waitFor(() => expect(verifyRequests).toHaveLength(1));

      if (inputChange === 'picker') {
        fireEvent.click(screen.getAllByRole('button', { name: 'Đổi suất' })[0]);
        const picker = await screen.findByRole('dialog');
        const item = await within(picker).findByRole('option', { name: /Phim movie-2/i });
        fireEvent.click(item);
        expect(showtime.value).toBe(otherShowtime);
      } else if (inputChange === 'showtime round trip') {
        fireEvent.change(showtime, { target: { value: otherShowtime } });
        fireEvent.change(showtime, { target: { value: SHOWTIME_ID } });
      } else if (inputChange === 'camera upload') {
        vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }));
        vi.stubGlobal(
          'BarcodeDetector',
          class {
            async detect() {
              return [{ rawValue: 'qr-from-camera' }];
            }
          },
        );
        fireEvent.click(screen.getByRole('button', { name: 'Quét mã QR' }));
        const file = new File(['png-bytes'], 'ticket.png', { type: 'image/png' });
        fireEvent.change(screen.getByLabelText(/Chọn ảnh chứa mã QR vé/i), {
          target: { files: [file] },
        });
        await screen.findByText('Khách mới');
        expect(verifyRequests.at(-1)).toEqual({
          showtimeId: SHOWTIME_ID,
          qrToken: 'qr-from-camera',
        });
      } else {
        fireEvent.change(qr, { target: { value: 'another-qr' } });
        fireEvent.change(qr, { target: { value: 'old-qr' } });
      }

      const oldResponse =
        inputChange === 'QR round trip'
          ? apiResponse({ error: { code: 'TICKET_ALREADY_USED', message: 'Old QR' } }, 409)
          : verified(SHOWTIME_ID, 'Khách cũ');
      await act(async () => pending.resolve(oldResponse));
      expect(screen.queryByText('Khách cũ')).toBeNull();
      expect(screen.queryByText(/Vé đã được sử dụng/)).toBeNull();
      if (inputChange !== 'camera upload') {
        expect(screen.queryByRole('button', { name: /Xác nhận vào rạp/i })).toBeNull();
      }
      expect(admitRequests).toEqual([]);

      fireEvent.change(qr, { target: { value: '  new-qr  ' } });
      fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
      await screen.findByText('Khách mới');
      fireEvent.change(qr, { target: { value: 'changed-again' } });
      expect(screen.queryByRole('button', { name: /Xác nhận vào rạp/i })).toBeNull();
      expect(admitRequests).toEqual([]);

      fireEvent.change(qr, { target: { value: '  new-qr  ' } });
      fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
      fireEvent.click(await screen.findByRole('button', { name: /Xác nhận vào rạp/i }));
      await waitFor(() =>
        expect(admitRequests).toEqual([
          { showtimeId: inputChange === 'picker' ? otherShowtime : SHOWTIME_ID, qrToken: 'new-qr' },
        ]),
      );
    },
  );

  it('shows explicit messages for TICKET_WRONG_SHOWTIME (with target showtime redirect) and BOOKING_NOT_CONFIRMED', async () => {
    const TARGET_SHOWTIME_ID = '88888888-8888-4888-8888-888888888888';
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: false,
              status: 'WRONG_SHOWTIME',
              reasonCode: 'TICKET_WRONG_SHOWTIME',
              targetShowtimeId: TARGET_SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T15:00:00.000Z',
              showtimeEndAt: '2026-12-26T17:00:00.000Z',
              ticketCode: 'TKTGT11111',
              bookingCode: 'CBKTGT1111',
              seatCode: 'E2',
              customerName: 'Khách Đúng Suất',
            },
          },
          200,
        ),
      )
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TKTGT11111',
              bookingCode: 'CBKTGT1111',
              seatCode: 'E2',
              customerName: 'Khách Đúng Suất',
              showtimeId: TARGET_SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T15:00:00.000Z',
              showtimeEndAt: '2026-12-26T17:00:00.000Z',
            },
          },
          200,
        ),
      )
      .mockResolvedValueOnce(
        apiResponse(
          {
            error: { code: 'BOOKING_NOT_CONFIRMED', message: 'Not confirmed' },
          },
          409,
        ),
      );

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    const qrInput = screen.getByLabelText(/Mã QR vé/i);
    fireEvent.change(qrInput, { target: { value: 'qr_wrong_showtime' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Vé không thuộc suất chiếu này/i)).toBeTruthy();
    });

    // Redirect staff directly to the ticket's valid showtime — must keep re-verify result visible!
    fireEvent.click(screen.getByRole('button', { name: /Chuyển sang suất chiếu hợp lệ/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/ID suất chiếu/i).value).toBe(TARGET_SHOWTIME_ID);
    });
    await waitFor(() => {
      expect(screen.getByText(/Vé hợp lệ/i)).toBeTruthy();
      expect(screen.getByText('Khách Đúng Suất')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), { target: { value: 'qr_unconfirmed' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Đơn đặt vé chưa được xác nhận/i)).toBeTruthy();
    });
  });

  it('invalidates verified ticket immediately when qrToken or showtimeId changes and ignores stale verify responses', async () => {
    const OTHER_SHOWTIME_ID = '77777777-7777-4777-8777-777777777777';
    let resolveSlowVerify;
    const slowVerifyPromise = new Promise((resolve) => {
      resolveSlowVerify = resolve;
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TKOLD0001',
              bookingCode: 'CBKOLD0001',
              seatCode: 'A1',
              customerName: 'Khách Vé Cũ',
              showtimeId: SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T12:30:00.000Z',
              showtimeEndAt: '2026-12-26T14:30:00.000Z',
            },
          },
          200,
        ),
      )
      .mockImplementationOnce(() => slowVerifyPromise)
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TKNEW0002',
              bookingCode: 'CBKNEW0002',
              seatCode: 'B2',
              customerName: 'Khách Vé Mới',
              showtimeId: OTHER_SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T12:30:00.000Z',
              showtimeEndAt: '2026-12-26T14:30:00.000Z',
            },
          },
          200,
        ),
      );

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    const qrInput = screen.getByLabelText(/Mã QR vé/i);
    const showtimeInput = screen.getByLabelText(/ID suất chiếu/i);

    fireEvent.change(qrInput, { target: { value: 'qr_old_ticket' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Xác nhận vào rạp/i })).toBeTruthy();
    });

    // Changing QR must immediately hide confirm button for the old ticket
    fireEvent.change(qrInput, { target: { value: 'qr_modified_ticket' } });
    expect(screen.queryByRole('button', { name: /Xác nhận vào rạp/i })).toBeNull();
    expect(screen.queryByText('Khách Vé Cũ')).toBeNull();

    // Start slow verify for modified QR, then change showtimeId before it settles
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    fireEvent.change(showtimeInput, { target: { value: OTHER_SHOWTIME_ID } });

    resolveSlowVerify(
      apiResponse(
        {
          data: {
            eligible: true,
            status: 'PENDING_CONFIRMATION',
            ticketCode: 'TKSLOW999',
            bookingCode: 'CBKSLOW999',
            seatCode: 'C9',
            customerName: 'Phản Hồi Chậm Cũ',
            showtimeId: SHOWTIME_ID,
            showtimeStartAt: '2026-12-26T12:30:00.000Z',
            showtimeEndAt: '2026-12-26T14:30:00.000Z',
          },
        },
        200,
      ),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Phản Hồi Chậm Cũ')).toBeNull();
    expect(screen.queryByRole('button', { name: /Xác nhận vào rạp/i })).toBeNull();

    // Verify new ticket under new showtime works normally
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText('Khách Vé Mới')).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('prevents duplicate POST submissions when double-clicking Xác nhận vào rạp', async () => {
    let resolveAdmit;
    const admitPromise = new Promise((resolve) => {
      resolveAdmit = resolve;
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        apiResponse(
          {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TKDBL0001',
              bookingCode: 'CBKDBL0001',
              seatCode: 'F5',
              customerName: 'Khách Double Click',
              showtimeId: SHOWTIME_ID,
              showtimeStartAt: '2026-12-26T12:30:00.000Z',
              showtimeEndAt: '2026-12-26T14:30:00.000Z',
            },
          },
          200,
        ),
      )
      .mockImplementationOnce(() => admitPromise);

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), { target: { value: 'qr_double' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    const confirmBtn = await screen.findByRole('button', { name: /Xác nhận vào rạp/i });

    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      const checkInCalls = fetchSpy.mock.calls.filter(([url]) =>
        String(url).endsWith('/staff/check-ins'),
      );
      expect(checkInCalls).toHaveLength(1);
    });

    resolveAdmit(
      apiResponse(
        {
          data: {
            ticketCode: 'TKDBL0001',
            bookingCode: 'CBKDBL0001',
            seatCode: 'F5',
            customerName: 'Khách Double Click',
            status: 'CHECKED_IN',
            checkedInAt: '2026-12-26T12:15:00.000Z',
          },
        },
        200,
      ),
    );
    await waitFor(() => {
      expect(screen.getByText(/Check-in thành công/i)).toBeTruthy();
    });
    expect(
      fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/staff/check-ins')),
    ).toHaveLength(1);
  });

  it('distinguishes cancelled ticket error state and supports ShowtimePickerDialog collapsible filters', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/showtimes?')) {
        return Promise.resolve(
          apiResponse({
            data: [
              {
                id: SHOWTIME_ID,
                movieId: 'movie-1',
                cinemaId: 'cinema-1',
                roomId: 'room-1',
                format: 'IMAX',
                startAt: new Date(Date.now() + 20 * 60_000).toISOString(),
                endAt: new Date(Date.now() + 140 * 60_000).toISOString(),
                status: 'on_sale',
              },
            ],
          }),
        );
      }
      if (String(url).includes('/movies?')) {
        return Promise.resolve(
          apiResponse({
            data: [{ id: 'movie-1', title: 'Wildwood', posterUrl: null, ageRating: 'T13' }],
          }),
        );
      }
      if (String(url).includes('/cinemas')) {
        return Promise.resolve(
          apiResponse({
            data: [{ id: 'cinema-1', name: 'Cinebook Central' }],
          }),
        );
      }
      if (String(url).endsWith('/rooms')) {
        return Promise.resolve(apiResponse({ data: [{ id: 'room-1', name: 'Phòng 03' }] }));
      }
      return Promise.resolve(
        apiResponse({ error: { code: 'TICKET_CANCELLED', message: 'Ticket cancelled' } }, 409),
      );
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ShowtimePickerDialog open selectedShowtimeId="" onSelect={vi.fn()} onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.queryByLabelText(/Ngày chiếu/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Bộ lọc/i }));
    expect(screen.getByLabelText(/Ngày chiếu/i)).toBeTruthy();
    expect(screen.getByLabelText(/Định dạng/i, { selector: 'select' })).toBeTruthy();

    cleanup();

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });

    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), { target: { value: 'qr_cancelled' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Vé đã bị hủy/i)).toBeTruthy();
    });
    expect(screen.getByText('Bị hủy')).toBeTruthy();
  });

  it('shows clear fallback message when camera permission is denied and when image decode fails', async () => {
    const onDetect = vi.fn();
    const onClose = vi.fn();
    const originalMediaDevices = navigator.mediaDevices;
    const originalCreateImageBitmap = window.createImageBitmap;
    const originalBarcodeDetector = window.BarcodeDetector;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('Denied'), { name: 'NotAllowedError' })),
      },
    });
    window.createImageBitmap = vi.fn().mockRejectedValue(new Error('Corrupt image'));
    window.BarcodeDetector = undefined;

    try {
      render(<QrCameraScanner active onDetect={onDetect} onClose={onClose} />);
      await waitFor(() => {
        expect(screen.getByText(/Quyền camera bị từ chối/i)).toBeTruthy();
      });

      const fileInput = screen.getByLabelText(/Chọn ảnh chứa mã QR vé/i);
      const badFile = new File(['bad'], 'broken.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [badFile] } });
      await waitFor(() => {
        expect(screen.getByText(/Không thể đọc file ảnh đã chọn/i)).toBeTruthy();
      });
      expect(onDetect).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
      window.createImageBitmap = originalCreateImageBitmap;
      window.BarcodeDetector = originalBarcodeDetector;
    }
  });

  it('syncs search input on ShowtimeAttendeesPage during Back/Forward navigation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
          data: [],
          meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 },
        },
        200,
      ),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntries: [`/staff/showtimes/${SHOWTIME_ID}/attendees?q=A1`] },
    );

    render(
      <AuthContext.Provider value={{ accessToken: 'jwt-staff-token', setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByDisplayValue('A1')).toBeTruthy();
    await router.navigate(`/staff/showtimes/${SHOWTIME_ID}/attendees?q=B9`);
    expect(await screen.findByDisplayValue('B9')).toBeTruthy();
    await router.navigate(-1);
    expect(await screen.findByDisplayValue('A1')).toBeTruthy();
  });

  it('isolates attendees cache across staff A -> logout -> staff B without putting tokens in queryKey', async () => {
    let resolveStaffB;
    const promiseStaffB = new Promise((resolve) => {
      resolveStaffB = resolve;
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      if (new Headers(options?.headers).get('Authorization') === 'Bearer jwt-staff-a') {
        return Promise.resolve(
          apiResponse(
            {
              data: [
                {
                  ticketCode: 'TKCLUSTERA1',
                  bookingCode: 'CBKCLUSTERA',
                  bookingStatus: 'CONFIRMED',
                  ticketStatus: 'VALID',
                  seatCode: 'D4',
                  seatType: 'VIP',
                  customerName: 'Trần Thị B',
                  checkedInAt: null,
                },
              ],
              meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
            },
            200,
          ),
        );
      }
      return promiseStaffB;
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntries: [`/staff/showtimes/${SHOWTIME_ID}/attendees`] },
    );

    const { rerender } = render(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-staff-a',
          user: { id: 'staff-a', roles: ['staff'], clusterIds: ['cluster-a'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('Trần Thị B')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Logout
    rerender(
      <AuthContext.Provider value={{ accessToken: null, user: null, setAccessToken: vi.fn() }}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );
    expect(screen.queryByText('Trần Thị B')).toBeNull();

    // Staff B (different cluster) logs in within 10s on the same URL.
    rerender(
      <AuthContext.Provider
        value={{
          accessToken: 'jwt-staff-b',
          user: { id: 'staff-b', roles: ['staff'], clusterIds: ['cluster-b'] },
          setAccessToken: vi.fn(),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AuthContext.Provider>,
    );

    expect(screen.queryByText('Trần Thị B')).toBeNull();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    resolveStaffB(
      apiResponse(
        {
          error: { code: 'SHOWTIME_NOT_FOUND', message: 'Showtime not found' },
        },
        404,
      ),
    );

    expect(await screen.findByText(/Không tìm thấy suất chiếu/i)).toBeTruthy();
    expect(screen.queryByText('Trần Thị B')).toBeNull();

    const serializedKeys = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    );
    expect(serializedKeys).not.toContain('jwt-staff-a');
    expect(serializedKeys).not.toContain('jwt-staff-b');
  });

  it('supports uploading a QR image file in QrCameraScanner and invokes onDetect with decoded token', async () => {
    const onDetect = vi.fn();
    const onClose = vi.fn();
    const mockBitmap = { width: 200, height: 200, close: vi.fn() };
    const originalCreateImageBitmap = window.createImageBitmap;
    const originalBarcodeDetector = window.BarcodeDetector;
    const originalMediaDevices = navigator.mediaDevices;

    window.createImageBitmap = vi.fn().mockResolvedValue(mockBitmap);
    window.BarcodeDetector = class MockBarcodeDetector {
      async detect() {
        return [{ rawValue: 'CBK.ScannedFromImageToken_0123456789abcdef' }];
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });

    try {
      render(<QrCameraScanner active onDetect={onDetect} onClose={onClose} />);
      expect(screen.getByRole('button', { name: /Quét từ ảnh QR/i })).toBeTruthy();

      const fileInput = screen.getByLabelText(/Chọn ảnh chứa mã QR vé/i);
      const fakeFile = new File(['png-bytes'], 'cinebook-ticket.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [fakeFile] } });

      await waitFor(() => {
        expect(onDetect).toHaveBeenCalledWith('CBK.ScannedFromImageToken_0123456789abcdef');
      });
      expect(mockBitmap.close).toHaveBeenCalled();
    } finally {
      window.createImageBitmap = originalCreateImageBitmap;
      window.BarcodeDetector = originalBarcodeDetector;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
    }
  });

  it('ignores stale QR image decode results and errors after QR edit, showtime change, or unmount', async () => {
    const OTHER_SHOWTIME_ID = '66666666-6666-4666-8666-666666666666';
    const originalCreateImageBitmap = window.createImageBitmap;
    const originalBarcodeDetector = window.BarcodeDetector;
    const mockBitmap = { width: 100, height: 100, close: vi.fn() };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    let resolveDecodeA;
    let rejectDecodeB;
    let resolveDecodeC;
    let decodeCall = 0;

    window.createImageBitmap = vi.fn().mockResolvedValue(mockBitmap);
    window.BarcodeDetector = class DeferredBarcodeDetector {
      detect() {
        decodeCall += 1;
        if (decodeCall === 1) {
          return new Promise((resolve) => {
            resolveDecodeA = resolve;
          });
        }
        if (decodeCall === 2) {
          return new Promise((_resolve, reject) => {
            rejectDecodeB = reject;
          });
        }
        return new Promise((resolve) => {
          resolveDecodeC = resolve;
        });
      }
    };

    try {
      // Case 1: User uploads image A, then edits QR to B before A finishes decoding
      const view = renderWithProviders(
        [{ path: '/staff/check-ins', Component: StaffCheckInPage }],
        { initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}` },
      );

      const quickInput = screen.getByLabelText(/Chọn ảnh QR từ thiết bị/i);
      const qrInput = screen.getByLabelText(/Mã QR vé/i);
      const showtimeInput = screen.getByLabelText(/ID suất chiếu/i);

      fireEvent.change(quickInput, {
        target: { files: [new File(['img-a'], 'a.png', { type: 'image/png' })] },
      });
      await waitFor(() => expect(resolveDecodeA).toBeTypeOf('function'));

      fireEvent.change(qrInput, { target: { value: 'qr_manual_B' } });
      resolveDecodeA([{ rawValue: 'qr_stale_A' }]);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(qrInput.value).toBe('qr_manual_B');
      expect(fetchSpy).not.toHaveBeenCalled();

      // Case 2: User uploads image B, then changes showtime before B rejects
      fireEvent.change(quickInput, {
        target: { files: [new File(['img-b'], 'b.png', { type: 'image/png' })] },
      });
      await waitFor(() => expect(rejectDecodeB).toBeTypeOf('function'));

      fireEvent.change(showtimeInput, { target: { value: OTHER_SHOWTIME_ID } });
      rejectDecodeB(new Error('decode failed'));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(screen.queryByRole('alert')).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Case 3: Component unmounts before image C resolves
      fireEvent.change(quickInput, {
        target: { files: [new File(['img-c'], 'c.png', { type: 'image/png' })] },
      });
      await waitFor(() => expect(resolveDecodeC).toBeTypeOf('function'));

      view.unmount();
      resolveDecodeC([{ rawValue: 'qr_after_unmount' }]);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      window.createImageBitmap = originalCreateImageBitmap;
      window.BarcodeDetector = originalBarcodeDetector;
    }
  });

  it('keeps manual QR input when the scanner upload resolves late', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    let resolveDecode;
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }));
    vi.stubGlobal(
      'BarcodeDetector',
      class DeferredScannerDecoder {
        detect() {
          return new Promise((resolve) => {
            resolveDecode = resolve;
          });
        }
      },
    );

    renderWithProviders([{ path: '/staff/check-ins', Component: StaffCheckInPage }], {
      initialEntry: `/staff/check-ins?showtimeId=${SHOWTIME_ID}`,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Quét mã QR', exact: true }));
    const upload = screen.getByLabelText('Chọn ảnh chứa mã QR vé');
    fireEvent.change(upload, {
      target: { files: [new File(['img'], 'ticket.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(resolveDecode).toBeTypeOf('function'));

    const manual = screen.getByLabelText('Mã QR vé');
    fireEvent.change(manual, { target: { value: 'qr_manual_B' } });
    await act(async () => resolveDecode([{ rawValue: 'qr_stale_A' }]));

    expect(manual.value).toBe('qr_manual_B');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores stale file decode inside QrCameraScanner after camera closes', async () => {
    const onDetect = vi.fn();
    const onClose = vi.fn();
    const originalCreateImageBitmap = window.createImageBitmap;
    const originalBarcodeDetector = window.BarcodeDetector;
    const originalMediaDevices = navigator.mediaDevices;
    const mockBitmap = { width: 100, height: 100, close: vi.fn() };
    let resolveDecode;

    window.createImageBitmap = vi.fn().mockResolvedValue(mockBitmap);
    window.BarcodeDetector = class DeferredCameraFileDetector {
      detect() {
        return new Promise((resolve) => {
          resolveDecode = resolve;
        });
      }
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });

    try {
      const { rerender } = render(<QrCameraScanner active onDetect={onDetect} onClose={onClose} />);
      const fileInput = screen.getByLabelText(/Chọn ảnh chứa mã QR vé/i);
      fireEvent.change(fileInput, {
        target: { files: [new File(['img'], 'cam.png', { type: 'image/png' })] },
      });
      await waitFor(() => expect(resolveDecode).toBeTypeOf('function'));

      rerender(<QrCameraScanner active={false} onDetect={onDetect} onClose={onClose} />);
      resolveDecode([{ rawValue: 'qr_stale_camera_file' }]);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(onDetect).not.toHaveBeenCalled();
    } finally {
      window.createImageBitmap = originalCreateImageBitmap;
      window.BarcodeDetector = originalBarcodeDetector;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
    }
  });
});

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
    throw new TypeError('Staff fixture must use a canonical API envelope.');
  }

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': TEST_REQUEST_ID,
    },
  });
}
