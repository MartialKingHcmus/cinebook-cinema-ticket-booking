// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDefaultSeatGrid } from '../seat-layout/seat-layout.helpers.js';
import { RoomsAdminPage } from './RoomsAdminPage.jsx';

const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';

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

function renderWithQuery(ui) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), client };
}

describe('RoomsAdminPage', () => {
  it('supports standalone cinema selection, opening inline SeatLayoutEditorPage, and confirming status toggle', async () => {
    const requestUrls = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const requestUrl = String(url);
      requestUrls.push(requestUrl);
      const u = String(url);
      if (u.includes('/seats')) {
        return new Response(
          JSON.stringify({
            data: {
              roomId: ROOM_ID,
              layoutVersion: 1,
              totalRows: 1,
              totalCols: 2,
              seats: buildDefaultSeatGrid(1, 2),
            },
            meta: { requestId: 's1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/rooms') && init.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            data: { id: ROOM_ID, status: 'INACTIVE' },
            meta: { requestId: 'p1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (u.includes('/rooms')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: ROOM_ID,
                cinemaId: CINEMA_ID,
                name: 'Phòng 01 - IMAX',
                screenType: 'IMAX',
                supportedFormats: ['2D', 'IMAX'],
                totalRows: 1,
                totalCols: 2,
                layoutVersion: 1,
                status: 'ACTIVE',
              },
            ],
            meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: CINEMA_ID,
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: 'Cinebook Nguyễn Trãi',
              address: '123 Nguyễn Trãi',
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'c1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<RoomsAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Chưa chọn rạp chiếu')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Cinebook Nguyễn Trãi' })).toBeTruthy();
    });
    expect(requestUrls.some((url) => url.includes('/admin/cinemas'))).toBe(true);
    expect(
      requestUrls.some((url) => {
        const path = new URL(url).pathname;
        return path.endsWith('/cinemas') && !path.includes('/admin/cinemas');
      }),
    ).toBe(false);

    fireEvent.change(screen.getByLabelText('Chọn rạp chiếu'), { target: { value: CINEMA_ID } });
    expect(await screen.findByText('Phòng 01 - IMAX')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Danh sách phòng chiếu' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sơ đồ ghế' }));
    expect(await screen.findByText(/Trình chỉnh sửa sơ đồ ghế/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Vô hiệu hóa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vô hiệu hóa' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/admin/rooms/${ROOM_ID}`),
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });

  it('renders error state when loading rooms fails', async () => {
    let shouldFailRooms = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (shouldFailRooms) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'INTERNAL_ERROR',
              message: 'unsafe backend detail sentinel',
              requestId: '123e4567-e89b-42d3-a456-426614174000',
            },
          }),
          {
            status: 500,
            headers: {
              'Content-Type': 'application/json',
              'X-Request-Id': '123e4567-e89b-42d3-a456-426614174000',
            },
          },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r-empty' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const errorView = renderWithQuery(
      <RoomsAdminPage cinemaId={CINEMA_ID} accessToken="admin-jwt" />,
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Yêu cầu thất bại. Vui lòng thử lại.');
    expect(alert.textContent).not.toContain('unsafe backend detail sentinel');
    expect(
      errorView.client
        .getQueryCache()
        .getAll()
        .find((query) => query.state.error)?.state.error,
    ).toMatchObject({ status: 500, requestId: '123e4567-e89b-42d3-a456-426614174000' });

    shouldFailRooms = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Chưa có phòng chiếu')).toBeTruthy();
  });
});
