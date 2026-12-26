import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { seedReportBookings, withReportsDatabase } from './support/reports-fixture.js';
import { AppError } from '@cinebook/contracts/http-errors';
import { PaymentFactsUnavailable } from '../src/modules/reports/payment-facts.client.js';
import { ReportLimitExceeded } from '../src/modules/reports/reports.errors.js';
import { httpLimits } from '../src/modules/reports/reports.routes.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { it, expect, vi } from 'vitest';
import { createRequestIdMiddleware } from '@cinebook/contracts/request-context';
import { createErrorMiddleware } from '@cinebook/contracts/http-errors';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { createReportsRouter } from '../src/modules/reports/reports.routes.js';
import { registerReportsDraft } from '../src/modules/reports/reports.openapi.js';

const day = '2026-12-20';
const clusterId = randomUUID().toLowerCase();
const otherClusterId = randomUUID().toLowerCase();
const movieId = randomUUID().toLowerCase();
const cinemaId = randomUUID().toLowerCase();
const range = { from: day, to: day };

function harness(role = 'manager', clusterIds = [clusterId], overrides = {}) {
  const user = {
    id: randomUUID(),
    sessionId: randomUUID(),
    roles: role ? [role] : [],
    clusterIds,
    clusterIdsByRole: { manager: clusterIds },
    ...overrides,
  };
  const resolveManagerScope = vi.fn((actor) =>
    actor.roles.includes('admin')
      ? { authorized: true, isAdmin: true, effectiveRoles: ['admin'], clusterIds: null }
      : {
          authorized: actor.roles.includes('manager'),
          isAdmin: false,
          effectiveRoles: ['manager'],
          clusterIds: actor.clusterIdsByRole?.manager ?? [],
        },
  );
  const log = { warn: vi.fn(), error: vi.fn() };
  const app = express();
  app.use(createRequestIdMiddleware());
  app.use((req, _res, next) => {
    req.log = log;
    next();
  });
  const repository = {
    snapshot: vi.fn(async () => ({
      coreReadAt: day + 'T00:00:00.000Z',
      bookings: [],
      showtimes: [],
    })),
  };
  const createReader = vi.fn(() => async () => []);
  app.use(
    '/api/v1/reports',
    createReportsRouter({
      resolveManagerScope,
      authenticate: () => (req, _res, next) => {
        if (role) req.user = user;
        next();
      },
      authorize:
        (...roles) =>
        (req, _res, next) => {
          if (!req.user) return next(new AppError(401, 'UNAUTHENTICATED', 'Sign in required'));
          if (!req.user.roles.some((r) => roles.includes(r)))
            return next(new AppError(403, 'FORBIDDEN', 'Forbidden'));
          next();
        },
      repository,
      createReader,
      limits: { maxDays: 2, maxBookings: 100, maxBatches: 1, timeoutMs: 5000 },
    }),
  );
  app.use(createErrorMiddleware({ service: 'core', logger: log }));
  return {
    resolveManagerScope,
    get: (path = 'revenue', query = range) =>
      request(app)
        .get('/api/v1/reports/' + path)
        .query(query),
    repository,
    createReader,
    log,
  };
}

it('registers all six projections including overview in the review spec', () => {
  const r = new OpenAPIRegistry();
  r.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerReportsDraft(r);
  const doc = new OpenApiGeneratorV31(r.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Reports', version: 'draft' },
  });
  expect(Object.keys(doc.paths)).toHaveLength(6);
  expect(doc.paths['/api/v1/reports/overview']).toBeDefined();
  expect(
    doc.paths['/api/v1/reports/overview'].get.responses['400'].content['application/json'].schema,
  ).toBeDefined();
});

it('filters all six projections by authenticated manager scope and propagates request ID', async () => {
  const { get, createReader, repository } = harness();
  for (const [name, result] of Object.entries({
    overview: {
      totals: { revenueVnd: 0, sold: 0, occupancyPercent: null },
      daily: [],
      byMovie: [],
      byCinema: [],
    },
    revenue: { total: 0 },
    tickets: { total: 0 },
    occupancy: { total: null },
    'by-movie': { rows: [] },
    'by-cinema': { rows: [] },
  })) {
    const res = await get(name).expect(200);
    expect(res.body.data).toMatchObject(result);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(createReader).toHaveBeenLastCalledWith({ requestId: res.body.meta.requestId });
  }
  expect(repository.snapshot.mock.calls[0][0].scope).toEqual({
    role: 'manager',
    clusterIds: [clusterId],
  });
});

it('allows managers with assigned clusterId, empty assignments, and admins with any clusterId', async () => {
  const assigned = harness('manager', [clusterId]);
  await assigned.get('overview', { ...range, clusterId }).expect(200);

  const emptyManager = harness('manager', []);
  const emptyRes = await emptyManager.get('overview').expect(200);
  expect(emptyRes.body.data.totals).toEqual({ revenueVnd: 0, sold: 0, occupancyPercent: null });
  expect(emptyManager.repository.snapshot.mock.calls[0][0].scope).toEqual({
    role: 'manager',
    clusterIds: [],
  });

  const admin = harness('admin', []);
  await admin.get('overview', { ...range, clusterId: otherClusterId }).expect(200);
  expect(admin.repository.snapshot.mock.calls[0][0].scope).toEqual({ role: 'admin' });
});

it('supports negative net revenue from cross-period refunds across overview, revenue, and breakdowns', async () => {
  const { get, repository, createReader } = harness('admin', []);
  repository.snapshot.mockImplementation(async () => ({
    coreReadAt: day + 'T00:00:00.000Z',
    bookings: [
      { reference: 'CBKREF01', movieId, movieTitle: 'Phim A', cinemaId, cinemaName: 'Rạp 1' },
    ],
    showtimes: [],
  }));
  createReader.mockImplementation(() => async () => [
    {
      bookingReference: 'CBKREF01',
      facts: [
        {
          kind: 'CAPTURE',
          factId: randomUUID(),
          amountVnd: 150000,
          occurredAt: '2026-12-10T10:00:00.000Z',
        },
        {
          kind: 'REFUND',
          factId: randomUUID(),
          amountVnd: 150000,
          occurredAt: day + 'T10:00:00.000Z',
        },
      ],
    },
  ]);

  const overview = await get('overview').expect(200);
  expect(overview.body.data.totals.revenueVnd).toBe(-150000);
  expect(overview.body.data.byMovie[0].revenueVnd).toBe(-150000);
  expect(overview.body.data.byCinema[0].revenueVnd).toBe(-150000);

  const revenue = await get('revenue').expect(200);
  expect(revenue.body.data.total).toBe(-150000);

  const byMovie = await get('by-movie').expect(200);
  expect(byMovie.body.data.rows[0].revenueVnd).toBe(-150000);

  const byCinema = await get('by-cinema').expect(200);
  expect(byCinema.body.data.rows[0].revenueVnd).toBe(-150000);
});

it.each([
  [null, range, 401],
  ['customer', range, 403],
  ['manager', { ...range, clusterId: otherClusterId }, 404],
  ['admin', { ...range, roles: 'admin' }, 400],
  ['manager', { ...range, to: '2026-12-23' }, 400],
  ['admin', { from: '2026-12-22', to: '2026-12-20' }, 400],
  ['admin', { from: '2026-02-30', to: '2026-02-30' }, 400],
  ['admin', { ...range, cinemaId: 'not-a-uuid' }, 400],
  ['admin', { ...range, movieId: 'not-a-uuid' }, 400],
])('rejects %s with %j before I/O', async (role, query, status) => {
  const { get, repository, createReader } = harness(role);
  const response = await get('tickets', query).expect(status);
  if (status === 404) expect(response.body.error.code).toBe('RESOURCE_NOT_FOUND');
  expect(repository.snapshot).not.toHaveBeenCalled();
  expect(createReader).not.toHaveBeenCalled();
});

it('logs safely and does not disclose partial results when Payment or budget fails', async () => {
  const { get, repository, createReader, log } = harness('admin');
  repository.snapshot.mockResolvedValueOnce({
    coreReadAt: day + 'T00:00:00.000Z',
    bookings: [{ reference: 'CBKTEST' }],
    showtimes: [],
  });
  createReader.mockReturnValueOnce(async () => {
    throw new PaymentFactsUnavailable();
  });
  const res = await get().expect(503);
  expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  expect(res.text).not.toContain('sensitive_upstream_secret');
  expect(res.body.data).toBeUndefined();
  expect(log.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(log.warn.mock.calls[0])).not.toContain('sensitive_upstream_secret');

  repository.snapshot.mockRejectedValueOnce(new ReportLimitExceeded());
  const budgetRes = await get('overview').expect(400);
  expect(budgetRes.body.error.code).toBe('INVALID_REQUEST');
  expect(budgetRes.body.data).toBeUndefined();
});

it('keeps bugs and invalid report projections distinct from dependency failures', async () => {
  const { get, repository } = harness('admin');
  repository.snapshot.mockRejectedValueOnce(new TypeError('sensitive_upstream_secret'));
  const res = await get().expect(500);
  expect(res.text).not.toContain('sensitive_upstream_secret');
  repository.snapshot.mockResolvedValueOnce({ bookings: [], showtimes: [], coreReadAt: 'invalid' });
  await get().expect(500);
});
it.each([
  { maxDays: 32 },
  { maxBookings: 5001 },
  { maxBatches: 51 },
  { maxBookings: 101, maxBatches: 1 },
  { timeoutMs: 499 },
  { timeoutMs: 5001 },
])('rejects unsafe report limits %j', (invalid) => {
  expect(
    httpLimits.safeParse({
      maxDays: 31,
      maxBookings: 5000,
      maxBatches: 50,
      timeoutMs: 5000,
      ...invalid,
    }).success,
  ).toBe(false);
});

it('uses only manager assignments with and without a filter for manager A + staff B', async () => {
  const { get, repository, resolveManagerScope, createReader } = harness(
    'manager',
    [clusterId, otherClusterId],
    {
      roles: ['manager', 'staff'],
      clusterIdsByRole: { manager: [clusterId], staff: [otherClusterId] },
    },
  );
  await get('overview').expect(200);
  await get('overview', { ...range, clusterId }).expect(200);
  await get('overview', { ...range, clusterId: otherClusterId }).expect(404);
  expect(repository.snapshot).toHaveBeenCalledTimes(2);
  expect(createReader).toHaveBeenCalledTimes(2);
  for (const [args] of repository.snapshot.mock.calls)
    expect(args.scope).toEqual({ role: 'manager', clusterIds: [clusterId] });
  expect(resolveManagerScope.mock.calls[0][0]).not.toHaveProperty('clusterIds');
});
it('never falls back to the union when role assignments are missing', async () => {
  const { get, repository } = harness('manager', [clusterId], { clusterIdsByRole: undefined });
  await get('overview').expect(200);
  expect(repository.snapshot.mock.calls[0][0].scope.clusterIds).toEqual([]);
  await get('overview', { ...range, clusterId }).expect(404);
});
it('rejects unauthorized or inconsistent scopes before reading bookings', async () => {
  const { get, repository, resolveManagerScope } = harness();
  resolveManagerScope.mockReturnValueOnce({
    authorized: false,
    isAdmin: false,
    effectiveRoles: [],
    clusterIds: [],
  });
  await get().expect(403);
  resolveManagerScope.mockReturnValueOnce({
    authorized: true,
    isAdmin: true,
    effectiveRoles: ['admin'],
    clusterIds: null,
  });
  await get().expect(403);
  expect(repository.snapshot).not.toHaveBeenCalled();
});

it.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'limits SQL results and Payment references to manager A even when the same user staffs B',
  async () =>
    withReportsDatabase(async (db) => {
      const { a, b } = await seedReportBookings(db);
      const { get, repository, createReader } = harness('manager', [a.cluster, b.cluster], {
        roles: ['manager', 'staff'],
        clusterIdsByRole: { manager: [a.cluster], staff: [b.cluster] },
      });
      repository.snapshot.mockImplementation(reportRepository(db).snapshot);
      const readFacts = vi.fn(async ({ bookingReferences }) =>
        bookingReferences.map((bookingReference) => ({ bookingReference, facts: [] })),
      );
      createReader.mockReturnValue(readFacts);
      for (const query of [range, { ...range, clusterId: a.cluster }]) {
        const res = await get('by-cinema', query).expect(200);
        expect(res.body.data.rows.map((row) => row.id)).toEqual([a.cinema]);
      }
      await get('by-cinema', { ...range, clusterId: b.cluster }).expect(404);
      await get('by-cinema', { ...range, cinemaId: b.cinema }).expect(404);
      expect(readFacts.mock.calls.map(([body]) => body.bookingReferences)).toEqual([
        [a.reference],
        [a.reference],
      ]);
    }),
  20000,
);
