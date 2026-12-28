// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cinemaQueryKeys, getAuthCacheScope } from './cinemas.api.js';
import { CinemasAdminPage } from './CinemasAdminPage.jsx';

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
  return {
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
    client,
  };
}

describe('CinemasAdminPage', () => {
  it('renders cluster and cinema tables from API', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '20000000-0000-4000-8000-000000000001',
                code: 'HCM-CENTRAL',
                name: 'Cinebook TP.HCM Trung Tâm',
                address: 'Quận 1, TP.HCM',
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
              id: '30000000-0000-4000-8000-000000000001',
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: 'Cinebook Nguyễn Trãi',
              address: '123 Nguyễn Trãi, Q1',
              phone: '02838123456',
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="tok" />);

    expect(await screen.findByText('Cinebook Nguyễn Trãi')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Danh sách rạp chiếu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa Cinebook Nguyễn Trãi' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByLabelText('Cụm rạp').value).toBe('20000000-0000-4000-8000-000000000001');
    fireEvent.change(form.getByLabelText('Tên rạp'), { target: { value: 'Rạp mới' } });
    fireEvent.click(form.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const patch = globalThis.fetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(JSON.parse(patch[1].body)).toMatchObject({ name: 'Rạp mới', phone: '02838123456' });
    fireEvent.click(screen.getByRole('tab', { name: 'Cụm rạp' }));
    expect(await screen.findByText('(HCM-CENTRAL)')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Danh sách cụm rạp' })).toBeTruthy();
  });

  it('isolates query cache keys by auth scope without exposing raw tokens', () => {
    const publicKey = cinemaQueryKeys.cinemas({ page: 1 });
    const adminAKey = cinemaQueryKeys.cinemas({ page: 1 }, 'secret-admin-token-a');
    const adminBKey = cinemaQueryKeys.cinemas({ page: 1 }, 'secret-admin-token-b');

    expect(getAuthCacheScope()).toBe('public');
    expect(publicKey).not.toEqual(adminAKey);
    expect(adminAKey).not.toEqual(adminBKey);
    expect(JSON.stringify(adminAKey)).not.toContain('secret-admin-token-a');
  });

  it('supports filtering INACTIVE cinemas and reactivating them via ConfirmDialog', async () => {
    const requests = [];
    let cinemaStatus = 'INACTIVE';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers });
      if (String(url).includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'PATCH') {
        cinemaStatus = JSON.parse(init.body).status;
        return new Response(
          JSON.stringify({
            data: {
              id: '30000000-0000-4000-8000-000000000002',
              status: 'ACTIVE',
            },
            meta: { requestId: 'r3' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const query = new URL(String(url)).searchParams;
      const status = query.get('status');
      return new Response(
        JSON.stringify({
          data:
            !status || status === cinemaStatus
              ? [
                  {
                    id: '30000000-0000-4000-8000-000000000002',
                    clusterId: '20000000-0000-4000-8000-000000000001',
                    name: 'Cinebook Đang Bảo Trì',
                    address: '456 Lê Lợi, Q1',
                    phone: null,
                    status: 'INACTIVE',
                  },
                ].map((cinema) => ({ ...cinema, status: cinemaStatus }))
              : [],
          meta: {
            page: 1,
            pageSize: 50,
            totalItems: !status || status === cinemaStatus ? 1 : 0,
            totalPages: 1,
            requestId: 'r2',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Cinebook Đang Bảo Trì')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc rạp theo trạng thái'), {
      target: { value: 'INACTIVE' },
    });

    await waitFor(() => {
      expect(
        requests.some(
          (req) => req.url.includes('/admin/cinemas') && req.url.includes('status=INACTIVE'),
        ),
      ).toBe(true);
    });
    expect(requests.some((req) => req.url.includes('/admin/cinemas'))).toBe(true);
    expect(
      requests.some((req) => {
        const path = new URL(req.url).pathname;
        return path.endsWith('/cinemas') && !path.includes('/admin/cinemas');
      }),
    ).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: 'Kích hoạt' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Xác nhận kích hoạt lại')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kích hoạt' }));

    await waitFor(() => {
      expect(
        requests.some(
          (req) =>
            req.method === 'PATCH' &&
            req.url.includes('/admin/cinemas/30000000-0000-4000-8000-000000000002'),
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('Chưa có rạp chiếu')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lọc rạp theo trạng thái'), {
      target: { value: 'ACTIVE' },
    });
    expect(await screen.findByText('Cinebook Đang Bảo Trì')).toBeTruthy();
  });

  it('supports multi-page pagination and resets to page 1 when filters change', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const isPage2 = urlStr.includes('page=2');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: isPage2
                ? '30000000-0000-4000-8000-000000000099'
                : '30000000-0000-4000-8000-000000000001',
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: isPage2 ? 'Cinebook Trang 2' : 'Cinebook Trang 1',
              address: '123 Nguyễn Trãi',
              phone: null,
              status: 'ACTIVE',
            },
          ],
          meta: {
            page: isPage2 ? 2 : 1,
            pageSize: 50,
            totalItems: 75,
            totalPages: 2,
            requestId: 'r2',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Cinebook Trang 1')).toBeTruthy();
    expect(screen.getByText('Trang 1 / 2')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm kiếm'), { target: { value: 'trang 2' } });
    expect(await screen.findByText('Cinebook Trang 2')).toBeTruthy();
    expect(screen.queryByText('Cinebook Trang 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Trang sau' }).disabled).toBe(false),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(await screen.findByText('Cinebook Trang 2')).toBeTruthy();
    expect(screen.getByText('Trang 2 / 2')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Lọc rạp theo trạng thái'), {
      target: { value: 'ACTIVE' },
    });

    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('page=1') && u.includes('status=ACTIVE'))).toBe(
        true,
      );
    });
  });

  it('supports multi-page pagination and resets to page 1 when filters change', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/admin/cinema-clusters')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const isPage2 = urlStr.includes('page=2');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: isPage2
                ? '30000000-0000-4000-8000-000000000099'
                : '30000000-0000-4000-8000-000000000001',
              clusterId: '20000000-0000-4000-8000-000000000001',
              name: isPage2 ? 'Cinebook Trang 2' : 'Cinebook Trang 1',
              address: '123 Nguyễn Trãi',
              phone: null,
              status: 'ACTIVE',
            },
          ],
          meta: {
            page: isPage2 ? 2 : 1,
            pageSize: 50,
            totalItems: 75,
            totalPages: 2,
            requestId: 'r2',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<CinemasAdminPage accessToken="admin-jwt" />);

    expect(await screen.findByText('Cinebook Trang 1')).toBeTruthy();
    expect(screen.getByText('Trang 1 / 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(await screen.findByText('Cinebook Trang 2')).toBeTruthy();
    expect(screen.getByText('Trang 2 / 2')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Lọc rạp theo trạng thái'), {
      target: { value: 'ACTIVE' },
    });

    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('page=1') && u.includes('status=ACTIVE'))).toBe(
        true,
      );
    });
  });

  it('renders loading, empty, and error states cleanly', async () => {
    let shouldFailClusters = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/admin/cinema-clusters')) {
        if (shouldFailClusters) {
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
            meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r1-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 50, totalItems: 0, totalPages: 1, requestId: 'r2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const errorView = renderWithQuery(<CinemasAdminPage accessToken="admin-jwt" />);

    expect(screen.getByText('Đang tải cụm rạp…')).toBeTruthy();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Yêu cầu thất bại. Vui lòng thử lại.');
    expect(alert.textContent).not.toContain('unsafe backend detail sentinel');
    expect(
      errorView.client
        .getQueryCache()
        .getAll()
        .find((query) => query.state.error)?.state.error,
    ).toMatchObject({ status: 500, requestId: '123e4567-e89b-42d3-a456-426614174000' });
    expect(await screen.findByText('Chưa có rạp chiếu')).toBeTruthy();

    shouldFailClusters = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Cụm rạp' }));
    expect(await screen.findByText('Chưa có cụm rạp')).toBeTruthy();
  });
});
