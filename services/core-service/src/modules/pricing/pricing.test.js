import { describe, expect, it, vi } from 'vitest';
import {
  PG_INT32_MAX,
  PG_INT32_MIN,
  createPricingRuleBodySchema,
  quoteSeatPricesDataSchema,
  updatePricingRuleBodySchema,
} from './pricing.schema.js';
import {
  allocateCoupleSeatPrices,
  createPricingService,
  selectBestPricingRule,
} from './pricing.service.js';
import { toPricingRuleDto } from './pricing.repository.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const SEAT_TYPE_NORMAL_ID = '51000000-0000-4000-8000-000000000001';
const RULE_A = '60000000-0000-4000-8000-000000000001';
const RULE_B = '60000000-0000-4000-8000-000000000002';
const RULE_C = '60000000-0000-4000-8000-000000000003';

const baseRule = {
  id: RULE_A,
  name: 'Base Rule',
  scopeType: 'GLOBAL',
  scopeId: null,
  seatTypeCode: 'NORMAL',
  format: null,
  priceVnd: 80000,
  validFrom: '2026-01-01T00:00:00.000Z',
  validTo: null,
  priority: 0,
  status: 'ACTIVE',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

function makeMockRepo(overrides = {}) {
  return {
    listPricingRules: vi.fn().mockResolvedValue({ items: [baseRule], totalItems: 1 }),
    findPricingRuleById: vi.fn().mockResolvedValue(baseRule),
    findSeatTypeIdByCode: vi.fn().mockResolvedValue(SEAT_TYPE_NORMAL_ID),
    clusterExists: vi.fn().mockResolvedValue(true),
    findCinemaScope: vi
      .fn()
      .mockResolvedValue({ id: CINEMA_ID, clusterId: CLUSTER_ID, status: 'ACTIVE' }),
    insertPricingRule: vi.fn().mockImplementation(async (rec, seatTypeCode) => ({
      ...baseRule,
      id: rec.id,
      name: rec.name,
      scopeType: rec.scope_type,
      scopeId: rec.scope_id,
      seatTypeCode,
      format: rec.format,
      priceVnd: rec.price_vnd,
      validFrom: rec.valid_from,
      validTo: rec.valid_to,
      priority: rec.priority,
      status: rec.status,
    })),
    updatePricingRule: vi.fn().mockImplementation(async (_id, patch, seatTypeCode) => ({
      ...baseRule,
      seatTypeCode,
      name: patch.name ?? baseRule.name,
      priceVnd: patch.price_vnd ?? baseRule.priceVnd,
      validFrom: patch.valid_from !== undefined ? patch.valid_from : baseRule.validFrom,
      validTo: patch.valid_to !== undefined ? patch.valid_to : baseRule.validTo,
      priority: patch.priority ?? baseRule.priority,
      status: patch.status ?? baseRule.status,
    })),
    findCandidateQuoteRules: vi.fn().mockResolvedValue([
      { ...baseRule, id: RULE_A, seatTypeCode: 'NORMAL', priceVnd: 85000 },
      { ...baseRule, id: RULE_B, seatTypeCode: 'VIP', priceVnd: 115000 },
      { ...baseRule, id: RULE_C, seatTypeCode: 'COUPLE', priceVnd: 220001 },
    ]),
    ...overrides,
  };
}

describe('pricing module unit tests', () => {
  it('maps pricing_rules DB row to camelCase DTO', () => {
    const dto = toPricingRuleDto({
      id: RULE_A,
      name: 'Rule 1',
      scope_type: 'CINEMA',
      scope_id: CINEMA_ID,
      seat_type_code: 'NORMAL',
      format: '2D',
      price_vnd: 85000,
      valid_from: new Date('2026-01-01T00:00:00.000Z'),
      valid_to: null,
      priority: 10,
      status: 'ACTIVE',
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    });
    expect(dto.priceVnd).toBe(85000);
    expect(dto.scopeId).toBe(CINEMA_ID);
    expect(dto.validTo).toBeNull();
  });

  it('prioritizes CINEMA > CLUSTER > GLOBAL regardless of lower priority on CINEMA', () => {
    const winner = selectBestPricingRule(
      [
        { ...baseRule, id: RULE_A, scopeType: 'GLOBAL', priority: 99, priceVnd: 50000 },
        { ...baseRule, id: RULE_B, scopeType: 'CLUSTER', scopeId: CLUSTER_ID, priority: 50 },
        { ...baseRule, id: RULE_C, scopeType: 'CINEMA', scopeId: CINEMA_ID, priority: 1 },
      ],
      { format: '2D', atTime: '2026-12-03T12:00:00.000Z' },
    );
    expect(winner.id).toBe(RULE_C);
  });

  it('prioritizes exact format over null format within same scope', () => {
    const winner = selectBestPricingRule(
      [
        { ...baseRule, id: RULE_A, format: null, priority: 50 },
        { ...baseRule, id: RULE_B, format: 'IMAX', priority: 0 },
      ],
      { format: 'IMAX', atTime: '2026-12-03T12:00:00.000Z' },
    );
    expect(winner.id).toBe(RULE_B);
  });

  it('breaks complete ties deterministically by priority DESC, createdAt DESC, then id ASC', () => {
    const winner = selectBestPricingRule(
      [
        { ...baseRule, id: RULE_B, priority: 10, createdAt: '2026-12-01T00:00:00.000Z' },
        { ...baseRule, id: RULE_A, priority: 10, createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      { format: '2D', atTime: '2026-12-03T12:00:00.000Z' },
    );
    expect(winner.id).toBe(RULE_A);
  });

  it('treats [validFrom, validTo) as half-open so validTo == atTime is excluded', () => {
    const atTime = '2026-12-03T12:00:00.000Z';
    const winner = selectBestPricingRule(
      [{ ...baseRule, validFrom: '2026-01-01T00:00:00.000Z', validTo: atTime }],
      { format: '2D', atTime },
    );
    expect(winner).toBeNull();
  });

  it('allocates odd COUPLE groupPriceVnd 220001 into [110001, 110000] summing to 220001', () => {
    const [first, second] = allocateCoupleSeatPrices(220001);
    expect(first).toBe(110001);
    expect(second).toBe(110000);
    expect(first + second).toBe(220001);
    expect(allocateCoupleSeatPrices(220000)).toEqual([110000, 110000]);
  });

  it('quotes seat prices using server clock and returns floor(groupPriceVnd/2) for COUPLE', async () => {
    const repo = makeMockRepo();
    const fixedClock = () => new Date('2026-12-03T12:00:00.000Z');
    const service = createPricingService({ repository: repo, now: fixedClock });

    const quote = await service.quoteSeatPrices({ cinemaId: CINEMA_ID, format: '2D' });
    expect(quote.atTime).toBe('2026-12-03T12:00:00.000Z');
    expect(quote.pricesBySeatType.NORMAL).toEqual({
      ruleId: RULE_A,
      priceVnd: 85000,
      groupPriceVnd: null,
    });
    expect(quote.pricesBySeatType.COUPLE).toEqual({
      ruleId: RULE_C,
      priceVnd: 110000,
      groupPriceVnd: 220001,
    });
  });

  it('throws 422 PRICING_RULE_NOT_FOUND when a requested seatTypeCode has no valid rule', async () => {
    const repo = makeMockRepo({ findCandidateQuoteRules: vi.fn().mockResolvedValue([]) });
    const service = createPricingService({ repository: repo });

    await expect(
      service.quoteSeatPrices({ cinemaId: CINEMA_ID, format: 'IMAX', seatTypeCodes: ['VIP'] }),
    ).rejects.toMatchObject({ status: 422, code: 'PRICING_RULE_NOT_FOUND' });
  });

  it('allows 0 VND pricing rule (M03) and validates references on createPricingRule', async () => {
    const repo = makeMockRepo();
    const service = createPricingService({ repository: repo });

    const freeRule = await service.createPricingRule({
      name: 'Promo 0 VND',
      scopeType: 'CLUSTER',
      scopeId: CLUSTER_ID,
      seatTypeCode: 'NORMAL',
      format: '2D',
      priceVnd: 0,
      validFrom: null,
      validTo: null,
      priority: 5,
      status: 'ACTIVE',
    });
    expect(freeRule.priceVnd).toBe(0);

    const badRepo = makeMockRepo({ findCinemaScope: vi.fn().mockResolvedValue(null) });
    const badService = createPricingService({ repository: badRepo });
    await expect(
      badService.createPricingRule({
        name: 'Bad Cinema Rule',
        scopeType: 'CINEMA',
        scopeId: CINEMA_ID,
        seatTypeCode: 'NORMAL',
        priceVnd: 80000,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'REFERENCE_INVALID' });
  });

  it('validates merged validFrom/validTo on updatePricingRule and lists rules', async () => {
    const repo = makeMockRepo();
    const service = createPricingService({ repository: repo });

    await expect(
      service.updatePricingRule(RULE_A, { validTo: '2025-12-31T23:59:59.000Z' }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    const updated = await service.updatePricingRule(RULE_A, {
      name: 'Updated Rule',
      priceVnd: 90000,
      priority: 20,
      status: 'INACTIVE',
    });
    expect(updated.priceVnd).toBe(90000);

    const list = await service.listPricingRules({
      page: 1,
      pageSize: 20,
      sort: 'priority',
      order: 'desc',
    });
    expect(list.totalItems).toBe(1);
  });

  it('validates quoteSeatPricesDataSchema for single seat types, subsets, full 3 types, and rejects invalid keys', () => {
    const entry = { ruleId: RULE_A, priceVnd: 85000, groupPriceVnd: null };
    const coupleEntry = { ruleId: RULE_C, priceVnd: 110000, groupPriceVnd: 220000 };
    const makePayload = (pricesBySeatType) => ({
      cinemaId: CINEMA_ID,
      format: '2D',
      atTime: '2026-12-03T12:00:00.000Z',
      pricesBySeatType,
    });

    expect(quoteSeatPricesDataSchema.safeParse(makePayload({ NORMAL: entry })).success).toBe(true);
    expect(quoteSeatPricesDataSchema.safeParse(makePayload({ VIP: entry })).success).toBe(true);
    expect(quoteSeatPricesDataSchema.safeParse(makePayload({ COUPLE: coupleEntry })).success).toBe(
      true,
    );
    expect(
      quoteSeatPricesDataSchema.safeParse(makePayload({ VIP: entry, COUPLE: coupleEntry })).success,
    ).toBe(true);
    expect(
      quoteSeatPricesDataSchema.safeParse(
        makePayload({ NORMAL: entry, VIP: entry, COUPLE: coupleEntry }),
      ).success,
    ).toBe(true);

    expect(quoteSeatPricesDataSchema.safeParse(makePayload({})).success).toBe(false);
    expect(quoteSeatPricesDataSchema.safeParse(makePayload({ UNKNOWN: entry })).success).toBe(
      false,
    );
  });

  it('enforces PostgreSQL 32-bit integer bounds on priceVnd and priority', () => {
    expect(
      createPricingRuleBodySchema.safeParse({
        name: 'Overflow Price',
        scopeType: 'GLOBAL',
        scopeId: null,
        seatTypeCode: 'NORMAL',
        priceVnd: PG_INT32_MAX + 1,
      }).success,
    ).toBe(false);

    expect(
      updatePricingRuleBodySchema.safeParse({
        priority: PG_INT32_MIN - 1,
      }).success,
    ).toBe(false);
  });

  it('reuses caller trx and atTime when provided internally to quoteSeatPrices', async () => {
    const readSnapshot = vi.fn();
    const repo = makeMockRepo({ readSnapshot });
    const service = createPricingService({ repository: repo });
    const callerTrx = { id: 'trx_checkout' };

    const quote = await service.quoteSeatPrices(
      { cinemaId: CINEMA_ID, format: '2D', seatTypeCodes: ['NORMAL'] },
      { trx: callerTrx, atTime: '2026-12-03T15:00:00.000Z' },
    );
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(repo.findCinemaScope).toHaveBeenCalledWith(CINEMA_ID, callerTrx);
    expect(quote.atTime).toBe('2026-12-03T15:00:00.000Z');
    expect(quoteSeatPricesDataSchema.safeParse(quote).success).toBe(true);
  });
});
