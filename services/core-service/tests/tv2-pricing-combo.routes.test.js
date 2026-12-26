import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { createApp } from '../src/app.js';
import {
  createAdminCombosRouter,
  createPublicCombosRouter,
} from '../src/modules/combos/combos.routes.js';
import { registerAdminComboOpenApi } from '../src/modules/combos/combos.schema.js';
import { createCombosService } from '../src/modules/combos/combos.service.js';
import {
  createAdminPricingRouter,
  createPublicPricingRouter,
} from '../src/modules/pricing/pricing.routes.js';
import {
  quoteSeatPricesDataSchema,
  registerAdminPricingOpenApi,
} from '../src/modules/pricing/pricing.schema.js';
import { createPricingService } from '../src/modules/pricing/pricing.service.js';

const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const RULE_ID = '60000000-0000-4000-8000-000000000001';
const COMBO_ID = '01937640-6666-7000-8000-000000000005';

function buildTestApp({ actor = null, pricingRepo, combosRepo } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'req_tv2_p3';
    if (actor) req.user = actor;
    next();
  });
  app.use(express.json());

  const pricingService = createPricingService({
    repository: pricingRepo,
    now: () => new Date('2026-12-03T12:00:00.000Z'),
  });
  const combosService = createCombosService({ repository: combosRepo });

  app.use('/api/v1/pricing', createPublicPricingRouter({ service: pricingService }));
  app.use('/api/v1/combos', createPublicCombosRouter({ service: combosService }));
  app.use('/api/v1/admin', createAdminPricingRouter({ service: pricingService }));
  app.use('/api/v1/admin', createAdminCombosRouter({ service: combosService }));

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

function defaultRepos() {
  const rule = {
    id: RULE_ID,
    name: 'Nguyễn Trãi 2D - NORMAL',
    scopeType: 'CINEMA',
    scopeId: CINEMA_ID,
    seatTypeCode: 'NORMAL',
    format: '2D',
    priceVnd: 85000,
    validFrom: '2026-01-01T00:00:00.000Z',
    validTo: null,
    priority: 10,
    status: 'ACTIVE',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const combo = {
    id: COMBO_ID,
    name: 'Combo Bap Nuoc 1',
    description: '1 Bắp lớn + 1 Nước ngọt lớn',
    priceVnd: 65000,
    imageUrl: null,
    status: 'ACTIVE',
    items: [
      { id: '70000000-0000-4000-8000-000000000001', itemName: 'Bắp rang bơ lớn', quantity: 1 },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  return {
    pricingRepo: {
      listPricingRules: vi.fn().mockResolvedValue({ items: [rule], totalItems: 1 }),
      findPricingRuleById: vi.fn().mockResolvedValue(rule),
      findSeatTypeIdByCode: vi.fn().mockResolvedValue('51000000-0000-4000-8000-000000000001'),
      clusterExists: vi.fn().mockResolvedValue(true),
      findCinemaScope: vi
        .fn()
        .mockResolvedValue({ id: CINEMA_ID, clusterId: CLUSTER_ID, status: 'ACTIVE' }),
      insertPricingRule: vi.fn().mockImplementation(async (rec, seatTypeCode) => ({
        ...rule,
        id: rec.id,
        name: rec.name,
        seatTypeCode,
        priceVnd: rec.price_vnd,
      })),
      updatePricingRule: vi.fn().mockImplementation(async (_id, patch, seatTypeCode) => ({
        ...rule,
        seatTypeCode,
        priceVnd: patch.price_vnd ?? rule.priceVnd,
      })),
      findCandidateQuoteRules: vi.fn().mockResolvedValue([
        rule,
        {
          ...rule,
          id: '60000000-0000-4000-8000-000000000002',
          seatTypeCode: 'VIP',
          priceVnd: 115000,
        },
        {
          ...rule,
          id: '60000000-0000-4000-8000-000000000003',
          seatTypeCode: 'COUPLE',
          priceVnd: 220000,
        },
      ]),
    },
    combosRepo: {
      listCombos: vi.fn().mockResolvedValue({ items: [combo], totalItems: 1 }),
      findComboById: vi.fn().mockResolvedValue(combo),
      insertComboWithItems: vi.fn().mockImplementation(async (rec, items) => ({
        ...combo,
        id: rec.id,
        name: rec.name,
        priceVnd: rec.price_vnd,
        items: items.map((i) => ({ id: i.id, itemName: i.item_name, quantity: i.quantity })),
      })),
      updateComboWithItems: vi.fn().mockImplementation(async (_id, patch, items) => ({
        ...combo,
        name: patch.name ?? combo.name,
        priceVnd: patch.price_vnd ?? combo.priceVnd,
        items: items
          ? items.map((i) => ({ id: i.id, itemName: i.item_name, quantity: i.quantity }))
          : combo.items,
      })),
    },
  };
}

describe('TV2 Pricing & Combo routes (Supertest)', () => {
  it('enforces 401 UNAUTHENTICATED and 403 FORBIDDEN on admin pricing/combo routes', async () => {
    const guestApp = buildTestApp({ actor: null, ...defaultRepos() });
    const res401 = await request(guestApp).get('/api/v1/admin/pricing-rules');
    expect(res401.status).toBe(401);
    expect(res401.body.error.code).toBe('UNAUTHENTICATED');

    const managerApp = buildTestApp({
      actor: {
        roles: ['MANAGER'],
        clusterIdsByRole: { manager: [CLUSTER_ID] },
        clusterIds: [CLUSTER_ID],
      },
      ...defaultRepos(),
    });
    const res403 = await request(managerApp)
      .post('/api/v1/admin/combos')
      .send({
        name: 'New Combo',
        priceVnd: 50000,
        items: [{ itemName: 'Popcorn', quantity: 1 }],
      });
    expect(res403.status).toBe(403);
    expect(res403.body.error.code).toBe('FORBIDDEN');
  });

  it('serves POST /api/v1/pricing/quote and rejects client-supplied atTime', async () => {
    const app = buildTestApp({ actor: null, ...defaultRepos() });

    const ok = await request(app)
      .post('/api/v1/pricing/quote')
      .send({ cinemaId: CINEMA_ID, format: '2D' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.atTime).toBe('2026-12-03T12:00:00.000Z');
    expect(ok.body.data.pricesBySeatType.COUPLE).toEqual({
      ruleId: '60000000-0000-4000-8000-000000000003',
      priceVnd: 110000,
      groupPriceVnd: 220000,
    });
    expect(quoteSeatPricesDataSchema.safeParse(ok.body.data).success).toBe(true);

    const subsetOk = await request(app)
      .post('/api/v1/pricing/quote')
      .send({ cinemaId: CINEMA_ID, format: '2D', seatTypeCodes: ['NORMAL'] });
    expect(subsetOk.status).toBe(200);
    expect(Object.keys(subsetOk.body.data.pricesBySeatType)).toEqual(['NORMAL']);
    expect(quoteSeatPricesDataSchema.safeParse(subsetOk.body.data).success).toBe(true);

    const withClientAtTime = await request(app).post('/api/v1/pricing/quote').send({
      cinemaId: CINEMA_ID,
      format: '2D',
      atTime: '2025-01-01T00:00:00.000Z',
    });
    expect(withClientAtTime.status).toBe(422);
    expect(withClientAtTime.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects immutable fields on PATCH /admin/pricing-rules/:ruleId and negative priceVnd', async () => {
    const adminApp = buildTestApp({ actor: { roles: ['ADMIN'] }, ...defaultRepos() });

    const immutablePatch = await request(adminApp)
      .patch(`/api/v1/admin/pricing-rules/${RULE_ID}`)
      .send({ scopeType: 'GLOBAL', priceVnd: 80000 });
    expect(immutablePatch.status).toBe(422);
    expect(immutablePatch.body.error.code).toBe('VALIDATION_ERROR');

    const negPrice = await request(adminApp).post('/api/v1/admin/pricing-rules').send({
      name: 'Negative',
      scopeType: 'GLOBAL',
      scopeId: null,
      seatTypeCode: 'NORMAL',
      priceVnd: -100,
    });
    expect(negPrice.status).toBe(422);
    expect(negPrice.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('handles Admin pricing-rules CRUD and public/admin combos CRUD', async () => {
    const adminApp = buildTestApp({ actor: { roles: ['ADMIN'] }, ...defaultRepos() });

    expect((await request(adminApp).get('/api/v1/admin/pricing-rules')).status).toBe(200);
    expect(
      (
        await request(adminApp).post('/api/v1/admin/pricing-rules').send({
          name: 'Global Normal',
          scopeType: 'GLOBAL',
          scopeId: null,
          seatTypeCode: 'NORMAL',
          priceVnd: 80000,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(adminApp)
          .patch(`/api/v1/admin/pricing-rules/${RULE_ID}`)
          .send({ priceVnd: 90000 })
      ).status,
    ).toBe(200);

    expect((await request(adminApp).get('/api/v1/combos')).status).toBe(200);
    expect(
      (
        await request(adminApp)
          .post('/api/v1/admin/combos')
          .send({
            name: 'Combo Family',
            priceVnd: 150000,
            items: [{ itemName: 'Bắp lớn', quantity: 2 }],
          })
      ).status,
    ).toBe(201);
    expect(
      (await request(adminApp).patch(`/api/v1/admin/combos/${COMBO_ID}`).send({ priceVnd: 70000 }))
        .status,
    ).toBe(200);
  });

  it('exposes TV2 public pricing & combo paths in /openapi.json and builds valid Admin OpenAPI', async () => {
    const app = createApp({
      database: { raw: vi.fn().mockResolvedValue({ rows: [1] }) },
      settings: { webOrigin: 'http://localhost:5173' },
    });
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.paths).toHaveProperty('/api/v1/pricing/quote');
    expect(res.body.paths['/api/v1/pricing/quote'].post.responses).toHaveProperty('400');
    expect(res.body.paths['/api/v1/pricing/quote'].post.responses).toHaveProperty('413');
    expect(res.body.paths).toHaveProperty('/api/v1/combos');
    expect(res.body.paths['/api/v1/combos'].get.responses).toHaveProperty('400');

    const adminRegistry = new OpenAPIRegistry();
    registerAdminPricingOpenApi(adminRegistry);
    registerAdminComboOpenApi(adminRegistry);
    const adminDoc = new OpenApiGeneratorV31(adminRegistry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'TV2 Admin Pricing & Combos Check', version: '0.1.0' },
    });
    expect(adminDoc.paths).toHaveProperty('/api/v1/admin/pricing-rules');
    expect(adminDoc.paths).toHaveProperty('/api/v1/admin/combos');

    const malformedJsonRes = await request(app)
      .post('/api/v1/pricing/quote')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.body.error.code).toBe('INVALID_REQUEST');
    expect(malformedJsonRes.headers['cache-control']).toBe('no-store');
  });
});
