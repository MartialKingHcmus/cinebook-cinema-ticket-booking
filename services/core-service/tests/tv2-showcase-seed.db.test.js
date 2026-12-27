import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CINEMA_IDS, seed as seedBaseCinemas } from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { COMBO_IDS, seed as seedBasePricingCombos } from '../src/db/seeds/04_tv2_pricing_combo.js';
import {
  SHOWCASE_CINEMA_IDS,
  SHOWCASE_COMBO_IDS,
  SHOWCASE_PRICING_RULE_IDS,
  SHOWCASE_ROOM_IDS,
  seed as seedTv2Showcase,
} from '../src/db/seeds-showcase/01_tv2_showcase_catalog.js';
import { createPricingRepository } from '../src/modules/pricing/pricing.repository.js';
import { createPricingService } from '../src/modules/pricing/pricing.service.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([p, mod]) => [p.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 10)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

async function snapshotShowcaseState(db) {
  const [cinemas, rooms, seats, rules, combos, comboItems] = await Promise.all([
    db('cinemas')
      .whereIn('id', Object.values(SHOWCASE_CINEMA_IDS))
      .orderBy('id', 'asc')
      .select('id', 'cluster_id', 'name', 'status'),
    db('rooms')
      .whereIn('id', Object.values(SHOWCASE_ROOM_IDS))
      .orderBy('id', 'asc')
      .select('id', 'cinema_id', 'name', 'screen_type', 'total_rows', 'total_cols', 'status'),
    db('seats')
      .whereIn('room_id', Object.values(SHOWCASE_ROOM_IDS))
      .orderBy('id', 'asc')
      .select(
        'id',
        'room_id',
        'seat_type_id',
        'seat_code',
        'position_x',
        'position_y',
        'seat_group_id',
        'status',
      ),
    db('pricing_rules')
      .whereIn('id', Object.values(SHOWCASE_PRICING_RULE_IDS))
      .orderBy('id', 'asc')
      .select(
        'id',
        'scope_type',
        'scope_id',
        'seat_type_id',
        'format',
        'price_vnd',
        'priority',
        'status',
      ),
    db('combos')
      .whereIn('id', Object.values(SHOWCASE_COMBO_IDS))
      .orderBy('id', 'asc')
      .select('id', 'name', 'price_vnd', 'image_url', 'status'),
    db('combo_items')
      .whereIn('combo_id', Object.values(SHOWCASE_COMBO_IDS))
      .orderBy('id', 'asc')
      .select('id', 'combo_id', 'item_name', 'quantity'),
  ]);
  return { cinemas, rooms, seats, rules, combos, comboItems };
}

describe.skipIf(!databaseConfigured)('TV2 G3 Showcase seed tier PG17 integration', () => {
  let context;
  let db;

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv2_showcase_',
      requiredExtension: 'btree_gist',
    });
    ({ db } = await context.createSchema());
    await db.migrate.latest({
      schemaName: context.schemaName,
      migrationSource: {
        getMigrations: () => allMigrations,
        getMigrationName: (name) => name,
        getMigration: (name) => migrations.get(name),
      },
    });
    await seedBaseCinemas(db);
    await seedBasePricingCombos(db);
  }, 60_000);

  afterAll(async () => {
    await context?.close();
  }, 30_000);

  it('seeds TV2 Showcase catalog idempotently, preserves persisted values/edits on rerun, leaves base demo fixtures untouched, and resolves server-side quotes', async () => {
    const baseCinemaBefore = await db('cinemas').where({ id: CINEMA_IDS.NGUYEN_TRAI }).first();
    const baseComboBefore = await db('combos').where({ id: COMBO_IDS.BAP_NUOC_1 }).first();

    await seedTv2Showcase(db);
    const firstSnapshot = await snapshotShowcaseState(db);

    // Re-running showcase seed must keep exact persisted values, seat IDs, geometry, COUPLE groups, rules, and combo items
    await seedTv2Showcase(db);
    const secondSnapshot = await snapshotShowcaseState(db);
    expect(secondSnapshot).toEqual(firstSnapshot);

    // Verify Showcase room seat count & sparse center aisle (6x8 = 48 seats on Landmark 81 IMAX)
    const imaxSeats = secondSnapshot.seats.filter(
      (s) => s.room_id === SHOWCASE_ROOM_IDS.LM81_IMAX_01,
    );
    expect(imaxSeats).toHaveLength(48);
    expect(imaxSeats.some((s) => s.position_x === 4)).toBe(false);

    // Verify Showcase combo image_url persisted
    const imaxCombo = secondSnapshot.combos.find((c) => c.id === SHOWCASE_COMBO_IDS.IMAX_VIP);
    expect(imaxCombo?.image_url).toBe('/images/combos/combo-imax-vip.svg');

    // G3-03: Simulate post-seed admin edit on Showcase combo -> rerun must preserve edited values (onConflict ignore)
    await db('combos')
      .where({ id: SHOWCASE_COMBO_IDS.IMAX_VIP })
      .update({ name: 'Combo IMAX Premiere (Edited)', price_vnd: 159000 });
    await seedTv2Showcase(db);
    const editedComboAfterRerun = await db('combos')
      .where({ id: SHOWCASE_COMBO_IDS.IMAX_VIP })
      .first();
    expect(editedComboAfterRerun?.name).toBe('Combo IMAX Premiere (Edited)');
    expect(Number(editedComboAfterRerun?.price_vnd)).toBe(159000);

    // Base demo fixtures (02 & 04) must remain 100% untouched
    const baseCinemaAfter = await db('cinemas').where({ id: CINEMA_IDS.NGUYEN_TRAI }).first();
    const baseComboAfter = await db('combos').where({ id: COMBO_IDS.BAP_NUOC_1 }).first();
    expect(baseCinemaAfter?.name).toBe(baseCinemaBefore?.name);
    expect(baseComboAfter?.name).toBe(baseComboBefore?.name);

    // Verify server-side pricing quote works for Showcase IMAX & Đà Nẵng 2D
    const pricingService = createPricingService({ repository: createPricingRepository(db) });
    const imaxQuote = await pricingService.quoteSeatPrices({
      cinemaId: SHOWCASE_CINEMA_IDS.LANDMARK_81,
      format: 'IMAX',
    });
    expect(imaxQuote.pricesBySeatType.NORMAL.priceVnd).toBe(145000);
    expect(imaxQuote.pricesBySeatType.VIP.priceVnd).toBe(175000);
    expect(imaxQuote.pricesBySeatType.COUPLE.priceVnd).toBe(170000);
    expect(imaxQuote.pricesBySeatType.COUPLE.groupPriceVnd).toBe(340000);

    const dnQuote = await pricingService.quoteSeatPrices({
      cinemaId: SHOWCASE_CINEMA_IDS.CAU_RONG,
      format: '2D',
    });
    expect(dnQuote.pricesBySeatType.NORMAL.priceVnd).toBe(75000);
    expect(dnQuote.pricesBySeatType.VIP.priceVnd).toBe(95000);
    expect(dnQuote.pricesBySeatType.COUPLE.priceVnd).toBe(93000);
    expect(dnQuote.pricesBySeatType.COUPLE.groupPriceVnd).toBe(186000);
  });
});
