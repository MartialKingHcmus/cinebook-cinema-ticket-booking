// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CinemasAdminPage } from './cinemas/CinemasAdminPage.jsx';
import { CombosAdminPage } from './combos/CombosAdminPage.jsx';
import { PricingAdminPage } from './pricing/PricingAdminPage.jsx';
import { RoomsAdminPage } from './rooms/RoomsAdminPage.jsx';
import { SeatLayoutEditorPage } from './seat-layout/SeatLayoutEditorPage.jsx';
import { buildDefaultSeatGrid, pairCoupleSeats } from './seat-layout/seat-layout.helpers.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const GROUP_ID = '50000000-0000-4000-8000-000000000001';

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

function installTv2FetchMock() {
  const baseGrid = buildDefaultSeatGrid(2, 3);
  const seats = pairCoupleSeats(baseGrid, baseGrid[3], baseGrid[4], GROUP_ID).map((seat) => {
    if (seat.seatCode === 'A02') return { ...seat, seatTypeCode: 'VIP' };
    if (seat.seatCode === 'A03') return { ...seat, status: 'INACTIVE' };
    return seat;
  });

  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/admin/cinema-clusters')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: CLUSTER_ID,
              code: 'HCM-CENTRAL',
              name: 'Cinebook HCM',
              address: 'Q1, TP.HCM',
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/rooms') && !u.includes('/seats')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: ROOM_ID,
              cinemaId: CINEMA_ID,
              name: 'Phòng 01',
              screenType: '2D',
              supportedFormats: ['2D', '3D'],
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/seats') && init?.method === 'PUT') {
      return new Response(
        JSON.stringify({
          data: { roomId: ROOM_ID, layoutVersion: 2, totalRows: 2, totalCols: 3, seats },
          meta: { requestId: 'r3' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/seats')) {
      return new Response(
        JSON.stringify({
          data: { roomId: ROOM_ID, layoutVersion: 1, totalRows: 2, totalCols: 3, seats },
          meta: { requestId: 'r4' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/cinemas')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: CINEMA_ID,
              clusterId: CLUSTER_ID,
              name: 'Cinebook Nguyễn Trãi',
              address: '123 Nguyễn Trãi',
              phone: '02838123456',
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r5' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (u.includes('/pricing')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '60000000-0000-4000-8000-000000000001',
              name: 'Giá tiêu chuẩn 2D',
              scopeType: 'CINEMA',
              seatTypeCode: 'NORMAL',
              format: '2D',
              priceVnd: 85000,
              priority: 10,
              status: 'ACTIVE',
            },
          ],
          meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r6' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        data: [
          {
            id: '70000000-0000-4000-8000-000000000001',
            name: 'Combo Bắp Nước',
            description: '1 bắp + 1 nước',
            priceVnd: 65000,
            status: 'ACTIVE',
            items: [{ id: 'i1', itemName: 'Bắp lớn', quantity: 1 }],
          },
        ],
        meta: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, requestId: 'r7' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
}

function assertNoLegacyButtonClasses(container) {
  for (const btn of container.querySelectorAll('button')) {
    expect(btn.className).not.toContain('text-white');
    expect(btn.className).not.toContain('hover:opacity-90');
    expect(btn.className).not.toContain('disabled:opacity-50');
  }
}

describe('TV2 consumer compatibility & smoke test harness (B10.A+B)', () => {
  it('smoke-renders all 5 TV2 pages cleanly with semantic Button and status badge classes', async () => {
    installTv2FetchMock();

    const cinemasView = renderWithQuery(
      <MemoryRouter>
        <CinemasAdminPage accessToken="tok" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Cinebook Nguyễn Trãi')).toBeTruthy();
    const activeBadges = screen.getAllByText('Đang hoạt động', { selector: 'span' });
    expect(activeBadges.length).toBeGreaterThanOrEqual(1);
    for (const badge of activeBadges) {
      expect(badge.className).toContain('text-success-foreground');
      expect(badge.className).toContain('border-success-foreground');
      expect(badge.className).toContain('bg-surface');
      expect(badge.className).not.toContain('bg-seat-available');
    }
    assertNoLegacyButtonClasses(cinemasView.container);
    cinemasView.unmount();

    const roomsView = renderWithQuery(
      <RoomsAdminPage cinemaId={CINEMA_ID} accessToken="tok" onSelectRoom={() => {}} />,
    );
    expect(await screen.findByText('Phòng 01')).toBeTruthy();
    assertNoLegacyButtonClasses(roomsView.container);
    roomsView.unmount();

    const pricingView = renderWithQuery(
      <MemoryRouter>
        <PricingAdminPage accessToken="tok" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Giá tiêu chuẩn 2D')).toBeTruthy();
    assertNoLegacyButtonClasses(pricingView.container);
    pricingView.unmount();

    const combosView = renderWithQuery(
      <MemoryRouter>
        <CombosAdminPage accessToken="tok" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Combo Bắp Nước')).toBeTruthy();
    assertNoLegacyButtonClasses(combosView.container);
    combosView.unmount();

    const seatView = renderWithQuery(<SeatLayoutEditorPage roomId={ROOM_ID} accessToken="tok" />);
    const seatNormal = await screen.findByRole('button', { name: /Ghế A01 - NORMAL - ACTIVE/i });
    const seatVip = screen.getByRole('button', { name: /Ghế A02 - VIP - ACTIVE/i });
    const seatBlocked = screen.getByRole('button', { name: /Ghế A03 - NORMAL - INACTIVE/i });
    const seatCouple = screen.getByRole('button', { name: /Ghế B01 - COUPLE - ACTIVE/i });

    expect(seatNormal.className).toContain('border-seat-available');
    expect(seatNormal.className).toContain('bg-surface');
    expect(seatNormal.className).toContain('text-seat-available');
    expect(seatNormal.className).not.toContain('bg-seat-available');

    expect(seatVip.className).toContain('border-double');
    expect(seatCouple.className).toContain('border-primary');

    expect(seatBlocked.className).toContain('border-seat-blocked');
    expect(seatBlocked.className).toContain('bg-surface');
    expect(seatBlocked.className).toContain('text-seat-blocked');
    expect(seatBlocked.className).not.toContain('bg-seat-blocked');
    expect(seatBlocked.className).not.toContain('opacity-80');
    expect(seatBlocked.querySelector('.opacity-80')).toBeNull();

    // Select COUPLE pair tool and mark A01 as anchor (selected)
    fireEvent.click(screen.getByRole('button', { name: 'Ghép cặp đôi' }));
    fireEvent.click(seatNormal);
    const seatAnchor = screen.getByRole('button', {
      name: /Ghế A01 - NORMAL - ACTIVE - Đang chọn/i,
    });
    expect(seatAnchor.className).toContain('bg-seat-selected');
    expect(seatAnchor.className).toContain('text-seat-selected-foreground');
    expect(seatAnchor.className).not.toContain('text-foreground');

    // Clear anchor via tool switch, then save and verify semantic success feedback
    fireEvent.click(screen.getByRole('button', { name: 'Ghế thường' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu sơ đồ ghế' }));
    await waitFor(() => {
      const feedback = screen.getByText('Đã lưu sơ đồ ghế thành công.');
      expect(feedback.className).toContain('text-success-foreground');
      expect(feedback.className).toContain('border-success-foreground');
      expect(feedback.className).toContain('bg-surface');
      expect(feedback.className).not.toContain('bg-seat-available');
    });
    assertNoLegacyButtonClasses(seatView.container);
  });
});
