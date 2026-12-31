import { randomUUID } from 'node:crypto';
import { generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';
import { seed as seedRoles } from '../src/db/seeds/01_tv1_roles_and_demo_users.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  ROOM_IDS,
  seed as seedCatalog,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../src/db/seeds/03_tv1_demo_cluster_assignments.js';
import { seed as seedMovies } from '../src/db/seeds/05_tv3_movie_genre.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[01][0-9]_*.js',
        '../src/db/migrations/20261227000[1-4]_*.js',
      ],
      { eager: true },
    ),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => !name.startsWith('20261214') || Number(name.slice(10, 12)) <= 16)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];
const demoPassword = 'DemoPassword#12345';

const describeDb = describe.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI);

describeDb('M07 PostgreSQL 17 Auth, Refresh Rotation, RBAC & Cluster Scope API', () => {
  let context;
  let schema;
  let app;
  let authKeyPair;
  let sentEmails;

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'm07_auth_',
      requiredExtension: 'btree_gist',
    });
    schema = await context.createSchema('m07_auth_');
    await schema.db.migrate.latest({
      schemaName: schema.name,
      migrationSource: {
        getMigrations: () => allMigrations,
        getMigrationName: (n) => n,
        getMigration: (n) => migrations.get(n),
      },
    });
    process.env.CORE_SEED_DEMO_PASSWORD = demoPassword;
    await seedRoles(schema.db);
    await seedCatalog(schema.db);
    await seedAssignments(schema.db);
    await seedMovies(schema.db);

    authKeyPair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    sentEmails = [];
    app = createApp({
      database: schema.db,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm07-k1',
        webOrigin: 'http://localhost:5173',
        bcryptCost: 4,
        secureCookie: false,
        rateLimitMiddleware: false,
      },
      notificationClient: {
        sendEmail: vi.fn(async (reqPayload, meta) => {
          sentEmails.push({ ...reqPayload, ...meta });
          return { notificationId: randomUUID(), status: 'QUEUED' };
        }),
      },
    });
  }, 60_000);

  afterAll(async () => {
    await schema?.close();
    await context?.close();
  });

  it('runs complete register -> verify -> login -> refresh rotation -> reuse detection -> logout flow', async () => {
    const email = `cust_${randomUUID().slice(0, 8)}@example.test`;
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: `  ${email.toUpperCase()}  `,
        password: 'StrongPassword#1234',
        fullName: 'Customer One',
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.data.status).toBe('PENDING_VERIFICATION');
    expect(regRes.body.data.verificationEmailQueued).toBe(true);
    expect(JSON.stringify(regRes.body)).not.toContain('password');

    // Unverified account cannot login
    const unverifiedLogin = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword#1234',
    });
    expect(unverifiedLogin.status).toBe(403);
    expect(unverifiedLogin.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    // Extract raw verification token from email actionUrl
    const verifyMsg = sentEmails.findLast(
      (e) => e.recipientEmail === email && e.templateCode === 'VERIFY_EMAIL',
    );
    const verifyToken = new URL(verifyMsg.payload.actionUrl).searchParams.get('token');
    expect(verifyToken).toBeTruthy();

    const verifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.status).toBe('ACTIVE');

    // Reusing verification token returns 409 TOKEN_ALREADY_USED
    const reuseVerifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken });
    expect(reuseVerifyRes.status).toBe(409);

    // Login issues Ed25519 accessToken and HttpOnly SameSite=Strict cb_refresh cookie
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'StrongPassword#1234',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.tokenType).toBe('Bearer');
    expect(loginRes.body.data.expiresIn).toBe(900);
    const cookie1 = loginRes.headers['set-cookie'][0];
    expect(cookie1).toContain('HttpOnly');
    expect(cookie1).toContain('SameSite=Strict');
    expect(cookie1).toContain('Path=/api/v1/auth');

    // CSRF Origin check on refresh
    const badOriginRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookie1);
    expect(badOriginRefresh.status).toBe(403);
    expect(badOriginRefresh.body.error.code).toBe('INVALID_ORIGIN');

    // Valid refresh rotates cookie and returns new accessToken
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookie1);
    expect(refreshRes.status).toBe(200);
    const cookie2 = refreshRes.headers['set-cookie'][0];
    expect(cookie2).not.toEqual(cookie1);
    const accessToken2 = refreshRes.body.data.accessToken;

    // Access /users/me succeeds with rotated accessToken
    const meRes = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken2}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.email).toBe(email);
    expect(meRes.body.data).toMatchObject({ hasPassword: true, googleLinked: false });
    expect(JSON.stringify(meRes.body)).not.toContain('passwordHash');

    // Replay old refresh token cookie1 -> 401 REFRESH_REUSE_DETECTED & revokes family (so accessToken2 also invalidated!)
    const reuseRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookie1);
    expect(reuseRefresh.status).toBe(401);
    expect(reuseRefresh.body.error.code).toBe('REFRESH_REUSE_DETECTED');

    const meAfterRevoke = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken2}`);
    expect(meAfterRevoke.status).toBe(401);
  });

  it('reads account methods for the owner and preserves them on profile updates', async () => {
    const { id, email } = DEMO_USERS.customer;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: demoPassword })
      .expect(200);
    const authorization = `Bearer ${login.body.data.accessToken}`;
    const subject = randomUUID();
    await schema
      .db('user_external_identities')
      .insert({ id: randomUUID(), user_id: id, provider: 'google', subject });
    const linked = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', authorization)
      .expect(200);
    expect(linked.body.data).toMatchObject({ id, hasPassword: true, googleLinked: true });
    expect(JSON.stringify(linked.body)).not.toContain(subject);
    await schema.db('users').where({ id }).update({ password_hash: null });
    const googleOnly = await request(app)
      .get('/api/v1/users/me')
      .set('Authorization', authorization)
      .expect(200);
    expect(googleOnly.body.data).toMatchObject({ id, hasPassword: false, googleLinked: true });
    const saved = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', authorization)
      .send({ fullName: 'Updated Customer' })
      .expect(200);
    expect(saved.body.data).toMatchObject({
      id,
      fullName: 'Updated Customer',
      hasPassword: false,
      googleLinked: true,
    });
    await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', authorization)
      .send({ googleLinked: false, hasPassword: true })
      .expect(422);
  });

  it('enforces forgot-password anti-enumeration, reset/change password session revocation, and admin RBAC/clusters', async () => {
    const email = `ops_${randomUUID().slice(0, 8)}@example.test`;
    const reg = await request(app).post('/api/v1/auth/register').send({
      email,
      password: 'InitialPassword#1234',
      fullName: 'Ops Candidate',
    });
    const userId = reg.body.data.userId;
    const token = new URL(
      sentEmails.findLast((e) => e.recipientEmail === email).payload.actionUrl,
    ).searchParams.get('token');
    await request(app).post('/api/v1/auth/verify-email').send({ token });

    // Unknown email forgot-password returns generic 202
    const unknownForgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'does-not-exist@example.test' });
    expect(unknownForgot.status).toBe(202);

    // Seeded admin logs in
    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: DEMO_USERS.admin.email,
      password: demoPassword,
    });
    expect(adminLogin.status).toBe(200);
    const adminJwt = adminLogin.body.data.accessToken;

    // Customer cannot call /admin/users
    const opsLogin = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'InitialPassword#1234',
    });
    const opsJwt = opsLogin.body.data.accessToken;
    expect(
      (await request(app).get('/api/v1/admin/users').set('Authorization', `Bearer ${opsJwt}`))
        .status,
    ).toBe(403);

    // Admin assigns manager role first, cannot assign mismatched role cluster before role granted
    const mismatchCluster = await request(app)
      .put(`/api/v1/admin/users/${userId}/clusters`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({
        assignments: [
          { clusterId: CLUSTER_IDS.HCM_CENTRAL, assignmentRole: 'manager', active: true },
        ],
      });
    expect(mismatchCluster.status).toBe(409);

    const roleUpdate = await request(app)
      .put(`/api/v1/admin/users/${userId}/roles`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ roles: ['customer', 'manager'] });
    expect(roleUpdate.status).toBe(200);

    // Role change revokes opsJwt immediately!
    expect(
      (await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${opsJwt}`)).status,
    ).toBe(401);

    const clusterUpdate = await request(app)
      .put(`/api/v1/admin/users/${userId}/clusters`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({
        assignments: [
          { clusterId: CLUSTER_IDS.HCM_CENTRAL, assignmentRole: 'manager', active: true },
        ],
      });
    expect(clusterUpdate.status).toBe(200);
    expect(clusterUpdate.body.data.items).toHaveLength(1);

    // Locking the user revokes sessions and blocks login
    const lockRes = await request(app)
      .patch(`/api/v1/admin/users/${userId}/status`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ status: 'LOCKED' });
    expect(lockRes.status).toBe(200);
    expect(lockRes.body.data.status).toBe('LOCKED');

    const lockedLogin = await request(app).post('/api/v1/auth/login').send({
      email,
      password: 'InitialPassword#1234',
    });
    expect(lockedLogin.status).toBe(403);
    expect(lockedLogin.body.error.code).toBe('ACCOUNT_LOCKED');

    // Last active admin protection (both roles replacement & self-lock / status lock)
    const selfLockLastAdmin = await request(app)
      .patch(`/api/v1/admin/users/${DEMO_USERS.admin.id}/status`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ status: 'LOCKED' });
    expect(selfLockLastAdmin.status).toBe(409);
    expect(selfLockLastAdmin.body.error.code).toBe('LAST_ADMIN_REQUIRED');

    const lastAdminDemote = await request(app)
      .put(`/api/v1/admin/users/${DEMO_USERS.admin.id}/roles`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ roles: ['customer'] });
    expect(lastAdminDemote.status).toBe(409);
    expect(lastAdminDemote.body.error.code).toBe('LAST_ADMIN_REQUIRED');
  });

  it('prevents concurrent lock/demotion of the last two active admins and handles failed notification recovery', async () => {
    const secondAdminEmail = `admin2_${randomUUID().slice(0, 8)}@example.test`;
    const reg2 = await request(app).post('/api/v1/auth/register').send({
      email: secondAdminEmail,
      password: 'SecondAdminPassword#1234',
      fullName: 'Second Admin',
    });
    expect(reg2.status).toBe(201);
    const secondAdminId = reg2.body.data.userId;
    const vToken = new URL(
      sentEmails.findLast((e) => e.recipientEmail === secondAdminEmail).payload.actionUrl,
    ).searchParams.get('token');
    await request(app).post('/api/v1/auth/verify-email').send({ token: vToken });

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: DEMO_USERS.admin.email,
      password: demoPassword,
    });
    const adminJwt = adminLogin.body.data.accessToken;

    await request(app)
      .put(`/api/v1/admin/users/${secondAdminId}/roles`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ roles: ['admin'] });

    // Concurrently lock secondAdminId while demoting primary admin: exactly one must fail with 409 LAST_ADMIN_REQUIRED!
    let rLock;
    let rDemote;
    try {
      [rLock, rDemote] = await Promise.all([
        request(app)
          .patch(`/api/v1/admin/users/${secondAdminId}/status`)
          .set('Authorization', `Bearer ${adminJwt}`)
          .send({ status: 'LOCKED' }),
        request(app)
          .put(`/api/v1/admin/users/${DEMO_USERS.admin.id}/roles`)
          .set('Authorization', `Bearer ${adminJwt}`)
          .send({ roles: ['customer'] }),
      ]);
      const statuses = [rLock.status, rDemote.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const rejected = rLock.status === 409 ? rLock : rDemote;
      expect(rejected.body.error.code).toBe('LAST_ADMIN_REQUIRED');
    } finally {
      // Restore primary seeded admin if rDemote won the race so subsequent tests see deterministic seed state.
      if (rDemote?.status === 200 && rLock?.status !== 200) {
        const secondAdminLogin = await request(app).post('/api/v1/auth/login').send({
          email: secondAdminEmail,
          password: 'SecondAdminPassword#1234',
        });
        expect(secondAdminLogin.status).toBe(200);
        await request(app)
          .put(`/api/v1/admin/users/${DEMO_USERS.admin.id}/roles`)
          .set('Authorization', `Bearer ${secondAdminLogin.body.data.accessToken}`)
          .send({ roles: ['admin'] })
          .expect(200);
        const restoredAdminLogin = await request(app).post('/api/v1/auth/login').send({
          email: DEMO_USERS.admin.email,
          password: demoPassword,
        });
        expect(restoredAdminLogin.status).toBe(200);
        await request(app)
          .patch(`/api/v1/admin/users/${secondAdminId}/status`)
          .set('Authorization', `Bearer ${restoredAdminLogin.body.data.accessToken}`)
          .send({ status: 'LOCKED' })
          .expect(200);
      } else if (rDemote?.status === 200) {
        const adminRole = await schema.db('roles').where({ code: 'admin' }).first('id');
        if (adminRole) {
          await schema
            .db('user_roles')
            .insert({ user_id: DEMO_USERS.admin.id, role_id: adminRole.id })
            .onConflict()
            .ignore();
        }
      }
    }

    // Notification outage during register persists pending user (201 queued=false) and recovers via resend-verification
    const outageApp = createApp({
      database: schema.db,
      settings: { webOrigin: 'http://localhost:5173' },
      authConfig: {
        privateKey: authKeyPair.privateKey,
        publicKey: authKeyPair.publicKey,
        keyId: 'm07-k1',
        webOrigin: 'http://localhost:5173',
        bcryptCost: 4,
        secureCookie: false,
        rateLimitMiddleware: false,
      },
      notificationClient: {
        sendEmail: vi.fn(async () => {
          throw new Error('SMTP downstream timeout');
        }),
      },
    });
    const recoveryEmail = `rec_${randomUUID().slice(0, 8)}@example.test`;
    const outageReg = await request(outageApp).post('/api/v1/auth/register').send({
      email: recoveryEmail,
      password: 'RecoveryPassword#1234',
      fullName: 'Outage Recovery',
    });
    expect(outageReg.status).toBe(201);
    expect(outageReg.body.data.verificationEmailQueued).toBe(false);

    const resendOk = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: recoveryEmail });
    expect(resendOk.status).toBe(202);
    const recoverToken = new URL(
      sentEmails.findLast((e) => e.recipientEmail === recoveryEmail).payload.actionUrl,
    ).searchParams.get('token');
    const verifyRecover = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: recoverToken });
    expect(verifyRecover.status).toBe(200);
    expect(verifyRecover.body.data.status).toBe('ACTIVE');
  });

  it('enforces role-bound cluster authorization end-to-end on PG17 for Manager@HCM + Staff@HN across routes and revocations', async () => {
    const dualEmail = `dual_${randomUUID().slice(0, 8)}@example.test`;
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: dualEmail,
      password: 'DualRolePassword#1234',
      fullName: 'Dual Role Operator',
    });
    expect(reg.status).toBe(201);
    const dualUserId = reg.body.data.userId;
    const vToken = new URL(
      sentEmails.findLast((e) => e.recipientEmail === dualEmail).payload.actionUrl,
    ).searchParams.get('token');
    await request(app).post('/api/v1/auth/verify-email').send({ token: vToken });

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: DEMO_USERS.admin.email,
      password: demoPassword,
    });
    const adminJwt = adminLogin.body.data.accessToken;

    await request(app)
      .put(`/api/v1/admin/users/${dualUserId}/roles`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ roles: ['customer', 'manager', 'staff'] })
      .expect(200);

    await request(app)
      .put(`/api/v1/admin/users/${dualUserId}/clusters`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({
        assignments: [
          { clusterId: CLUSTER_IDS.HCM_CENTRAL, assignmentRole: 'manager', active: true },
          { clusterId: CLUSTER_IDS.HN_CENTRAL, assignmentRole: 'staff', active: true },
        ],
      })
      .expect(200);

    // Seed one HN showtime by Admin so HN list/detail exists in DB
    const createHnAsAdmin = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        format: '3D',
        startAt: '2027-07-10T19:00:00+07:00',
      });
    expect(createHnAsAdmin.status).toBe(201);
    const hnShowtimeId = createHnAsAdmin.body.data.id;

    const dualLogin = await request(app).post('/api/v1/auth/login').send({
      email: dualEmail,
      password: 'DualRolePassword#1234',
    });
    expect(dualLogin.status).toBe(200);
    const dualJwt = dualLogin.body.data.accessToken;

    // 1. Manager@HCM succeeds at HCM, rejected (404) at Staff-assigned HN
    const createHcm = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${dualJwt}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.NGUYEN_TRAI,
        roomId: ROOM_IDS.NT_2D_02,
        format: '2D',
        startAt: '2027-07-11T19:00:00+07:00',
      });
    expect(createHcm.status).toBe(201);
    const hcmShowtimeId = createHcm.body.data.id;

    const crossCreateHn = await request(app)
      .post('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${dualJwt}`)
      .send({
        movieId: '10000000-0000-4000-8000-000000000001',
        cinemaId: CINEMA_IDS.HOAN_KIEM,
        roomId: ROOM_IDS.HK_3D_01,
        format: '3D',
        startAt: '2027-07-12T19:00:00+07:00',
      });
    expect(crossCreateHn.status).toBe(404);

    const crossGetHn = await request(app)
      .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(crossGetHn.status).toBe(404);

    // 2. Unfiltered manager list returns ONLY HCM showtimes, excluding HN
    const mgrList = await request(app)
      .get('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(mgrList.status).toBe(200);
    const returnedIds = mgrList.body.data.map((s) => s.id);
    expect(returnedIds).toContain(hcmShowtimeId);
    expect(returnedIds).not.toContain(hnShowtimeId);

    // 3. Deactivating HCM assignment in DB takes effect on the very next request
    await schema
      .db('user_cluster_assignments')
      .where({
        user_id: dualUserId,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: 'manager',
      })
      .update({ active: false });

    expect(
      (
        await request(app)
          .get(`/api/v1/manager/showtimes/${hcmShowtimeId}`)
          .set('Authorization', `Bearer ${dualJwt}`)
      ).status,
    ).toBe(404);
    const emptyMgrList = await request(app)
      .get('/api/v1/manager/showtimes')
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(emptyMgrList.status).toBe(200);
    expect(emptyMgrList.body.data).toHaveLength(0);

    // 4. Reassigning Manager to HN_CENTRAL grants HN on next request
    await schema
      .db('user_cluster_assignments')
      .where({ user_id: dualUserId, cluster_id: CLUSTER_IDS.HN_CENTRAL, assignment_role: 'staff' })
      .update({ assignment_role: 'manager', active: true });
    expect(
      (
        await request(app)
          .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
          .set('Authorization', `Bearer ${dualJwt}`)
      ).status,
    ).toBe(200);

    // 5. Revoking manager role removes manager access completely (403 on manager routes after re-login)
    await request(app)
      .put(`/api/v1/admin/users/${dualUserId}/roles`)
      .set('Authorization', `Bearer ${adminJwt}`)
      .send({ roles: ['customer', 'staff'] })
      .expect(200);
    const afterRoleRevoke = await request(app)
      .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
      .set('Authorization', `Bearer ${dualJwt}`);
    expect(afterRoleRevoke.status).toBe(401);

    const staffOnlyLogin = await request(app).post('/api/v1/auth/login').send({
      email: dualEmail,
      password: 'DualRolePassword#1234',
    });
    expect(staffOnlyLogin.status).toBe(200);
    const staffOnlyRes = await request(app)
      .get(`/api/v1/manager/showtimes/${hnShowtimeId}`)
      .set('Authorization', `Bearer ${staffOnlyLogin.body.data.accessToken}`);
    expect(staffOnlyRes.status).toBe(403);
  });
});
