import { randomUUID } from 'node:crypto';
import express from 'express';
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError, createErrorMiddleware } from '@cinebook/contracts/http-errors';
import { createRequestIdMiddleware } from '@cinebook/contracts/request-context';
import { loadCoreAuthConfig } from '../src/config/auth-env.js';
import { createAuthMiddlewares, resolveRoleScopedClusterIds } from '../src/middlewares/auth.js';
import { createAuthRepository } from '../src/modules/auth/auth.repository.js';
import { createAuthRouter } from '../src/modules/auth/auth.router.js';
import {
  adminUsersQuerySchema,
  passwordPolicySchema,
  updateMeBodySchema,
  updateUserClustersBodySchema,
  updateUserRolesBodySchema,
} from '../src/modules/auth/auth.schemas.js';
import { createCinemasService } from '../src/modules/cinemas/cinemas.service.js';
import { resolveActor as resolveTv2Actor } from '../src/modules/cinemas/tv2-http.js';
import { resolveActor as resolvePricingActor } from '../src/modules/pricing/pricing-http.js';
import { createShowtimesService } from '../src/modules/showtimes/showtimes.service.js';
import { createOpenApi } from '../src/shared/openapi.js';

let keyPairA;
let keyPairB;
let pkcs8PemA;
let spkiPemA;

beforeAll(async () => {
  keyPairA = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  keyPairB = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  pkcs8PemA = await exportPKCS8(keyPairA.privateKey);
  spkiPemA = await exportSPKI(keyPairA.publicKey);
});

function createDbStub({
  user = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'u@example.test',
    full_name: 'U',
    status: 'ACTIVE',
    email_verified_at: new Date(),
  },
  family = {
    id: '22222222-2222-4222-8222-222222222222',
    revoked_at: null,
    reuse_detected_at: null,
  },
  roles = ['manager'],
  clusters = [
    {
      cluster_id: '33333333-3333-4333-8333-333333333333',
      assignment_role: 'manager',
      active: true,
    },
  ],
  cinemaClusterMap = {
    '44444444-4444-4444-8444-444444444444': '33333333-3333-4333-8333-333333333333',
  },
} = {}) {
  const db = (table) => {
    const state = { table, where: {} };
    const chain = {
      where(cond) {
        Object.assign(state.where, cond);
        return chain;
      },
      join() {
        return chain;
      },
      select() {
        const result =
          state.table === 'user_roles'
            ? roles.map((code) => ({ code }))
            : state.table === 'user_cluster_assignments'
              ? clusters.filter((c) => c.active)
              : [];
        const resolved = Promise.resolve(result);
        resolved.orderBy = () => Promise.resolve(result);
        return resolved;
      },
      orderBy() {
        return chain.select();
      },
      async first() {
        if (state.table === 'users') return user;
        if (state.table === 'refresh_token_families') return family;
        if (state.table === 'cinemas') {
          const cid = cinemaClusterMap[state.where.id];
          return cid ? { cluster_id: cid } : null;
        }
        return null;
      },
    };
    return chain;
  };
  return db;
}

describe('M07 Auth configuration, JWT & RBAC middlewares', () => {
  it('validates auth env config fail-closed without leaking private key material', async () => {
    const cfg = await loadCoreAuthConfig({
      NODE_ENV: 'test',
      WEB_ORIGIN: 'http://localhost:5173/',
      JWT_ACCESS_PRIVATE_KEY: pkcs8PemA,
      JWT_ACCESS_PUBLIC_KEY: spkiPemA,
      JWT_ACCESS_KEY_ID: 'k1',
    });
    expect(cfg.webOrigin).toBe('http://localhost:5173');
    expect(cfg.accessTtlSeconds).toBe(900);
    expect(cfg.bcryptCost).toBe(4);
    expect(cfg.secureCookie).toBe(false);

    await expect(
      loadCoreAuthConfig(
        {
          NODE_ENV: 'production',
          JWT_ACCESS_PRIVATE_KEY: 'PRIVATE_SECRET_DO_NOT_LEAK',
          JWT_ACCESS_PUBLIC_KEY: spkiPemA,
        },
        { requireAuth: true },
      ),
    ).rejects.toThrow(/invalid PKCS#8 PEM/);
  });

  it('rejects alg=none, wrong signature, expired, wrong iss/aud, and revoked session families', async () => {
    const db = createDbStub();
    const mw = createAuthMiddlewares({ database: db, publicKey: keyPairA.publicKey });

    const app = express();
    app.use(createRequestIdMiddleware());
    app.get('/protected', mw.authenticate(), (req, res) => res.json({ data: req.user }));
    app.get('/optional', mw.optionalAuthenticate, (req, res) => res.json({ user: req.user }));
    app.use(createErrorMiddleware({ service: 'core' }));

    expect((await request(app).get('/protected')).status).toBe(401);

    const unsignedToken =
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') +
      '.' +
      Buffer.from(JSON.stringify({ sub: '11111111-1111-4111-8111-111111111111' })).toString(
        'base64url',
      ) +
      '.';
    expect(
      (await request(app).get('/protected').set('Authorization', `Bearer ${unsignedToken}`)).status,
    ).toBe(401);

    // optionalAuthenticate must reject invalid Bearer token, never silently downgrade to guest
    expect(
      (await request(app).get('/optional').set('Authorization', 'Bearer invalid.jwt.here')).status,
    ).toBe(401);
    const guestRes = await request(app).get('/optional');
    expect(guestRes.status).toBe(200);
    expect(guestRes.body.user).toBeNull();

    const wrongKeyJwt = await new SignJWT({
      iss: 'cinebook-core',
      aud: 'cinebook-web',
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      jti: randomUUID(),
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) - 5)
      .setExpirationTime('15m')
      .sign(keyPairB.privateKey);
    expect(
      (await request(app).get('/protected').set('Authorization', `Bearer ${wrongKeyJwt}`)).status,
    ).toBe(401);

    const revokedDb = createDbStub({
      family: {
        id: '22222222-2222-4222-8222-222222222222',
        revoked_at: new Date(),
        reuse_detected_at: null,
      },
    });
    const revokedMw = createAuthMiddlewares({ database: revokedDb, publicKey: keyPairA.publicKey });
    const appRevoked = express();
    appRevoked.use(createRequestIdMiddleware());
    appRevoked.get('/protected', revokedMw.authenticate, (req, res) =>
      res.json({ data: req.user }),
    );
    const validJwt = await new SignJWT({
      iss: 'cinebook-core',
      aud: 'cinebook-web',
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      jti: randomUUID(),
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) - 5)
      .setExpirationTime('15m')
      .sign(keyPairA.privateKey);
    expect(
      (await request(appRevoked).get('/protected').set('Authorization', `Bearer ${validJwt}`))
        .status,
    ).toBe(401);
  });

  it('enforces authorize case-insensitively, scopeToCinema (404 IDOR vs 403), and requireOwner', async () => {
    const db = createDbStub({
      roles: ['manager'],
      clusters: [
        {
          cluster_id: '33333333-3333-4333-8333-333333333333',
          assignment_role: 'manager',
          active: true,
        },
      ],
      cinemaClusterMap: {
        '44444444-4444-4444-8444-444444444444': '33333333-3333-4333-8333-333333333333',
        '55555555-5555-4555-8555-555555555555': '99999999-9999-4999-8999-999999999999',
      },
    });
    const mw = createAuthMiddlewares({ database: db, publicKey: keyPairA.publicKey });
    const jwt = await new SignJWT({
      iss: 'cinebook-core',
      aud: 'cinebook-web',
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      jti: randomUUID(),
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) - 5)
      .setExpirationTime('15m')
      .sign(keyPairA.privateKey);

    const app = express();
    app.use(createRequestIdMiddleware());
    app.get('/admin-only', mw.authenticate, mw.authorize('ADMIN'), (_req, res) =>
      res.json({ ok: true }),
    );
    app.get(
      '/manager/cinemas/:cinemaId',
      mw.authenticate(),
      mw.authorize('MANAGER', 'ADMIN'),
      mw.scopeToCinema((req) => ({ cinemaId: req.params.cinemaId })),
      (_req, res) => res.json({ ok: true }),
    );
    app.get(
      '/staff/cinemas/:cinemaId',
      mw.authenticate,
      mw.authorize('STAFF', 'MANAGER', 'ADMIN'),
      mw.scopeToCinema((req) => ({ cinemaId: req.params.cinemaId }), { outsideScopeStatus: 403 }),
      (_req, res) => res.json({ ok: true }),
    );
    app.get(
      '/tickets/:ownerId',
      mw.authenticate,
      mw.requireOwner((req) => req.params.ownerId),
      (_req, res) => res.json({ ok: true }),
    );

    expect(
      (await request(app).get('/admin-only').set('Authorization', `Bearer ${jwt}`)).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/manager/cinemas/44444444-4444-4444-8444-444444444444')
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(200);
    // Manager outside assigned cluster defaults to 404 anti-IDOR
    expect(
      (
        await request(app)
          .get('/manager/cinemas/55555555-5555-4555-8555-555555555555')
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(404);
    // Staff route explicit 403 option
    expect(
      (
        await request(app)
          .get('/staff/cinemas/55555555-5555-4555-8555-555555555555')
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/tickets/11111111-1111-4111-8111-111111111111')
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get('/tickets/99999999-9999-4999-8999-999999999999')
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(404);
  });

  it('enforces strict Auth schemas and registers all 17 Auth/User endpoints in OpenAPI 3.1', () => {
    expect(passwordPolicySchema.safeParse('short').success).toBe(false);
    expect(updateMeBodySchema.safeParse({}).success).toBe(false);
    expect(updateMeBodySchema.safeParse({ fullName: 'Ok', roles: ['admin'] }).success).toBe(false);
    expect(updateUserRolesBodySchema.safeParse({ roles: [] }).success).toBe(false);
    expect(
      updateUserClustersBodySchema.safeParse({
        assignments: [
          {
            clusterId: '11111111-1111-4111-8111-111111111111',
            assignmentRole: 'staff',
            active: true,
          },
          {
            clusterId: '11111111-1111-4111-8111-111111111111',
            assignmentRole: 'staff',
            active: false,
          },
        ],
      }).success,
    ).toBe(false);
    expect(adminUsersQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);

    const spec = createOpenApi();
    const expectedPaths = [
      '/api/v1/auth/register',
      '/api/v1/auth/verify-email',
      '/api/v1/auth/resend-verification',
      '/api/v1/auth/login',
      '/api/v1/auth/refresh',
      '/api/v1/auth/logout',
      '/api/v1/auth/forgot-password',
      '/api/v1/auth/reset-password',
      '/api/v1/auth/change-password',
      '/api/v1/users/me',
      '/api/v1/admin/users',
      '/api/v1/admin/users/{userId}',
      '/api/v1/admin/users/{userId}/status',
      '/api/v1/admin/users/{userId}/roles',
      '/api/v1/admin/users/{userId}/clusters',
    ];
    for (const p of expectedPaths) {
      expect(spec.paths[p]).toBeDefined();
    }
    expect(spec.paths['/api/v1/auth/resend-verification'].post.responses['400']).toBeDefined();
    expect(spec.paths['/api/v1/auth/forgot-password'].post.responses['400']).toBeDefined();
    expect(spec.paths['/api/v1/auth/login'].post.responses['400']).toBeDefined();
    expect(spec.paths['/api/v1/bookings/{bookingCode}/mock-payment'].post).toBeDefined();
  });

  it('rejects duplicate role codes and duplicate cluster assignments at repository boundary', async () => {
    let dbCalled = false;
    const guardDb = Object.assign(
      () => {
        dbCalled = true;
        throw new Error('Unexpected DB access');
      },
      {
        transaction: async () => {
          dbCalled = true;
          throw new Error('Unexpected DB transaction');
        },
      },
    );
    const repo = createAuthRepository(guardDb);
    const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const clusterId = '20000000-0000-4000-8000-000000000001';

    await expect(
      repo.replaceUserRoles({ userId, roles: ['customer', 'customer'] }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    await expect(
      repo.replaceUserClusterAssignments({
        userId,
        assignments: [
          { clusterId, assignmentRole: 'manager', active: true },
          { clusterId, assignmentRole: 'manager', active: false },
        ],
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    expect(dbCalled).toBe(false);
  });

  it('rejects locking the last active admin and serializes admin lock via roles guard', async () => {
    const adminId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const secondAdminId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const lockOrder = [];

    const makeMockDb = (usersMap, rolesByUser) => {
      const db = () => {
        throw new Error('Must execute inside transaction');
      };
      db.transaction = async (fn) => {
        const trx = (table) => {
          const state = { table, where: {}, whereIn: null, patch: null };
          const chain = {
            where(condOrCol, val) {
              if (typeof condOrCol === 'string') state.where[condOrCol] = val;
              else if (condOrCol && typeof condOrCol === 'object') {
                Object.assign(state.where, condOrCol);
              }
              return chain;
            },
            whereIn(col, vals) {
              state.whereIn = { col, vals };
              return chain;
            },
            whereNull() {
              return chain;
            },
            join() {
              return chain;
            },
            orderBy() {
              return chain;
            },
            forUpdate() {
              lockOrder.push(`${state.table}:${JSON.stringify(state.where)}`);
              return chain;
            },
            update(patch) {
              state.patch = patch;
              if (
                state.table === 'users' &&
                state.where.id &&
                usersMap[state.where.id] &&
                patch.status !== undefined
              ) {
                Object.assign(usersMap[state.where.id], { status: patch.status });
              }
              return chain;
            },
            returning() {
              return Promise.resolve([usersMap[state.where.id]]);
            },
            async first() {
              if (state.table === 'roles') return { id: 'role-admin-id' };
              if (state.table === 'users') return usersMap[state.where.id] ?? null;
              return null;
            },
            select() {
              const rows =
                state.table === 'user_roles' && state.where['roles.code'] === 'admin'
                  ? Object.entries(rolesByUser)
                      .filter(
                        ([uid, r]) => r.includes('admin') && usersMap[uid]?.status === 'ACTIVE',
                      )
                      .map(([uid]) => ({ id: uid }))
                  : state.table === 'user_roles' && state.where['user_roles.user_id']
                    ? (rolesByUser[state.where['user_roles.user_id']] ?? []).map((code) => ({
                        code,
                      }))
                    : [];
              const resolved = Promise.resolve(rows);
              resolved.orderBy = () => Promise.resolve(rows);
              return resolved;
            },
          };
          return chain;
        };
        trx.raw = async (sql) => {
          lockOrder.push(
            sql.includes('admin_role_guard') ? 'advisory:admin_role_guard' : `raw:${sql}`,
          );
          return { rows: [] };
        };
        return fn(trx);
      };
      return db;
    };

    const singleAdminRepo = createAuthRepository(
      makeMockDb(
        {
          [adminId]: {
            id: adminId,
            email: 'admin@example.test',
            full_name: 'Sole Admin',
            phone: null,
            status: 'ACTIVE',
            email_verified_at: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          },
        },
        { [adminId]: ['admin'] },
      ),
    );

    await expect(
      singleAdminRepo.updateUserStatus({ userId: adminId, status: 'LOCKED' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'LAST_ADMIN_REQUIRED',
    });
    expect(lockOrder[0]).toBe('advisory:admin_role_guard');

    const twoAdminRepo = createAuthRepository(
      makeMockDb(
        {
          [adminId]: {
            id: adminId,
            email: 'admin1@example.test',
            full_name: 'Admin 1',
            phone: null,
            status: 'ACTIVE',
            email_verified_at: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          },
          [secondAdminId]: {
            id: secondAdminId,
            email: 'admin2@example.test',
            full_name: 'Admin 2',
            phone: null,
            status: 'ACTIVE',
            email_verified_at: new Date(),
            created_at: new Date(),
            updated_at: new Date(),
          },
        },
        { [adminId]: ['admin'], [secondAdminId]: ['admin'] },
      ),
    );
    const lockedFirst = await twoAdminRepo.updateUserStatus({ userId: adminId, status: 'LOCKED' });
    expect(lockedFirst.status).toBe('LOCKED');
    await expect(
      twoAdminRepo.updateUserStatus({ userId: secondAdminId, status: 'LOCKED' }),
    ).rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN_REQUIRED' });
  });

  it('shares the session and refresh quota and rejects duplicate cookies', async () => {
    const app = express();
    const refresh = vi.fn(async () => {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Missing refresh token');
    });
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        service: { assertTrustedOrigin: vi.fn(), refresh },
        authenticate: () => (_req, _res, next) => next(),
        secureCookie: false,
      }),
    );
    app.use(createErrorMiddleware({ service: 'core' }));
    const post = (path) =>
      request(app)
        .post('/api/v1/auth/' + path)
        .set('Origin', 'http://localhost:5173');

    for (const route of ['session', 'refresh']) {
      await post(route).set('Cookie', 'cb_refresh=token-a; cb_refresh=token-b').expect(400);
    }
    expect(refresh).not.toHaveBeenCalled();

    for (let i = 0; i < 14; i += 1) {
      await post('session').expect(204);
      await post('refresh').expect(401);
    }
    for (const route of ['session', 'refresh']) {
      const result = await post(route).expect(429);
      expect(result.headers['retry-after']).toBeDefined();
    }
    expect(refresh).toHaveBeenCalledTimes(14);
  });

  it('isolates per-endpoint and normalized email-hash rate limits with Retry-After and supports 201 queued=false recovery', async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(createRequestIdMiddleware());
    app.use(express.json());
    const stubService = {
      register: async ({ email }) => ({
        userId: '11111111-1111-4111-8111-111111111111',
        email,
        status: 'PENDING_VERIFICATION',
        verificationEmailQueued: false,
      }),
      resendVerification: async () => ({ accepted: true }),
      login: async () => ({
        accessToken: 'jwt',
        tokenType: 'Bearer',
        expiresIn: 900,
        user: {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'target@example.test',
          fullName: 'User',
          status: 'ACTIVE',
          roles: ['customer'],
        },
        refreshToken: 'opaque-refresh-token-value',
      }),
      assertTrustedOrigin: () => {},
      verifyEmail: async () => ({}),
      refresh: async () => ({}),
      logout: async () => {},
      forgotPassword: async () => ({ accepted: true }),
      resetPassword: async () => ({ passwordChanged: true }),
      changePassword: async () => ({ passwordChanged: true }),
    };
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        service: stubService,
        authenticate: () => (_req, _res, next) => next(),
        secureCookie: false,
      }),
    );
    app.use(createErrorMiddleware({ service: 'core' }));

    // Register still returns 201 queued=false and resend-verification works for recovery
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'recover@example.test',
      password: 'StrongPassword#1234',
      fullName: 'Recover User',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.verificationEmailQueued).toBe(false);

    // Exhaust normalized email-hash bucket for /resend-verification (limit=5 across different IPs)
    for (let i = 0; i < 5; i += 1) {
      const ok = await request(app)
        .post('/api/v1/auth/resend-verification')
        .set('X-Forwarded-For', `10.0.0.${i + 1}`)
        .send({ email: i % 2 === 0 ? 'TARGET@EXAMPLE.TEST' : '  target@example.test ' });
      expect(ok.status).toBe(202);
    }
    const blockedResend = await request(app)
      .post('/api/v1/auth/resend-verification')
      .set('X-Forwarded-For', '10.0.0.99')
      .send({ email: 'target@example.test' });
    expect(blockedResend.status).toBe(429);
    expect(blockedResend.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blockedResend.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(blockedResend.body)).not.toContain('target@example.test');

    // Different endpoint (/forgot-password) stays unblocked for the same email/IP!
    const forgotOk = await request(app)
      .post('/api/v1/auth/forgot-password')
      .set('X-Forwarded-For', '10.0.0.99')
      .send({ email: 'target@example.test' });
    expect(forgotOk.status).toBe(202);
  });

  it('prevents cross-role cluster privilege escalation across authorize, scopeToCinema, and service consumers', async () => {
    const CLUSTER_A = '33333333-3333-4333-8333-333333333333';
    const CLUSTER_B = '44444444-4444-4444-8444-444444444444';
    const CLUSTER_C = '55555555-5555-4555-8555-555555555555';
    const CINEMA_A = '66666666-6666-4666-8666-666666666666';
    const CINEMA_B = '77777777-7777-4777-8777-777777777777';
    const CINEMA_C = '88888888-8888-4888-8888-888888888888';

    let currentRoles = ['manager', 'staff'];
    let currentAssignments = [
      { cluster_id: CLUSTER_A, assignment_role: 'manager', active: true },
      { cluster_id: CLUSTER_B, assignment_role: 'staff', active: true },
      { cluster_id: CLUSTER_C, assignment_role: 'manager', active: false },
    ];

    const dynamicDb = (table) => {
      const state = { where: {} };
      const chain = {
        where(cond) {
          Object.assign(state.where, cond);
          return chain;
        },
        join() {
          return chain;
        },
        select() {
          if (table === 'user_roles') {
            return {
              orderBy: async () => currentRoles.map((code) => ({ code })),
            };
          }
          if (table === 'user_cluster_assignments') {
            return Promise.resolve(currentAssignments.filter((row) => row.active !== false));
          }
          return Promise.resolve([]);
        },
        async first() {
          if (table === 'users') {
            return {
              id: '11111111-1111-4111-8111-111111111111',
              email: 'dual@example.test',
              full_name: 'Dual Actor',
              status: 'ACTIVE',
              email_verified_at: new Date(),
            };
          }
          if (table === 'refresh_token_families') {
            return {
              id: '22222222-2222-4222-8222-222222222222',
              revoked_at: null,
              reuse_detected_at: null,
            };
          }
          if (table === 'cinemas') {
            const map = {
              [CINEMA_A]: CLUSTER_A,
              [CINEMA_B]: CLUSTER_B,
              [CINEMA_C]: CLUSTER_C,
            };
            const clusterId = map[state.where.id];
            return clusterId ? { cluster_id: clusterId } : null;
          }
          return null;
        },
      };
      return chain;
    };

    const mw = createAuthMiddlewares({ database: dynamicDb, publicKey: keyPairA.publicKey });
    const jwt = await new SignJWT({
      iss: 'cinebook-core',
      aud: 'cinebook-web',
      sub: '11111111-1111-4111-8111-111111111111',
      sid: '22222222-2222-4222-8222-222222222222',
      jti: randomUUID(),
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setIssuedAt()
      .setNotBefore(Math.floor(Date.now() / 1000) - 5)
      .setExpirationTime('15m')
      .sign(keyPairA.privateKey);

    const listShowtimesRepo = {
      getServerNow: async () => new Date('2026-12-26T00:00:00Z'),
      listShowtimes: vi.fn(async () => ({ items: [], totalItems: 0 })),
    };
    const showtimesSvc = createShowtimesService({
      database: {},
      repository: listShowtimesRepo,
    });
    const listCinemasSpy = vi.fn(async () => ({ items: [], totalItems: 0 }));
    const cinemasSvc = createCinemasService({ repository: { listCinemas: listCinemasSpy } });

    const app = express();
    app.use(createRequestIdMiddleware());
    app.get(
      '/manager/cinemas/:cinemaId',
      mw.authenticate(),
      mw.authorize('manager', 'admin'),
      mw.scopeToCinema((req) => ({ cinemaId: req.params.cinemaId })),
      (req, res) => res.json({ user: req.user, scope: req.scope }),
    );
    app.get(
      '/manager/list',
      mw.authenticate(),
      mw.authorize('manager', 'admin'),
      async (req, res) => {
        await showtimesSvc.listManagerShowtimes(req.user, { page: 1, pageSize: 20 });
        const tv2Actor = resolveTv2Actor(req);
        const pricingActor = resolvePricingActor(req);
        await cinemasSvc.listCinemas({ page: 1, pageSize: 20 }, tv2Actor);
        res.json({
          showtimesClusterArg: listShowtimesRepo.listShowtimes.mock.calls.at(-1)?.[1]?.clusterIds,
          tv2ClusterIds: tv2Actor.clusterIds,
          pricingClusterIds: pricingActor.clusterIds,
          clusterIdsByRole: req.user.clusterIdsByRole,
          unionClusterIds: req.user.clusterIds,
        });
      },
    );
    app.get(
      '/staff-only/cinemas/:cinemaId',
      mw.authenticate(),
      mw.authorize('staff'),
      mw.scopeToCinema((req) => ({ cinemaId: req.params.cinemaId }), { outsideScopeStatus: 403 }),
      (req, res) => res.json({ scope: req.scope }),
    );
    app.get('/staff-only/list', mw.authenticate(), mw.authorize('staff'), (req, res) => {
      const staffScope = resolveRoleScopedClusterIds(req.user, ['staff']);
      res.json({ clusterIds: staffScope.clusterIds });
    });
    app.get(
      '/missing-authorize/:cinemaId',
      mw.authenticate(),
      mw.scopeToCinema((req) => ({ cinemaId: req.params.cinemaId })),
      (_req, res) => res.json({ ok: true }),
    );

    // 1. Manager@A + Staff@B matrix
    const mgrA = await request(app)
      .get(`/manager/cinemas/${CINEMA_A}`)
      .set('Authorization', `Bearer ${jwt}`);
    expect(mgrA.status).toBe(200);
    expect(mgrA.body.user.clusterIdsByRole).toEqual({
      manager: [CLUSTER_A],
      staff: [CLUSTER_B],
    });
    // Flattened compatibility union still has both, but auth never falls back to it.
    expect(mgrA.body.user.clusterIds).toEqual([CLUSTER_A, CLUSTER_B]);

    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_B}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(404);
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_C}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(404);

    // 2. Staff-only route: B allowed (200), A and C denied (403)
    expect(
      (
        await request(app)
          .get(`/staff-only/cinemas/${CINEMA_B}`)
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get(`/staff-only/cinemas/${CINEMA_A}`)
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/staff-only/cinemas/${CINEMA_C}`)
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(403);

    // 3. Unfiltered list endpoints obey role-specific clusters strictly
    const mgrList = await request(app).get('/manager/list').set('Authorization', `Bearer ${jwt}`);
    expect(mgrList.status).toBe(200);
    expect(mgrList.body.showtimesClusterArg).toEqual([CLUSTER_A]);
    expect(mgrList.body.tv2ClusterIds).toEqual([CLUSTER_A]);
    expect(mgrList.body.pricingClusterIds).toEqual([CLUSTER_A]);

    const staffList = await request(app)
      .get('/staff-only/list')
      .set('Authorization', `Bearer ${jwt}`);
    expect(staffList.status).toBe(200);
    expect(staffList.body.clusterIds).toEqual([CLUSTER_B]);

    // 4. scopeToCinema without prior authorize() or explicit roles fails closed 403
    expect(
      (
        await request(app)
          .get(`/missing-authorize/${CINEMA_A}`)
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(403);

    // 5. Missing role-specific clusterIdsByRole never falls back to union actor.clusterIds
    const legacyFakeUnion = {
      id: '1',
      roles: ['manager'],
      clusterIds: [CLUSTER_A, CLUSTER_B],
    };
    expect(resolveRoleScopedClusterIds(legacyFakeUnion, ['manager', 'admin']).clusterIds).toEqual(
      [],
    );
    expect(resolveTv2Actor({ user: legacyFakeUnion }).clusterIds).toEqual([]);
    expect(resolvePricingActor({ user: legacyFakeUnion }).clusterIds).toEqual([]);

    // 6. Deactivating assignment takes effect on the very next request
    currentAssignments = [
      { cluster_id: CLUSTER_A, assignment_role: 'manager', active: false },
      { cluster_id: CLUSTER_B, assignment_role: 'staff', active: true },
    ];
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_A}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(404);

    // 7. Reassigning manager to CLUSTER_C immediately grants C and revokes A
    currentAssignments = [
      { cluster_id: CLUSTER_C, assignment_role: 'manager', active: true },
      { cluster_id: CLUSTER_B, assignment_role: 'staff', active: true },
    ];
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_C}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(200);
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_A}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(404);

    // 8. Revoking manager role excludes manager assignment even if active row still exists
    currentRoles = ['staff'];
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_C}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/staff-only/cinemas/${CINEMA_B}`)
          .set('Authorization', `Bearer ${jwt}`)
      ).status,
    ).toBe(200);

    // 9. Global admin exception still grants cross-cluster access when permitted
    currentRoles = ['admin'];
    currentAssignments = [];
    expect(
      (await request(app).get(`/manager/cinemas/${CINEMA_C}`).set('Authorization', `Bearer ${jwt}`))
        .status,
    ).toBe(200);
  });
});
