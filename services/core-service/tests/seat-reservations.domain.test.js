import { describe, expect, it } from 'vitest';
import {
  createSeatHoldBodySchema,
  holdTokenSchema,
  idempotencyKeyHeaderSchema,
} from '../src/modules/seat-reservations/schemas.js';
import {
  allocateCoupleSeatPrices,
  validateSeatSelection,
} from '../src/modules/seat-reservations/couple-seats.js';

const SEAT_1 = '01937640-4444-7000-8000-000000000101';
const SEAT_2 = '01937640-4444-7000-8000-000000000102';
const SEAT_3 = '01937640-4444-7000-8000-000000000103';
const GROUP_A = '01937640-5555-7000-8000-000000000099';

describe('seat-reservations schemas and couple seat rules', () => {
  it('validates createSeatHoldBodySchema bounds, uniqueness, and paired replace fields', () => {
    expect(createSeatHoldBodySchema.safeParse({ seatIds: [SEAT_1] }).success).toBe(true);
    expect(createSeatHoldBodySchema.safeParse({ seatIds: [] }).success).toBe(false);
    expect(createSeatHoldBodySchema.safeParse({ seatIds: [SEAT_1, SEAT_1] }).success).toBe(false);

    const tooMany = Array.from(
      { length: 9 },
      (_, idx) => `01937640-4444-7000-8000-00000000010${idx}`,
    );
    expect(createSeatHoldBodySchema.safeParse({ seatIds: tooMany }).success).toBe(false);

    const unpairedReplace = createSeatHoldBodySchema.safeParse({
      seatIds: [SEAT_1],
      replaceHoldId: '01937651-0001-7000-8000-000000000010',
    });
    expect(unpairedReplace.success).toBe(false);

    const validReplace = createSeatHoldBodySchema.safeParse({
      seatIds: [SEAT_1],
      replaceHoldId: '01937651-0001-7000-8000-000000000010',
      replaceHoldToken: 'hld_v1.dGhpcy1pcy1hLXRlc3QtdG9rZW4',
    });
    expect(validReplace.success).toBe(true);
  });

  it('validates Idempotency-Key and holdToken headers', () => {
    expect(
      idempotencyKeyHeaderSchema.safeParse('01937651-0001-7000-8000-000000000010').success,
    ).toBe(true);
    expect(idempotencyKeyHeaderSchema.safeParse('not-a-uuid').success).toBe(false);
    expect(holdTokenSchema.safeParse('hld_v1.dGhpcy1pcy1hLXRlc3QtdG9rZW4').success).toBe(true);
    expect(holdTokenSchema.safeParse('bad-token').success).toBe(false);
  });

  it('rejects partial or blocked couple pairs and non-showtime seats', () => {
    const showtimeSeats = [
      {
        seatId: SEAT_1,
        seatType: 'COUPLE',
        seatGroupId: GROUP_A,
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
      },
      {
        seatId: SEAT_2,
        seatType: 'COUPLE',
        seatGroupId: GROUP_A,
        physicalStatus: 'ACTIVE',
        status: 'AVAILABLE',
      },
      {
        seatId: SEAT_3,
        seatType: 'VIP',
        seatGroupId: null,
        physicalStatus: 'INACTIVE',
        status: 'BLOCKED',
      },
    ];

    expect(() => validateSeatSelection([SEAT_1], showtimeSeats)).toThrowError(
      /Couple seats must be selected/,
    );
    expect(() => validateSeatSelection([SEAT_3], showtimeSeats)).toThrowError(
      /unavailable or blocked/,
    );
    expect(() =>
      validateSeatSelection(['01937640-4444-7000-8000-000000000999'], showtimeSeats),
    ).toThrowError(/do not belong to this showtime/);

    const valid = validateSeatSelection([SEAT_1, SEAT_2], showtimeSeats);
    expect(valid).toHaveLength(2);
  });

  it('allocates odd couple groupPriceVnd remainder to first seat by deterministic order', () => {
    const allocated = allocateCoupleSeatPrices(
      [
        { seatId: SEAT_2, displayOrder: 2, seatNumber: 2 },
        { seatId: SEAT_1, displayOrder: 1, seatNumber: 1 },
      ],
      220001,
    );

    expect(allocated.map((seat) => [seat.seatId, seat.allocatedPriceVnd])).toEqual([
      [SEAT_1, 110001],
      [SEAT_2, 110000],
    ]);
  });
});
