import { addSeatAt, pairCoupleSeats, rowIndexToLabel } from './seat-layout.helpers.js';

export const cellKey = (row, col) => row + ':' + col;
export const cellArea = (row, col) => ({ top: row, bottom: row, left: col, right: col });
export const allCells = (layout) => ({
  top: 0,
  bottom: layout.totalRows - 1,
  left: 0,
  right: layout.totalCols - 1,
});
export const inArea = (area, row, col) =>
  Boolean(area && row >= area.top && row <= area.bottom && col >= area.left && col <= area.right);
const singleCell = (area) => area.top === area.bottom && area.left === area.right;
const seatFields = [
  'id',
  'seatCode',
  'rowLabel',
  'seatNumber',
  'displayOrder',
  'positionX',
  'positionY',
  'seatTypeCode',
  'seatGroupId',
  'status',
];

export function sameSeatLayout(a, b) {
  if (
    !a ||
    !b ||
    a.totalRows !== b.totalRows ||
    a.totalCols !== b.totalCols ||
    a.seats.length !== b.seats.length
  )
    return false;
  const byPosition = new Map(
    b.seats.map((seat) => [cellKey(seat.positionY, seat.positionX), seat]),
  );
  return a.seats.every((seat) => {
    const other = byPosition.get(cellKey(seat.positionY, seat.positionX));
    return other && seatFields.every((field) => (seat[field] ?? null) === (other[field] ?? null));
  });
}

export function expandSingleCouple(layout, area) {
  if (!singleCell(area)) return area;
  const seat = layout.seats.find(
    (item) => item.positionY === area.top && item.positionX === area.left,
  );
  if (seat?.seatTypeCode !== 'COUPLE' || !seat.seatGroupId) return area;
  const pair = layout.seats.filter((item) => item.seatGroupId === seat.seatGroupId);
  if (pair.length !== 2 || pair.some((item) => item.positionY !== seat.positionY)) return area;
  return {
    ...area,
    left: Math.min(...pair.map((item) => item.positionX)),
    right: Math.max(...pair.map((item) => item.positionX)),
  };
}

function checkedArea(layout, source, tool) {
  let area = expandSingleCouple(layout, source);
  if (tool === 'COUPLE_PAIR' && singleCell(area)) area = { ...area, right: area.right + 1 };
  if (
    [area.top, area.bottom, area.left, area.right].some((value) => !Number.isInteger(value)) ||
    area.top < 0 ||
    area.left < 0 ||
    area.bottom >= layout.totalRows ||
    area.right >= layout.totalCols ||
    area.top > area.bottom ||
    area.left > area.right
  ) {
    throw new Error(
      tool === 'COUPLE_PAIR'
        ? 'Ghế đôi cần thêm một ô liền kề bên phải.'
        : 'Vùng chọn nằm ngoài lưới ghế.',
    );
  }
  if (tool === 'COUPLE_PAIR' && (area.right - area.left + 1) % 2 !== 0) {
    throw new Error('Ghế đôi cần hai ô liền nhau. Hãy chọn vùng có số cột chẵn.');
  }
  const groups = new Set(
    layout.seats
      .filter((seat) => seat.seatGroupId && inArea(area, seat.positionY, seat.positionX))
      .map((seat) => seat.seatGroupId),
  );
  if (
    tool !== 'FILL' &&
    layout.seats.some(
      (seat) => groups.has(seat.seatGroupId) && !inArea(area, seat.positionY, seat.positionX),
    )
  ) {
    throw new Error('Vùng chọn cắt ngang ghế đôi. Hãy chọn cả hai ô của cặp ghế.');
  }
  return area;
}

export function previewCoupleArea(layout, area) {
  try {
    return { area: checkedArea(layout, area, 'COUPLE_PAIR'), error: false };
  } catch {
    return {
      area: {
        ...area,
        right: Math.min(layout.totalCols - 1, singleCell(area) ? area.right + 1 : area.right),
      },
      error: true,
    };
  }
}

function ensureSeat(seats, row, col) {
  if (seats.some((seat) => seat.positionY === row && seat.positionX === col)) return seats;
  const next = addSeatAt(seats, col, row);
  const created = next.at(-1);
  const labels = new Set(seats.map((seat) => seat.seatCode.toUpperCase()));
  let code = created.seatCode;
  for (let suffix = 2; labels.has(code.toUpperCase()); suffix += 1)
    code = created.seatCode + '-' + suffix;
  return code === created.seatCode ? next : [...next.slice(0, -1), { ...created, seatCode: code }];
}

// Work on a copy; invalid rectangles never partially alter the live draft.
export function paintSeatArea(layout, source, tool, makeId = () => crypto.randomUUID()) {
  const area = checkedArea(layout, source, tool);
  let seats = [...layout.seats];
  const contains = (seat) => inArea(area, seat.positionY, seat.positionX);
  if (tool === 'REMOVE') return { ...layout, seats: seats.filter((seat) => !contains(seat)) };
  if (tool === 'TOGGLE_BLOCK') {
    if (!seats.some(contains) && singleCell(area))
      throw new Error('Ô này là lối đi. Chọn ghế để đổi trạng thái.');
    return {
      ...layout,
      seats: seats.map((seat) =>
        contains(seat)
          ? { ...seat, status: seat.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }
          : seat,
      ),
    };
  }
  if (!['NORMAL', 'VIP', 'COUPLE_PAIR', 'ADD', 'FILL'].includes(tool)) return layout;
  for (let row = area.top; row <= area.bottom; row += 1) {
    for (let col = area.left; col <= area.right; col += 1) seats = ensureSeat(seats, row, col);
  }
  if (tool === 'COUPLE_PAIR') {
    for (let row = area.top; row <= area.bottom; row += 1) {
      for (let col = area.left; col <= area.right; col += 2) {
        const first = seats.find((seat) => seat.positionY === row && seat.positionX === col);
        const second = seats.find((seat) => seat.positionY === row && seat.positionX === col + 1);
        if (
          first.seatGroupId &&
          first.seatGroupId === second.seatGroupId &&
          first.seatTypeCode === 'COUPLE' &&
          second.seatTypeCode === 'COUPLE'
        )
          continue;
        seats = pairCoupleSeats(seats, first, second, makeId());
      }
    }
  } else if (tool === 'NORMAL' || tool === 'VIP') {
    seats = seats.map((seat) =>
      contains(seat) ? { ...seat, seatTypeCode: tool, seatGroupId: null } : seat,
    );
  }
  return { ...layout, seats };
}

export function relabelSeatLayout(layout) {
  const rows = new Map();
  const sorted = [...layout.seats].sort(
    (a, b) => a.positionY - b.positionY || a.positionX - b.positionX,
  );
  return {
    ...layout,
    seats: sorted.map((seat, index) => {
      const rowLabel = rowIndexToLabel(seat.positionY);
      const seatNumber = (rows.get(seat.positionY) ?? 0) + 1;
      rows.set(seat.positionY, seatNumber);
      return {
        ...seat,
        rowLabel,
        seatNumber,
        displayOrder: index + 1,
        seatCode: rowLabel + String(seatNumber).padStart(2, '0'),
      };
    }),
  };
}

export function editSeatProperties(layout, position, code, status) {
  const seat = layout.seats.find(
    (item) => item.positionY === position.row && item.positionX === position.col,
  );
  const name = code.trim();
  if (!seat) throw new Error('Ghế không còn trong sơ đồ.');
  if (!name || name.length > 32) throw new Error('Nhãn ghế phải từ 1 đến 32 ký tự.');
  if (!['ACTIVE', 'INACTIVE'].includes(status)) throw new Error('Trạng thái ghế không hợp lệ.');
  if (
    layout.seats.some((item) => item !== seat && item.seatCode.toUpperCase() === name.toUpperCase())
  ) {
    throw new Error('Nhãn ghế bị trùng.');
  }
  return {
    ...layout,
    seats: layout.seats.map((item) =>
      item === seat
        ? { ...item, seatCode: name, status }
        : seat.seatGroupId && item.seatGroupId === seat.seatGroupId
          ? { ...item, status }
          : item,
    ),
  };
}
