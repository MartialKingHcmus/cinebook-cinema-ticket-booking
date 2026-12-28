// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShowtimesDiscoverySection } from './ShowtimesDiscoverySection.jsx';
import { ShowtimesPage } from './ShowtimesPage.jsx';

const MOVIE_ID_1 = '10000000-0000-4000-8000-000000000001';
const CINEMA_ID_1 = '30000000-0000-4000-8000-000000000001';
const CINEMA_ID_2 = '30000000-0000-4000-8000-000000000002';
const ROOM_ID_1 = '40000000-0000-4000-8000-000000000001';
const SHOWTIME_ID_1 = '50000000-0000-4000-8000-000000000001';
const SHOWTIME_ID_2 = '50000000-0000-4000-8000-000000000002';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithApp(ui, { initialEntries = ['/showtimes'] } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Customer Showtimes Discovery & Filter UI', () => {
  it('renders bookable and non-bookable showtimes grouped by cinema with textual status and invokes onSelectShowtime', async () => {
    const onSelectShowtime = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/cinemas')) {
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
          data: [
            {
              id: SHOWTIME_ID_1,
              movieId: MOVIE_ID_1,
              movieTitle: 'Dune',
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '2D',
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:00:00.000Z',
              status: 'on_sale',
              isBookable: true,
              unavailableReason: null,
            },
            {
              id: SHOWTIME_ID_2,
              movieId: '10000000-0000-4000-8000-000000000002',
              movieTitle: 'Mắt Biếc',
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '3D',
              startAt: '2029-06-15T12:00:00.000Z',
              endAt: '2029-06-15T14:00:00.000Z',
              status: 'started',
              isBookable: false,
              unavailableReason: 'STARTED',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 2, totalPages: 1, requestId: 'r-st' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesPage onSelectShowtime={onSelectShowtime} />);

    expect(await screen.findByRole('heading', { name: 'Cinebook Nguyễn Trãi' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Dune' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Mắt Biếc' })).toBeTruthy();
    expect(screen.getByText('Đang mở bán')).toBeTruthy();
    expect(screen.getByText('Đã bắt đầu chiếu')).toBeTruthy();

    const bookableButton = screen.getByRole('button', { name: /Chọn suất chiếu.*2D/ });
    fireEvent.click(bookableButton);
    expect(onSelectShowtime).toHaveBeenCalledWith(expect.objectContaining({ id: SHOWTIME_ID_1 }));
  });

  it('validates that timeFrom/timeTo require date and timeFrom < timeTo before sending request', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0, requestId: 'r-c' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-st' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesPage />);
    expect(await screen.findByText('Chưa có suất chiếu phù hợp')).toBeTruthy();

    // Selecting timeFrom without date triggers inline validation error.
    fireEvent.change(screen.getByLabelText('Từ giờ'), { target: { value: '18:00' } });
    expect(
      await screen.findByText('Vui lòng chọn ngày chiếu trước khi lọc theo khung giờ.'),
    ).toBeTruthy();

    // Selecting date + invalid reversed window (18:00 -> 17:00) triggers range error.
    fireEvent.change(screen.getByLabelText('Ngày chiếu'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Ngày chiếu tùy chọn'), {
      target: { value: '2029-06-15' },
    });
    fireEvent.change(screen.getByLabelText('Đến giờ'), { target: { value: '17:00' } });
    expect(
      await screen.findByText('Giờ kết thúc phải lớn hơn giờ bắt đầu trong cùng ngày.'),
    ).toBeTruthy();

    // Fixing timeTo to 22:00 clears error and issues valid filtered query.
    fireEvent.change(screen.getByLabelText('Đến giờ'), { target: { value: '22:00' } });
    await waitFor(() => {
      expect(
        requestedUrls.some(
          (u) =>
            u.includes('date=2029-06-15') &&
            u.includes('timeFrom=18%3A00') &&
            u.includes('timeTo=22%3A00'),
        ),
      ).toBe(true);
    });
  });

  it('filters by format and handles API error with retry', async () => {
    let shouldFail = true;
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [],
            meta: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0, requestId: 'r-c' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (shouldFail) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Không tải được lịch chiếu',
              requestId: 'r-st-err',
            },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, requestId: 'r-st' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesPage />);
    expect(await screen.findByRole('alert')).toBeTruthy();

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Chưa có suất chiếu phù hợp')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Định dạng'), { target: { value: 'IMAX' } });
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes('format=IMAX'))).toBe(true);
    });
  });

  it('sends cinemaId server-side for movie-scoped discovery and preserves pagination metadata (R47-F01)', async () => {
    const requestedUrls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/cinemas')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: CINEMA_ID_1, name: 'Cinebook Nguyễn Trãi', status: 'ACTIVE' },
              { id: CINEMA_ID_2, name: 'Cinebook Quận 7', status: 'ACTIVE' },
            ],
            meta: { page: 1, pageSize: 100, totalItems: 2, totalPages: 1, requestId: 'r-c' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes(`cinemaId=${CINEMA_ID_2}`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: SHOWTIME_ID_2,
                movieId: MOVIE_ID_1,
                cinemaId: CINEMA_ID_2,
                roomId: ROOM_ID_1,
                format: 'IMAX',
                startAt: '2029-06-15T12:00:00.000Z',
                endAt: '2029-06-15T14:00:00.000Z',
                status: 'on_sale',
                isBookable: true,
                unavailableReason: null,
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 25, totalPages: 2, requestId: 'r-f' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: SHOWTIME_ID_1,
              movieId: MOVIE_ID_1,
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '2D',
              startAt: '2029-06-15T10:00:00.000Z',
              endAt: '2029-06-15T12:00:00.000Z',
              status: 'on_sale',
              isBookable: true,
              unavailableReason: null,
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 40, totalPages: 2, requestId: 'r-all' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesDiscoverySection movieId={MOVIE_ID_1} />);
    expect(await screen.findByRole('heading', { name: 'Cinebook Nguyễn Trãi' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Rạp chiếu'), { target: { value: CINEMA_ID_2 } });
    expect(await screen.findByRole('heading', { name: 'Cinebook Quận 7' })).toBeTruthy();
    expect(screen.getByText('Trang 1 / 2')).toBeTruthy();
    expect(screen.getByText('Tổng cộng 25 suất chiếu')).toBeTruthy();
    expect(
      requestedUrls.some(
        (u) =>
          u.includes(`/movies/${MOVIE_ID_1}/showtimes`) && u.includes(`cinemaId=${CINEMA_ID_2}`),
      ),
    ).toBe(true);
  });

  it('groups showtimes by cinema and Vietnam calendar date across UTC/VN midnight (R47-F02)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/cinemas')) {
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
          data: [
            {
              // 2029-06-15 23:30 UTC+7
              id: SHOWTIME_ID_1,
              movieId: MOVIE_ID_1,
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '2D',
              startAt: '2029-06-15T16:30:00.000Z',
              endAt: '2029-06-15T18:30:00.000Z',
              status: 'on_sale',
              isBookable: true,
              unavailableReason: null,
            },
            {
              // 2029-06-16 00:30 UTC+7 (still 2029-06-15 in UTC)
              id: SHOWTIME_ID_2,
              movieId: MOVIE_ID_1,
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '3D',
              startAt: '2029-06-15T17:30:00.000Z',
              endAt: '2029-06-15T19:30:00.000Z',
              status: 'on_sale',
              isBookable: true,
              unavailableReason: null,
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 2, totalPages: 1, requestId: 'r-st' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesPage />);
    const cinemaHeadings = await screen.findAllByRole('heading', { name: 'Cinebook Nguyễn Trãi' });
    expect(cinemaHeadings).toHaveLength(2);
    expect(screen.getByText(/15 thg 6, 2029/)).toBeTruthy();
    expect(screen.getByText(/16 thg 6, 2029/)).toBeTruthy();
  });

  it('exports lazy showtimeRoutes and managerShowtimeRoutes fragments resolving to TV3 pages', async () => {
    const { managerShowtimeRoutes, showtimeRoutes } = await import('./index.js');
    expect(showtimeRoutes.map((r) => r.path)).toEqual(['showtimes']);
    expect(managerShowtimeRoutes.map((r) => r.path)).toEqual(['showtimes']);

    const resolvedPublic = await showtimeRoutes[0].lazy();
    const resolvedManager = await managerShowtimeRoutes[0].lazy();
    expect(resolvedPublic.Component).toBe(ShowtimesPage);
    expect(typeof resolvedManager.Component).toBe('function');
  });
});
