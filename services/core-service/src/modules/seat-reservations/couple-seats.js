import { DomainError } from './errors.js';

function compareCoupleOrder(a, b) {
  const orderA = a.displayOrder ?? 0;
  const orderB = b.displayOrder ?? 0;
  if (orderA !== orderB) return orderA - orderB;

  const numA = a.seatNumber ?? 0;
  const numB = b.seatNumber ?? 0;
  if (numA !== numB) return numA - numB;

  return String(a.seatId ?? a.id).localeCompare(String(b.seatId ?? b.id));
}

/**
 * Validates requested seats against the published showtime seat set:
 * - all seatIds must belong to the showtime's published seats
 * - physicalStatus must be ACTIVE and showtime status must not be BLOCKED
 * - COUPLE seats sharing a seatGroupId must be selected as a complete, healthy pair
 */
export function validateSeatSelection(requestedSeatIds, showtimeSeats) {
  const seatById = new Map(showtimeSeats.map((seat) => [seat.seatId, seat]));
  const missingSeatIds = requestedSeatIds.filter((id) => !seatById.has(id));
  if (missingSeatIds.length > 0) {
    throw new DomainError(
      422,
      'SEAT_NOT_IN_SHOWTIME',
      'One or more seats do not belong to this showtime',
      { seatIds: missingSeatIds },
    );
  }

  const requestedSet = new Set(requestedSeatIds);
  const selectedSeats = requestedSeatIds.map((id) => seatById.get(id));

  const blockedSeats = selectedSeats
    .filter((seat) => seat.physicalStatus !== 'ACTIVE' || seat.status === 'BLOCKED')
    .map((seat) => seat.seatId);
  if (blockedSeats.length > 0) {
    throw new DomainError(
      409,
      'SEAT_CONFLICT',
      'Selected seats include unavailable or blocked seats',
      {
        conflictSeatIds: blockedSeats,
      },
    );
  }

  const seatsByGroup = new Map();
  for (const seat of showtimeSeats) {
    if (!seat.seatGroupId) continue;
    const group = seatsByGroup.get(seat.seatGroupId) ?? [];
    group.push(seat);
    seatsByGroup.set(seat.seatGroupId, group);
  }

  const invalidCoupleGroups = new Set();
  for (const seat of selectedSeats) {
    if (seat.seatType !== 'COUPLE' && !seat.seatGroupId) continue;
    if (!seat.seatGroupId) {
      invalidCoupleGroups.add(seat.seatId);
      continue;
    }

    const groupMembers = seatsByGroup.get(seat.seatGroupId) ?? [];
    const hasFullPair =
      groupMembers.length === 2 &&
      groupMembers.every(
        (member) =>
          requestedSet.has(member.seatId) &&
          member.physicalStatus === 'ACTIVE' &&
          member.status !== 'BLOCKED',
      );
    if (!hasFullPair) {
      invalidCoupleGroups.add(seat.seatGroupId);
    }
  }

  if (invalidCoupleGroups.size > 0) {
    throw new DomainError(
      422,
      'INVALID_COUPLE_GROUP',
      'Couple seats must be selected as a complete active pair',
      { seatGroupIds: [...invalidCoupleGroups] },
    );
  }

  return selectedSeats;
}

/**
 * Allocates a couple-group price across its two seats deterministically
 * (displayOrder ASC, seatNumber ASC, id ASC). Odd remainder (+1 VND) goes to the first seat.
 */
export function allocateCoupleSeatPrices(pairSeats, groupPriceVnd) {
  if (!Array.isArray(pairSeats) || pairSeats.length !== 2) {
    throw new DomainError(
      422,
      'INVALID_COUPLE_GROUP',
      'Couple allocation requires exactly 2 seats',
    );
  }
  if (!Number.isInteger(groupPriceVnd) || groupPriceVnd < 0) {
    throw new DomainError(500, 'INTERNAL_ERROR', 'Invalid groupPriceVnd');
  }

  const ordered = [...pairSeats].sort(compareCoupleOrder);
  const base = Math.floor(groupPriceVnd / 2);
  const remainder = groupPriceVnd % 2;

  return [
    { ...ordered[0], allocatedPriceVnd: base + remainder },
    { ...ordered[1], allocatedPriceVnd: base },
  ];
}
