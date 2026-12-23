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

  it('validates Idempotency-Key as strict UUIDv4 and holdToken headers', () => {
    expect(
      idempotencyKeyHeaderSchema.safeParse('550e8400-e29b-41d4-a716-446655440000').success,
    ).toBe(true);
    expect(
      idempotencyKeyHeaderSchema.safeParse('550E8400-E29B-41D4-A716-446655440000').success,
    ).toBe(true);

    const missingResult = idempotencyKeyHeaderSchema.safeParse(undefined);
    expect(missingResult.success).toBe(false);
    expect(missingResult.error.issues[0].message).toBe('Idempotency-Key header is required');

    for (const invalidKey of [
      '',
      'not-a-uuid',
      '01937651-0001-7000-8000-000000000010', // UUIDv7
      '550e8400-e29b-11d4-a716-446655440000', // UUIDv1
      '550e8400-e29b-31d4-a716-446655440000', // UUIDv3
      '550e8400-e29b-51d4-a716-446655440000', // UUIDv5
      '00000000-0000-0000-0000-000000000000', // nil UUID
    ]) {
      expect(idempotencyKeyHeaderSchema.safeParse(invalidKey).success).toBe(false);
    }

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
