// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { QrCameraScanner } from './QrCameraScanner.jsx';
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
      expect(screen.getByText(/Hợp lệ, chờ xác nhận/i)).toBeTruthy();
    });
    expect(screen.getByText('Nguyễn Văn A')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Xác nhận vào rạp/i }));

    await waitFor(() => {
      expect(screen.getByText(/Check-in thành công/i)).toBeTruthy();
    });
    expect(qrInput.value).toBe('');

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

  it('handles 403 cluster scope denial clearly on attendees page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      apiResponse(
        {
          error: { code: 'FORBIDDEN', message: 'Outside assigned cluster' },
        },
        403,
      ),
    );

    renderWithProviders(
      [{ path: '/staff/showtimes/:showtimeId/attendees', Component: ShowtimeAttendeesPage }],
      { initialEntry: `/staff/showtimes/${SHOWTIME_ID}/attendees` },
    );

    await waitFor(() => {
      expect(screen.getByText(/Không có quyền truy cập cụm rạp/i)).toBeTruthy();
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
    for (const pickerButton of screen.getAllByRole('button', { name: /Đổi suất chiếu/i })) {
      expect(pickerButton.disabled).toBe(true);
      fireEvent.click(pickerButton);
    }
    const cameraButton = screen.getByRole('button', { name: /Quét QR bằng camera/i });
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
    expect(screen.getByText(/Hợp lệ, chờ xác nhận/i)).toBeTruthy();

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
        fireEvent.click(screen.getAllByRole('button', { name: 'Đổi suất chiếu' })[0]);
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
        fireEvent.click(screen.getByRole('button', { name: 'Quét QR bằng camera' }));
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

    // Redirect staff directly to the ticket's valid showtime
    fireEvent.click(screen.getByRole('button', { name: /Chuyển sang suất chiếu hợp lệ/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/ID suất chiếu/i).value).toBe(TARGET_SHOWTIME_ID);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /Xác nhận vào rạp/i })).toBeNull();
    fireEvent.change(screen.getByLabelText(/Mã QR vé/i), { target: { value: 'qr_unconfirmed' } });
    fireEvent.click(screen.getByRole('button', { name: /Kiểm tra vé/i }));
    await waitFor(() => {
      expect(screen.getByText(/Đơn đặt vé chưa được xác nhận/i)).toBeTruthy();
    });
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
          error: { code: 'FORBIDDEN', message: 'Outside assigned cluster' },
        },
        403,
      ),
    );

    expect(await screen.findByText(/Không có quyền truy cập cụm rạp/i)).toBeTruthy();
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
