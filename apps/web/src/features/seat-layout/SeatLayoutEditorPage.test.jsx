// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeatLayoutEditorPage } from './SeatLayoutEditorPage.jsx';
import {
  addSeatAt,
  buildDefaultSeatGrid,
  pairCoupleSeats,
  removeSeatAt,
  resizeSeatGrid,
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

  it('resizes without replacing seat identity, adds seats in empty cells, and removes COUPLE seats atomically', () => {
    const source = buildDefaultSeatGrid(1, 2).map((seat, index) => ({
      ...seat,
      id: `seat-${index + 1}`,
    }));
    const resized = resizeSeatGrid(source, 2, 3);
    expect(resized.seats.map((seat) => seat.id)).toEqual(['seat-1', 'seat-2']);

    const added = addSeatAt(resized.seats, 2, 1);
    expect(added.at(-1)).toMatchObject({
      seatCode: 'B01',
      rowLabel: 'B',
      positionX: 2,
      positionY: 1,
      status: 'ACTIVE',
    });
    expect(added.at(-1)).not.toHaveProperty('id');

    const paired = pairCoupleSeats(added, added[0], added[1], 'couple-group');
    expect(removeSeatAt(paired, paired[0])).toHaveLength(1);
    expect(removeSeatAt(paired, added[2])).toHaveLength(2);
    expect(() => addSeatAt(added, 2, 1)).toThrow(/đã có ghế/i);
    expect(() => resizeSeatGrid(source, 1, 1)).toThrow(/xóa các ghế nằm ngoài/i);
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

  it('adds and removes seats, preserves existing IDs, saves, and reloads the persisted layout', async () => {
    const initialLayout = {
      roomId: ROOM_ID,
      layoutVersion: 1,
      totalRows: 1,
      totalCols: 2,
      seats: buildDefaultSeatGrid(1, 2).map((seat, index) => ({
        ...seat,
        id: `persisted-seat-${index + 1}`,
      })),
    };
    let persistedLayout = initialLayout;
    let requestBody;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      if (opts?.method === 'PUT') {
        requestBody = JSON.parse(opts.body);
        persistedLayout = {
          roomId: ROOM_ID,
          layoutVersion: 2,
          ...requestBody,
          seats: requestBody.seats.map((seat, index) => ({
            ...seat,
            id: seat.id ?? `created-seat-${index + 1}`,
          })),
        };
        return new Response(
          JSON.stringify({ data: persistedLayout, meta: { requestId: 'req_put' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ data: persistedLayout, meta: { requestId: 'req_get' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />);
    expect(await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Số hàng'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Số cột'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng kích thước' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xóa ghế' }));
    fireEvent.click(screen.getByRole('button', { name: /Ghế A02 - NORMAL - ACTIVE/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm ghế' }));
    fireEvent.click(screen.getByRole('button', { name: /Ô trống hàng 2, cột 3/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Ghế VIP' }));
    fireEvent.click(screen.getByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));

    await waitFor(() => expect(screen.getByText('Đã lưu sơ đồ ghế thành công.')).toBeTruthy());
    expect(requestBody.seats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'persisted-seat-1', seatCode: 'A01' }),
        expect.objectContaining({ seatCode: 'B01', positionX: 2, positionY: 1 }),
      ]),
    );
    expect(requestBody.seats).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'persisted-seat-2' })]),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ghế B01 - NORMAL - ACTIVE/i })).toBeTruthy();
  });

  it('shows SEAT_IN_USE and keeps the draft available for correction', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      if (opts?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'SEAT_IN_USE',
              message: 'Room has published unfinished showtimes and seat layout cannot be modified',
              requestId: 'req_conflict',
            },
          }),
          {
            status: 409,
            headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req_conflict' },
          },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            roomId: ROOM_ID,
            layoutVersion: 1,
            totalRows: 1,
            totalCols: 2,
            seats: buildDefaultSeatGrid(1, 2).map((seat) => ({
              ...seat,
              id: `id-${seat.seatCode}`,
            })),
          },
          meta: { requestId: 'req_get' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderWithQuery(<SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />);
    await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    fireEvent.click(screen.getByRole('button', { name: 'Xóa ghế' }));
    fireEvent.click(screen.getByRole('button', { name: /Ghế A02 - NORMAL - ACTIVE/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('SEAT_IN_USE');
    expect(screen.queryByRole('button', { name: /Ghế A02 - NORMAL - ACTIVE/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }).disabled).toBe(false);
  });

  it('locks editing while save is pending and preserves draft on save failure', async () => {
    let rejectPut;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, opts) => {
      if (opts?.method === 'PUT') {
        return new Promise((_resolve, reject) => {
          rejectPut = reject;
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              roomId: ROOM_ID,
              layoutVersion: 1,
              totalRows: 1,
              totalCols: 2,
              seats: buildDefaultSeatGrid(1, 2),
            },
            meta: { requestId: 'req_get' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    renderWithQuery(<SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />);

    const seatA01 = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    fireEvent.click(screen.getByRole('button', { name: 'Ghế VIP' }));
    fireEvent.click(seatA01);
    expect(screen.getByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Tạo lưới mẫu 4×6' }).disabled).toBe(true);
      expect(screen.getByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i }).disabled).toBe(true);
    });

    rejectPut(new Error('Network error'));

    expect(await screen.findByRole('alert')).toBeTruthy();
    // Draft is preserved after failure and controls unlock
    const vipSeat = screen.getByRole('button', { name: /Ghế A01 - VIP - ACTIVE/i });
    expect(vipSeat.disabled).toBe(false);
  });

  it('does not leak feedback or clear draft of a new room when previous room save resolves late', async () => {
    const ROOM_B = '40000000-0000-4000-8000-000000000002';
    let resolveRoomAPut;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, opts) => {
      const urlStr = String(url);
      if (opts?.method === 'PUT') {
        return new Promise((resolve) => {
          resolveRoomAPut = () =>
            resolve(
              new Response(
                JSON.stringify({
                  data: { roomId: ROOM_ID, layoutVersion: 2, ...JSON.parse(opts.body) },
                  meta: { requestId: 'req_put_a' },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
            );
        });
      }
      const targetRoomId = urlStr.includes(ROOM_B) ? ROOM_B : ROOM_ID;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              roomId: targetRoomId,
              layoutVersion: 1,
              totalRows: 1,
              totalCols: 2,
              seats: buildDefaultSeatGrid(1, 2),
            },
            meta: { requestId: 'req_get' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />
      </QueryClientProvider>,
    );

    const seatA = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    fireEvent.click(screen.getByRole('button', { name: 'Ghế VIP' }));
    fireEvent.click(seatA);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));

    await waitFor(() => {
      expect(typeof resolveRoomAPut).toBe('function');
    });

    // Switch to ROOM_B while ROOM_A save is still in flight
    rerender(
      <QueryClientProvider client={client}>
        <SeatLayoutEditorPage roomId={ROOM_B} accessToken="tok" />
      </QueryClientProvider>,
    );

    const seatB = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    fireEvent.click(screen.getByRole('button', { name: 'Khóa / Mở ghế' }));
    fireEvent.click(seatB);
    expect(screen.getByRole('button', { name: /Ghế A01 - NORMAL - INACTIVE/i })).toBeTruthy();

    // Now ROOM_A's save completes late
    resolveRoomAPut();

    await waitFor(() => {
      expect(screen.queryByText('Đã lưu sơ đồ ghế thành công.')).toBeNull();
    });
    // ROOM_B's draft remains untouched
    expect(screen.getByRole('button', { name: /Ghế A01 - NORMAL - INACTIVE/i })).toBeTruthy();
  });
});
