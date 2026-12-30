// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { BookingProvider } from './booking-context.jsx';
import { SeatMapPage } from './SeatMapPage.jsx';

const SHOWTIME_ID = '01937650-1111-7000-8000-000000000099';
const SEAT_A = '01937650-2222-7000-8000-0000000000a1';
const SEAT_B = '01937650-2222-7000-8000-0000000000a2';
const SEAT_C = '01937650-2222-7000-8000-0000000000a3';
const SEAT_D1 = '01937650-2222-7000-8000-0000000000d1';
const SEAT_D2 = '01937650-2222-7000-8000-0000000000d2';
const GROUP_D = '01937650-3333-7000-8000-0000000000d1';

const payload = {
  data: {
    showtime: {
      id: SHOWTIME_ID,
      movieTitle: 'Phim Beam Regression',
      cinemaName: 'Cinebook Test',
      roomName: 'Phòng 01',
      format: '2D',
      startAt: '2026-12-30T12:00:00.000Z',
      endAt: '2026-12-30T14:00:00.000Z',
      status: 'on_sale',
    },
    seatMap: {
      serverTime: '2026-12-29T06:00:00.000Z',
      seats: [
        {
          seatId: SEAT_A,
          seatCode: 'A01',
          rowLabel: 'A',
          seatNumber: 1,
          positionX: 0,
          positionY: 0,
          seatType: 'NORMAL',
          seatGroupId: null,
          physicalStatus: 'ACTIVE',
          priceVnd: 90000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_B,
          seatCode: 'A02',
          rowLabel: 'A',
          seatNumber: 2,
          positionX: 1,
          positionY: 0,
          seatType: 'VIP',
          seatGroupId: null,
          physicalStatus: 'ACTIVE',
          priceVnd: 120000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_C,
          seatCode: 'A03',
          rowLabel: 'A',
          seatNumber: 3,
          positionX: 2,
          positionY: 0,
          seatType: 'NORMAL',
          seatGroupId: null,
          physicalStatus: 'ACTIVE',
          priceVnd: 90000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_D1,
          seatCode: 'B01',
          rowLabel: 'B',
          seatNumber: 1,
          positionX: 0,
          positionY: 1,
          seatType: 'COUPLE',
          seatGroupId: GROUP_D,
          physicalStatus: 'ACTIVE',
          priceVnd: 110000,
          groupPriceVnd: 220000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
        {
          seatId: SEAT_D2,
          seatCode: 'B02',
          rowLabel: 'B',
          seatNumber: 2,
          positionX: 1,
          positionY: 1,
          seatType: 'COUPLE',
          seatGroupId: GROUP_D,
          physicalStatus: 'ACTIVE',
          priceVnd: 110000,
          groupPriceVnd: 220000,
          status: 'AVAILABLE',
          holdExpiresAt: null,
        },
      ],
    },
  },
  meta: { requestId: 'req-beam' },
};

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return this;
    },
  };
}

function renderSeatMap() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ accessToken: null, setAccessToken: vi.fn() }}>
        <MemoryRouter initialEntries={[`/showtimes/${SHOWTIME_ID}/seats`]}>
          <BookingProvider>
            <Routes>
              <Route path="/showtimes/:showtimeId/seats" element={<SeatMapPage />} />
            </Routes>
          </BookingProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

describe('SeatMapPage beam input-mode arbitration and unified icons', () => {
  let originalElementFromPoint;
  let originalMatchMedia;
  let originalRaf;
  let originalCancelRaf;
  let originalMatches;

  beforeEach(() => {
    originalElementFromPoint = document.elementFromPoint;
    originalMatchMedia = window.matchMedia;
    originalRaf = window.requestAnimationFrame;
    originalCancelRaf = window.cancelAnimationFrame;
    originalMatches = HTMLElement.prototype.matches;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })),
    );

    // Default to reduced-motion so beam updates snap synchronously on RAF
    window.matchMedia = vi.fn((query) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    window.requestAnimationFrame = vi.fn((cb) => {
      cb(0);
      return 1;
    });
    window.cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.elementFromPoint = originalElementFromPoint;
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    HTMLElement.prototype.matches = originalMatches;
  });

  function setupRects(scrollEl) {
    const stageEl = scrollEl.firstElementChild;
    const screenBar = stageEl.querySelector('.tv4-screen-bar');
    const seatA = screen.getByRole('button', { name: /Ghế A01/i });
    const seatB = screen.getByRole('button', { name: /Ghế A02/i });
    const seatC = screen.getByRole('button', { name: /Ghế A03/i });
    const coupleBtn = screen.getByRole('button', { name: /Ghế B01–B02/i });

    stageEl.getBoundingClientRect = () => makeRect(100, 100, 900, 400);
    screenBar.getBoundingClientRect = () => makeRect(180, 110, 740, 10);
    seatA.getBoundingClientRect = () => makeRect(150, 200, 60, 60); // center in stage: (80, 130)
    seatB.getBoundingClientRect = () => makeRect(350, 200, 60, 60); // center in stage: (280, 130)
    seatC.getBoundingClientRect = () => makeRect(550, 200, 60, 60); // center in stage: (480, 130)
    coupleBtn.getBoundingClientRect = () => makeRect(150, 290, 140, 64);

    return { stageEl, screenBar, seatA, seatB, seatC, coupleBtn };
  }

  function getRayTarget(stageEl) {
    const ray = stageEl.querySelector('svg line');
    return {
      x2: Number(ray.getAttribute('x2')),
      y2: Number(ray.getAttribute('y2')),
    };
  }

  it('keeps beam and seat info locked on keyboard-focused B across scroll/resize until mouse really moves to C', async () => {
    renderSeatMap();
    const scrollEl = await screen.findByRole('region', { name: 'Bản đồ ghế có thể cuộn ngang' });
    const { stageEl, screenBar, seatA, seatB, seatC } = setupRects(scrollEl);

    // Shared scroll container contains SVG beam, screen bar, and seat buttons
    const beamSvg = stageEl.querySelector('svg');
    expect(scrollEl.contains(beamSvg)).toBe(true);
    expect(scrollEl.contains(screenBar)).toBe(true);
    expect(scrollEl.contains(seatA)).toBe(true);
    expect(beamSvg.classList.contains('z-0')).toBe(true);
    expect(beamSvg.classList.contains('pointer-events-none')).toBe(true);

    // Stationary mouse hovers seat A (pointer hits seatA on elementFromPoint)
    document.elementFromPoint = vi.fn(() => seatA);
    fireEvent.pointerMove(seatA, { clientX: 195, clientY: 220, pointerType: 'mouse' });
    expect(getRayTarget(stageEl)).toEqual({ x2: 95, y2: 120 });
    expect(seatA.className).toContain('z-10');

    // Tab moves keyboard focus to seat B (:focus-visible = true) while mouse stays stationary on A
    HTMLElement.prototype.matches = function (selector) {
      if (selector === ':focus-visible' && this === seatB) return true;
      return originalMatches.call(this, selector);
    };
    fireEvent.focus(seatB);
    expect(getRayTarget(stageEl)).toEqual({ x2: 280, y2: 130 });
    expect(seatA.className).not.toContain('z-10');
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A02');

    // Scroll + resize + synthetic pointermove at same stationary coordinates must NOT revert to A
    fireEvent.scroll(scrollEl);
    fireEvent(window, new Event('resize'));
    fireEvent.pointerMove(seatA, { clientX: 195, clientY: 220, pointerType: 'mouse' });
    expect(getRayTarget(stageEl)).toEqual({ x2: 280, y2: 130 });
    expect(seatA.className).not.toContain('z-10');
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A02');

    // Real pointer move to seat C switches back to pointer mode and tracks exact pointer coords
    fireEvent.pointerMove(seatC, { clientX: 590, clientY: 215, pointerType: 'mouse' });
    expect(getRayTarget(stageEl)).toEqual({ x2: 490, y2: 115 });
    expect(seatC.className).toContain('z-10');
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A03');

    // Stationary scroll placing pointer into an aisle clears hover state
    document.elementFromPoint = vi.fn(() => stageEl);
    fireEvent.scroll(scrollEl);
    expect(seatC.className).not.toContain('z-10');
  });

  it('clears stale mouse hover on touch tap and aims beam at seat center', async () => {
    renderSeatMap();
    const scrollEl = await screen.findByRole('region', { name: 'Bản đồ ghế có thể cuộn ngang' });
    const { stageEl, seatA, seatB } = setupRects(scrollEl);

    fireEvent.pointerMove(seatA, { clientX: 190, clientY: 215, pointerType: 'mouse' });
    expect(seatA.className).toContain('z-10');

    fireEvent.pointerDown(seatB, { pointerType: 'touch' });
    fireEvent.click(seatB);
    expect(seatA.className).not.toContain('z-10');
    expect(getRayTarget(stageEl)).toEqual({ x2: 280, y2: 130 });
    expect(seatB.getAttribute('aria-pressed')).toBe('true');
  });

  it('renders a single SeatGlyph sofa for couple seats and toggles selection atomically', async () => {
    renderSeatMap();
    const coupleBtn = await screen.findByRole('button', { name: /Ghế B01–B02/i });
    expect(coupleBtn.querySelectorAll('svg')).toHaveLength(1);
    expect(coupleBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(coupleBtn);
    expect(coupleBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(coupleBtn);
    expect(coupleBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('pins 3D POV to selected seat across hover until user switches via selected chip', async () => {
    renderSeatMap();
    const scrollEl = await screen.findByRole('region', { name: 'Bản đồ ghế có thể cuộn ngang' });
    const { seatA, seatB, seatC } = setupRects(scrollEl);

    fireEvent.click(seatA);
    expect(seatA.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A01');
    expect(screen.getByTestId('pov-lock-badge').textContent).toBe('Đang ghim');

    // Sweeping mouse across A02 and A03 toward the 3D panel must NOT hijack the pinned POV
    fireEvent.pointerMove(seatB, { clientX: 380, clientY: 220, pointerType: 'mouse' });
    fireEvent.pointerMove(seatC, { clientX: 580, clientY: 220, pointerType: 'mouse' });
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A01');

    expect(seatC.getAttribute('aria-pressed')).toBe('false');
    expect(seatC.classList.contains('ring-primary')).toBe(false);
    // Leaving the stage keeps POV pinned on A01
    fireEvent.pointerLeave(scrollEl.firstElementChild);
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A01');

    expect(seatC.classList.contains('ring-primary/60')).toBe(false);
    expect(seatA.getAttribute('aria-pressed')).toBe('true');
    // Selecting A02 moves pin to A02; clicking chip A01 switches POV cleanly back to A01
    fireEvent.click(seatB);
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A02');

    expect(seatA.getAttribute('aria-pressed')).toBe('true');
    expect(seatB.getAttribute('aria-pressed')).toBe('true');
    const chipA01 = screen.getByRole('button', { name: 'A01' });
    fireEvent.click(chipA01);
    expect(screen.getByTestId('pov-seat-badge').textContent).toBe('A01');
  });
});
