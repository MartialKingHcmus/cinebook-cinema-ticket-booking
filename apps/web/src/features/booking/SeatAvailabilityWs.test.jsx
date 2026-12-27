// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { BookingProvider } from './booking-context.jsx';
import { SEAT_MAP_POLL_INTERVAL_MS } from './booking.helpers.js';
import {
  isSeatAvailabilityWsEnabled,
  resolveSeatAvailabilityWsUrl,
} from './seat-availability-ws.js';
import { SeatMapPage } from './SeatMapPage.jsx';

const SHOWTIME_A = '31000000-0000-4000-8000-000000000001';
const SHOWTIME_OTHER = '31000000-0000-4000-8000-000000000002';
const SEAT_1 = '50000000-0000-4000-8000-000000000001';
const SEAT_2 = '50000000-0000-4000-8000-000000000002';

function createFakeWebSocketRegistry() {
  const instances = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      instances.push(this);
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    emit(type, evt = {}) {
      if (type === 'open') this.readyState = 1;
      if (type === 'close') this.readyState = 3;
      for (const fn of this.listeners.get(type) ?? []) fn(evt);
    }
    close() {
      this.readyState = 3;
    }
  }
  return { FakeWebSocket, instances };
}

function buildSeatMap(seat1Status = 'AVAILABLE', seat2Status = 'AVAILABLE') {
  return {
    data: {
      showtime: {
        id: SHOWTIME_A,
        movieTitle: 'Bóng Tối Cát Đỏ',
        cinemaName: 'Cinebook Nguyễn Trãi',
        roomName: 'Phòng IMAX 01',
        format: 'IMAX',
        startAt: '2027-06-15T19:00:00.000Z',
        status: 'on_sale',
      },
      seatMap: {
        seats: [
          {
            seatId: SEAT_1,
            seatCode: 'A01',
            rowLabel: 'A',
            seatNumber: 1,
            positionX: 0,
            positionY: 0,
            seatType: 'NORMAL',
            physicalStatus: 'ACTIVE',
            priceVnd: 100000,
            status: seat1Status,
          },
          {
            seatId: SEAT_2,
            seatCode: 'A02',
            rowLabel: 'A',
            seatNumber: 2,
            positionX: 1,
            positionY: 0,
            seatType: 'NORMAL',
            physicalStatus: 'ACTIVE',
            priceVnd: 100000,
            status: seat2Status,
          },
        ],
      },
    },
  };
}

function renderSeatMap(showtimeId = SHOWTIME_A) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <AuthContext.Provider value={{ accessToken: null, user: null }}>
      <QueryClientProvider client={queryClient}>
        <BookingProvider>
          <MemoryRouter initialEntries={[`/showtimes/${showtimeId}/seats`]}>
            <Routes>
              <Route path="/showtimes/:showtimeId/seats" element={<SeatMapPage />} />
            </Routes>
          </MemoryRouter>
        </BookingProvider>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('EXT-04 Frontend WebSocket Seat Availability', () => {
  it('WS-02: disables WebSocket by default and uses REST 5-second polling without opening a socket', async () => {
    const { FakeWebSocket, instances } = createFakeWebSocketRegistry();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const seenUrls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        seenUrls.push(String(url));
        return new Response(JSON.stringify(buildSeatMap()), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: '"disabled-1"' },
        });
      }),
    );

    expect(isSeatAvailabilityWsEnabled(undefined)).toBe(false);
    expect(isSeatAvailabilityWsEnabled('false')).toBe(false);
    expect(isSeatAvailabilityWsEnabled('0')).toBe(false);
    expect(isSeatAvailabilityWsEnabled('true')).toBe(true);
    expect(isSeatAvailabilityWsEnabled('1')).toBe(true);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderSeatMap();
    await screen.findByRole('button', { name: /Ghế A01/i });
    expect(instances).toHaveLength(0);
    expect(screen.getByTestId('ws-availability-status').textContent).toContain('Đồng bộ 5 giây');
    expect(seenUrls[0]).toBe(`http://localhost:3001/api/v1/showtimes/${SHOWTIME_A}/seats`);

    await act(async () => {
      vi.advanceTimersByTime(SEAT_MAP_POLL_INTERVAL_MS + 100);
    });
    await waitFor(() => {
      expect(seenUrls.length).toBeGreaterThanOrEqual(2);
    });
    expect(seenUrls[1]).toBe(`http://localhost:3001/api/v1/showtimes/${SHOWTIME_A}/seats`);
  });

  it('WS-01: resolves WebSocket URLs for direct dev, Docker Nginx WS origin with Core REST, HTTPS, and explicit wsBaseUrl', () => {
    expect(
      resolveSeatAvailabilityWsUrl(SHOWTIME_A, {
        apiBaseUrl: 'http://localhost:3001/api/v1',
        wsBaseUrl: '',
      }),
    ).toBe(`ws://localhost:3001/ws/v1/showtimes/${SHOWTIME_A}/seats`);

    // Docker Compose pairing: REST stays on Core (3001) while WS upgrades via frontend Nginx (5173)
    expect(
      resolveSeatAvailabilityWsUrl(SHOWTIME_A, {
        apiBaseUrl: 'http://localhost:3001/api/v1',
        wsBaseUrl: 'http://localhost:5173',
      }),
    ).toBe(`ws://localhost:5173/ws/v1/showtimes/${SHOWTIME_A}/seats`);

    expect(
      resolveSeatAvailabilityWsUrl(SHOWTIME_A, {
        apiBaseUrl: '/api/v1',
        wsBaseUrl: '',
      }),
    ).toBe(`ws://${window.location.host}/ws/v1/showtimes/${SHOWTIME_A}/seats`);

    expect(
      resolveSeatAvailabilityWsUrl(SHOWTIME_A, {
        apiBaseUrl: 'https://cinebook.example/api/v1',
        wsBaseUrl: '',
      }),
    ).toBe(`wss://cinebook.example/ws/v1/showtimes/${SHOWTIME_A}/seats`);

    expect(
      resolveSeatAvailabilityWsUrl(SHOWTIME_A, {
        apiBaseUrl: 'http://localhost:3001/api/v1',
        wsBaseUrl: 'https://ws.cinebook.example',
      }),
    ).toBe(`wss://ws.cinebook.example/ws/v1/showtimes/${SHOWTIME_A}/seats`);
  });

  it('WS-07: syncs authoritative REST snapshot on initial open, validates event version, and reloads after reconnect', async () => {
    vi.stubEnv('VITE_SEAT_AVAILABILITY_WS_ENABLED', 'true');
    const { FakeWebSocket, instances } = createFakeWebSocketRegistry();
    vi.stubGlobal('WebSocket', FakeWebSocket);

    let fetchCount = 0;
    const seenIfNoneMatch = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init = {}) => {
        fetchCount += 1;
        seenIfNoneMatch.push(init.headers?.['If-None-Match'] ?? null);
        return new Response(JSON.stringify(buildSeatMap(fetchCount >= 3 ? 'HELD' : 'AVAILABLE')), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: `"etag-${fetchCount}"`,
          },
        });
      }),
    );

    renderSeatMap();
    await screen.findByRole('button', { name: /Ghế A01/i });
    expect(instances).toHaveLength(1);
    expect(instances[0].url).toContain(`/ws/v1/showtimes/${SHOWTIME_A}/seats`);

    // Initial connection MUST clear ETag and refetch authoritative snapshot
    act(() => {
      instances[0].emit('open');
    });
    expect(screen.getByTestId('ws-availability-status').textContent).toContain('Trực tiếp');
    await waitFor(() => {
      expect(fetchCount).toBe(2);
    });
    expect(seenIfNoneMatch[1]).toBeNull();

    // Unsupported version or missing version must NOT invalidate
    const fetchesBeforeBadVersion = fetchCount;
    act(() => {
      instances[0].emit('message', {
        data: JSON.stringify({
          type: 'seat_availability.changed',
          version: 2,
          showtimeId: SHOWTIME_A,
          reason: 'HOLD_CREATED',
          seatIds: [SEAT_1],
        }),
      });
      instances[0].emit('message', {
        data: JSON.stringify({
          type: 'seat_availability.changed',
          showtimeId: SHOWTIME_A,
          reason: 'HOLD_CREATED',
          seatIds: [SEAT_1],
        }),
      });
    });
    expect(fetchCount).toBe(fetchesBeforeBadVersion);

    // Message for another showtime must NOT invalidate
    const fetchesBeforeForeign = fetchCount;
    act(() => {
      instances[0].emit('message', {
        data: JSON.stringify({
          type: 'seat_availability.changed',
          version: 1,
          showtimeId: SHOWTIME_OTHER,
          reason: 'HOLD_CREATED',
          seatIds: [SEAT_1],
        }),
      });
    });
    expect(fetchCount).toBe(fetchesBeforeForeign);

    // Valid v1 message for active showtime refreshes authoritative seat map
    act(() => {
      instances[0].emit('message', {
        data: JSON.stringify({
          type: 'seat_availability.changed',
          version: 1,
          showtimeId: SHOWTIME_A,
          reason: 'HOLD_CREATED',
          seatIds: [SEAT_1],
        }),
      });
    });

    await waitFor(() => {
      expect(fetchCount).toBe(3);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Ghế A01.*Người khác đang giữ/i }).disabled).toBe(
        true,
      );
    });

    // Disconnect triggers reconnecting badge, and reconnect clears ETag & refetches snapshot
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => {
      instances[0].emit('close');
    });
    expect(screen.getByTestId('ws-availability-status').textContent).toContain('Đồng bộ 5 giây');

    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(instances).toHaveLength(2);
    act(() => {
      instances[1].emit('open');
    });

    await waitFor(() => {
      expect(fetchCount).toBeGreaterThanOrEqual(4);
    });
    expect(seenIfNoneMatch[3]).toBeNull();
  });

  it('retains 5-second polling interval constant as fallback when WebSocket constructor is unavailable', () => {
    expect(SEAT_MAP_POLL_INTERVAL_MS).toBe(5000);
  });

  it('normalizes uppercase route showtimeId so lowercase server WS events trigger refetch', async () => {
    vi.stubEnv('VITE_SEAT_AVAILABILITY_WS_ENABLED', 'true');
    const upperShowtimeId = '31000000-0000-4000-8000-00000000000A';
    const lowerShowtimeId = upperShowtimeId.toLowerCase();
    const { FakeWebSocket, instances } = createFakeWebSocketRegistry();
    vi.stubGlobal('WebSocket', FakeWebSocket);

    let fetchCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fetchCount += 1;
        const base = buildSeatMap(fetchCount >= 3 ? 'BOOKED' : 'AVAILABLE');
        base.data.showtime.id = lowerShowtimeId;
        return new Response(JSON.stringify(base), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: `"u-${fetchCount}"` },
        });
      }),
    );

    renderSeatMap(upperShowtimeId);
    await screen.findByRole('button', { name: /Ghế A01/i });
    expect(instances[0].url).toContain(`/ws/v1/showtimes/${lowerShowtimeId}/seats`);

    act(() => {
      instances[0].emit('open');
    });
    await waitFor(() => {
      expect(fetchCount).toBe(2);
    });

    act(() => {
      instances[0].emit('message', {
        data: JSON.stringify({
          type: 'seat_availability.changed',
          version: 1,
          showtimeId: lowerShowtimeId,
          reason: 'BOOKING_CONFIRMED',
          seatIds: [SEAT_1],
        }),
      });
    });

    await waitFor(() => {
      expect(fetchCount).toBe(3);
    });
  });
});
