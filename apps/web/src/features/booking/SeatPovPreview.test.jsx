// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildPovSceneGeometry, computeSeatPovMetrics } from './booking.helpers.js';
import { SeatPovPreview } from './SeatPovPreview.jsx';

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '');
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open');
    };
  }
});

afterEach(() => {
  cleanup();
});

const SPARSE_LAYOUT_SEATS = [
  // Row 0 (front) — left pair, gap at positionX=2 (aisle), right pair
  {
    seatId: 's-a1',
    seatCode: 'A01',
    rowLabel: 'A',
    seatNumber: 1,
    positionX: 0,
    positionY: 0,
    seatType: 'NORMAL',
    physicalStatus: 'ACTIVE',
    priceVnd: 90000,
    status: 'AVAILABLE',
  },
  {
    seatId: 's-a2',
    seatCode: 'A02',
    rowLabel: 'A',
    seatNumber: 2,
    positionX: 1,
    positionY: 0,
    seatType: 'NORMAL',
    physicalStatus: 'ACTIVE',
    priceVnd: 90000,
    status: 'AVAILABLE',
  },
  {
    seatId: 's-a3',
    seatCode: 'A03',
    rowLabel: 'A',
    seatNumber: 3,
    positionX: 3,
    positionY: 0,
    seatType: 'NORMAL',
    physicalStatus: 'INACTIVE',
    priceVnd: 90000,
    status: 'BLOCKED',
  },
  {
    seatId: 's-a4',
    seatCode: 'A04',
    rowLabel: 'A',
    seatNumber: 4,
    positionX: 4,
    positionY: 0,
    seatType: 'NORMAL',
    physicalStatus: 'ACTIVE',
    priceVnd: 90000,
    status: 'AVAILABLE',
  },
  // Row 1 (mid VIP)
  {
    seatId: 's-b2',
    seatCode: 'B02',
    rowLabel: 'B',
    seatNumber: 2,
    positionX: 2,
    positionY: 1,
    seatType: 'VIP',
    physicalStatus: 'ACTIVE',
    priceVnd: 120000,
    status: 'AVAILABLE',
  },
  // Row 2 (rear COUPLE pair on the right)
  {
    seatId: 's-c3',
    seatCode: 'C03',
    rowLabel: 'C',
    seatNumber: 3,
    positionX: 3,
    positionY: 2,
    seatType: 'COUPLE',
    seatGroupId: 'grp-c3-c4',
    physicalStatus: 'ACTIVE',
    priceVnd: 110000,
    groupPriceVnd: 220000,
    status: 'AVAILABLE',
  },
  {
    seatId: 's-c4',
    seatCode: 'C04',
    rowLabel: 'C',
    seatNumber: 4,
    positionX: 4,
    positionY: 2,
    seatType: 'COUPLE',
    seatGroupId: 'grp-c3-c4',
    physicalStatus: 'ACTIVE',
    priceVnd: 110000,
    groupPriceVnd: 220000,
    status: 'AVAILABLE',
  },
];

describe('EXT-03 Seat POV Preview geometry & accessibility', () => {
  it('distinguishes front-left, mid-center VIP, and rear-right COUPLE vantage points with finite coords', () => {
    const frontLeft = SPARSE_LAYOUT_SEATS[0];
    const midCenterVip = SPARSE_LAYOUT_SEATS[4];
    const rearRightCouple = SPARSE_LAYOUT_SEATS[6];

    const mFront = computeSeatPovMetrics(frontLeft, 5, 3, SPARSE_LAYOUT_SEATS);
    const mMid = computeSeatPovMetrics(midCenterVip, 5, 3, SPARSE_LAYOUT_SEATS);
    const mRear = computeSeatPovMetrics(rearRightCouple, 5, 3, SPARSE_LAYOUT_SEATS);

    expect(mFront.positionLabel).toBe('Trái');
    expect(mFront.depthLabel).toBe('Hàng gần');
    expect(mMid.positionLabel).toBe('Giữa');
    expect(mMid.depthLabel).toBe('Hàng trung tâm');
    expect(mRear.positionLabel).toBe('Phải');
    expect(mRear.depthLabel).toBe('Hàng cuối');

    const sFront = buildPovSceneGeometry({ seat: frontLeft, seats: SPARSE_LAYOUT_SEATS });
    const sMid = buildPovSceneGeometry({ seat: midCenterVip, seats: SPARSE_LAYOUT_SEATS });
    const sRear = buildPovSceneGeometry({ seat: rearRightCouple, seats: SPARSE_LAYOUT_SEATS });

    expect(sFront.screenQuad).not.toBe(sMid.screenQuad);
    expect(sMid.screenQuad).not.toBe(sRear.screenQuad);
    for (const scene of [sFront, sMid, sRear]) {
      expect(scene.screenQuad).toBeTruthy();
      expect(scene.screenQuad).not.toContain('NaN');
    }
  });

  it('omits INACTIVE seats and respects empty aisle gaps when building foreground rows', () => {
    const viewer = SPARSE_LAYOUT_SEATS[4]; // Row 1 sees Row 0 (A01, A02, inactive A03, A04)
    const scene = buildPovSceneGeometry({ seat: viewer, seats: SPARSE_LAYOUT_SEATS });
    // Only 3 ACTIVE seats in Row 0 => each crest line represents 1 rendered seat block
    expect(scene.fgLines).toHaveLength(3);
  });

  it('merges a COUPLE pair into a single wide loveseat block in foreground view', () => {
    const layout = [
      ...SPARSE_LAYOUT_SEATS,
      {
        seatId: 's-d2',
        seatCode: 'D02',
        rowLabel: 'D',
        seatNumber: 2,
        positionX: 2,
        positionY: 3,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
        priceVnd: 95000,
        status: 'AVAILABLE',
      },
    ];
    const viewer = layout.at(-1); // Row 3 sees rows 0 (3 active), 1 (1 VIP), 2 (1 merged COUPLE)
    const scene = buildPovSceneGeometry({ seat: viewer, seats: layout });
    expect(scene.fgLines).toHaveLength(5);
    expect(scene.fgLines.some((line) => line.stroke === 'rgba(229, 146, 174, 0.72)')).toBe(true);
    expect(scene.fgLines.some((line) => line.stroke === 'rgba(245, 207, 85, 0.62)')).toBe(true);
  });

  it('handles small 2x2 TV2 demo room layout cleanly without NaN', () => {
    const miniRoom = [
      {
        seatId: 'm1',
        seatCode: 'A01',
        rowLabel: 'A',
        positionX: 0,
        positionY: 0,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: 'm2',
        seatCode: 'B01',
        rowLabel: 'B',
        positionX: 0,
        positionY: 1,
        seatType: 'VIP',
        physicalStatus: 'ACTIVE',
      },
    ];
    const scene = buildPovSceneGeometry({ seat: miniRoom[1], seats: miniRoom });
    expect(scene.screenQuad).toBeTruthy();
    expect(scene.screenQuad).not.toContain('NaN');
    expect(scene.fgLines).toHaveLength(1);
  });

  it('uses honest non-3D copy, supports keyboard pan/reset, and restores focus on Escape', async () => {
    const seat = SPARSE_LAYOUT_SEATS[6];
    render(
      <SeatPovPreview
        seat={seat}
        maxCol={5}
        maxRow={3}
        seats={SPARSE_LAYOUT_SEATS}
        selectedSeats={[seat]}
        movieTitle="Dune 2"
      />,
    );

    expect(screen.queryByText(/3D/i)).toBeNull();
    expect(screen.getByText(/không phải ảnh thực tế/i)).toBeTruthy();
    expect(screen.queryByText(/Hàng cuối · Phải/i)).toBeNull();
    expect(screen.getByText(/220\.000/)).toBeTruthy();

    const trigger = screen.getByRole('button', { name: /Phóng to mô phỏng góc nhìn từ ghế/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    const viewport = screen.getByTestId('pov-modal-viewport');
    fireEvent.keyDown(viewport, { key: 'ArrowLeft' });
    expect(Number(viewport.dataset.lookX)).toBeCloseTo(-0.25, 2);
    fireEvent.keyDown(viewport, { key: 'ArrowUp' });
    expect(Number(viewport.dataset.lookY)).toBeCloseTo(0.25, 2);
    fireEvent.keyDown(viewport, { key: 'Home' });
    expect(Number(viewport.dataset.lookX)).toBe(0);
    expect(Number(viewport.dataset.lookY)).toBe(0);

    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
  });

  it('uses neutral screen fallback title when movieTitle is omitted', () => {
    const seat = SPARSE_LAYOUT_SEATS[4];
    const { container } = render(
      <SeatPovPreview seat={seat} maxCol={5} maxRow={3} seats={SPARSE_LAYOUT_SEATS} />,
    );

    const screenText = container.querySelector('svg text');
    expect(screenText?.textContent).toBe('MÀN HÌNH CHIẾU');
    expect(screenText?.textContent).not.toContain('IMAX');
  });

  it('appends "/ cặp" for COUPLE seat pricing in the preview header', () => {
    const coupleSeat = SPARSE_LAYOUT_SEATS[6];
    render(
      <SeatPovPreview
        seat={coupleSeat}
        maxCol={5}
        maxRow={3}
        seats={SPARSE_LAYOUT_SEATS}
        selectedSeats={[coupleSeat]}
        movieTitle="Dune 2"
      />,
    );

    expect(screen.getByText(/220\.000.*\/\s*cặp/i)).toBeTruthy();
  });

  it('handles 1x1 room and non-zero offset sparse rows without NaN', () => {
    const singleSeat = [
      {
        seatId: 'single-1',
        seatCode: 'A01',
        rowLabel: 'A',
        positionX: 4,
        positionY: 2,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
      },
    ];
    const singleScene = buildPovSceneGeometry({ seat: singleSeat[0], seats: singleSeat });
    expect(singleScene.screenQuad).toBeTruthy();
    expect(singleScene.screenQuad).not.toContain('NaN');
    expect(singleScene.fgLines).toHaveLength(0);

    const offsetSparseSeats = [
      {
        seatId: 'off-1',
        seatCode: 'B03',
        rowLabel: 'B',
        positionX: 2,
        positionY: 1,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
      },
      {
        seatId: 'off-2',
        seatCode: 'B07',
        rowLabel: 'B',
        positionX: 6,
        positionY: 1,
        seatType: 'VIP',
        physicalStatus: 'ACTIVE',
      },
      // Row y=2 intentionally omitted (cross walkway)
      {
        seatId: 'off-3',
        seatCode: 'D05',
        rowLabel: 'D',
        positionX: 4,
        positionY: 3,
        seatType: 'NORMAL',
        physicalStatus: 'ACTIVE',
      },
    ];
    const sparseScene = buildPovSceneGeometry({
      seat: offsetSparseSeats[2],
      seats: offsetSparseSeats,
    });
    expect(sparseScene.screenQuad).toBeTruthy();
    expect(sparseScene.screenQuad).not.toContain('NaN');
    for (const poly of [...sparseScene.roomPolys, ...sparseScene.fgPolys]) {
      expect(poly.points).not.toContain('NaN');
    }
    expect(sparseScene.fgLines).toHaveLength(2);
  });

  it('snaps camera cleanly under prefers-reduced-motion: reduce without NaN', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {} });
    try {
      const { rerender, container } = render(
        <SeatPovPreview
          seat={SPARSE_LAYOUT_SEATS[0]}
          maxCol={5}
          maxRow={3}
          seats={SPARSE_LAYOUT_SEATS}
          movieTitle="Dune 2"
        />,
      );
      const firstPoly = container.querySelector('svg polygon')?.getAttribute('points') ?? '';
      expect(firstPoly).not.toContain('NaN');

      rerender(
        <SeatPovPreview
          seat={SPARSE_LAYOUT_SEATS[6]}
          maxCol={5}
          maxRow={3}
          seats={SPARSE_LAYOUT_SEATS}
          movieTitle="Dune 2"
        />,
      );
      const updatedPoly = container.querySelector('svg polygon')?.getAttribute('points') ?? '';
      expect(updatedPoly).not.toContain('NaN');
      expect(updatedPoly).not.toBe(firstPoly);
      expect(screen.getByTestId('pov-seat-badge').textContent).toBe('C04');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('clamps keyboard pan offsets to safe bounds and resets via "0"', () => {
    const seat = SPARSE_LAYOUT_SEATS[4];
    render(
      <SeatPovPreview
        seat={seat}
        maxCol={5}
        maxRow={3}
        seats={SPARSE_LAYOUT_SEATS}
        movieTitle="Dune 2"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Phóng to mô phỏng góc nhìn từ ghế/i }));
    const viewport = screen.getByTestId('pov-modal-viewport');

    for (let i = 0; i < 10; i += 1) {
      fireEvent.keyDown(viewport, { key: 'ArrowRight' });
      fireEvent.keyDown(viewport, { key: 'ArrowUp' });
    }
    expect(Number(viewport.dataset.lookX)).toBe(1.4);
    expect(Number(viewport.dataset.lookY)).toBe(0.7);

    for (let i = 0; i < 20; i += 1) {
      fireEvent.keyDown(viewport, { key: 'ArrowLeft' });
      fireEvent.keyDown(viewport, { key: 'ArrowDown' });
    }
    expect(Number(viewport.dataset.lookX)).toBe(-1.4);
    expect(Number(viewport.dataset.lookY)).toBe(-0.7);

    fireEvent.keyDown(viewport, { key: '0' });
    expect(Number(viewport.dataset.lookX)).toBe(0);
    expect(Number(viewport.dataset.lookY)).toBe(0);
  });

  it('projects movie artwork onto the 3D screen when movieImageUrl is provided', () => {
    const seat = SPARSE_LAYOUT_SEATS[4];
    render(
      <SeatPovPreview
        seat={seat}
        maxCol={5}
        maxRow={3}
        seats={SPARSE_LAYOUT_SEATS}
        movieTitle="Wildwood"
        movieImageUrl="/reference-medi-cine/backdrops/avengers.webp"
      />,
    );

    const img = screen.getByTestId('pov-screen-movie-image');
    expect(img.getAttribute('src')).toBe('/reference-medi-cine/backdrops/avengers.webp');
    expect(img.parentElement?.style.transform).toMatch(/^matrix3d\(/);
  });
});
