import { sandboxPaymentUrl } from '../payment-result/index.js';
export const MAX_SELECTED_SEATS = 8;
export const MAX_COMBO_QUANTITY = 20;
export const SEAT_MAP_POLL_INTERVAL_MS = 5000;

export const SEAT_TYPE_LABELS = {
  NORMAL: 'Thường',
  VIP: 'VIP',
  COUPLE: 'Đôi',
};

export const SEAT_STATUS_LABELS = {
  AVAILABLE: 'Trống',
  SELECTED: 'Đang chọn',
  CURRENT_HOLD: 'Bạn đang giữ',
  HELD: 'Người khác đang giữ',
  BOOKED: 'Đã đặt',
  BLOCKED: 'Ngưng bán',
};

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function groupSeatsByRow(seats = []) {
  const rows = new Map();
  for (const seat of seats) {
    const label = seat.rowLabel || '?';
    const existing = rows.get(label) ?? [];
    existing.push(seat);
    rows.set(label, existing);
  }

  return [...rows.entries()]
    .map(([rowLabel, items]) => {
      const sorted = [...items].sort((a, b) => {
        if ((a.positionX ?? 0) !== (b.positionX ?? 0)) {
          return (a.positionX ?? 0) - (b.positionX ?? 0);
        }
        return (a.seatNumber ?? 0) - (b.seatNumber ?? 0);
      });
      const minY = Math.min(...sorted.map((s) => s.positionY ?? 0));
      return { rowLabel, minY, seats: sorted };
    })
    .sort((a, b) => {
      if (a.minY !== b.minY) return a.minY - b.minY;
      return a.rowLabel.localeCompare(b.rowLabel);
    });
}

export function getCoupleGroupSeatIds(seat, allSeats = []) {
  if (!seat || seat.seatType !== 'COUPLE' || !seat.seatGroupId) {
    return seat ? [seat.seatId] : [];
  }
  const pair = allSeats
    .filter((item) => item.seatType === 'COUPLE' && item.seatGroupId === seat.seatGroupId)
    .map((item) => item.seatId);
  return pair.length > 0 ? pair : [seat.seatId];
}

export function isSeatSelectable(seat, heldSeatIdSet = new Set()) {
  if (!seat || seat.physicalStatus !== 'ACTIVE') return false;
  if (seat.status === 'AVAILABLE') return true;
  if (
    (seat.status === 'HELD' || seat.status === 'CURRENT_HOLD') &&
    heldSeatIdSet.has(seat.seatId)
  ) {
    return true;
  }
  return false;
}

export function reconcileSelectedSeatIds(
  selectedSeatIds = [],
  seats = [],
  heldSeatIdSet = new Set(),
) {
  if (!Array.isArray(selectedSeatIds) || selectedSeatIds.length === 0) {
    return { nextIds: [], removedSeats: [] };
  }

  const byId = new Map(seats.map((seat) => [seat.seatId, seat]));
  const isMemberValid = (seat) => {
    if (!seat || seat.physicalStatus !== 'ACTIVE') return false;
    if (heldSeatIdSet.has(seat.seatId)) {
      return (
        seat.status === 'AVAILABLE' || seat.status === 'HELD' || seat.status === 'CURRENT_HOLD'
      );
    }
    return seat.status === 'AVAILABLE';
  };

  const invalidCoupleGroups = new Set();
  for (const id of selectedSeatIds) {
    const seat = byId.get(id);
    if (!seat || seat.seatType !== 'COUPLE' || !seat.seatGroupId) continue;
    const groupIds = getCoupleGroupSeatIds(seat, seats);
    if (groupIds.length < 2 || groupIds.some((memberId) => !isMemberValid(byId.get(memberId)))) {
      invalidCoupleGroups.add(seat.seatGroupId);
    }
  }

  const seen = new Set();
  const nextIds = [];
  const removedSeats = [];
  for (const id of selectedSeatIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const seat = byId.get(id);
    const isInvalidCouple =
      seat?.seatType === 'COUPLE' && seat?.seatGroupId && invalidCoupleGroups.has(seat.seatGroupId);
    if (!isMemberValid(seat) || isInvalidCouple) {
      removedSeats.push(seat ?? { seatId: id, seatCode: id });
    } else {
      nextIds.push(id);
    }
  }

  return { nextIds, removedSeats };
}

export function toggleSeatSelection(currentSelectedIds, seat, allSeats = [], heldSeatIdSet) {
  if (!isSeatSelectable(seat, heldSeatIdSet)) {
    return { nextIds: currentSelectedIds, error: null };
  }
  const groupIds = getCoupleGroupSeatIds(seat, allSeats);
  const currentSet = new Set(currentSelectedIds);
  const isRemoving = groupIds.every((id) => currentSet.has(id));

  if (isRemoving) {
    return {
      nextIds: currentSelectedIds.filter((id) => !groupIds.includes(id)),
      error: null,
    };
  }

  for (const id of groupIds) {
    const member = allSeats.find((item) => item.seatId === id);
    if (!isSeatSelectable(member, heldSeatIdSet)) {
      return {
        nextIds: currentSelectedIds,
        error: 'Ghế đôi cần cả hai ghế đều khả dụng để chọn cùng lúc.',
      };
    }
    currentSet.add(id);
  }

  if (currentSet.size > MAX_SELECTED_SEATS) {
    return {
      nextIds: currentSelectedIds,
      error: `Bạn chỉ có thể giữ tối đa ${MAX_SELECTED_SEATS} ghế trong một lần đặt.`,
    };
  }

  return { nextIds: [...currentSet], error: null };
}

export function computeSeatSubtotal(selectedIds = [], seats = []) {
  const byId = new Map(seats.map((seat) => [seat.seatId, seat]));
  const countedGroups = new Set();
  let total = 0;

  for (const id of selectedIds) {
    const seat = byId.get(id);
    if (!seat) continue;
    if (seat.seatType === 'COUPLE' && seat.seatGroupId) {
      if (countedGroups.has(seat.seatGroupId)) continue;
      if (Number.isInteger(seat.groupPriceVnd)) {
        countedGroups.add(seat.seatGroupId);
        total += seat.groupPriceVnd;
        continue;
      }
    }
    total += seat.priceVnd ?? 0;
  }

  return total;
}

export function computeComboSubtotal(comboQuantities = {}, combos = []) {
  const byId = new Map(combos.map((combo) => [combo.id, combo]));
  let total = 0;
  for (const [comboId, rawQty] of Object.entries(comboQuantities)) {
    const qty = Number(rawQty) || 0;
    if (qty <= 0) continue;
    const combo = byId.get(comboId);
    if (combo) {
      total += (combo.priceVnd ?? 0) * qty;
    }
  }
  return total;
}

export function formatCountdown(expiresAtIso, nowMs = Date.now()) {
  if (!expiresAtIso) return { remainingMs: 0, label: '00:00', expired: true };
  const targetMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(targetMs)) return { remainingMs: 0, label: '00:00', expired: true };
  const remainingMs = Math.max(0, targetMs - nowMs);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return {
    remainingMs,
    label: `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
    expired: remainingMs <= 0,
  };
}

export function computeSeatPovPreview(seat, allSeats = []) {
  if (!seat || allSeats.length === 0) return null;
  const xs = allSeats.map((s) => s.positionX ?? s.seatNumber ?? 0);
  const ys = allSeats.map((s) => s.positionY ?? 0);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const centerX = (minX + maxX) / 2;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const offsetRatio = ((seat.positionX ?? seat.seatNumber ?? 0) - centerX) / (spanX / 2);
  const depthRatio = ((seat.positionY ?? 0) - minY) / spanY;

  const scale = Number((1 - depthRatio * 0.42).toFixed(2));
  const skewY = Number((offsetRatio * -12).toFixed(1));
  const translateX = Number((offsetRatio * -18).toFixed(1));

  let vantageLabel = 'Chính diện trung tâm';
  if (Math.abs(offsetRatio) > 0.55) {
    vantageLabel = offsetRatio < 0 ? 'Góc trái — nghiêng vào màn' : 'Góc phải — nghiêng vào màn';
  } else if (depthRatio < 0.25) {
    vantageLabel = 'Hàng gần — góc nhìn rộng';
  } else if (depthRatio > 0.75) {
    vantageLabel = 'Hàng xa — bao quát toàn rạp';
  }

  return { scale, skewY, translateX, vantageLabel };
}

function resolveLayoutBounds(seats = [], fallbackMaxCol = 10, fallbackMaxRow = 7) {
  if (Array.isArray(seats) && seats.length > 0) {
    const xs = seats.map((s) => Number(s.positionX ?? s.seatNumber ?? 0)).filter(Number.isFinite);
    const ys = seats.map((s) => Number(s.positionY ?? 0)).filter(Number.isFinite);
    const minX = xs.length > 0 ? Math.min(...xs) : 0;
    const maxX = xs.length > 0 ? Math.max(...xs) : Math.max(0, fallbackMaxCol - 1);
    const minY = ys.length > 0 ? Math.min(...ys) : 0;
    const maxY = ys.length > 0 ? Math.max(...ys) : Math.max(0, fallbackMaxRow - 1);
    return { minX, maxX, minY, maxY, hasRealLayout: true };
  }
  return {
    minX: 0,
    maxX: Math.max(0, Number(fallbackMaxCol || 1) - 1),
    minY: 0,
    maxY: Math.max(0, Number(fallbackMaxRow || 1) - 1),
    hasRealLayout: false,
  };
}

export function computeSeatPovMetrics(seat, maxCol = 10, maxRow = 7, seats = []) {
  if (!seat) {
    return {
      seatCode: '---',
      seatType: 'NORMAL',
      rowLabel: '',
      positionLabel: 'Giữa',
      depthLabel: 'Hàng trung tâm',
      shiftXPercent: 0,
      tiltDeg: 0,
      scaleFactor: 0.92,
      zoneLabel: 'Rê chuột hoặc chọn ghế bất kỳ',
    };
  }

  const { minX, maxX, minY, maxY } = resolveLayoutBounds(seats, maxCol, maxRow);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const colCenter = (minX + maxX) / 2;
  const posX = Number(seat.positionX ?? colCenter);
  const posY = Number(seat.positionY ?? minY);
  const xRatio = spanX > 0 ? (posX - colCenter) / (spanX / 2) : 0;
  const yRatio = spanY > 0 ? (posY - minY) / spanY : 0.5;

  const shiftXPercent = Math.round(-xRatio * 22);
  const tiltDeg = Math.round(xRatio * 14);
  const scaleFactor = Number((1.06 - yRatio * 0.24).toFixed(2));

  const positionLabel = xRatio <= -0.35 ? 'Trái' : xRatio >= 0.35 ? 'Phải' : 'Giữa';
  const depthLabel = yRatio <= 0.28 ? 'Hàng gần' : yRatio >= 0.72 ? 'Hàng cuối' : 'Hàng trung tâm';

  let zoneLabel = 'Tầm nhìn trung tâm';
  if (Math.abs(xRatio) >= 0.55) {
    zoneLabel = xRatio < 0 ? 'Góc nhìn chếch trái' : 'Góc nhìn chếch phải';
  } else if (yRatio <= 0.25) {
    zoneLabel = 'Gần màn · Góc rộng';
  } else if (yRatio >= 0.72) {
    zoneLabel = 'Bao quát cuối rạp';
  }

  return {
    seatCode: seat.seatCode,
    seatType: seat.seatType,
    rowLabel: seat.rowLabel ?? '',
    positionLabel,
    depthLabel,
    shiftXPercent,
    tiltDeg,
    scaleFactor,
    zoneLabel,
  };
}

// 3D Pinhole Camera Scene Geometry (Midnight Cinema — Velvet Premiere)
const POV_VW = 640;
const POV_VH = 360;
const ROOM = {
  halfW: 6.4,
  ceilY: 7.2,
  backZ: 14.8,
  scrHalfW: 5.0,
  scrBotY: 1.55,
  scrTopY: 5.75,
  scrZ: 0.08,
};

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (v) => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};
const lerp = (a, b, t) => a + (b - a) * t;
const ptsAttr = (pts) => pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

function buildPinholeCamera(pos, target) {
  const forward = norm3(sub3(target, pos));
  const right = norm3(cross3(forward, [0, 1, 0]));
  const up = cross3(right, forward);
  const vfovRad = (58 * Math.PI) / 180;
  const focal = POV_VH / 2 / Math.tan(vfovRad / 2);

  const toCam = (p) => {
    const d = sub3(p, pos);
    return [dot3(d, right), dot3(d, up), dot3(d, forward)];
  };
  const projCam = (c) => [POV_VW / 2 + (c[0] / c[2]) * focal, POV_VH / 2 - (c[1] / c[2]) * focal];
  const project = (p) => {
    const c = toCam(p);
    return c[2] >= 0.25 ? projCam(c) : null;
  };
  const clipPoly = (worldPts, near = 0.25) => {
    const camPts = worldPts.map(toCam);
    const out = [];
    for (let i = 0; i < camPts.length; i += 1) {
      const a = camPts[i];
      const b = camPts[(i + 1) % camPts.length];
      const aIn = a[2] >= near;
      const bIn = b[2] >= near;
      if (aIn && bIn) out.push(b);
      else if (aIn && !bIn) {
        const t = (near - a[2]) / (b[2] - a[2]);
        out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), near]);
      } else if (!aIn && bIn) {
        const t = (near - a[2]) / (b[2] - a[2]);
        out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), near], b);
      }
    }
    return out.length >= 3 ? out.map(projCam) : null;
  };
  const clipLine = (pA, pB, near = 0.25) => {
    let a = toCam(pA);
    let b = toCam(pB);
    if (a[2] < near && b[2] < near) return null;
    if (a[2] < near) {
      const t = (near - a[2]) / (b[2] - a[2]);
      a = [lerp(a[0], b[0], t), lerp(a[1], b[1], t), near];
    } else if (b[2] < near) {
      const t = (near - a[2]) / (b[2] - a[2]);
      b = [lerp(a[0], b[0], t), lerp(a[1], b[1], t), near];
    }
    return [projCam(a), projCam(b)];
  };

  return { project, clipPoly, clipLine };
}

export function buildPovSceneGeometry({
  seat,
  maxCol = 10,
  maxRow = 7,
  seats = [],
  selectedSeatCoords = [],
  lookOffset = { x: 0, y: 0 },
  camCol = null,
  camRow = null,
}) {
  const { minX, maxX, minY, maxY, hasRealLayout } = resolveLayoutBounds(seats, maxCol, maxRow);
  const safeRows = Math.max(1, maxY - minY + 1);
  const safeCols = Math.max(1, maxX - minX + 1);
  const spanX = Math.max(0, maxX - minX);
  const spanY = Math.max(0, maxY - minY);
  const defaultCol = (minX + maxX) / 2;
  const defaultRow = (minY + maxY) / 2;

  const targetRow = seat
    ? Math.max(minY, Math.min(maxY, Number(seat.positionY ?? defaultRow)))
    : defaultRow;
  const targetCol = seat
    ? Math.max(minX, Math.min(maxX, Number(seat.positionX ?? defaultCol)))
    : defaultCol;

  const smoothRow = Number.isFinite(camRow) ? Math.max(minY, Math.min(maxY, camRow)) : targetRow;
  const smoothCol = Number.isFinite(camCol) ? Math.max(minX, Math.min(maxX, camCol)) : targetCol;
  const viewerRow = Math.max(minY, Math.min(maxY, Math.round(smoothRow)));

  // When real seat coordinates are provided, map [minX..maxX] linearly so missing columns form true aisles.
  const colToWorldX = (col) => {
    if (spanX === 0) return 0;
    if (hasRealLayout) {
      return ((col - minX) / spanX - 0.5) * 9.0;
    }
    const center = (safeCols - 1) / 2;
    const norm = (col - center) / center;
    const aisleShift = safeCols >= 6 ? (col >= Math.floor(safeCols / 2) ? 0.35 : -0.35) : 0;
    return norm * 4.5 + aisleShift;
  };
  const rowZ = (r) => {
    if (spanY === 0) return 6.2;
    if (hasRealLayout) {
      return 3.8 + ((r - minY) / spanY) * 9.2;
    }
    return 3.8 + r * (9.2 / Math.max(6, safeRows - 1));
  };
  const rowFloorY = (r) => 0.25 + (r - minY) * 0.42;
  const eyeY = (r) => rowFloorY(r) + 1.18;

  const camPos = [colToWorldX(smoothCol), eyeY(smoothRow), rowZ(smoothRow)];
  const scrCenterY = (ROOM.scrBotY + ROOM.scrTopY) / 2;
  const target = [
    camPos[0] * 0.16 + (lookOffset.x || 0),
    scrCenterY - 0.1 + (lookOffset.y || 0),
    ROOM.scrZ,
  ];
  const cam = buildPinholeCamera(camPos, target);

  const W = ROOM.halfW;
  const C = ROOM.ceilY;
  const BZ = ROOM.backZ;

  const roomPolys = [];
  const roomLines = [];
  const sconces = [];
  const fgPolys = [];
  const fgLines = [];

  const pushPoly = (arr, pts, fill, stroke = null, strokeWidth = 1, fillOpacity = 1) => {
    if (!pts) return;
    arr.push({ points: ptsAttr(pts), fill, stroke, strokeWidth, fillOpacity });
  };

  pushPoly(
    roomPolys,
    cam.clipPoly([
      [-W, 0, BZ],
      [W, 0, BZ],
      [W, 0, 0],
      [-W, 0, 0],
    ]),
    '#110a0f',
  );
  pushPoly(
    roomPolys,
    cam.clipPoly([
      [-W, 0, 0],
      [W, 0, 0],
      [W, C, 0],
      [-W, C, 0],
    ]),
    '#0a0609',
    'rgba(246,231,210,0.08)',
  );
  pushPoly(
    roomPolys,
    cam.clipPoly([
      [-W, C, BZ],
      [W, C, BZ],
      [W, C, 0],
      [-W, C, 0],
    ]),
    '#0a0609',
  );
  pushPoly(
    roomPolys,
    cam.clipPoly([
      [-W, 0, BZ],
      [-W, 0, 0],
      [-W, C, 0],
      [-W, C, BZ],
    ]),
    '#180e15',
    'rgba(246,231,210,0.14)',
  );
  pushPoly(
    roomPolys,
    cam.clipPoly([
      [W, 0, 0],
      [W, 0, BZ],
      [W, C, BZ],
      [W, C, 0],
    ]),
    '#180e15',
    'rgba(246,231,210,0.14)',
  );

  for (let z = 1.8; z <= 13.8; z += 2.4) {
    for (const seg of [
      cam.clipLine([-W, 0, z], [-W, C, z]),
      cam.clipLine([W, 0, z], [W, C, z]),
      cam.clipLine([-W, C, z], [W, C, z]),
    ]) {
      if (seg)
        roomLines.push({ p1: seg[0], p2: seg[1], stroke: 'rgba(235,240,250,0.12)', width: 1.1 });
    }
    if (z >= 2.2 && z <= 12.2) {
      const sL = cam.project([-W + 0.06, 3.6 + z * 0.08, z]);
      const sR = cam.project([W - 0.06, 3.6 + z * 0.08, z]);
      if (sL) sconces.push({ x: sL[0], y: sL[1] });
      if (sR) sconces.push({ x: sR[0], y: sR[1] });
    }
  }

  // Screen outer ambient glow + crisp cinema screen plane
  pushPoly(
    roomPolys,
    cam.clipPoly([
      [-ROOM.scrHalfW - 0.65, ROOM.scrBotY - 0.45, 0.02],
      [ROOM.scrHalfW + 0.65, ROOM.scrBotY - 0.45, 0.02],
      [ROOM.scrHalfW + 0.65, ROOM.scrTopY + 0.45, 0.02],
      [-ROOM.scrHalfW - 0.65, ROOM.scrTopY + 0.45, 0.02],
    ]),
    'rgba(245, 207, 85, 0.12)',
  );

  const screenQuad = cam.clipPoly([
    [-ROOM.scrHalfW, ROOM.scrBotY, ROOM.scrZ],
    [ROOM.scrHalfW, ROOM.scrBotY, ROOM.scrZ],
    [ROOM.scrHalfW, ROOM.scrTopY, ROOM.scrZ],
    [-ROOM.scrHalfW, ROOM.scrTopY, ROOM.scrZ],
  ]);

  const screenTL = cam.project([-ROOM.scrHalfW, ROOM.scrTopY, ROOM.scrZ]);
  const screenTR = cam.project([ROOM.scrHalfW, ROOM.scrTopY, ROOM.scrZ]);
  const screenBR = cam.project([ROOM.scrHalfW, ROOM.scrBotY, ROOM.scrZ]);
  const screenBL = cam.project([-ROOM.scrHalfW, ROOM.scrBotY, ROOM.scrZ]);
  const screenCorners =
    screenTL && screenTR && screenBR && screenBL ? [screenTL, screenTR, screenBR, screenBL] : null;

  const screenCenterProj = cam.project([0, (ROOM.scrBotY + ROOM.scrTopY) / 2, ROOM.scrZ]);

  const selectedCoordSet = new Set(selectedSeatCoords.map((s) => `${s.positionY}-${s.positionX}`));
  const seatHalfW = spanX > 0 ? Math.min(0.42, (9.0 / spanX) * 0.38) : 0.42;

  const activeSeatsByRow = new Map();
  if (hasRealLayout) {
    for (const item of seats) {
      if (item.physicalStatus && item.physicalStatus !== 'ACTIVE') continue;
      const r = Number(item.positionY ?? minY);
      const list = activeSeatsByRow.get(r) ?? [];
      list.push(item);
      activeSeatsByRow.set(r, list);
    }
  }

  const pushSeatBlock = ({
    leftX,
    rightX,
    seatZ,
    frontZ,
    yBot,
    yTop,
    seatType,
    isSelected,
    rowIndex,
  }) => {
    const isCouple = seatType === 'COUPLE';
    const isVip = seatType === 'VIP';
    const depthRatio = (rowIndex - minY + 1) / Math.max(1, viewerRow - minY);
    const backFill = isSelected
      ? '#3a2e19'
      : isCouple
        ? rowIndex === viewerRow - 1
          ? '#3b2434'
          : '#291a26'
        : isVip
          ? rowIndex === viewerRow - 1
            ? '#2d2838'
            : '#1e1c2b'
          : rowIndex === viewerRow - 1
            ? '#243148'
            : '#162033';
    const topFill = isSelected
      ? '#b68a34'
      : isCouple
        ? rowIndex === viewerRow - 1
          ? '#8c4c6a'
          : '#5c3347'
        : isVip
          ? rowIndex === viewerRow - 1
            ? '#6c5c4a'
            : '#463c34'
          : rowIndex === viewerRow - 1
            ? '#5b6d88'
            : '#344156';
    const crestStroke = isSelected
      ? '#F5CF55'
      : isCouple
        ? 'rgba(229, 146, 174, 0.72)'
        : isVip
          ? 'rgba(245, 207, 85, 0.62)'
          : `rgba(226,236,252,${(0.26 + depthRatio * 0.34).toFixed(2)})`;

    const centerX = (leftX + rightX) / 2;
    if (Math.abs(centerX - camPos[0]) > 0.25) {
      const sx = centerX < camPos[0] ? rightX : leftX;
      pushPoly(
        fgPolys,
        cam.clipPoly([
          [sx, yBot, seatZ],
          [sx, yBot, frontZ],
          [sx, yTop, frontZ],
          [sx, yTop, seatZ],
        ]),
        '#0e131e',
        'rgba(235,240,250,0.14)',
      );
    }
    pushPoly(
      fgPolys,
      cam.clipPoly([
        [leftX, yTop, seatZ],
        [rightX, yTop, seatZ],
        [rightX, yTop, frontZ],
        [leftX, yTop, frontZ],
      ]),
      topFill,
    );
    pushPoly(
      fgPolys,
      cam.clipPoly([
        [leftX, yBot, seatZ],
        [rightX, yBot, seatZ],
        [rightX, yTop, seatZ],
        [leftX, yTop, seatZ],
      ]),
      backFill,
      isSelected
        ? 'rgba(245,207,85,0.85)'
        : isCouple
          ? 'rgba(229,146,174,0.36)'
          : 'rgba(220,232,250,0.22)',
    );
    const crest = cam.clipLine([leftX, yTop, seatZ], [rightX, yTop, seatZ]);
    if (crest) {
      fgLines.push({
        p1: crest[0],
        p2: crest[1],
        stroke: crestStroke,
        width: isSelected || isCouple ? 1.8 : 1.2,
      });
    }
  };

  // Foreground risers & seats ahead of viewer
  for (let r = minY; r <= Math.min(viewerRow, maxY); r += 1) {
    const zF = rowZ(r) - 0.72;
    const zB = rowZ(r) + 0.72;
    const yT = rowFloorY(r);
    const yPrev = r === minY ? 0 : rowFloorY(r - 1);
    const targetPolys = r < viewerRow ? fgPolys : roomPolys;
    pushPoly(
      targetPolys,
      cam.clipPoly([
        [-W, yT, zF],
        [W, yT, zF],
        [W, yT, zB],
        [-W, yT, zB],
      ]),
      '#110a0f',
    );
    pushPoly(
      targetPolys,
      cam.clipPoly([
        [-W, yPrev, zF],
        [W, yPrev, zF],
        [W, yT, zF],
        [-W, yT, zF],
      ]),
      '#0a0609',
      'rgba(246,231,210,0.1)',
      0.9,
    );

    if (r >= viewerRow) continue;

    const seatZ = rowZ(r) - 0.12;
    const frontZ = seatZ - 0.14;
    const yBot = rowFloorY(r) + 0.24;

    if (hasRealLayout) {
      const rowSeats = activeSeatsByRow.get(r) ?? [];
      const blocks = [];
      const seenGroups = new Set();

      for (const item of rowSeats) {
        if (item.seatType === 'COUPLE' && item.seatGroupId) {
          if (seenGroups.has(item.seatGroupId)) continue;
          seenGroups.add(item.seatGroupId);
          const pair = rowSeats.filter(
            (s) => s.seatType === 'COUPLE' && s.seatGroupId === item.seatGroupId,
          );
          const xs = pair.map((s) => colToWorldX(Number(s.positionX ?? s.seatNumber ?? minX)));
          const leftX = Math.min(...xs) - seatHalfW;
          const rightX = Math.max(...xs) + seatHalfW;
          const isSelected = pair.some((s) =>
            selectedCoordSet.has(`${s.positionY}-${s.positionX}`),
          );
          blocks.push({
            leftX,
            rightX,
            centerX: (leftX + rightX) / 2,
            seatType: 'COUPLE',
            isSelected,
          });
          continue;
        }
        const cx = colToWorldX(Number(item.positionX ?? item.seatNumber ?? minX));
        blocks.push({
          leftX: cx - seatHalfW,
          rightX: cx + seatHalfW,
          centerX: cx,
          seatType: item.seatType || 'NORMAL',
          isSelected: selectedCoordSet.has(`${item.positionY}-${item.positionX}`),
        });
      }

      blocks.sort((a, b) => Math.abs(b.centerX - camPos[0]) - Math.abs(a.centerX - camPos[0]));
      for (const block of blocks) {
        const yTop = rowFloorY(r) + (block.seatType === 'VIP' ? 1.06 : 0.94);
        pushSeatBlock({
          leftX: block.leftX,
          rightX: block.rightX,
          seatZ,
          frontZ,
          yBot,
          yTop,
          seatType: block.seatType,
          isSelected: block.isSelected,
          rowIndex: r,
        });
      }
      continue;
    }

    for (const [ax1, ax2] of [
      [-0.46, -0.34],
      [0.34, 0.46],
    ]) {
      pushPoly(
        targetPolys,
        cam.clipPoly([
          [ax1, yT + 0.015, zF + 0.03],
          [ax2, yT + 0.015, zF + 0.03],
          [ax2, yT + 0.015, zF + 0.11],
          [ax1, yT + 0.015, zF + 0.11],
        ]),
        '#F5CF55',
        null,
        1,
        0.72,
      );
    }

    const colsSorted = Array.from({ length: safeCols }, (_, idx) => idx).sort(
      (a, b) => Math.abs(colToWorldX(b) - camPos[0]) - Math.abs(colToWorldX(a) - camPos[0]),
    );
    for (const c of colsSorted) {
      const cx = colToWorldX(c);
      pushSeatBlock({
        leftX: cx - 0.36,
        rightX: cx + 0.36,
        seatZ,
        frontZ,
        yBot,
        yTop: rowFloorY(r) + 0.96,
        seatType: 'NORMAL',
        isSelected: selectedCoordSet.has(`${r}-${c}`),
        rowIndex: r,
      });
    }
  }

  return {
    viewBox: `0 0 ${POV_VW} ${POV_VH}`,
    roomPolys,
    roomLines,
    sconces,
    screenQuad: screenQuad ? ptsAttr(screenQuad) : null,
    screenCorners,
    screenCenterProj,
    fgPolys,
    fgLines,
  };
}

export function resolveSafePaymentPath(paymentUrl, bookingCode) {
  const sandboxUrl = sandboxPaymentUrl(paymentUrl, bookingCode);
  if (sandboxUrl) return sandboxUrl;
  if (paymentUrl && typeof paymentUrl === 'string' && URL.canParse(paymentUrl)) {
    const parsed = new URL(paymentUrl);
    const paymentId = parsed.searchParams.get('paymentId');
    if (
      ['http:', 'https:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/payment/mock' &&
      parsed.searchParams.getAll('paymentId').length === 1 &&
      isValidUuid(paymentId) &&
      parsed.origin === window.location.origin
    ) {
      return `/payment/mock?paymentId=${encodeURIComponent(paymentId)}`;
    }
  }
  return `/payment/result?bookingCode=${encodeURIComponent(bookingCode)}`;
}

export function getBookingErrorMessage(error) {
  switch (error?.code) {
    case 'GUEST_SESSION_REQUIRED':
      return 'Phiên đặt ghế khách đã hết hạn hoặc không hợp lệ. Vui lòng tải lại sơ đồ ghế để bắt đầu lại.';
    case 'SEAT_CONFLICT':
      return 'Ghế bạn chọn vừa có người giữ hoặc đặt. Sơ đồ đã được cập nhật, vui lòng chọn lại.';
    case 'HOLD_EXPIRED':
      return 'Thời gian giữ ghế đã hết. Vui lòng chọn lại ghế để tiếp tục đặt vé.';
    case 'HOLD_ALREADY_CONVERTED':
      return 'Lượt giữ ghế này đã được chuyển thành đơn đặt vé.';
    case 'PRICE_CHANGED':
      return 'Giá vé hoặc combo vừa thay đổi trên máy chủ. Vui lòng kiểm tra lại tổng tiền trước khi thanh toán.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'Thông tin yêu cầu không khớp với lần gửi trước. Hệ thống đã tạo mã gửi mới, vui lòng thử lại.';
    case 'SHOWTIME_NOT_ON_SALE':
    case 'SHOWTIME_NOT_SELLABLE':
      return 'Suất chiếu hiện không còn mở bán vé.';
    case 'SHOWTIME_NOT_FOUND':
      return 'Không tìm thấy suất chiếu hoặc suất chiếu chưa mở bán.';
    case 'INVALID_COUPLE_GROUP':
      return 'Ghế đôi phải được chọn đủ cả cặp.';
    case 'ORPHAN_SEAT_NOT_ALLOWED':
      return 'Vui lòng không chừa lại 1 ghế trống lẻ giữa hai ghế đã chọn hoặc đã đặt.';
    case 'GUEST_HOLD_LIMIT_REACHED':
      return 'Bạn đang giữ quá nhiều lượt ghế cùng lúc từ địa chỉ mạng này. Vui lòng hoàn tất hoặc hủy lượt giữ cũ.';
    case 'PRICING_UNAVAILABLE':
      return 'Tạm thời chưa thể lấy giá vé. Vui lòng thử lại sau ít phút.';
    case 'PAYMENT_UNAVAILABLE':
    case 'PAYMENT_PROVIDER_UNAVAILABLE':
      return 'Phương thức thanh toán đã chọn hiện không khả dụng. Vui lòng chọn phương thức khác.';
    case 'PAYMENT_INITIATION_UNAVAILABLE':
      return 'Cổng thanh toán đang tạm gián đoạn. Bạn có thể bấm thử lại mà không bị tạo đơn trùng.';
    default:
      if (error?.status === 404) return 'Không tìm thấy dữ liệu đặt vé yêu cầu.';
      if (error?.status === 429)
        return 'Bạn thao tác quá nhanh. Vui lòng chờ một chút rồi thử lại.';
      if (error?.status === 503) {
        return 'Dịch vụ tạm thời chưa sẵn sàng. Bạn có thể bấm thử lại an toàn.';
      }
      return error?.message || 'Đã có lỗi xảy ra. Vui lòng thử lại.';
  }
}
