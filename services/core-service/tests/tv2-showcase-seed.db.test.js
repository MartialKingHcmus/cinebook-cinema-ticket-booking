import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seed as seedBaseCinemas } from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedBasePricingCombos } from '../src/db/seeds/04_tv2_pricing_combo.js';
import {
  SHOWCASE_CINEMA_IDS,
  SHOWCASE_COMBO_IDS,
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

  it('seeds TV2 Showcase catalog idempotently and resolves server-side pricing quotes', async () => {
    await seedTv2Showcase(db);
    const firstCounts = {
      clusters: Number((await db('cinema_clusters').count('* as c').first()).c),
      cinemas: Number((await db('cinemas').count('* as c').first()).c),
      rooms: Number((await db('rooms').count('* as c').first()).c),
      seats: Number((await db('seats').count('* as c').first()).c),
      rules: Number((await db('pricing_rules').count('* as c').first()).c),
      combos: Number((await db('combos').count('* as c').first()).c),
      comboItems: Number((await db('combo_items').count('* as c').first()).c),
    };

    // Re-running showcase seed must be strictly idempotent
    await seedTv2Showcase(db);
    const secondCounts = {
      clusters: Number((await db('cinema_clusters').count('* as c').first()).c),
      cinemas: Number((await db('cinemas').count('* as c').first()).c),
      rooms: Number((await db('rooms').count('* as c').first()).c),
      seats: Number((await db('seats').count('* as c').first()).c),
      rules: Number((await db('pricing_rules').count('* as c').first()).c),
      combos: Number((await db('combos').count('* as c').first()).c),
      comboItems: Number((await db('combo_items').count('* as c').first()).c),
    };
    expect(secondCounts).toEqual(firstCounts);

    // Verify Showcase room seat count (6x8 = 48 seats on Landmark 81 IMAX with center aisle empty)
    const imaxSeats = await db('seats').where({ room_id: SHOWCASE_ROOM_IDS.LM81_IMAX_01 });
    expect(imaxSeats).toHaveLength(48);
    expect(imaxSeats.some((s) => s.position_x === 4)).toBe(false);

    // Verify Showcase combo image_url persisted
    const imaxCombo = await db('combos').where({ id: SHOWCASE_COMBO_IDS.IMAX_VIP }).first();
    expect(imaxCombo?.image_url).toBe('/images/combos/combo-imax-vip.svg');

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
