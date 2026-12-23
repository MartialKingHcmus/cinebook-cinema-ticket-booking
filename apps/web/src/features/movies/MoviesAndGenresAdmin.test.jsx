// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GenresAdminPage } from './GenresAdminPage.jsx';
import { getCatalogAuthScope, movieQueryKeys } from './movies.api.js';
import { MoviesAdminPage } from './MoviesAdminPage.jsx';

const MOVIE_ID = '10000000-0000-4000-8000-000000000001';
const GENRE_ID = '20000000-0000-4000-8000-000000000001';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithQuery(ui) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('TV3 Backoffice Admin UI (Movies & Genres)', () => {
  it('isolates admin movie query keys by auth scope without exposing raw tokens', () => {
    const publicScope = getCatalogAuthScope();
    const adminA = movieQueryKeys.adminList({ page: 1 }, 'secret-token-alpha');
    const adminB = movieQueryKeys.adminList({ page: 1 }, 'secret-token-beta');

    expect(publicScope).toBe('public');
    expect(adminA).not.toEqual(adminB);
    expect(JSON.stringify(adminA)).not.toContain('secret-token-alpha');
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
            error: { code: 'GENRE_IN_USE', message: 'Genre is linked to movies' },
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

    renderWithQuery(<GenresAdminPage accessToken="admin-jwt" />);
    expect(await screen.findByText('Hành động')).toBeTruthy();

    // Invalid slug triggers Zod validation error
    fireEvent.change(screen.getByLabelText('Tên thể loại'), { target: { value: 'Kinh dị' } });
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'INVALID SLUG!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo thể loại' }));
    expect(
      await screen.findByText('Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối.'),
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

    renderWithQuery(<MoviesAdminPage accessToken="admin-jwt" />);
    expect(await screen.findByText('Phim Đang Ẩn')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }));
    fireEvent.change(screen.getByLabelText('Thời lượng (phút)'), { target: { value: '135' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Phim đang có suất chiếu tham chiếu — không thể đổi thời lượng/slug hoặc ẩn phim còn suất tương lai.',
        ),
      ).toBeTruthy();
    });
    expect(
      requests.some((r) => r.method === 'PATCH' && r.url.includes(`/admin/movies/${MOVIE_ID}`)),
    ).toBe(true);
  });
});
