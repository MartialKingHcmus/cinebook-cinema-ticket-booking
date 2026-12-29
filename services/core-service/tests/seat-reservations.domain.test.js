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
import {
  findOrphanSeats,
  validateNoOrphanSeats,
} from '../src/modules/seat-reservations/orphan-seats.js';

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

describe('orphan seat rule (no isolated single empty seat)', () => {
  const mkSeat = (col, overrides = {}) => ({
    seatId: `01937640-4444-7000-8000-00000000020${col}`,
    seatCode: `A0${col}`,
    rowLabel: 'A',
    seatNumber: col,
    displayOrder: col,
    positionX: col,
    positionY: 1,
    seatType: 'NORMAL',
    seatGroupId: null,
    physicalStatus: 'ACTIVE',
    status: 'AVAILABLE',
    currentHoldId: null,
    holdExpiresAt: null,
    ...overrides,
  });

  const NOW_MS = Date.parse('2026-12-27T10:00:00.000Z');

  it('rejects selecting two non-adjacent seats in the same contiguous block leaving 1 empty seat between them', () => {
    const seats = [mkSeat(1), mkSeat(2), mkSeat(3), mkSeat(4)];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[0].seatId, seats[2].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).toThrowError(/isolated between occupied seats/);
    expect(
      findOrphanSeats({
        requestedSeatIds: [seats[0].seatId, seats[2].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }).map((s) => s.seatCode),
    ).toEqual(['A02']);
  });

  it('rejects creating a 1-seat gap adjacent to an existing BOOKED seat', () => {
    const seats = [mkSeat(1, { status: 'BOOKED' }), mkSeat(2), mkSeat(3), mkSeat(4)];
    let caught;
    try {
      validateNoOrphanSeats({
        requestedSeatIds: [seats[2].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      status: 422,
      code: 'ORPHAN_SEAT_NOT_ALLOWED',
      details: {
        orphanSeatIds: [seats[1].seatId],
        orphanSeatCodes: ['A02'],
      },
    });
  });

  it('rejects creating a 1-seat gap adjacent to another active HELD seat', () => {
    const seats = [
      mkSeat(1, {
        status: 'HELD',
        currentHoldId: 'hold-other',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(2),
      mkSeat(3),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[2].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).toThrowError(/isolated between occupied seats/);
  });

  it('rejects narrowing an active replaced hold if releasing a middle seat isolates it', () => {
    const seats = [
      mkSeat(1, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(3, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[0].seatId, seats[2].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }),
    ).toThrowError(/isolated between occupied seats/);
  });

  it('allows shifting a replaced hold when released seat is not trapped between two occupied seats', () => {
    const seats = [
      mkSeat(1, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(3),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[1].seatId, seats[2].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
  });

  it('rejects replacing a hold when releasing an old-hold seat leaves it trapped between two non-requested occupied seats', () => {
    const seats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(3, { status: 'BOOKED' }),
      mkSeat(1, {
        seatId: '01937640-4444-7000-8000-000000000351',
        seatCode: 'F01',
        rowLabel: 'F',
        displayOrder: 101,
        positionY: 2,
      }),
    ];
    expect(
      findOrphanSeats({
        requestedSeatIds: [seats[3].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }).map((seat) => seat.seatCode),
    ).toEqual(['A02']);
    let caught;
    try {
      validateNoOrphanSeats({
        requestedSeatIds: [seats[3].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      status: 422,
      code: 'ORPHAN_SEAT_NOT_ALLOWED',
      details: {
        orphanSeatIds: [seats[1].seatId],
        orphanSeatCodes: ['A02'],
      },
    });
  });

  it('rejects releasing an old-hold seat between a BOOKED seat and another active HELD seat even with no requested neighbors', () => {
    const seats = [
      mkSeat(1, {
        status: 'HELD',
        currentHoldId: 'hold-other',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(3, { status: 'BOOKED' }),
      mkSeat(1, {
        seatId: '01937640-4444-7000-8000-000000000361',
        seatCode: 'F01',
        rowLabel: 'F',
        displayOrder: 101,
        positionY: 2,
      }),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[3].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }),
    ).toThrowError(/isolated between occupied seats/);
  });

  it('allows releasing adjacent old-hold seats because they stay adjacent to each other', () => {
    const seats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(3, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T10:05:00.000Z',
      }),
      mkSeat(4, { status: 'BOOKED' }),
      mkSeat(1, {
        seatId: '01937640-4444-7000-8000-000000000371',
        seatCode: 'F01',
        rowLabel: 'F',
        displayOrder: 101,
        positionY: 2,
      }),
    ];
    expect(
      findOrphanSeats({
        requestedSeatIds: [seats[4].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }),
    ).toEqual([]);
  });

  it('does not treat an already-expired old-hold seat as newly released', () => {
    const seats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2, {
        status: 'HELD',
        currentHoldId: 'hold-self',
        holdExpiresAt: '2026-12-27T09:59:00.000Z',
      }),
      mkSeat(3, { status: 'BOOKED' }),
      mkSeat(1, {
        seatId: '01937640-4444-7000-8000-000000000381',
        seatCode: 'F01',
        rowLabel: 'F',
        displayOrder: 101,
        positionY: 2,
      }),
    ];
    expect(
      findOrphanSeats({
        requestedSeatIds: [seats[3].seatId],
        showtimeSeats: seats,
        replaceableHoldId: 'hold-self',
        nowMs: NOW_MS,
      }),
    ).toEqual([]);
  });

  it('allows filling an existing orphan seat between two BOOKED seats', () => {
    const seats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2),
      mkSeat(3, { status: 'BOOKED' }),
      mkSeat(4),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[1].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
  });

  it('treats expired HELD seats as AVAILABLE so selecting nearby seats is allowed', () => {
    const seats = [
      mkSeat(1, {
        status: 'HELD',
        currentHoldId: 'hold-expired',
        holdExpiresAt: '2026-12-27T09:59:00.000Z',
      }),
      mkSeat(2),
      mkSeat(3),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[2].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
  });

  it('partitions blocks on aisles (positionX gap > 1) and BLOCKED/INACTIVE seats', () => {
    const aisleSeats = [
      mkSeat(1, { status: 'BOOKED', positionX: 1 }),
      mkSeat(2, { positionX: 2 }),
      // Aisle gap between positionX=2 and positionX=4
      mkSeat(4, { positionX: 4 }),
      mkSeat(5, { positionX: 5 }),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [aisleSeats[2].seatId],
        showtimeSeats: aisleSeats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();

    const blockedBreakSeats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2, { status: 'BLOCKED', physicalStatus: 'INACTIVE' }),
      mkSeat(3),
      mkSeat(4),
    ];
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [blockedBreakSeats[3].seatId],
        showtimeSeats: blockedBreakSeats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
  });

  it('does not block a customer in a different row or non-adjacent seat from an existing orphan gap', () => {
    const seats = [
      mkSeat(1, { status: 'BOOKED' }),
      mkSeat(2),
      mkSeat(3, { status: 'BOOKED' }),
      mkSeat(4),
      mkSeat(5),
      mkSeat(1, {
        seatId: '01937640-4444-7000-8000-000000000301',
        seatCode: 'B01',
        rowLabel: 'B',
        positionY: 2,
      }),
    ];
    // Selecting A04 touches A03(BOOKED) but leaves A05 open and never created the A01-A02-A03 gap.
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[3].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
    // Selecting in row B is unaffected by pre-existing orphan gap in row A.
    expect(() =>
      validateNoOrphanSeats({
        requestedSeatIds: [seats[5].seatId],
        showtimeSeats: seats,
        nowMs: NOW_MS,
      }),
    ).not.toThrow();
  });
});
