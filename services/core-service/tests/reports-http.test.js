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
const clusterId = randomUUID();
const range = { from: day, to: day };
function harness(role = 'manager') {
  const user = {
    id: randomUUID(),
    sessionId: randomUUID(),
    roles: [role],
    clusterIds: [clusterId],
  };
  const app = express();
  app.use(createRequestIdMiddleware());
  const repository = {
    snapshot: vi.fn(async () => ({ coreReadAt: day + 'T00:00:00Z', bookings: [], showtimes: [] })),
  };
  const createReader = vi.fn(() => async () => []);
  app.use(
    '/api/v1/reports',
    createReportsRouter({
      authenticate: (req, res, next) => {
        if (role) req.user = user;
        next();
      },
      repository,
      createReader,
      limits: { maxDays: 2, maxBookings: 100, maxBatches: 1, timeoutMs: 5000 },
    }),
  );
  app.use(createErrorMiddleware({ service: 'core', logger: { error: vi.fn(), warn: vi.fn() } }));
  return {
    get: (path = 'revenue', query = range) =>
      request(app)
        .get('/api/v1/reports/' + path)
        .query(query),
    repository,
    createReader,
  };
}
it('registers all five projections in the review spec', () => {
  const r = new OpenAPIRegistry();
  r.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' });
  registerReportsDraft(r);
  const doc = new OpenApiGeneratorV31(r.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Reports', version: 'draft' },
  });
  expect(Object.keys(doc.paths)).toHaveLength(5);
});
it('filters by the authenticated manager and propagates the request ID', async () => {
  const { get, createReader, repository } = harness();
  for (const [name, result] of Object.entries({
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
it.each([
  [null, range, 401],
  ['customer', range, 403],
  ['manager', { ...range, clusterId: randomUUID() }, 404],
  ['admin', { ...range, roles: 'admin' }, 400],
  ['manager', { ...range, to: '2026-12-23' }, 400],
])('rejects %s with %j before I/O', async (role, query, status) => {
  const { get, repository, createReader } = harness(role);
  await get('tickets', query).expect(status);
  expect(repository.snapshot).not.toHaveBeenCalled();
  expect(createReader).not.toHaveBeenCalled();
});
it('does not disclose a partial result when Payment is unavailable', async () => {
  const { get, repository, createReader } = harness('admin');
  repository.snapshot.mockResolvedValueOnce({
    bookings: [{ reference: 'CBKTEST' }],
    showtimes: [],
  });
  createReader.mockReturnValueOnce(async () => {
    throw Error('sensitive');
  });
  const res = await get().expect(503);
  expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  expect(res.text).not.toContain('sensitive');
  expect(res.body.data).toBeUndefined();
});
