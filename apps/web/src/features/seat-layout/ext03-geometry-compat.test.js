import { describe, expect, it } from 'vitest';
import {
  buildPovSceneGeometry,
  computeSeatPovMetrics,
  getCoupleGroupSeatIds,
  groupSeatsByRow,
  reconcileSelectedSeatIds,
} from '../booking/booking.helpers.js';
import {
  buildDefaultSeatGrid,
  pairCoupleSeats,
  setSingleSeatType,
  toggleSeatStatusAtomic,
} from './seat-layout.helpers.js';

const COUPLE_GROUP_ID = '01937640-5555-7000-8000-000000000099';

/**
 * Projects a TV2 physical seat DTO (`GET /api/v1/rooms/:roomId/seats`) into the
 * TV4 SeatMap seat shape (`GET /api/v1/showtimes/:showtimeId/seats`) used by EXT-03 Seat POV.
 */
function toShowtimeSeatDto(tv2Seat, index) {
  return {
    seatId: tv2Seat.id ?? `50000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    seatCode: tv2Seat.seatCode,
    rowLabel: tv2Seat.rowLabel,
    seatNumber: tv2Seat.seatNumber,
    positionX: tv2Seat.positionX,
    positionY: tv2Seat.positionY,
    seatType: tv2Seat.seatTypeCode,
    seatGroupId: tv2Seat.seatGroupId,
    physicalStatus: tv2Seat.status,
    status: tv2Seat.status === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
  };
}

describe('EXT-03 Seat Geometry Compatibility (TV2 layout -> TV4 SeatPovPreview)', () => {
  it('passes real showtimeSeats layout (sparse aisle, INACTIVE seat, VIP, COUPLE) to POV helpers and produces distinct, finite SVG geometry', () => {
    const totalRows = 6;
    const totalCols = 10;
    let layout = buildDefaultSeatGrid(totalRows, totalCols);

    // 1. Sparse aisle gap: remove column index 4 (no extra DB metadata needed)
    layout = layout.filter((seat) => seat.positionX !== 4);

    // 2. Mark row C center-right as VIP
    const vipTarget = layout.find((s) => s.seatCode === 'C06');
    layout = setSingleSeatType(layout, vipTarget, 'VIP');

    // 3. Mark seat B06 INACTIVE (physically blocked, must not obstruct POV as an active seat)
    const inactiveTarget = layout.find((s) => s.seatCode === 'B06');
    layout = toggleSeatStatusAtomic(layout, inactiveTarget);

    // 4. Pair adjacent seats F01 + F02 as COUPLE
    const coupleLeft = layout.find((s) => s.seatCode === 'F01');
    const coupleRight = layout.find((s) => s.seatCode === 'F02');
    layout = pairCoupleSeats(layout, coupleLeft, coupleRight, COUPLE_GROUP_ID);

    const showtimeSeats = layout.map(toShowtimeSeatDto);
    const groupedRows = groupSeatsByRow(showtimeSeats);
    expect(groupedRows.map((r) => r.rowLabel)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    // Confirm sparse aisle column 4 is genuinely absent and INACTIVE seat is projected as BLOCKED
    expect(showtimeSeats.some((s) => s.positionX === 4)).toBe(false);
    const projectedInactive = showtimeSeats.find((s) => s.seatCode === 'B06');
    expect(projectedInactive?.physicalStatus).toBe('INACTIVE');
    expect(projectedInactive?.status).toBe('BLOCKED');

    const frontLeft = showtimeSeats.find((s) => s.seatCode === 'A01');
    const centerVip = showtimeSeats.find((s) => s.seatCode === 'C06');
    const backRight = showtimeSeats.find((s) => s.seatCode === 'F10');
    const coupleSeat = showtimeSeats.find((s) => s.seatCode === 'F01');
    const couplePartner = showtimeSeats.find((s) => s.seatCode === 'F02');

    // Verify COUPLE geometry invariants directly on projected showtimeSeats
    expect(coupleSeat?.seatGroupId).toBe(COUPLE_GROUP_ID);
    expect(couplePartner?.seatGroupId).toBe(COUPLE_GROUP_ID);
    expect(coupleSeat?.positionY).toBe(couplePartner?.positionY);
    expect(Math.abs(couplePartner.positionX - coupleSeat.positionX)).toBe(1);

    // Pass `showtimeSeats` into computeSeatPovMetrics & buildPovSceneGeometry so TV4 PR #97's
    // real-layout branch (sparse aisle, INACTIVE exclusion, COUPLE bench) is exercised directly.
    const mFrontLeft = computeSeatPovMetrics(frontLeft, totalCols, totalRows, showtimeSeats);
    const mCenterVip = computeSeatPovMetrics(centerVip, totalCols, totalRows, showtimeSeats);
    const mBackRight = computeSeatPovMetrics(backRight, totalCols, totalRows, showtimeSeats);

    expect(mFrontLeft.zoneLabel).toBe('Góc nhìn chếch trái');
    expect(mCenterVip.zoneLabel).toBe('Tầm nhìn trung tâm');
    expect(mCenterVip.seatType).toBe('VIP');
    expect(mBackRight.zoneLabel).toBe('Góc nhìn chếch phải');
    expect(mFrontLeft.scaleFactor).toBeGreaterThan(mBackRight.scaleFactor);
    expect(mFrontLeft.tiltDeg).toBeLessThan(0);
    expect(mBackRight.tiltDeg).toBeGreaterThan(0);

    for (const target of [frontLeft, centerVip, backRight, coupleSeat]) {
      const scene = buildPovSceneGeometry({
        seat: target,
        maxCol: totalCols,
        maxRow: totalRows,
        seats: showtimeSeats,
        selectedSeatCoords: [target],
      });
      expect(scene.viewBox).toBe('0 0 640 360');
      expect(scene.screenQuad).toBeTruthy();
      expect(scene.screenQuad).not.toContain('NaN');
      expect(scene.roomPolys.length).toBeGreaterThan(0);
      expect(scene.screenCenterProj).toHaveLength(2);
      expect(Number.isFinite(scene.screenCenterProj[0])).toBe(true);
      expect(Number.isFinite(scene.screenCenterProj[1])).toBe(true);
    }
  });

  it('preserves atomic COUPLE group pairing and physicalStatus synchronization with TV4 booking helpers', () => {
    let layout = buildDefaultSeatGrid(3, 4);
    const c1 = layout.find((s) => s.seatCode === 'C01');
    const c2 = layout.find((s) => s.seatCode === 'C02');
    layout = pairCoupleSeats(layout, c1, c2, COUPLE_GROUP_ID);

    const activeShowtimeSeats = layout.map(toShowtimeSeatDto);
    const memberA = activeShowtimeSeats.find((s) => s.seatCode === 'C01');
    const memberB = activeShowtimeSeats.find((s) => s.seatCode === 'C02');
    expect(getCoupleGroupSeatIds(memberA, activeShowtimeSeats)).toEqual([
      memberA.seatId,
      memberB.seatId,
    ]);

    // Toggling one member INACTIVE in TV2 must deactivate both seats atomically so TV4 prunes both cleanly
    const deactivatedLayout = toggleSeatStatusAtomic(
      layout,
      layout.find((s) => s.seatCode === 'C01'),
    );
    const inactiveShowtimeSeats = deactivatedLayout.map(toShowtimeSeatDto);
    const { nextIds, removedSeats } = reconcileSelectedSeatIds(
      [memberA.seatId, memberB.seatId],
      inactiveShowtimeSeats,
    );
    expect(nextIds).toEqual([]);
    expect(removedSeats).toHaveLength(2);
  });
});
