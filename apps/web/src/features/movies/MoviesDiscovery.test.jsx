// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MovieDetailPage } from './MovieDetailPage.jsx';
import { MovieSearchBox } from './MovieSearchBox.jsx';
import { MoviesCatalogPage } from './MoviesCatalogPage.jsx';

const MOVIE_ID_1 = '10000000-0000-4000-8000-000000000001';
const MOVIE_ID_2 = '10000000-0000-4000-8000-000000000002';
const GENRE_ID_1 = '20000000-0000-4000-8000-000000000001';
const CINEMA_ID_1 = '30000000-0000-4000-8000-000000000001';
const ROOM_ID_1 = '40000000-0000-4000-8000-000000000001';
const SHOWTIME_ID_1 = '50000000-0000-4000-8000-000000000001';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithApp(ui, { initialEntries = ['/movies'] } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Customer Movie Discovery & Search UI', () => {
  it('renders movie catalog cards with lazy 2:3 poster and typography fallback, and filters by status and genre', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/genres')) {
        return new Response(
          JSON.stringify({
            data: [{ id: GENRE_ID_1, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-g' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('status=coming_soon')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: MOVIE_ID_2,
                title: 'Hành Tinh Sắp Chiếu',
                slug: 'hanh-tinh-sap-chieu',
                durationMinutes: 118,
                posterUrl: null,
                ageRating: 'T13',
                releaseDate: '2027-01-15',
                status: 'coming_soon',
                genres: [{ id: GENRE_ID_1, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
              },
            ],
            meta: { page: 1, pageSize: 12, totalItems: 1, totalPages: 1, requestId: 'r-m2' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: MOVIE_ID_1,
              title: 'Dune: Hành Tinh Cát',
              slug: 'dune-hanh-tinh-cat',
              durationMinutes: 166,
              posterUrl: 'https://example.com/dune.jpg',
              ageRating: 'T16',
              releaseDate: '2026-12-01',
              status: 'now_showing',
              genres: [{ id: GENRE_ID_1, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
            },
          ],
          meta: { page: 1, pageSize: 12, totalItems: 1, totalPages: 1, requestId: 'r-m1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<MoviesCatalogPage />);

    expect(await screen.findByText('Dune: Hành Tinh Cát')).toBeTruthy();
    const img = screen.getByAltText('Poster phim Dune: Hành Tinh Cát');
    expect(img.getAttribute('loading')).toBe('lazy');

    fireEvent.click(screen.getByRole('button', { name: 'Sắp chiếu' }));
    expect(await screen.findByRole('heading', { name: 'Hành Tinh Sắp Chiếu' })).toBeTruthy();
    expect(screen.getByLabelText('Poster chữ thay thế cho phim Hành Tinh Sắp Chiếu')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Thể loại'));
    fireEvent.click(await screen.findByRole('button', { name: 'Khoa học viễn tưởng' }));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes(`genreId=${GENRE_ID_1}`))).toBe(true);
    });
  });

  it('fetches autocomplete suggestions only when trimmed query has at least 2 characters and supports keyboard selection', async () => {
    const requestedUrls = [];
    const onSelectSuggestion = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      requestedUrls.push(String(url));
      return new Response(
        JSON.stringify({
          data: [
            {
              id: MOVIE_ID_1,
              title: 'Dune: Hành Tinh Cát',
              slug: 'dune-hanh-tinh-cat',
              posterUrl: null,
            },
          ],
          meta: { limit: 8, requestId: 'r-s1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(
      <MovieSearchBox
        debounceMs={0}
        onSelectSuggestion={onSelectSuggestion}
        onSubmitSearch={vi.fn()}
      />,
    );

    const input = screen.getByRole('combobox', { name: 'Tìm kiếm phim' });
    fireEvent.change(input, { target: { value: 'D' } });
    expect(requestedUrls).toHaveLength(0);

    fireEvent.change(input, { target: { value: 'Du' } });
    const option = await screen.findByRole('option', { name: /Dune: Hành Tinh Cát/ });
    expect(option).toBeTruthy();
    expect(requestedUrls.some((u) => u.includes('/movies/suggestions?q=Du&limit=8'))).toBe(true);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ id: MOVIE_ID_1, title: 'Dune: Hành Tinh Cát' }),
    );

    // Clear button meets 44px target size and resets input (R47-F04).
    const clearBtn = screen.getByRole('button', { name: 'Xóa từ khóa tìm kiếm' });
    expect(clearBtn.className).toContain('min-h-11');
    expect(clearBtn.className).toContain('min-w-11');
    fireEvent.click(clearBtn);
    expect(input.value).toBe('');

    // Pointer click activates option directly; Escape/blur closes listbox cleanly.
    fireEvent.change(input, { target: { value: 'Du' } });
    const clickOption = await screen.findByRole('option', { name: /Dune: Hành Tinh Cát/ });
    fireEvent.mouseDown(clickOption);
    fireEvent.click(clickOption);
    expect(onSelectSuggestion).toHaveBeenCalledTimes(2);

    fireEvent.change(input, { target: { value: 'Du' } });
    expect(await screen.findByRole('option', { name: /Dune: Hành Tinh Cát/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows error state with retry and empty state on catalog page', async () => {
    let shouldFail = true;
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
      if (shouldFail) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Lỗi máy chủ tạm thời',
              requestId: 'r-movies-err',
            },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 12, totalItems: 0, totalPages: 0, requestId: 'r-m' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<MoviesCatalogPage />);

    expect(await screen.findByRole('alert')).toBeTruthy();
    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Không tìm thấy phim phù hợp')).toBeTruthy();
  });

  it('renders MovieDetailPage with full details, safe trailer link, and embedded movie showtimes', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes(`/movies/${MOVIE_ID_1}/showtimes`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: SHOWTIME_ID_1,
                movieId: MOVIE_ID_1,
                cinemaId: CINEMA_ID_1,
                roomId: ROOM_ID_1,
                format: 'IMAX',
                startAt: '2029-06-15T12:00:00.000Z',
                endAt: '2029-06-15T14:46:00.000Z',
                status: 'on_sale',
                isBookable: true,
                unavailableReason: null,
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, requestId: 'r-st' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [{ id: CINEMA_ID_1, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' }],
            meta: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1, requestId: 'r-c' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            id: MOVIE_ID_1,
            title: 'Dune: Hành Tinh Cát',
            slug: 'dune-hanh-tinh-cat',
            durationMinutes: 166,
            posterUrl: null,
            ageRating: 'T16',
            releaseDate: '2026-12-01',
            status: 'now_showing',
            genres: [{ id: GENRE_ID_1, name: 'Khoa học viễn tưởng', slug: 'sci-fi' }],
            synopsis: 'Cuộc chiến trên hành tinh sa mạc Arrakis.',
            director: 'Denis Villeneuve',
            castNames: ['Timothée Chalamet', 'Zendaya'],
            trailerUrl: 'https://example.com/trailer',
          },
          meta: { requestId: 'r-md' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(
      <Routes>
        <Route path="/movies/:movieId" element={<MovieDetailPage />} />
      </Routes>,
      { initialEntries: [`/movies/${MOVIE_ID_1}`] },
    );

    expect(await screen.findByRole('heading', { name: 'Dune: Hành Tinh Cát' })).toBeTruthy();
    expect(screen.getByText('Denis Villeneuve')).toBeTruthy();
    expect(screen.getByText('Timothée Chalamet, Zendaya')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Xem trailer/ }).getAttribute('href')).toBe(
      'https://example.com/trailer',
    );
    expect(await screen.findByRole('heading', { name: 'Cinebook Nguyễn Trãi' })).toBeTruthy();
    const slot = screen.getByRole('button', { name: /IMAX/ });
    expect(slot.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(slot);
    expect(slot.getAttribute('aria-pressed')).toBe('true');
    const actionBar = screen.getByRole('region', { name: 'Suất chiếu đã chọn' });
    expect(actionBar.textContent).toContain('Đã chọn:');
    expect(actionBar.textContent).toContain('IMAX');
    expect(slot.closest('li').contains(actionBar)).toBe(false);
    expect(screen.getByRole('link', { name: 'Chọn ghế' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn suất' }));
    expect(screen.queryByRole('region', { name: 'Suất chiếu đã chọn' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Chọn ghế' })).toBeNull();
    expect(slot.getAttribute('aria-pressed')).toBe('false');

    // Ensure OP-06 /movies/:movieId/showtimes never sends redundant movieId query param.
    const showtimeReq = requestedUrls.find((u) => u.includes(`/movies/${MOVIE_ID_1}/showtimes`));
    expect(showtimeReq).toBeTruthy();
    expect(showtimeReq).not.toContain('movieId=');
  });

  it('F-REG-07 & F-REG-09: resets poster error state when navigating from Movie A (broken) to Movie B (valid local SVG)', async () => {
    const MOVIE_ID_2 = '10000000-0000-4000-8000-000000000002';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/showtimes') || urlStr.includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-empty' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const isMovieB = urlStr.includes(MOVIE_ID_2);
      return new Response(
        JSON.stringify({
          data: {
            id: isMovieB ? MOVIE_ID_2 : MOVIE_ID_1,
            title: isMovieB ? 'Mùa gió qua sân' : 'Phim A lỗi ảnh',
            slug: isMovieB ? 'mua-gio-qua-san' : 'phim-a-loi-anh',
            durationMinutes: 100,
            posterUrl: isMovieB
              ? '/images/posters/poster-mua-gio-qua-san.svg'
              : 'https://broken.invalid/poster-a.jpg',
            ageRating: 'T13',
            releaseDate: '2026-12-01',
            status: 'now_showing',
            genres: [],
            synopsis: null,
            director: null,
            castNames: [],
            trailerUrl: null,
          },
          meta: { requestId: isMovieB ? 'r-b' : 'r-a' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(
      <Routes>
        <Route
          path="/movies/:movieId"
          element={
            <>
              <Link to={`/movies/${MOVIE_ID_2}`}>Chuyển sang phim B</Link>
              <MovieDetailPage />
            </>
          }
        />
      </Routes>,
      { initialEntries: [`/movies/${MOVIE_ID_1}`] },
    );
    const imgA = await screen.findByAltText('Poster phim Phim A lỗi ảnh');
    fireEvent.error(imgA);
    expect(
      await screen.findByLabelText('Poster chữ thay thế cho phim Phim A lỗi ảnh'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Chuyển sang phim B' }));
    const imgB = await screen.findByAltText('Poster phim Mùa gió qua sân');
    expect(imgB.getAttribute('src')).toBe('/images/posters/poster-mua-gio-qua-san.svg');
    expect(screen.queryByLabelText('Poster chữ thay thế cho phim Mùa gió qua sân')).toBeNull();
  });

  it('exports lazy movieRoutes and adminMovieRoutes fragments resolving to TV3 pages', async () => {
    const { adminMovieRoutes, movieRoutes } = await import('./index.js');
    expect(movieRoutes.map((r) => r.path)).toEqual(['movies', 'movies/:movieId']);
    expect(adminMovieRoutes.map((r) => r.path)).toEqual(['movies', 'genres']);

    const resolvedPublic = await Promise.all(movieRoutes.map((r) => r.lazy()));
    const resolvedAdmin = await Promise.all(adminMovieRoutes.map((r) => r.lazy()));
    expect(resolvedPublic[0].Component).toBe(MoviesCatalogPage);
    expect(resolvedPublic[1].Component).toBe(MovieDetailPage);
    expect(typeof resolvedAdmin[0].Component).toBe('function');
    expect(typeof resolvedAdmin[1].Component).toBe('function');
  });
});
