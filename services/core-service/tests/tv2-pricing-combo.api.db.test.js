import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import { CINEMA_IDS, seed as seedCinemaRoomSeat } from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import {
  PRICING_RULE_IDS,
  seed as seedPricingCombo,
} from '../src/db/seeds/04_tv2_pricing_combo.js';
import {
  createAdminCombosRouter,
  createPublicCombosRouter,
} from '../src/modules/combos/combos.routes.js';
import {
  createAdminPricingRouter,
  createPublicPricingRouter,
} from '../src/modules/pricing/pricing.routes.js';
import { allocateCoupleSeatPrices } from '../src/modules/pricing/pricing.service.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 16)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

function migrationOptions(schemaName, names = allMigrations) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => names,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

function createDbTestApp(database, actor = null, now = () => new Date('2026-12-03T12:00:00.000Z')) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_tv2_p3_pg17';
    if (actor) req.user = actor;
    next();
  });
  app.use(express.json());
  app.use('/api/v1/pricing', createPublicPricingRouter({ database, now }));
  app.use('/api/v1/combos', createPublicCombosRouter({ database }));
  app.use('/api/v1/admin', createAdminPricingRouter({ database, now }));
  app.use('/api/v1/admin', createAdminCombosRouter({ database }));
  app.use((error, req, res, _next) => {
    if (error?.isAppError) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? [],
          requestId: req.id,
        },
      });
    }
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id },
    });
  });
  return app;
}

describe.skipIf(!databaseConfigured && !process.env.CI)(
  'TV2 Pricing & Combo API on PostgreSQL 17 (C01-C16)',
  () => {
    let context;
    let db;
    let schemaName;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv2_p3_',
        requiredExtension: 'btree_gist',
        maxPool: 10,
      });
      ({ db, schemaName } = await context.createSchema());
      await db.migrate.latest(migrationOptions(schemaName));
      await seedCinemaRoomSeat(db);
      await seedPricingCombo(db);
    });

    afterAll(async () => {
      await context?.close();
    });

    it('resolves CINEMA 2D pricing rules over GLOBAL fallback and excludes expired rules', async () => {
      const app = createDbTestApp(db, null);

      const nt2d = await request(app)
        .post('/api/v1/pricing/quote')
        .send({ cinemaId: CINEMA_IDS.NGUYEN_TRAI, format: '2D' });
      expect(nt2d.status).toBe(200);
      expect(nt2d.body.data.pricesBySeatType.NORMAL).toEqual({
        ruleId: PRICING_RULE_IDS.NT_2D_NORMAL,
        priceVnd: 85000,
        groupPriceVnd: null,
      });
      expect(nt2d.body.data.pricesBySeatType.COUPLE).toEqual({
        ruleId: PRICING_RULE_IDS.NT_2D_COUPLE,
        priceVnd: 110000,
        groupPriceVnd: 220000,
      });

      // Hoàn Kiếm IMAX falls back to GLOBAL rules (expired promo rule with priority 99 must not win)
      const hkImax = await request(app)
        .post('/api/v1/pricing/quote')
        .send({ cinemaId: CINEMA_IDS.HOAN_KIEM, format: 'IMAX' });
      expect(hkImax.status).toBe(200);
      expect(hkImax.body.data.pricesBySeatType.NORMAL.ruleId).toBe(PRICING_RULE_IDS.GLOBAL_NORMAL);
      expect(hkImax.body.data.pricesBySeatType.NORMAL.priceVnd).toBe(80000);
    });

    it('enforces half-open [validFrom, validTo), deterministic id ASC tie-break, and odd COUPLE split on PG17', async () => {
      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });

      // Half-open boundary: rule validTo === atTime must NOT apply
      const boundaryTime = '2026-01-01T00:00:00.000Z';
      const atBoundaryApp = createDbTestApp(db, null, () => new Date(boundaryTime));
      const missingRes = await request(atBoundaryApp)
        .post('/api/v1/pricing/quote')
        .send({ cinemaId: CINEMA_IDS.HOAN_KIEM, format: '3D', seatTypeCodes: ['NORMAL'] });
      expect(missingRes.status).toBe(200);
      expect(missingRes.body.data.pricesBySeatType.NORMAL.ruleId).toBe(
        PRICING_RULE_IDS.GLOBAL_NORMAL,
      );

      const exactEndApp = createDbTestApp(db, null, () => new Date('2025-12-31T23:59:59.000Z'));
      const exactEndRes = await request(exactEndApp)
        .post('/api/v1/pricing/quote')
        .send({ cinemaId: CINEMA_IDS.HOAN_KIEM, format: '2D', seatTypeCodes: ['NORMAL'] });
      expect(exactEndRes.status).toBe(422);
      expect(exactEndRes.body.error.code).toBe('PRICING_RULE_NOT_FOUND');

      // Deterministic tie-breaker: same scope, format, priority, created_at -> smaller id ASC wins
      const tieTimestamp = '2026-12-02T10:00:00.000Z';
      const seatTypeRow = await db('seat_types').where({ code: 'COUPLE' }).first('id');
      const tieIdA = '60000000-0000-4000-8000-000000000101';
      const tieIdB = '60000000-0000-4000-8000-000000000102';
      await db('pricing_rules').insert([
        {
          id: tieIdB,
          name: 'Tie B',
          scope_type: 'CINEMA',
          scope_id: CINEMA_IDS.HOAN_KIEM,
          seat_type_id: seatTypeRow.id,
          format: '3D',
          price_vnd: 230001,
          priority: 50,
          status: 'ACTIVE',
          created_at: tieTimestamp,
          updated_at: tieTimestamp,
        },
        {
          id: tieIdA,
          name: 'Tie A',
          scope_type: 'CINEMA',
          scope_id: CINEMA_IDS.HOAN_KIEM,
          seat_type_id: seatTypeRow.id,
          format: '3D',
          price_vnd: 220001,
          priority: 50,
          status: 'ACTIVE',
          created_at: tieTimestamp,
          updated_at: tieTimestamp,
        },
      ]);

      const tieQuote = await request(adminApp)
        .post('/api/v1/pricing/quote')
        .send({ cinemaId: CINEMA_IDS.HOAN_KIEM, format: '3D', seatTypeCodes: ['COUPLE'] });
      expect(tieQuote.status).toBe(200);
      expect(tieQuote.body.data.pricesBySeatType.COUPLE).toEqual({
        ruleId: tieIdA,
        priceVnd: 110000,
        groupPriceVnd: 220001,
      });
      expect(
        allocateCoupleSeatPrices(tieQuote.body.data.pricesBySeatType.COUPLE.groupPriceVnd),
      ).toEqual([110001, 110000]);

      // PATCH validation against persisted validFrom
      const badPatch = await request(adminApp)
        .patch(`/api/v1/admin/pricing-rules/${PRICING_RULE_IDS.NT_2D_NORMAL}`)
        .send({ validTo: '2025-12-31T00:00:00.000Z' });
      expect(badPatch.status).toBe(422);
      expect(badPatch.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('lists ACTIVE combos with batched items for public and supports Admin create/update', async () => {
      const publicApp = createDbTestApp(db, null);
      const pubRes = await request(publicApp).get('/api/v1/combos');
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.meta.totalItems).toBe(2);
      expect(pubRes.body.data[0].items.length).toBeGreaterThan(0);

      const adminApp = createDbTestApp(db, { roles: ['ADMIN'] });
      const created = await request(adminApp)
        .post('/api/v1/admin/combos')
        .send({
          name: 'Combo VIP PG17',
          priceVnd: 135000,
          items: [
            { itemName: 'Bắp phô mai', quantity: 1 },
            { itemName: 'Coca lớn', quantity: 2 },
          ],
        });
      expect(created.status).toBe(201);
      expect(created.body.data.items).toHaveLength(2);

      const dup = await request(adminApp)
        .post('/api/v1/admin/combos')
        .send({
          name: '  combo vip pg17 ',
          priceVnd: 135000,
          items: [{ itemName: 'Bắp', quantity: 1 }],
        });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('COMBO_NAME_CONFLICT');

      const updated = await request(adminApp)
        .patch(`/api/v1/admin/combos/${created.body.data.id}`)
        .send({
          priceVnd: 140000,
          items: [{ itemName: 'Bắp caramel', quantity: 1 }],
        });
      expect(updated.status).toBe(200);
      expect(updated.body.data.priceVnd).toBe(140000);
      expect(updated.body.data.items).toHaveLength(1);

      // Items-only PATCH must still refresh combos.updated_at
      const olderTs = '2026-01-01T00:00:00.000Z';
      await db('combos').where({ id: created.body.data.id }).update({ updated_at: olderTs });
      const itemsOnlyPatch = await request(adminApp)
        .patch(`/api/v1/admin/combos/${created.body.data.id}`)
        .send({
          items: [{ itemName: 'Bắp phô mai lớn', quantity: 2 }],
        });
      expect(itemsOnlyPatch.status).toBe(200);
      expect(itemsOnlyPatch.body.data.items[0].itemName).toBe('Bắp phô mai lớn');
      expect(new Date(itemsOnlyPatch.body.data.updatedAt).getTime()).toBeGreaterThan(
        new Date(olderTs).getTime(),
      );

      const missingUpdate = await request(adminApp)
        .patch('/api/v1/admin/combos/71000000-0000-4000-8000-000000009999')
        .send({ priceVnd: 50000 });
      expect(missingUpdate.status).toBe(404);
      expect(missingUpdate.body.error.code).toBe('RESOURCE_NOT_FOUND');
    });
  },
);
