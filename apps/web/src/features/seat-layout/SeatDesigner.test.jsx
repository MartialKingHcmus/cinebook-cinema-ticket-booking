// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SeatLayoutEditorPage } from './SeatLayoutEditorPage.jsx';
import {
  allCells,
  cellArea,
  editSeatProperties,
  paintSeatArea,
  relabelSeatLayout,
  sameSeatLayout,
} from './designer-layout.js';
import { buildDefaultSeatGrid } from './seat-layout.helpers.js';

const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const groupId = '01937640-5555-7000-8000-000000000099';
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

describe('designer area operations and physical seat contract', () => {
  it('paints empty cells without IDs and pairs physical seats atomically at grid edges', () => {
    const original = {
      totalRows: 2,
      totalCols: 4,
      seats: buildDefaultSeatGrid(2, 4)
        .slice(0, 1)
        .map((seat) => ({ ...seat, id: 'existing' })),
    };
    const filled = paintSeatArea(original, allCells(original), 'NORMAL');
    expect(filled.seats).toHaveLength(8);
    expect(filled.seats[0].id).toBe('existing');
    expect(filled.seats.at(-1)).toMatchObject({
      positionX: 3,
      positionY: 1,
      seatTypeCode: 'NORMAL',
    });
    expect(filled.seats.at(-1)).not.toHaveProperty('id');
    expect(original.seats).toHaveLength(1);
    const pair = paintSeatArea(filled, cellArea(1, 2), 'COUPLE_PAIR', () => groupId);
    const physical = pair.seats.filter((seat) => seat.seatGroupId === groupId);
    expect(physical.map((seat) => seat.positionX)).toEqual([2, 3]);
    expect(() => paintSeatArea(pair, cellArea(0, 3), 'COUPLE_PAIR')).toThrow(/bên phải/);
    expect(() => paintSeatArea(pair, { top: 0, bottom: 1, left: 3, right: 3 }, 'REMOVE')).toThrow(
      /cắt ngang/,
    );
    expect(() =>
      paintSeatArea(pair, { top: 0, bottom: 1, left: 0, right: 2 }, 'COUPLE_PAIR'),
    ).toThrow(/số cột chẵn/);
    const paused = paintSeatArea(pair, cellArea(1, 3), 'TOGGLE_BLOCK');
    expect(
      paused.seats
        .filter((seat) => seat.seatGroupId === groupId)
        .every((seat) => seat.status === 'INACTIVE'),
    ).toBe(true);
    const split = paintSeatArea(paused, cellArea(1, 2), 'VIP');
    expect(
      split.seats
        .filter((seat) => seat.positionY === 1 && seat.positionX >= 2)
        .every((seat) => seat.seatTypeCode === 'VIP' && !seat.seatGroupId),
    ).toBe(true);
  });

  it('validates label uniqueness case-insensitively, updates both statuses, and relabels without changing identity', () => {
    const original = {
      totalRows: 1,
      totalCols: 2,
      seats: buildDefaultSeatGrid(1, 2).map((seat, i) => ({ ...seat, id: 'id-' + i })),
    };
    const pair = paintSeatArea(original, cellArea(0, 0), 'COUPLE_PAIR', () => groupId);
    expect(() => editSeatProperties(pair, { row: 0, col: 0 }, 'a02', 'ACTIVE')).toThrow(/trùng/);
    const edited = editSeatProperties(pair, { row: 0, col: 0 }, 'Ghế X', 'INACTIVE');
    expect(edited.seats[0]).toMatchObject({ seatCode: 'Ghế X', id: 'id-0' });
    expect(edited.seats.every((seat) => seat.status === 'INACTIVE')).toBe(true);
    const relabeled = relabelSeatLayout(edited);
    expect(relabeled.seats.map((seat) => seat.seatCode)).toEqual(['A01', 'A02']);
    expect(relabeled.seats.map((seat) => seat.id)).toEqual(['id-0', 'id-1']);
    expect(relabeled.seats.every((seat) => seat.seatGroupId === groupId)).toBe(true);
    expect(sameSeatLayout(original, { ...original, seats: [...original.seats].reverse() })).toBe(
      true,
    );
    expect(sameSeatLayout(original, pair)).toBe(false);
  });

  it('selects rows/columns, applies brush once, tracks undo/redo, and edits seat properties within same API draft', async () => {
    let payload;
    const layout = {
      roomId: ROOM_ID,
      layoutVersion: 1,
      totalRows: 2,
      totalCols: 2,
      seats: buildDefaultSeatGrid(2, 2),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init = {}) => {
      if (init.method === 'PUT') payload = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          data: payload ? { ...layout, ...payload } : layout,
          meta: { requestId: 'room' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <SeatLayoutEditorPage designer roomId={ROOM_ID} accessToken="demo" />
      </QueryClientProvider>,
    );
    const first = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/ });
    const last = screen.getByRole('button', { name: /Ghế B02 - NORMAL - ACTIVE/ });
    expect(first.style.gridColumn).toBe('2');
    expect(first.style.gridRow).toBe('2');
    expect(last.style.gridColumn).toBe('3');
    expect(last.style.gridRow).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Chọn hàng A' }));
    expect(screen.getByText(/Đã chọn 2 ô/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ghế VIP', exact: true }));
    expect(screen.getAllByRole('button', { name: /Ghế A.*- VIP - ACTIVE/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Chọn' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    expect(screen.getAllByRole('button', { name: /Ghế A.*- NORMAL - ACTIVE/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
    expect(screen.getAllByRole('button', { name: /Ghế A.*- VIP - ACTIVE/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn hàng B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ghế đôi' }));
    expect(screen.getAllByRole('button', { name: /Ghế B.*- COUPLE - ACTIVE/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Ghế B01 - COUPLE - ACTIVE/ }));
    const dialog = screen.getByRole('dialog', { name: 'Ghế B01' });
    fireEvent.change(screen.getByLabelText('Nhãn ghế'), { target: { value: 'B01-đôi' } });
    fireEvent.change(screen.getByLabelText('Trạng thái'), { target: { value: 'INACTIVE' } });
    fireEvent.click(dialog.querySelector('button[form="room-seat-properties"]'));
    expect(screen.getAllByRole('button', { name: /Ghế B.*- COUPLE - INACTIVE/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));
    await waitFor(() => expect(payload).toBeTruthy());
    const paired = payload.seats.filter((seat) => seat.seatTypeCode === 'COUPLE');
    expect(paired).toHaveLength(2);
    expect(paired[0].seatGroupId).toBe(paired[1].seatGroupId);
    expect(paired[0].status).toBe('INACTIVE');
    expect(payload).not.toHaveProperty('expectedVersion');
  });
});
