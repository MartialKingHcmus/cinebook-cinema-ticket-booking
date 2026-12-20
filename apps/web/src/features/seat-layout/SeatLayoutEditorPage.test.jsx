// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeatLayoutEditorPage } from './SeatLayoutEditorPage.jsx';
import {
  buildDefaultSeatGrid,
  pairCoupleSeats,
  setSingleSeatType,
  toggleSeatStatusAtomic,
} from './seat-layout.helpers.js';

const ROOM_ID = '40000000-0000-4000-8000-000000000001';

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

describe('seat-layout helpers & SeatLayoutEditorPage', () => {
  it('builds default grid, pairs adjacent COUPLE seats, and toggles COUPLE status atomically', () => {
    const grid = buildDefaultSeatGrid(2, 3);
    expect(grid).toHaveLength(6);
    expect(grid[0].seatCode).toBe('A01');

    const groupId = '01937640-5555-7000-8000-000000000099';
    const paired = pairCoupleSeats(grid, grid[0], grid[1], groupId);
    expect(paired[0].seatTypeCode).toBe('COUPLE');
    expect(paired[1].seatGroupId).toBe(groupId);

    const toggled = toggleSeatStatusAtomic(paired, paired[0]);
    expect(toggled[0].status).toBe('INACTIVE');
    expect(toggled[1].status).toBe('INACTIVE');

    const dissolved = setSingleSeatType(toggled, toggled[0], 'VIP');
    expect(dissolved[0].seatTypeCode).toBe('VIP');
    expect(dissolved[0].seatGroupId).toBeNull();
    expect(dissolved[1].seatTypeCode).toBe('NORMAL');
    expect(dissolved[1].seatGroupId).toBeNull();

    expect(() => pairCoupleSeats(grid, grid[0], grid[2], groupId)).toThrow();
  });

  it('loads room seat layout, updates seat type, and saves via PUT', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      if (opts?.method === 'PUT') {
        const body = JSON.parse(opts.body);
        return new Response(
          JSON.stringify({
            data: { roomId: ROOM_ID, layoutVersion: 3, ...body },
            meta: { requestId: 'req_put' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            roomId: ROOM_ID,
            layoutVersion: 2,
            totalRows: 1,
            totalCols: 2,
            seats: buildDefaultSeatGrid(1, 2),
          },
          meta: { requestId: 'req_get' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />);

    const seatA01 = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    fireEvent.click(screen.getByRole('button', { name: 'Ghế VIP' }));
    fireEvent.click(seatA01);

    expect(screen.getByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));
    await waitFor(() => {
      expect(screen.getByText('Đã lưu sơ đồ ghế thành công.')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`/admin/rooms/${ROOM_ID}/seats`),
      expect.objectContaining({ method: 'PUT' }),
    );
  });
});

