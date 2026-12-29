import { randomUUID } from 'node:crypto';
import express from 'express';
import { SignJWT, generateKeyPair } from 'jose';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAuthMiddlewares } from '../src/middlewares/auth.js';
import {
  DEFERRED_INTEGRATION_BLOCKERS,
  createReportsIntegrationContext,
  loadCoreRuntimeEntrypointOptions,
  mountCoreProtectedFeatureRouters,
} from '../src/shared/runtime-assembly.js';

let authKeyPair;
const CLUSTER_A = '10000000-0000-4000-8000-000000000001';
const CLUSTER_B = '10000000-0000-4000-8000-000000000002';
const CINEMA_B = '20000000-0000-4000-8000-000000000002';
const SHOWTIME_B = '30000000-0000-4000-8000-000000000002';

beforeAll(async () => {
  authKeyPair = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
});

async function signAccessJwt({ sub, sid, roles }) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: 'cinebook-core',
    aud: 'cinebook-web',
    sub,
    sid,
    jti: randomUUID(),
    roles,
    iat: now,
    nbf: now - 5,
    exp: now + 900,
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: 'm08-k1' })
    .sign(authKeyPair.privateKey);
}

function createPrincipalDbStub({ roles, clusterIds = [], assignments = null }) {
  const db = (table) => {
    const state = { table, where: {} };
    const getRows = () => {
      if (state.table === 'user_roles') return roles.map((code) => ({ code }));
      if (state.table === 'user_cluster_assignments') {
        if (Array.isArray(assignments)) {
          return assignments.filter((row) => row.active !== false);
        }
        return clusterIds.map((id) => ({
          cluster_id: id,
          assignment_role: roles[0],
          active: true,
        }));
      }
      return [];
    };
    const chain = {
      where(condOrCol, val) {
        if (typeof condOrCol === 'string') state.where[condOrCol] = val;
        else if (condOrCol && typeof condOrCol === 'object') Object.assign(state.where, condOrCol);
        return chain;
      },
      whereNot() {
        return chain;
      },
      whereIn() {
        return chain;
      },
      leftJoin() {
        return chain;
      },
      join() {
        return chain;
      },
      groupBy() {
        return chain;
      },
      limit() {
        return chain;
      },
      select() {
        return chain;
      },
      orderBy() {
        return chain;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(getRows()).then(onFulfilled, onRejected);
      },
      async first() {
        if (state.table === 'users') {
          return {
            id: state.where.id,
            email: 'actor@example.test',
            full_name: 'Actor',
            status: 'ACTIVE',
            email_verified_at: new Date(),
          };
        }
        if (state.table === 'refresh_token_families') {
          return { id: state.where.id, revoked_at: null, reuse_detected_at: null };
        }
        if (state.table === 'showtimes') {
          return { id: SHOWTIME_B, cinema_id: CINEMA_B, cluster_id: CLUSTER_B };
        }
        if (state.table === 'cinemas') {
          return state.where.id === CINEMA_B ? { cluster_id: CLUSTER_B } : null;
        }
        return null;
      },
    };
    return chain;
  };
  const origFactory = db;
  const wrappedDb = (table) => {
    const c = origFactory(table);
    const origWhereIn = c.whereIn.bind(c);
    c.whereIn = (col, vals) => {
      wrappedDb.capturedClusterFilters.push({ table, col, vals });
      return origWhereIn(col, vals);
    };
    return c;
  };
  wrappedDb.capturedClusterFilters = [];
  wrappedDb.raw = async (sql) => {
    if (typeof sql === 'string' && sql.includes('statement_timestamp')) {
      return { rows: [{ sampled: new Date('2026-12-26T00:00:00.000Z') }] };
    }
    return [{ '?column?': 1 }];
  };
  wrappedDb.transaction = async (fn) => fn(wrappedDb);
  return wrappedDb;
}

describe('M06.7 & M08 guarded integration, RBAC & Reports readiness', () => {
  it('mounts TV2 Admin and TV3 Protected routes behind real M07 RBAC and cluster scope', async () => {
    const customerDb = createPrincipalDbStub({ roles: ['customer'], clusterIds: [] });
    const app = createApp({
      database: customerDb,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm08-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
    });

    const customerJwt = await signAccessJwt({
      sub: '40000000-0000-4000-8000-000000000001',
      sid: '50000000-0000-4000-8000-000000000001',
      roles: ['customer'],
    });

    // Unauthenticated callers fail closed 401
    expect((await request(app).get('/api/v1/admin/cinema-clusters')).status).toBe(401);
    expect((await request(app).post('/api/v1/admin/movies').send({})).status).toBe(401);
    expect((await request(app).get('/api/v1/manager/showtimes')).status).toBe(401);

    // Non-admin customer receives 403 FORBIDDEN across TV2 and TV3 admin/manager endpoints
    for (const reqCall of [
      request(app)
        .get('/api/v1/admin/cinema-clusters')
        .set('Authorization', `Bearer ${customerJwt}`),
      request(app)
        .post('/api/v1/admin/movies')
        .set('Authorization', `Bearer ${customerJwt}`)
        .send({}),
      request(app)
        .post('/api/v1/admin/genres')
        .set('Authorization', `Bearer ${customerJwt}`)
        .send({}),
      request(app).get('/api/v1/admin/pricing-rules').set('Authorization', `Bearer ${customerJwt}`),
      request(app)
        .post('/api/v1/admin/combos')
        .set('Authorization', `Bearer ${customerJwt}`)
        .send({}),
      request(app).get('/api/v1/manager/showtimes').set('Authorization', `Bearer ${customerJwt}`),
    ]) {
      const res = await reqCall;
      expect(res.status).toBe(403);
      expect(res.headers['cache-control']).toBe('no-store');
    }

    // Manager scoped to CLUSTER_A attempting CLUSTER_B showtime gets 404 anti-IDOR
    const managerDb = createPrincipalDbStub({ roles: ['manager'], clusterIds: [CLUSTER_A] });
    const managerApp = createApp({
      database: managerDb,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm08-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
    });
    const managerJwt = await signAccessJwt({
      sub: '40000000-0000-4000-8000-000000000002',
      sid: '50000000-0000-4000-8000-000000000002',
      roles: ['manager'],
    });
    const outOfScope = await request(managerApp)
      .get(`/api/v1/manager/showtimes/${SHOWTIME_B}`)
      .set('Authorization', `Bearer ${managerJwt}`);
    expect(outOfScope.status).toBe(404);
    expect(outOfScope.body.error.code).toBe('RESOURCE_NOT_FOUND');

    // Deferred unready S2S webhook remains unmounted unless internalRouter is explicitly passed
    const unmountedWebhook = await request(managerApp).post('/internal/payment-events').send({});
    expect(unmountedWebhook.status).toBe(404);
    expect(DEFERRED_INTEGRATION_BLOCKERS['M065-D09-01']).toBeTruthy();
    expect(DEFERRED_INTEGRATION_BLOCKERS['M065-PAY-01']).toBeTruthy();
  });

  it('wires M08 Reports RBAC guards and Payment Facts batch client boundary', async () => {
    const db = createPrincipalDbStub({ roles: ['manager'], clusterIds: [CLUSTER_A] });
    const authMiddlewares = createAuthMiddlewares({
      database: db,
      publicKey: authKeyPair.publicKey,
    });

    expect(() =>
      createReportsIntegrationContext({ authMiddlewares, paymentFactsClient: {} }),
    ).toThrow(TypeError);

    const ctx = createReportsIntegrationContext({
      authMiddlewares,
      paymentFactsClient: { getPaymentFactsBatch: async () => ({ items: [] }) },
    });

    const app = express();
    app.get(
      '/api/v1/reports/overview',
      ...ctx.createReportGuards((req) => ({
        clusterId: req.query.clusterId ? String(req.query.clusterId) : null,
      })),
      (req, res) => res.json({ data: { scopeClusterId: req.scope?.clusterId ?? null } }),
    );

    const managerJwt = await signAccessJwt({
      sub: '40000000-0000-4000-8000-000000000002',
      sid: '50000000-0000-4000-8000-000000000002',
      roles: ['manager'],
    });
    const inCluster = await request(app)
      .get(`/api/v1/reports/overview?clusterId=${CLUSTER_A}`)
      .set('Authorization', `Bearer ${managerJwt}`);
    expect(inCluster.status).toBe(200);
    expect(inCluster.body.data.scopeClusterId).toBe(CLUSTER_A);

    const crossCluster = await request(app)
      .get(`/api/v1/reports/overview?clusterId=${CLUSTER_B}`)
      .set('Authorization', `Bearer ${managerJwt}`);
    expect(crossCluster.status).toBe(404);
  });

  it('fails closed on deferred blockers and incomplete entrypoint/feature secrets', async () => {
    const app = express();
    const authMiddlewares = createAuthMiddlewares({
      database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
      publicKey: authKeyPair.publicKey,
    });
    const fakeAuthModule = { middlewares: authMiddlewares };

    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: fakeAuthModule,
        featureConfig: { enableDeferredNotificationDispatch: true },
      }),
    ).toThrow(/M065-D09-01/);

    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: fakeAuthModule,
        featureConfig: { enableDeferredPaymentWebhooks: true },
      }),
    ).toThrow(/M065-PAY-01/);

    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: fakeAuthModule,
        featureConfig: { seatReservations: { enabled: true } },
      }),
    ).toThrow(/holdSecret/);

    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: fakeAuthModule,
        featureConfig: { bookingTickets: { enabled: true } },
      }),
    ).toThrow(/qrSecrets/);

    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: fakeAuthModule,
        featureConfig: { adminBookings: { enabled: true } },
      }),
    ).toThrow(/refundService or paymentClient/);

    await expect(
      loadCoreRuntimeEntrypointOptions({ ENABLE_DEFERRED_NOTIFICATION_DISPATCH: 'true' }),
    ).rejects.toThrow(/M065-D09-01/);
    await expect(
      loadCoreRuntimeEntrypointOptions({ ENABLE_DEFERRED_PAYMENT_WEBHOOKS: '1' }),
    ).rejects.toThrow(/M065-PAY-01/);
    await expect(loadCoreRuntimeEntrypointOptions({ ENABLE_CORE_AUTH: 'true' })).rejects.toThrow();
    await expect(
      loadCoreRuntimeEntrypointOptions({ JWT_ACCESS_KEY_ID: 'partial-only' }),
    ).rejects.toThrow();
    await expect(
      loadCoreRuntimeEntrypointOptions({ ENABLE_TV4_SEAT_RESERVATIONS: 'true' }),
    ).rejects.toThrow();

    const defaultOpts = await loadCoreRuntimeEntrypointOptions({});
    expect(defaultOpts.authConfig).toBeUndefined();
    expect(defaultOpts.featureConfig).toEqual({});
  });

  it('validates optional TICKET_QR_SECRET_V2 on startup (M067-L01: absent, valid, invalid)', async () => {
    const stubAuthLoader = async () => ({ keyId: 'auth-k1' });
    const v1 = 'qr-secret-v1-at-least-32-characters-long';
    const v2 = 'qr-secret-v2-at-least-32-characters-long';

    // V2 absent -> succeeds with only version 1
    const withoutV2 = await loadCoreRuntimeEntrypointOptions(
      {
        ENABLE_TV4_BOOKING_TICKETS: 'true',
        TICKET_QR_SECRET_V1: v1,
      },
      undefined,
      { loadAuthConfigFn: stubAuthLoader },
    );
    expect(withoutV2.featureConfig.bookingTickets).toEqual({ qrSecrets: { 1: v1 } });

    // V2 valid -> succeeds with both version 1 and 2
    const withValidV2 = await loadCoreRuntimeEntrypointOptions(
      {
        ENABLE_TV4_BOOKING_TICKETS: 'true',
        TICKET_QR_SECRET_V1: v1,
        TICKET_QR_SECRET_V2: v2,
      },
      undefined,
      { loadAuthConfigFn: stubAuthLoader },
    );
    expect(withValidV2.featureConfig.bookingTickets).toEqual({ qrSecrets: { 1: v1, 2: v2 } });

    // V2 invalid (empty, short <16 failing canonical resolveQrSecret, and 16..31 chars <32) -> rejected
    for (const badV2 of ['', '   ', 'too-short', '16-chars-only-ok']) {
      await expect(
        loadCoreRuntimeEntrypointOptions(
          {
            ENABLE_TV4_BOOKING_TICKETS: 'true',
            TICKET_QR_SECRET_V1: v1,
            TICKET_QR_SECRET_V2: badV2,
          },
          undefined,
          { loadAuthConfigFn: stubAuthLoader },
        ),
      ).rejects.toThrow();
    }

    // mountCoreProtectedFeatureRouters also enforces canonical resolveQrSecret for all configured keys
    const app = express();
    const authMiddlewares = createAuthMiddlewares({
      database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
      publicKey: authKeyPair.publicKey,
    });
    expect(() =>
      mountCoreProtectedFeatureRouters({
        app,
        database: createPrincipalDbStub({ roles: ['admin'], clusterIds: [] }),
        authModule: { middlewares: authMiddlewares },
        featureConfig: { bookingTickets: { qrSecrets: { 1: v1, 2: 'too-short' } } },
      }),
    ).toThrow(/QR secret for version 2 is unavailable/);
  });

  it('prevents cross-role cluster privilege escalation for Manager@A + Staff@B across Showtimes and Reports Integration Context', async () => {
    const dualDb = createPrincipalDbStub({
      roles: ['manager', 'staff'],
      assignments: [
        { cluster_id: CLUSTER_A, assignment_role: 'manager', active: true },
        { cluster_id: CLUSTER_B, assignment_role: 'staff', active: true },
      ],
    });
    const app = createApp({
      database: dualDb,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm08-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
    });
    const dualJwt = await signAccessJwt({
      sub: '40000000-0000-4000-8000-000000000099',
      sid: '50000000-0000-4000-8000-000000000099',
      roles: ['manager', 'staff'],
    });

    // Manager@A + Staff@B cannot access CLUSTER_B showtime route (404, not 200)
    const crossClusterShowtime = await request(app)
      .get(`/api/v1/manager/showtimes/${SHOWTIME_B}`)
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(crossClusterShowtime.status).toBe(404);
    expect(crossClusterShowtime.body.error.code).toBe('RESOURCE_NOT_FOUND');

    // Reports Integration Context exposes role-specific Manager scope [CLUSTER_A] only
    const authMiddlewares = createAuthMiddlewares({
      database: dualDb,
      publicKey: authKeyPair.publicKey,
    });
    const reportsCtx = createReportsIntegrationContext({
      authMiddlewares,
      paymentFactsClient: { getPaymentFactsBatch: async () => [] },
    });
    const reportsApp = express();
    reportsApp.get(
      '/api/v1/reports/overview',
      ...reportsCtx.createReportGuards((req) =>
        req.query.clusterId ? { clusterId: String(req.query.clusterId) } : null,
      ),
      (req, res) => {
        const managerScope = reportsCtx.resolveManagerScope(req.user);
        res.json({ data: managerScope });
      },
    );
    reportsApp.get(
      '/api/v1/reports/overview-unfiltered',
      authMiddlewares.authenticate(),
      authMiddlewares.authorize('manager', 'admin'),
      (req, res) => {
        const managerScope = reportsCtx.resolveManagerScope(req.user);
        res.json({ data: managerScope });
      },
    );

    const reportCrossCluster = await request(reportsApp)
      .get(`/api/v1/reports/overview?clusterId=${CLUSTER_B}`)
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(reportCrossCluster.status).toBe(404);

    const reportUnfiltered = await request(reportsApp)
      .get('/api/v1/reports/overview-unfiltered')
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(reportUnfiltered.status).toBe(200);
    expect(reportUnfiltered.body.data.clusterIds).toEqual([CLUSTER_A]);
    expect(reportUnfiltered.body.data.isAdmin).toBe(false);

    // Actual mounted /api/v1/reports/overview via createApp + resolveManagerScope + reportRepository
    const mountedReportsApp = createApp({
      database: dualDb,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm08-k1',
        webOrigin: 'http://localhost:5173',
        rateLimitMiddleware: false,
      },
      featureConfig: {
        reportsPaymentFactsClient: {
          getPaymentFactsBatch: async ({ bookingReferences }) =>
            bookingReferences.map((bookingReference) => ({ bookingReference, facts: [] })),
        },
        reports: { maxDays: 31, maxBookings: 5000, maxBatches: 50, timeoutMs: 3000 },
      },
    });
    expect(mountedReportsApp.locals.coreFeatureAssembly.mounted).toContain('tv5-reports');

    const mountedCross = await request(mountedReportsApp)
      .get(`/api/v1/reports/overview?from=2026-12-01&to=2026-12-10&clusterId=${CLUSTER_B}`)
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(mountedCross.status).toBe(404);

    dualDb.capturedClusterFilters.length = 0;
    const mountedUnfiltered = await request(mountedReportsApp)
      .get('/api/v1/reports/overview?from=2026-12-01&to=2026-12-10')
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(mountedUnfiltered.status).toBe(200);
    expect(
      dualDb.capturedClusterFilters.every(
        (entry) =>
          entry.col === 'c.cluster_id' && entry.vals.length === 1 && entry.vals[0] === CLUSTER_A,
      ),
    ).toBe(true);
    expect(dualDb.capturedClusterFilters.length).toBeGreaterThanOrEqual(2);
  });
});
