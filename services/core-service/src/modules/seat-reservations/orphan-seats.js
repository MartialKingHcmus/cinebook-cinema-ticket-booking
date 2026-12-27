import { DomainError } from './errors.js';

function resolveRowKey(seat) {
  if (typeof seat.rowLabel === 'string' && seat.rowLabel.trim().length > 0) {
    return seat.rowLabel.trim();
  }
  if (Number.isInteger(seat.positionY)) {
    return `y:${seat.positionY}`;
  }
  return null;
}

function resolveColCoord(seat) {
  if (Number.isInteger(seat.positionX)) return seat.positionX;
  if (Number.isInteger(seat.seatNumber)) return seat.seatNumber;
  return null;
}

function compareRowSeats(a, b) {
  const colA = resolveColCoord(a);
  const colB = resolveColCoord(b);
  if (colA !== null && colB !== null && colA !== colB) return colA - colB;

  const numA = a.seatNumber ?? 0;
  const numB = b.seatNumber ?? 0;
  if (numA !== numB) return numA - numB;

  const ordA = a.displayOrder ?? 0;
  const ordB = b.displayOrder ?? 0;
  if (ordA !== ordB) return ordA - ordB;

  return String(a.seatId ?? '').localeCompare(String(b.seatId ?? ''));
}

function isSellableActiveSeat(seat) {
  return seat && seat.physicalStatus === 'ACTIVE' && seat.status !== 'BLOCKED';
}

function isUnexpiredHold(seat, nowMs) {
  if (seat.status !== 'HELD') return false;
  if (seat.holdExpiresAt === null || seat.holdExpiresAt === undefined) return true;
  const expMs = Date.parse(seat.holdExpiresAt);
  return !Number.isFinite(expMs) || expMs > nowMs;
}

function isReplaceableHoldSeat(seat, replaceableHoldId) {
  return (
    replaceableHoldId !== null && seat.status === 'HELD' && seat.currentHoldId === replaceableHoldId
  );
}

function isSeatOccupiedAfterHold(seat, { requestedSet, replaceableHoldId, nowMs }) {
  if (requestedSet.has(seat.seatId)) return true;
  if (seat.status === 'BOOKED') return true;
  if (seat.status === 'HELD') {
    if (replaceableHoldId !== null && seat.currentHoldId === replaceableHoldId) {
      return false;
    }
    return isUnexpiredHold(seat, nowMs);
  }
  return false;
}

/**
 * A seat owned by the hold being replaced was occupied before the replacement and becomes
 * AVAILABLE after it. Expired holds and seats still requested do not count as newly released,
 * because they were not effectively occupied before / remain occupied after the replacement.
 */
function isNewlyReleasedSeat(seat, { requestedSet, replaceableHoldId, nowMs }) {
  if (requestedSet.has(seat.seatId)) return false;
  if (!isReplaceableHoldSeat(seat, replaceableHoldId)) return false;
  return isUnexpiredHold(seat, nowMs);
}

/**
 * Detects isolated ("orphan") AVAILABLE seats created by the requested selection:
 * within any contiguous active row segment (separated by BLOCKED/INACTIVE seats or aisles where
 * horizontal coordinate jumps > 1), a selection must not leave a single AVAILABLE seat trapped
 * directly between two occupied (SELECTED / BOOKED / active HELD) seats when:
 * - at least one of its neighbors belongs to `requestedSeatIds`, or
 * - the seat itself is newly released by replacing a hold (it was held by `replaceableHoldId`
 *   before the replacement and becomes AVAILABLE), even when neither neighbor was requested.
 */
export function findOrphanSeats({
  requestedSeatIds = [],
  showtimeSeats = [],
  replaceableHoldId = null,
  nowMs = Date.now(),
} = {}) {
  const requestedSet = new Set(requestedSeatIds);
  if (requestedSet.size === 0 || showtimeSeats.length === 0) {
    return [];
  }

  const rows = new Map();
  for (const seat of showtimeSeats) {
    const key = resolveRowKey(seat);
    if (!key) continue;
    const list = rows.get(key) ?? [];
    list.push(seat);
    rows.set(key, list);
  }

  const orphans = [];
  for (const rowSeats of rows.values()) {
    const sorted = [...rowSeats].sort(compareRowSeats);

    // Partition into contiguous sellable blocks (split on aisle gaps or BLOCKED/INACTIVE breaks).
    const blocks = [];
    let current = [];
    let prevCol = null;
    for (const seat of sorted) {
      if (!isSellableActiveSeat(seat)) {
        if (current.length > 0) blocks.push(current);
        current = [];
        prevCol = null;
        continue;
      }
      const col = resolveColCoord(seat);
      if (current.length > 0 && prevCol !== null && col !== null && col - prevCol > 1) {
        blocks.push(current);
        current = [];
      }
      current.push(seat);
      prevCol = col;
    }
    if (current.length > 0) blocks.push(current);

    for (const block of blocks) {
      const newlyReleased = block.map((seat) =>
        isNewlyReleasedSeat(seat, { requestedSet, replaceableHoldId, nowMs }),
      );
      const hasRequested = block.some((seat) => requestedSet.has(seat.seatId));
      if (block.length < 3 || (!hasRequested && !newlyReleased.some(Boolean))) {
        continue;
      }
      const occupied = block.map((seat) =>
        isSeatOccupiedAfterHold(seat, { requestedSet, replaceableHoldId, nowMs }),
      );
      for (let i = 1; i < block.length - 1; i += 1) {
        if (occupied[i]) continue;
        if (!occupied[i - 1] || !occupied[i + 1]) continue;
        const neighborRequested =
          requestedSet.has(block[i - 1].seatId) || requestedSet.has(block[i + 1].seatId);
        if (neighborRequested || newlyReleased[i]) {
          orphans.push(block[i]);
        }
      }
    }
  }

  return orphans;
}

export function validateNoOrphanSeats({
  requestedSeatIds,
  showtimeSeats,
  replaceableHoldId = null,
  nowMs = Date.now(),
} = {}) {
  const orphans = findOrphanSeats({
    requestedSeatIds,
    showtimeSeats,
    replaceableHoldId,
    nowMs,
  });
  if (orphans.length > 0) {
    throw new DomainError(
      422,
      'ORPHAN_SEAT_NOT_ALLOWED',
      'Seat selection cannot leave a single available seat isolated between occupied seats',
      {
        orphanSeatIds: orphans.map((seat) => seat.seatId),
        orphanSeatCodes: orphans.map((seat) => seat.seatCode).filter(Boolean),
      },
    );
  }
}
