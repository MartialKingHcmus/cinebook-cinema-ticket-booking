import { DomainError } from './errors.js';
import { PG_INT32_MAX } from './schemas.js';

function compareCoupleOrder(a, b) {
  const orderA = a.displayOrder ?? 0;
  const orderB = b.displayOrder ?? 0;
  if (orderA !== orderB) return orderA - orderB;

  const numA = a.seatNumber ?? 0;
  const numB = b.seatNumber ?? 0;
  if (numA !== numB) return numA - numB;

  return String(a.seatId ?? a.id).localeCompare(String(b.seatId ?? b.id));
}

function assertValidMoneyValue(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > PG_INT32_MAX) {
    throw new DomainError(500, 'INTERNAL_ERROR', 'Internal server error');
  }
}

/**
 * Allocates server seat quotes (including deterministic COUPLE split) and evaluates M03 rules:
 * 1. Non-integer / negative / > INT32_MAX server totals fail with 500 INTERNAL_ERROR.
 * 2. Server total === 0 fails with 422 CHECKOUT_TOTAL_ZERO (checked BEFORE PRICE_CHANGED).
 * 3. Positive server total !== acceptedTotalVnd fails with 409 PRICE_CHANGED + ruleId breakdown.
 */
export function evaluateCheckoutPricing({ seatQuotes, comboQuotes = [], acceptedTotalVnd }) {
  const coupleGroups = new Map();
  for (const seat of seatQuotes) {
    if (seat.seatType === 'COUPLE') {
      if (!seat.seatGroupId) {
        throw new DomainError(
          422,
          'INVALID_COUPLE_GROUP',
          'Couple seats must belong to a couple group',
        );
      }
      const pair = coupleGroups.get(seat.seatGroupId) ?? [];
      pair.push(seat);
      coupleGroups.set(seat.seatGroupId, pair);
    } else if (seat.seatGroupId) {
      throw new DomainError(
        422,
        'INVALID_COUPLE_GROUP',
        'Non-couple seat must not belong to a couple group',
      );
    }
  }

  const allocatedBySeatId = new Map();
  for (const pair of coupleGroups.values()) {
    if (pair.length !== 2) {
      throw new DomainError(
        422,
        'INVALID_COUPLE_GROUP',
        'Couple seats must be booked as a complete pair',
      );
    }
    if (pair[0].groupPriceVnd == null || pair[1].groupPriceVnd == null) {
      throw new DomainError(500, 'INTERNAL_ERROR', 'Missing couple group price');
    }
    assertValidMoneyValue(pair[0].groupPriceVnd);
    assertValidMoneyValue(pair[1].groupPriceVnd);
    if (pair[0].groupPriceVnd !== pair[1].groupPriceVnd) {
      throw new DomainError(500, 'INTERNAL_ERROR', 'Inconsistent couple group price');
    }
    const groupPrice = pair[0].groupPriceVnd;
    const ordered = [...pair].sort(compareCoupleOrder);
    const base = Math.floor(groupPrice / 2);
    const remainder = groupPrice % 2;

    allocatedBySeatId.set(ordered[0].seatId, base + remainder);
    allocatedBySeatId.set(ordered[1].seatId, base);
  }

  const seatLines = seatQuotes.map((seat) => {
    const unitPrice = allocatedBySeatId.get(seat.seatId) ?? seat.priceVnd;
    assertValidMoneyValue(unitPrice);
    if (!seat.ruleId) {
      throw new DomainError(500, 'INTERNAL_ERROR', 'Missing pricing ruleId');
    }
    return {
      seatId: seat.seatId,
      seatCode: seat.seatCode,
      seatType: seat.seatType,
      ruleId: seat.ruleId,
      priceVnd: unitPrice,
    };
  });

  const comboLines = comboQuotes.map((combo) => {
    assertValidMoneyValue(combo.unitPriceVnd);
    if (!Number.isSafeInteger(combo.quantity) || combo.quantity <= 0) {
      throw new DomainError(422, 'VALIDATION_ERROR', 'Invalid combo quantity');
    }
    const lineTotal = combo.unitPriceVnd * combo.quantity;
    assertValidMoneyValue(lineTotal);
    return {
      comboId: combo.comboId,
      name: combo.name,
      quantity: combo.quantity,
      unitPriceVnd: combo.unitPriceVnd,
    };
  });

  const seatsSum = seatLines.reduce((sum, item) => sum + item.priceVnd, 0);
  const combosSum = comboLines.reduce((sum, item) => sum + item.unitPriceVnd * item.quantity, 0);
  const totalVnd = seatsSum + combosSum;

  assertValidMoneyValue(seatsSum);
  assertValidMoneyValue(combosSum);
  assertValidMoneyValue(totalVnd);

  if (totalVnd === 0) {
    throw new DomainError(422, 'CHECKOUT_TOTAL_ZERO', 'Checkout total must be greater than zero');
  }

  if (totalVnd !== acceptedTotalVnd) {
    throw new DomainError(409, 'PRICE_CHANGED', 'Price has changed; please confirm the new total', {
      previousAcceptedTotalVnd: acceptedTotalVnd,
      currentTotalVnd: totalVnd,
      seats: seatLines.map(({ seatId, priceVnd, ruleId }) => ({ seatId, priceVnd, ruleId })),
      combos: comboLines.map(({ comboId, quantity, unitPriceVnd }) => ({
        comboId,
        quantity,
        unitPriceVnd,
      })),
    });
  }

  return {
    seatLines,
    comboLines,
    subtotalVnd: totalVnd,
    totalVnd,
  };
}
