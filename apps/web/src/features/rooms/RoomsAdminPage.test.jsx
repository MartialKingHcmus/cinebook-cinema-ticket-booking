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
  it('supports a scoped catalogue, draft-protected seat layout dialog, and confirming status toggle', async () => {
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

    const cinemaTrigger = screen.getByRole('combobox', { name: /^Chọn rạp chiếu:/ });
    await waitFor(() => expect(cinemaTrigger.disabled).toBe(false));
    fireEvent.click(cinemaTrigger);
    const cinemaOption = await screen.findByRole('option', { name: 'Cinebook Nguyễn Trãi' });
    expect(requestUrls.some((url) => url.includes('/admin/cinemas'))).toBe(true);
    expect(
      requestUrls.some((url) => {
        const path = new URL(url).pathname;
        return path.endsWith('/cinemas') && !path.includes('/admin/cinemas');
      }),
    ).toBe(false);

    fireEvent.click(cinemaOption);
    expect(await screen.findByText('Phòng 01 - IMAX')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Danh sách phòng chiếu' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ngừng hoạt động' }));
    await waitFor(() =>
      expect(requestUrls.some((url) => url.includes('status=INACTIVE'))).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tất cả' }));
    fireEvent.change(screen.getByLabelText('Tìm tên phòng'), { target: { value: 'phong 01' } });
    expect(await screen.findByText('Phòng 01 - IMAX')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Định dạng hỗ trợ'), { target: { value: '3D' } });
    expect(await screen.findByText('Không tìm thấy phòng chiếu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Sơ đồ ghế' }));
    const layout = screen.getByRole('dialog', { name: 'Sơ đồ ghế · Phòng 01 - IMAX' });
    expect(await within(layout).findByText(/Trình chỉnh sửa sơ đồ ghế/i)).toBeTruthy();
    expect(layout.className).toContain('w-full');
    fireEvent.click(within(layout).getByRole('button', { name: 'Phóng to sơ đồ' }));
    expect(within(layout).getByRole('button', { name: 'Đặt lại tỷ lệ sơ đồ' }).textContent).toBe(
      '110%',
    );
    const normalSeat = await within(layout).findByRole('button', {
      name: /Ghế A01 - NORMAL - ACTIVE/i,
    });
    fireEvent.click(within(layout).getByRole('button', { name: 'Ghế VIP' }));
    fireEvent.click(normalSeat);
    fireEvent.click(within(layout).getByRole('button', { name: 'Đóng' }));
    let discard = screen.getByRole('dialog', { name: 'Bỏ thay đổi sơ đồ ghế?' });
    fireEvent.click(within(discard).getByRole('button', { name: 'Tiếp tục chỉnh sửa' }));
    expect(within(layout).getByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i })).toBeTruthy();
    fireEvent.click(within(layout).getByRole('button', { name: 'Đóng' }));
    discard = screen.getByRole('dialog', { name: 'Bỏ thay đổi sơ đồ ghế?' });
    fireEvent.click(within(discard).getByRole('button', { name: 'Bỏ thay đổi' }));
    expect(screen.queryByRole('dialog', { name: 'Sơ đồ ghế · Phòng 01 - IMAX' })).toBeNull();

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

  it('creates room dimensions without writing seats and edits only supported metadata fields', async () => {
    const requests = [];
    const room = {
      id: ROOM_ID,
      cinemaId: CINEMA_ID,
      name: 'Phòng 01',
      screenType: '2D',
      supportedFormats: ['2D'],
      totalRows: 4,
      totalCols: 6,
      layoutVersion: 1,
      status: 'ACTIVE',
    };
    const createdId = '40000000-0000-4000-8000-000000000002';
    const respond = (body) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init = {}) => {
      if (init.method === 'POST' || init.method === 'PATCH') {
        const data = JSON.parse(init.body);
        requests.push({ method: init.method, url: String(url), data });
        return respond({
          data: { ...room, ...data, id: init.method === 'POST' ? createdId : ROOM_ID },
          meta: { requestId: 'saved' },
        });
      }
      return respond({
        data: [room],
        meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r' },
      });
    });
    const onSelectRoom = vi.fn();
    renderWithQuery(
      <RoomsAdminPage cinemaId={CINEMA_ID} accessToken="admin-jwt" onSelectRoom={onSelectRoom} />,
    );
    await screen.findByText('Phòng 01');
    fireEvent.click(screen.getByRole('button', { name: 'Thêm phòng chiếu' }));
    let dialog = screen.getByRole('dialog', { name: 'Thêm phòng chiếu mới' });
    expect(within(dialog).getByText('60 ô lưới')).toBeTruthy();
    expect(within(dialog).getByText(/không tự tạo ghế/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Tên phòng'), {
      target: { value: 'Phòng mới' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tăng số hàng' }));
    expect(within(dialog).getByLabelText('Số hàng').value).toBe('7');
    fireEvent.change(within(dialog).getByLabelText('Số cột'), { target: { value: '8' } });
    expect(within(dialog).getByText('56 ô lưới')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo phòng chiếu' }));
    await waitFor(() =>
      expect(onSelectRoom).toHaveBeenCalledWith(expect.objectContaining({ id: createdId })),
    );
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'POST',
        data: {
          name: 'Phòng mới',
          screenType: '2D',
          supportedFormats: ['2D'],
          totalRows: 7,
          totalCols: 8,
          status: 'ACTIVE',
        },
      }),
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa thông tin Phòng 01' }));
    dialog = screen.getByRole('dialog', { name: 'Sửa thông tin phòng chiếu' });
    expect(within(dialog).queryByLabelText('Số hàng')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Tên phòng'), {
      target: { value: 'Phòng đổi tên' },
    });
    fireEvent.change(within(dialog).getByLabelText('Loại màn hình chính'), {
      target: { value: 'IMAX' },
    });
    expect(
      within(dialog)
        .getByRole('button', { name: 'IMAX', pressed: true })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({
      method: 'PATCH',
      url: expect.stringContaining('/admin/rooms/' + ROOM_ID),
      data: { name: 'Phòng đổi tên', screenType: 'IMAX', supportedFormats: ['2D', 'IMAX'] },
    });
    expect(requests[1].data).not.toHaveProperty('totalRows');
    expect(requests[1].data).not.toHaveProperty('status');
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
