// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GenresAdminPage } from './GenresAdminPage.jsx';
import { movieQueryKeys, normalizeCatalogCacheScope } from './movies.api.js';
import { MoviesAdminPage } from './MoviesAdminPage.jsx';

const MOVIE_ID = '10000000-0000-4000-8000-000000000001';
const GENRE_ID = '20000000-0000-4000-8000-000000000001';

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

describe('TV3 Backoffice Admin UI (Movies & Genres)', () => {
  it('opens a modal for creating movies, selects existing genre IDs and submits the unchanged API payload', async () => {
    let payload;
    const requests = [];
    const respond = (data) =>
      Promise.resolve(
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init = {}) => {
      requests.push(String(url));
      if (String(url).includes('/genres')) {
        return respond({
          data: [{ id: GENRE_ID, name: 'Sci-Fi', slug: 'sci-fi' }],
          meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-genre' },
        });
      }
      if (init.method === 'POST') {
        payload = JSON.parse(init.body);
        return respond({
          data: { id: MOVIE_ID, ...payload, genres: [] },
          meta: { requestId: 'r-create' },
        });
      }
      return respond({
        data: [],
        meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-movies' },
      });
    });

    renderWithQuery(<MoviesAdminPage accessToken="jwt-admin" cacheScope="admin" />);
    expect(screen.queryByLabelText('Tên phim')).toBeNull();
    const statusFilter = screen.getByRole('combobox', { name: 'Lọc trạng thái' });
    fireEvent.click(statusFilter);
    fireEvent.click(screen.getByRole('option', { name: 'Đang ẩn' }));
    expect(statusFilter.textContent).toContain('Đang ẩn');
    await waitFor(() => expect(requests.some((url) => url.includes('status=hidden'))).toBe(true));
    fireEvent.click(statusFilter);
    fireEvent.keyDown(statusFilter, { key: 'Home' });
    fireEvent.keyDown(statusFilter, { key: 'Enter' });
    expect(statusFilter.textContent).toContain('Tất cả trạng thái');
    fireEvent.click(screen.getByRole('button', { name: 'Thêm phim mới' }));
    expect(screen.getByRole('dialog', { name: 'Thêm phim mới' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tên phim'), { target: { value: 'Phim thử' } });
    fireEvent.blur(screen.getByLabelText('Tên phim'));
    const picker = screen.getByRole('combobox', { name: 'Thể loại' });
    await waitFor(() => expect(picker.disabled).toBe(false));
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: 'không tồn tại' } });
    expect(screen.queryByRole('option', { name: 'Sci-Fi' })).toBeNull();
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(screen.queryByRole('button', { name: /Bỏ thể loại/ })).toBeNull();
    fireEvent.change(picker, { target: { value: 'sci' } });
    expect(await screen.findByRole('option', { name: 'Sci-Fi' })).toBeTruthy();
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Bỏ thể loại Sci-Fi' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ thể loại Sci-Fi' }));
    expect(screen.queryByRole('button', { name: 'Bỏ thể loại Sci-Fi' })).toBeNull();
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('option', { name: 'Sci-Fi' }));
    const age = screen.getByRole('combobox', { name: 'Phân loại độ tuổi' });
    fireEvent.focus(age);
    fireEvent.change(age, { target: { value: 'T16' } });
    fireEvent.keyDown(age, { key: 'ArrowDown' });
    fireEvent.keyDown(age, { key: 'Enter' });
    expect(age.value).toBe('T16');
    const status = screen.getByRole('combobox', { name: 'Trạng thái', exact: true });
    fireEvent.click(status);
    fireEvent.keyDown(status, { key: 'Home' });
    fireEvent.keyDown(status, { key: 'Enter' });
    expect(status.textContent).toContain('Đang chiếu');
    fireEvent.click(screen.getByRole('button', { name: 'Tăng thời lượng' }));
    expect(screen.getByLabelText('Thời lượng (phút)').value).toBe('121');
    fireEvent.click(screen.getByRole('button', { name: 'Giảm thời lượng' }));
    expect(screen.getByLabelText('Thời lượng (phút)').value).toBe('120');
    fireEvent.change(screen.getByLabelText('Đường dẫn ảnh nền'), {
      target: { value: '/reference-medi-cine/backdrops/avengers.webp' },
    });
    expect((await screen.findByAltText('Xem trước ảnh nền')).getAttribute('src')).toBe(
      '/reference-medi-cine/backdrops/avengers.webp',
    );
    expect(screen.getByLabelText('Slug').value).toBe('phim-thu');
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'phim-thu-tuy-chinh' } });
    fireEvent.change(screen.getByLabelText('Tên phim'), { target: { value: 'Phim thử' } });
    const date = screen.getByLabelText('Ngày khởi chiếu');
    fireEvent.change(date, { target: { value: '31/02/2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo phim' }));
    await screen.findByText(/Ngày khởi chiếu phải hợp lệ/);
    expect(payload).toBeUndefined();
    fireEvent.change(date, { target: { value: '15/03/2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mở lịch khởi chiếu' }));
    expect(screen.getByText('Tháng 3 / 2027')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
    expect(screen.getByText('Tháng 4 / 2027')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /15 tháng 4, 2027/i }));
    expect(date.value).toBe('15/04/2027');
    fireEvent.click(screen.getByRole('button', { name: 'Tạo phim' }));
    await waitFor(() =>
      expect(payload).toMatchObject({
        title: 'Phim thử',
        slug: 'phim-thu-tuy-chinh',
        backdropUrl: '/reference-medi-cine/backdrops/avengers.webp',
        durationMinutes: 120,
        genreIds: [GENRE_ID],
        ageRating: 'T16',
        releaseDate: '2027-04-15',
        status: 'now_showing',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('isolates admin movie query keys by explicit session cacheScope without hashing raw tokens (R47-F03)', () => {
    expect(normalizeCatalogCacheScope()).toBe('unauthenticated');
    const adminA = movieQueryKeys.adminList({ page: 1 }, 'actor-a');
    const adminB = movieQueryKeys.adminList({ page: 1 }, 'actor-b');

    expect(adminA).not.toEqual(adminB);
    expect(adminA).toContain('session:actor-a');
    expect(adminB).toContain('session:actor-b');
  });

  it('fails closed when accessToken is present without cacheScope or when Auth context is missing (R47-F03-R01/R03)', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderWithQuery(<MoviesAdminPage accessToken="admin-jwt" />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản trị chưa sẵn sàng');
    expect(screen.queryByRole('button', { name: 'Tạo phim' })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    cleanup();
    renderWithQuery(<GenresAdminPage accessToken="admin-jwt" />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản trị chưa sẵn sàng');
    expect(screen.queryByRole('button', { name: 'Tạo thể loại' })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    cleanup();
    renderWithQuery(<MoviesAdminPage />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản trị chưa sẵn sàng');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('isolates cached protected data across different session scopes and hides stale data on logout (R47-F03-R01/R03)', async () => {
    const client = createTestQueryClient();
    let activeTitle = 'Phim Phiên A';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/genres')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0, requestId: 'r-g' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: MOVIE_ID,
              title: activeTitle,
              slug: 'phim-theo-phien',
              durationMinutes: 110,
              status: 'hidden',
              genres: [],
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-m' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const { rerenderWithQuery } = renderWithQuery(
      <MoviesAdminPage accessToken="jwt-a" cacheScope="admin-a" />,
      client,
    );
    expect(await screen.findByText('Phim Phiên A')).toBeTruthy();

    // Switch to a different session scope: must not render session A's cached data
    activeTitle = 'Phim Phiên B';
    rerenderWithQuery(<MoviesAdminPage accessToken="jwt-b" cacheScope="admin-b" />);
    expect(await screen.findByText('Phim Phiên B')).toBeTruthy();
    expect(screen.queryByText('Phim Phiên A')).toBeNull();

    // Logout / missing Auth context: must not render stale cached protected data or mutation actions
    rerenderWithQuery(<MoviesAdminPage />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản trị chưa sẵn sàng');
    expect(screen.queryByText('Phim Phiên B')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tạo phim' })).toBeNull();
  });

  it('creates a genre, validates slug format, and surfaces GENRE_IN_USE on delete', async () => {
    const requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const urlStr = String(url);
      requests.push({ url: urlStr, method: init.method ?? 'GET' });
      if (init.method === 'POST') {
        return new Response(
          JSON.stringify({
            data: { id: GENRE_ID, name: 'Hành động', slug: 'hanh-dong' },
            meta: { requestId: 'r-post' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'DELETE') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'GENRE_IN_USE',
              message: 'Genre is linked to movies',
              requestId: 'r-genre-in-use',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ id: GENRE_ID, name: 'Hành động', slug: 'hanh-dong' }],
          meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-list' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<GenresAdminPage accessToken="admin-jwt" cacheScope="admin-1" />);
    expect(await screen.findByText('Hành động')).toBeTruthy();

    // Invalid slug triggers Zod validation error
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thể loại' }));
    fireEvent.change(screen.getByLabelText('Tên thể loại'), { target: { value: 'Kinh dị' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'INVALID SLUG!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo thể loại' }));
    expect(
      await screen.findByText(/Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối\./),
    ).toBeTruthy();

    // Valid slug submits POST /admin/genres
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'kinh-di' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo thể loại' }));
    expect(await screen.findByText('Đã tạo thể loại mới.')).toBeTruthy();
    expect(requests.some((r) => r.method === 'POST' && r.url.includes('/admin/genres'))).toBe(true);

    // Delete with inline confirmation surfaces GENRE_IN_USE
    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận xóa' }));
    expect(await screen.findByText('Không thể xóa thể loại đang được gán cho phim.')).toBeTruthy();
  });

  it('maps canonical SLUG_CONFLICT, GENRE_NAME_CONFLICT and MOVIE_DELETE_NOT_ALLOWED codes (R47-F06)', async () => {
    let genreErrorCode = 'SLUG_CONFLICT';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      if (init.method === 'POST' && String(url).includes('/admin/genres')) {
        return new Response(
          JSON.stringify({
            error: { code: genreErrorCode, message: 'err', requestId: 'r-genre-conflict' },
          }),
          {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (init.method === 'DELETE' && String(url).includes('/admin/movies/')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'MOVIE_DELETE_NOT_ALLOWED',
              message: 'not allowed',
              requestId: 'r-movie-del',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (String(url).includes('/genres')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0, requestId: 'r-g' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: MOVIE_ID,
              title: 'Phim Đang Chiếu',
              slug: 'phim-dang-chieu',
              durationMinutes: 120,
              status: 'now_showing',
              genres: [],
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-m' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<GenresAdminPage accessToken="admin-jwt" cacheScope="admin-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thể loại' }));
    fireEvent.change(screen.getByLabelText('Tên thể loại'), { target: { value: 'Tâm lý' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'tam-ly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo thể loại' }));
    expect(await screen.findByText('Slug thể loại đã tồn tại.')).toBeTruthy();

    genreErrorCode = 'GENRE_NAME_CONFLICT';
    fireEvent.click(screen.getByRole('button', { name: 'Tạo thể loại' }));
    expect(await screen.findByText('Tên thể loại đã tồn tại.')).toBeTruthy();

    cleanup();
    renderWithQuery(<MoviesAdminPage accessToken="admin-jwt" cacheScope="admin-1" />);
    expect(await screen.findByText('Phim Đang Chiếu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận xóa' }));
    expect(await screen.findByText('Chỉ được xóa phim ở trạng thái ẩn (hidden).')).toBeTruthy();
  });

  it('lists hidden movies in admin table and surfaces MOVIE_IN_USE on protected edit', async () => {
    const requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const urlStr = String(url);
      requests.push({ url: urlStr, method: init.method ?? 'GET', body: init.body });
      if (urlStr.includes('/genres')) {
        return new Response(
          JSON.stringify({
            data: [{ id: GENRE_ID, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-g' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'MOVIE_IN_USE',
              message: 'Cannot mutate duration while showtimes exist',
              requestId: 'r-movie-in-use',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: MOVIE_ID,
              title: 'Phim Đang Ẩn',
              slug: 'phim-dang-an',
              durationMinutes: 120,
              status: 'hidden',
              genres: [{ id: GENRE_ID, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
              ageRating: 'T16',
              releaseDate: '2026-12-01',
              director: 'Đạo diễn A',
              castNames: ['Diễn viên 1'],
              posterUrl: null,
              trailerUrl: null,
              synopsis: 'Tóm tắt.',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-m' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<MoviesAdminPage accessToken="admin-jwt" cacheScope="admin-1" />);
    expect(await screen.findByText('Phim Đang Ẩn')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.change(screen.getByLabelText('Thời lượng (phút)'), { target: { value: '135' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Phim đang có suất chiếu tham chiếu — không thể đổi thời lượng/slug, ẩn phim còn suất tương lai hoặc xóa phim còn suất chiếu.',
        ),
      ).toBeTruthy();
    });
    expect(
      requests.some((r) => r.method === 'PATCH' && r.url.includes(`/admin/movies/${MOVIE_ID}`)),
    ).toBe(true);
  });

  it('resets local edit state, delete confirmation, and pending mutation feedback across session transitions on GenresAdminPage (R47-F03-R04)', async () => {
    const client = createTestQueryClient();
    const pendingPatches = [];
    const mutationCalls = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init = {}) => {
      const urlStr = String(url);
      if (init.method === 'PATCH') {
        let resolveRequest;
        const promise = new Promise((resolve) => {
          resolveRequest = resolve;
        });
        const settled = promise.then(() => undefined);
        mutationCalls.push({
          url: urlStr,
          auth: new Headers(init.headers).get('Authorization'),
        });
        pendingPatches.push({ resolveRequest, settled });
        return promise;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [{ id: GENRE_ID, name: 'Hành động', slug: 'hanh-dong' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-g' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const { rerenderWithQuery } = renderWithQuery(
      <GenresAdminPage accessToken="jwt-a" cacheScope="admin-a" />,
      client,
    );
    expect(await screen.findByText('Hành động')).toBeTruthy();

    // Session A opens edit form and changes values
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    expect(screen.getByText('Chỉnh sửa thể loại: Hành động')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tên thể loại'), {
      target: { value: 'Nháp phiên A' },
    });

    // Switch directly to session B without unmount: form values and edit mode must reset
    rerenderWithQuery(<GenresAdminPage accessToken="jwt-b" cacheScope="admin-b" />);
    expect(screen.queryByText('Chỉnh sửa thể loại: Hành động')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thể loại' }));
    expect(screen.getByLabelText('Tên thể loại').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy', exact: true }));

    // Session B opens delete confirmation -> logout -> login as session C: no stale confirmation
    expect(await screen.findByText('Hành động')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));
    expect(screen.getByRole('button', { name: 'Xác nhận xóa' })).toBeTruthy();

    rerenderWithQuery(<GenresAdminPage />);
    expect(screen.getByRole('alert').textContent).toContain('Phiên quản trị chưa sẵn sàng');

    rerenderWithQuery(<GenresAdminPage accessToken="jwt-c" cacheScope="admin-c" />);
    expect(await screen.findByText('Hành động')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xác nhận xóa' })).toBeNull();

    // Session C triggers pending success PATCH, switches to session D before it settles
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.change(screen.getByLabelText('Tên thể loại'), {
      target: { value: 'Cập nhật từ C' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(1);
    });
    expect(mutationCalls[0].auth).toBe('Bearer jwt-c');

    rerenderWithQuery(<GenresAdminPage accessToken="jwt-d" cacheScope="admin-d" />);
    await act(async () => {
      pendingPatches[0].resolveRequest(
        new Response(
          JSON.stringify({
            data: { id: GENRE_ID, name: 'Hành động cập nhật', slug: 'hanh-dong' },
            meta: { requestId: 'r-patch-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await pendingPatches[0].settled;
    });
    await waitForTerminalMutation(client, 0, 'success');
    expect(screen.queryByText('Đã cập nhật thể loại.')).toBeNull();

    // Session D triggers pending error PATCH, switches to session E before it settles
    expect(await screen.findByText('Hành động')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(2);
    });
    expect(mutationCalls[1].auth).toBe('Bearer jwt-d');

    rerenderWithQuery(<GenresAdminPage accessToken="jwt-e" cacheScope="admin-e" />);
    await act(async () => {
      pendingPatches[1].resolveRequest(
        new Response(
          JSON.stringify({
            error: { code: 'SLUG_CONFLICT', message: 'Conflict', requestId: 'r-slug-conflict' },
          }),
          {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
      await pendingPatches[1].settled;
    });
    await waitForTerminalMutation(client, 1, 'error');
    expect(screen.queryByText('Slug thể loại đã tồn tại.')).toBeNull();
    expect(mutationCalls).toHaveLength(2);
  });

  it('resets local edit state, delete confirmation, and pending mutation feedback across session transitions on MoviesAdminPage (R47-F03-R04)', async () => {
    const client = createTestQueryClient();
    const pendingPatches = [];
    const mutationCalls = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/genres')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: [{ id: GENRE_ID, name: 'Sci-Fi', slug: 'sci-fi' }],
              meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-g' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (init.method === 'PATCH') {
        let resolveRequest;
        const promise = new Promise((resolve) => {
          resolveRequest = resolve;
        });
        const settled = promise.then(() => undefined);
        mutationCalls.push({
          url: urlStr,
          auth: new Headers(init.headers).get('Authorization'),
        });
        pendingPatches.push({ resolveRequest, settled });
        return promise;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              {
                id: MOVIE_ID,
                title: 'Phim Đang Ẩn',
                slug: 'phim-dang-an',
                durationMinutes: 120,
                status: 'hidden',
                genres: [{ id: GENRE_ID, name: 'Sci-Fi', slug: 'sci-fi' }],
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-m' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const { rerenderWithQuery } = renderWithQuery(
      <MoviesAdminPage accessToken="jwt-a" cacheScope="admin-a" />,
      client,
    );
    expect(await screen.findByText('Phim Đang Ẩn')).toBeTruthy();

    // Session A opens an edit dialog; its draft must not leak to session B
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    expect(screen.getByText('Chỉnh sửa phim: Phim Đang Ẩn')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tên phim'), { target: { value: 'Nháp Phim A' } });

    // Logout -> login as session B: no stale form values, no edit mode, no delete confirm
    rerenderWithQuery(<MoviesAdminPage />);
    rerenderWithQuery(<MoviesAdminPage accessToken="jwt-b" cacheScope="admin-b" />);
    expect(await screen.findByText('Phim Đang Ẩn')).toBeTruthy();
    expect(screen.queryByText('Chỉnh sửa phim: Phim Đang Ẩn')).toBeNull();
    expect(screen.queryByLabelText('Tên phim')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm phim mới' }));
    expect(screen.getByLabelText('Tên phim').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('button', { name: 'Xác nhận xóa' })).toBeNull();

    // Pending success PATCH in session B must keep session B credentials and not leak feedback to C
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(1);
    });
    expect(mutationCalls[0].auth).toBe('Bearer jwt-b');

    rerenderWithQuery(<MoviesAdminPage accessToken="jwt-c" cacheScope="admin-c" />);
    await act(async () => {
      pendingPatches[0].resolveRequest(
        new Response(
          JSON.stringify({
            data: {
              id: MOVIE_ID,
              title: 'Phim Đã Sửa',
              slug: 'phim-da-sua',
              durationMinutes: 120,
              status: 'hidden',
              genres: [],
            },
            meta: { requestId: 'r-patch-ok' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await pendingPatches[0].settled;
    });
    await waitForTerminalMutation(client, 0, 'success');
    expect(screen.queryByText('Đã cập nhật thông tin phim.')).toBeNull();

    // Pending error PATCH in session C must not leak error feedback to session D
    expect(await screen.findByText('Phim Đang Ẩn')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      expect(mutationCalls).toHaveLength(2);
    });
    expect(mutationCalls[1].auth).toBe('Bearer jwt-c');

    rerenderWithQuery(<MoviesAdminPage accessToken="jwt-d" cacheScope="admin-d" />);
    await act(async () => {
      pendingPatches[1].resolveRequest(
        new Response(
          JSON.stringify({
            error: { code: 'MOVIE_IN_USE', message: 'In use', requestId: 'r-movie-in-use-2' },
          }),
          {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
      await pendingPatches[1].settled;
    });
    await waitForTerminalMutation(client, 1, 'error');
    expect(
      screen.queryByText(
        'Phim đang có suất chiếu tham chiếu — không thể đổi thời lượng/slug, ẩn phim còn suất tương lai hoặc xóa phim còn suất chiếu.',
      ),
    ).toBeNull();
    expect(mutationCalls).toHaveLength(2);
  });
});
