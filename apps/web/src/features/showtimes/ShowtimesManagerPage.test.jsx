// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchManagerCinemas,
  fetchManagerRooms,
  normalizeAuthCacheScope,
  showtimeQueryKeys,
} from './showtimes.api.js';
import { ShowtimesManagerPage } from './ShowtimesManagerPage.jsx';

const MOVIE_ID = '10000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const SHOWTIME_ID = '50000000-0000-4000-8000-000000000001';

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

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

async function waitForTerminalMutation(client, index, expectedStatus) {
  await waitFor(() => {
    const mutation = client.getMutationCache().getAll()[index];
    expect(mutation?.state.status).toBe(expectedStatus);
  });
}

function renderWithQuery(ui, client = createTestQueryClient()) {
  const result = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return {
    ...result,
    client,
    rerenderWithQuery: (nextUi) =>
      result.rerender(<QueryClientProvider client={client}>{nextUi}</QueryClientProvider>),
  };
}

const mockScopedCinemas = async () => ({
  data: [{ id: CINEMA_ID, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' }],
  meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-c' },
});

const mockScopedRooms = async () => ({
  data: [
    {
      id: ROOM_ID,
      cinemaId: CINEMA_ID,
      name: 'Phòng IMAX 01',
      supportedFormats: ['2D', 'IMAX'],
      status: 'ACTIVE',
    },
  ],
  meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-r' },
});

describe('TV3 Backoffice Manager UI (Showtimes)', () => {
  it('isolates manager showtime query keys by explicit session cacheScope and skips fetches when unauthenticated (R47-F03)', () => {
    const keyA = showtimeQueryKeys.managerList({ page: 1 }, 'manager-session-1');
    const keyB = showtimeQueryKeys.managerList({ page: 1 }, 'manager-session-2');
    expect(normalizeAuthCacheScope()).toBe('unauthenticated');
    expect(keyA).not.toEqual(keyB);
    expect(keyA).toContain('session:manager-session-1');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderWithQuery(<ShowtimesManagerPage />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản lý chưa sẵn sàng');
    expect(screen.queryByRole('button', { name: 'Tạo suất nháp' })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Token present without cacheScope must also fail closed with zero fetches
    cleanup();
    renderWithQuery(
      <ShowtimesManagerPage
        accessToken="manager-jwt"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản lý chưa sẵn sàng');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not fall back to public cinema/room endpoints when scoped providers are missing (R47-F03-R02)', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/movies')) {
        return new Response(
          JSON.stringify({
            data: [{ id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(
      <ShowtimesManagerPage
        accessToken="manager-jwt"
        cacheScope="mgr-1"
        listManagerCinemas={null}
        listManagerRooms={null}
      />,
    );
    expect(await screen.findByText(/Tích hợp phạm vi rạp\/phòng theo cụm quản lý/)).toBeTruthy();

    expect(screen.getByLabelText('Lọc theo rạp').disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Thêm suất chiếu' }).disabled).toBe(true);

    expect(requestedUrls.some((url) => url.includes('/cinemas'))).toBe(false);
  });

  it('wires ShowtimesManagerPage by default to role-scoped /manager/cinemas and /manager/cinemas/:cinemaId/rooms endpoints (PR #84)', async () => {
    const calls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const urlStr = String(url);
      calls.push({ url: urlStr, method: init?.method || 'GET', headers: init?.headers });

      if (urlStr.includes('/movies')) {
        return new Response(
          JSON.stringify({
            data: [{ id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`/manager/cinemas/${CINEMA_ID}/rooms`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: ROOM_ID,
                cinemaId: CINEMA_ID,
                name: 'Phòng IMAX 01',
                supportedFormats: ['2D', 'IMAX'],
                status: 'ACTIVE',
              },
            ],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-mr' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/manager/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [{ id: CINEMA_ID, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-mc' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/manager/showtimes') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            data: {
              id: SHOWTIME_ID,
              movieId: MOVIE_ID,
              cinemaId: CINEMA_ID,
              roomId: ROOM_ID,
              format: 'IMAX',
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:46:00.000Z',
              status: 'draft',
            },
            meta: { requestId: 'r-create' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    // Render without passing custom listManagerCinemas / listManagerRooms props
    renderWithQuery(<ShowtimesManagerPage accessToken="mgr-default-jwt" cacheScope="mgr-nt-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Thêm suất chiếu' }));
    fireEvent.click(screen.getByRole('combobox', { name: /^Phim:/ }));
    fireEvent.click(await screen.findByRole('option', { name: /Dune 2/ }));
    const cinemaTrigger = screen.getByRole('combobox', { name: /^Rạp chiếu:/ });
    await waitFor(() => expect(cinemaTrigger.disabled).toBe(false));
    fireEvent.click(cinemaTrigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Cinebook Nguyễn Trãi' }));

    const roomTrigger = screen.getByRole('combobox', { name: /^Phòng chiếu:/ });
    await waitFor(() => expect(roomTrigger.disabled).toBe(false));
    fireEvent.click(roomTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /Phòng IMAX 01/ }));
    fireEvent.change(screen.getByLabelText('Định dạng'), { target: { value: 'IMAX' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu (UTC+7)'), {
      target: { value: '2029-06-15T19:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo suất nháp' }));

    expect(await screen.findByText('Đã tạo suất chiếu nháp.')).toBeTruthy();

    const managerCinemaCall = calls.find(
      (c) => c.url.includes('/manager/cinemas') && !c.url.includes('/rooms'),
    );
    const managerRoomCall = calls.find((c) =>
      c.url.includes(`/manager/cinemas/${CINEMA_ID}/rooms`),
    );
    expect(managerCinemaCall).toBeDefined();
    expect(new Headers(managerCinemaCall.headers).get('Authorization')).toBe(
      'Bearer mgr-default-jwt',
    );
    expect(managerCinemaCall.url).not.toContain('clusterIds');
    expect(managerRoomCall).toBeDefined();
    expect(new Headers(managerRoomCall.headers).get('Authorization')).toBe(
      'Bearer mgr-default-jwt',
    );
    // Must never call unscoped public /api/v1/cinemas or /api/v1/cinemas/:id/rooms
    expect(calls.some((c) => /\/api\/v1\/cinemas(\?|$|\/)/.test(c.url))).toBe(false);
  });

  it('isolates cached manager showtimes across session scopes and clears rendered data on logout (R47-F03-R01/R03)', async () => {
    const client = createTestQueryClient();
    let activeFormat = 'IMAX';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/movies')) {
        return new Response(
          JSON.stringify({
            data: [{ id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: SHOWTIME_ID,
              movieId: MOVIE_ID,
              cinemaId: CINEMA_ID,
              roomId: ROOM_ID,
              format: activeFormat,
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:46:00.000Z',
              bufferMinutes: 15,
              occupiedUntilAt: '2029-06-15T15:01:00.000Z',
              status: 'draft',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const { rerenderWithQuery } = renderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-a"
        cacheScope="mgr-a"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
      client,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByRole('button', { name: 'Mở bán' })).toBeTruthy();

    activeFormat = '3D';
    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-b"
        cacheScope="mgr-b"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    await waitFor(() => {
      expect(screen.getAllByText('3D').length).toBeGreaterThanOrEqual(1);
    });

    // Logout: must not render cached protected showtime or publish button
    rerenderWithQuery(
      <ShowtimesManagerPage
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản lý chưa sẵn sàng');
    expect(screen.queryByRole('button', { name: 'Mở bán' })).toBeNull();
  });

  it('creates a draft showtime with +07:00 offset, handles SHOWTIME_OVERLAP, and publishes a draft', async () => {
    const requests = [];
    let failCreateOverlap = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const urlStr = String(url);
      requests.push({
        url: urlStr,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body) : null,
      });

      if (urlStr.includes('/movies')) {
        return new Response(
          JSON.stringify({
            data: [{ id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`/cinemas/${CINEMA_ID}/rooms`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: ROOM_ID,
                cinemaId: CINEMA_ID,
                name: 'Phòng IMAX 01',
                supportedFormats: ['2D', 'IMAX'],
                status: 'ACTIVE',
              },
            ],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-r' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [{ id: CINEMA_ID, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-c' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'POST' && urlStr.endsWith('/publish')) {
        return new Response(
          JSON.stringify({
            data: { id: SHOWTIME_ID, status: 'on_sale' },
            meta: { requestId: 'r-pub' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'POST' && urlStr.includes('/manager/showtimes')) {
        if (failCreateOverlap) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'SHOWTIME_OVERLAP',
                message: 'Overlap',
                requestId: 'r-st-overlap',
              },
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: { id: SHOWTIME_ID, status: 'draft' },
            meta: { requestId: 'r-create' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: SHOWTIME_ID,
              movieId: MOVIE_ID,
              cinemaId: CINEMA_ID,
              roomId: ROOM_ID,
              format: 'IMAX',
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:46:00.000Z',
              bufferMinutes: 15,
              occupiedUntilAt: '2029-06-15T15:01:00.000Z',
              status: 'draft',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(
      <ShowtimesManagerPage
        accessToken="manager-jwt"
        cacheScope="mgr-1"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Thêm suất chiếu' }));
    fireEvent.change(await screen.findByLabelText('Phim'), { target: { value: MOVIE_ID } });
    fireEvent.change(screen.getByLabelText('Rạp chiếu'), { target: { value: CINEMA_ID } });
    expect(await screen.findByText('Phòng IMAX 01 (2D/IMAX)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Phòng chiếu'), { target: { value: ROOM_ID } });
    fireEvent.change(screen.getByLabelText('Định dạng'), { target: { value: 'IMAX' } });
    fireEvent.change(screen.getByLabelText('Giờ bắt đầu (UTC+7)'), {
      target: { value: '2029-06-15T19:00' },
    });

    // First submit hits 409 SHOWTIME_OVERLAP -> single alert rendered inside open dialog, none outside
    const overlapMessage = 'Phòng chiếu đã có lịch trùng (gồm 15 phút buffer dọn phòng).';
    fireEvent.click(screen.getByRole('button', { name: 'Tạo suất nháp' }));
    const openCreateDialog = document.querySelector('dialog[open]');
    expect(openCreateDialog).toBeTruthy();
    const createDialogAlert = await within(openCreateDialog).findByRole('alert');
    expect(createDialogAlert.textContent).toContain(overlapMessage);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByRole('alert')[0]).toBe(createDialogAlert);
    expect(screen.getAllByText(overlapMessage)).toHaveLength(1);

    // Verify RFC 3339 +07:00 conversion
    const createReq = requests.find(
      (r) => r.method === 'POST' && r.url.includes('/manager/showtimes'),
    );
    expect(createReq?.body?.startAt).toBe('2029-06-15T19:00:00+07:00');

    // Second submit succeeds -> closes modal and shows status banner outside
    failCreateOverlap = false;
    fireEvent.click(screen.getByRole('button', { name: 'Tạo suất nháp' }));
    expect(await screen.findByText('Đã tạo suất chiếu nháp.')).toBeTruthy();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Đã tạo suất chiếu nháp.');

    // Publish draft with confirmation dialog
    fireEvent.click(screen.getByRole('button', { name: 'Mở bán' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận mở bán' }));
    await waitFor(() => {
      expect(screen.getByText('Đã mở bán suất chiếu thành công.')).toBeTruthy();
    });
    expect(
      requests.some((r) => r.method === 'POST' && r.url.endsWith(`/${SHOWTIME_ID}/publish`)),
    ).toBe(true);
  });

  it('renders API error alert strictly once inside the edit dialog and closes modal after successful update', async () => {
    const patchRequests = [];
    let failEditOverlap = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/movies')) {
        return new Response(
          JSON.stringify({
            data: [{ id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'PATCH' && urlStr.includes(`/manager/showtimes/${SHOWTIME_ID}`)) {
        patchRequests.push(init.body ? JSON.parse(init.body) : null);
        if (failEditOverlap) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'SHOWTIME_OVERLAP',
                message: 'Overlap on update',
                requestId: 'r-st-patch-overlap',
              },
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              id: SHOWTIME_ID,
              movieId: MOVIE_ID,
              cinemaId: CINEMA_ID,
              roomId: ROOM_ID,
              format: 'IMAX',
              startAt: '2029-06-15T13:00:00.000Z',
              endAt: '2029-06-15T15:46:00.000Z',
              status: 'draft',
            },
            meta: { requestId: 'r-patch-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: SHOWTIME_ID,
              movieId: MOVIE_ID,
              cinemaId: CINEMA_ID,
              roomId: ROOM_ID,
              format: 'IMAX',
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:46:00.000Z',
              bufferMinutes: 15,
              occupiedUntilAt: '2029-06-15T15:01:00.000Z',
              status: 'draft',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(
      <ShowtimesManagerPage
        accessToken="manager-jwt"
        cacheScope="mgr-edit-1"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    const openEditDialog = document.querySelector('dialog[open]');
    expect(openEditDialog).toBeTruthy();
    expect(await within(openEditDialog).findByText('Phòng IMAX 01 (2D/IMAX)')).toBeTruthy();

    fireEvent.change(within(openEditDialog).getByLabelText('Giờ bắt đầu (UTC+7)'), {
      target: { value: '2029-06-15T20:00' },
    });

    // First PATCH fails with 409 SHOWTIME_OVERLAP -> single alert strictly inside dialog, none outside
    const overlapMessage = 'Phòng chiếu đã có lịch trùng (gồm 15 phút buffer dọn phòng).';
    fireEvent.click(within(openEditDialog).getByRole('button', { name: 'Lưu suất chiếu' }));
    const dialogAlert = await within(openEditDialog).findByRole('alert');
    expect(dialogAlert.textContent).toContain(overlapMessage);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByRole('alert')[0]).toBe(dialogAlert);
    expect(screen.getAllByText(overlapMessage)).toHaveLength(1);
    expect(document.querySelector('dialog[open]')).toBe(openEditDialog);

    // Second PATCH succeeds -> closes modal and displays status banner outside
    failEditOverlap = false;
    fireEvent.click(within(openEditDialog).getByRole('button', { name: 'Lưu suất chiếu' }));
    expect(await screen.findByText('Đã cập nhật suất chiếu nháp.')).toBeTruthy();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Đã cập nhật suất chiếu nháp.');
    expect(patchRequests).toHaveLength(2);
    expect(patchRequests[1]?.startAt).toBe('2029-06-15T20:00:00+07:00');
  });

  it('isolates local edit/confirm/pending-mutation state across sessions and resets when scoped providers drop out (R47-F03-R04)', async () => {
    const client = createTestQueryClient();
    const pendingPublishes = [];
    const mutationCalls = [];
    const requestedUrls = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init = {}) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/movies')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [
                { id: MOVIE_ID, title: 'Dune 2', durationMinutes: 166, status: 'now_showing' },
              ],
              meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-m' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (init.method === 'POST' && urlStr.endsWith('/publish')) {
        let resolveRequest;
        const promise = new Promise((resolve) => {
          resolveRequest = resolve;
        });
        const settled = promise.then(() => undefined);
        mutationCalls.push({
          url: urlStr,
          auth: new Headers(init.headers).get('Authorization'),
        });
        pendingPublishes.push({ resolveRequest, settled });
        return promise;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              {
                id: SHOWTIME_ID,
                movieId: MOVIE_ID,
                cinemaId: CINEMA_ID,
                roomId: ROOM_ID,
                format: 'IMAX',
                startAt: '2029-06-15T12:00:00.000Z',
                endAt: '2029-06-15T14:46:00.000Z',
                bufferMinutes: 15,
                occupiedUntilAt: '2029-06-15T15:01:00.000Z',
                status: 'draft',
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-list' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const { rerenderWithQuery } = renderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-a"
        cacheScope="mgr-a"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
      client,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();

    // Session A opens edit dialog & publish confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    expect(screen.getByText('Chỉnh sửa suất chiếu nháp')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở bán' }));
    expect(screen.getByRole('button', { name: 'Xác nhận mở bán' })).toBeTruthy();

    // Logout -> login as session B: no stale edit form or publish confirmation
    rerenderWithQuery(
      <ShowtimesManagerPage
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-b"
        cacheScope="mgr-b"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();
    expect(screen.queryByText('Chỉnh sửa suất chiếu nháp')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xác nhận mở bán' })).toBeNull();

    // Session B starts pending success publish, switches to session C before it settles
    fireEvent.click(screen.getByRole('button', { name: 'Mở bán' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận mở bán' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(1);
    });
    expect(mutationCalls[0].auth).toBe('Bearer jwt-b');

    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-c"
        cacheScope="mgr-c"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    await act(async () => {
      pendingPublishes[0].resolveRequest(
        new Response(
          JSON.stringify({
            data: { id: SHOWTIME_ID, status: 'on_sale' },
            meta: { requestId: 'r-pub-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await pendingPublishes[0].settled;
    });
    await waitForTerminalMutation(client, 0, 'success');
    expect(screen.queryByText('Đã mở bán suất chiếu thành công.')).toBeNull();

    // Session C starts pending error publish, switches to session D before it settles
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở bán' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận mở bán' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(2);
    });
    expect(mutationCalls[1].auth).toBe('Bearer jwt-c');

    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-d"
        cacheScope="mgr-d"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={mockScopedRooms}
      />,
    );
    await act(async () => {
      pendingPublishes[1].resolveRequest(
        new Response(
          JSON.stringify({
            error: {
              code: 'SHOWTIME_NOT_SELLABLE',
              message: 'Not sellable',
              requestId: 'r-st-not-sellable',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await pendingPublishes[1].settled;
    });
    await waitForTerminalMutation(client, 1, 'error');
    expect(
      screen.queryByText(
        'Suất chiếu chưa đủ điều kiện mở bán (kiểm tra giờ bắt đầu, layout ghế ACTIVE/COUPLE và bảng giá hiệu lực).',
      ),
    ).toBeNull();

    // In session D, open edit dialog then swap room provider -> edit/confirm/roomId must reset
    fireEvent.click(screen.getByRole('button', { name: 'Danh sách' }));
    expect(await screen.findByText('Dune 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    expect(screen.getByText('Chỉnh sửa suất chiếu nháp')).toBeTruthy();

    const alternateRoomsProvider = async () => ({
      data: [],
      meta: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0, requestId: 'r-r2' },
    });
    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-d"
        cacheScope="mgr-d"
        listManagerCinemas={mockScopedCinemas}
        listManagerRooms={alternateRoomsProvider}
      />,
    );
    expect(screen.queryByText('Chỉnh sửa suất chiếu nháp')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xác nhận mở bán' })).toBeNull();

    // Drop scoped providers completely -> must reset & never call public fallback
    rerenderWithQuery(
      <ShowtimesManagerPage
        accessToken="jwt-d"
        cacheScope="mgr-d"
        listManagerCinemas={null}
        listManagerRooms={null}
      />,
    );
    expect(await screen.findByText(/Tích hợp phạm vi rạp\/phòng theo cụm quản lý/)).toBeTruthy();
    expect(screen.getByLabelText('Lọc theo rạp').disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Thêm suất chiếu' }).disabled).toBe(true);
    expect(requestedUrls.some((url) => url.includes('/cinemas'))).toBe(false);
    expect(mutationCalls).toHaveLength(2);
  });

  it('fetches role-scoped manager cinemas and rooms via /manager endpoints without client clusterIds (PR #84 contract)', async () => {
    const calls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers });
      if (String(url).includes('/manager/cinemas/')) {
        return new Response(
          JSON.stringify({
            data: [{ id: ROOM_ID, cinemaId: CINEMA_ID, name: 'Phòng IMAX 01', status: 'ACTIVE' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-mr' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ id: CINEMA_ID, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' }],
          meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-mc' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const cinemasRes = await fetchManagerCinemas('mgr-token-84', { status: 'ACTIVE' });
    const roomsRes = await fetchManagerRooms(CINEMA_ID, 'mgr-token-84', { status: 'ACTIVE' });

    expect(cinemasRes.data).toHaveLength(1);
    expect(roomsRes.data).toHaveLength(1);
    expect(calls[0].url).toContain('/manager/cinemas?page=1&pageSize=100&status=ACTIVE');
    expect(calls[0].url).not.toContain('clusterIds');
    expect(new Headers(calls[0].headers).get('Authorization')).toBe('Bearer mgr-token-84');
    expect(calls[1].url).toContain(
      `/manager/cinemas/${CINEMA_ID}/rooms?page=1&pageSize=100&status=ACTIVE`,
    );
    expect(new Headers(calls[1].headers).get('Authorization')).toBe('Bearer mgr-token-84');
  });
});
