import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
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

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

function createDbTestApp(database, actor = null) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_tv2_p3_pg17';
    if (actor) req.user = actor;
    next();
  });
  app.use(express.json());
  app.use(
    '/api/v1/pricing',
    createPublicPricingRouter({
      database,
      now: () => new Date('2026-12-03T12:00:00.000Z'),
    }),
  );
  app.use('/api/v1/combos', createPublicCombosRouter({ database }));
  app.use('/api/v1/admin', createAdminPricingRouter({ database }));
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
  'TV2 Pricing & Combo API on PostgreSQL 17',
  () => {
    let context;
    let db;

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv2_p3_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());
      await mC04.up(db);
      await mC06.up(db);
      await mC07.up(db);
      await mC08.up(db);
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
    });
  },
);

