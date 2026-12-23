// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShowtimesPage } from './ShowtimesPage.jsx';

const MOVIE_ID_1 = '10000000-0000-4000-8000-000000000001';
const CINEMA_ID_1 = '30000000-0000-4000-8000-000000000001';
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
              movieId: MOVIE_ID_1,
              cinemaId: CINEMA_ID_1,
              roomId: ROOM_ID_1,
              format: '3D',
              startAt: '2029-06-15T08:00:00.000Z',
              endAt: '2029-06-15T10:00:00.000Z',
              status: 'started',
              isBookable: false,
              unavailableReason: 'SHOWTIME_STARTED',
            },
          ],
          meta: { page: 1, pageSize: 20, totalItems: 2, totalPages: 1, requestId: 'r-st' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithApp(<ShowtimesPage onSelectShowtime={onSelectShowtime} />);

    expect(await screen.findByRole('heading', { name: 'Cinebook Nguyễn Trãi' })).toBeTruthy();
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
    fireEvent.change(screen.getByLabelText('Ngày chiếu'), { target: { value: '2029-06-15' } });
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
            error: { code: 'INTERNAL_ERROR', message: 'Không tải được lịch chiếu' },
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
});
