import { randomUUID } from 'node:crypto';
import { SignJWT, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAuthModule } from '../src/modules/auth/index.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(
    import.meta.glob(
      [
        '../src/db/migrations/2026121400[01][0-9]_*.js',
        '../src/db/migrations/20261227000[12]_*.js',
      ],
      { eager: true },
    ),
  )
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => !name.startsWith('20261214') || Number(name.slice(10, 12)) <= 16)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const allMigrations = [...migrations.keys()];

const databaseConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL);

describe.skipIf(!databaseConfigured)(
  'TV1 admin release blockers: admin cinemas & combos lists (PG17)',
  () => {
    let context;
    let db;
    let app;
    let authKp;

    const ids = {
      clusterActive: randomUUID(),
      cinemaActive: randomUUID(),
      cinemaInactive: randomUUID(),
      comboActive: randomUUID(),
      comboInactive: randomUUID(),
      users: {
        admin: randomUUID(),
        manager: randomUUID(),
        staff: randomUUID(),
        customer: randomUUID(),
      },
    };
    const tokens = {};

    async function seedUser(userId, email, roleCodes, clusterAssignments = []) {
      const roleRows = await db('roles').whereIn('code', roleCodes).select('id', 'code');
      await db('users').insert({
        id: userId,
        email,
        full_name: email.split('@')[0],
        password_hash: 'unused-placeholder',
        status: 'ACTIVE',
        email_verified_at: new Date(),
      });
      for (const r of roleRows) {
        await db('user_roles').insert({ user_id: userId, role_id: r.id });
      }
      for (const assign of clusterAssignments) {
        await db('user_cluster_assignments').insert({
          id: randomUUID(),
          user_id: userId,
          cluster_id: assign.clusterId,
          assignment_role: assign.role,
          active: true,
        });
      }
      const familyId = randomUUID();
      await db('refresh_token_families').insert({ id: familyId, user_id: userId });
      return new SignJWT({ roles: roleCodes, sid: familyId })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'auth-k1' })
        .setIssuer('cinebook-core')
        .setAudience('cinebook-web')
        .setSubject(userId)
        .setJti(randomUUID())
        .setIssuedAt()
        .setNotBefore(Math.floor(Date.now() / 1000) - 5)
        .setExpirationTime('15m')
        .sign(authKp.privateKey);
    }

    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv1_admin_blk_',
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

      authKp = await generateKeyPair('EdDSA', { extractable: true });
      const authModule = createAuthModule({
        database: db,
        privateKey: authKp.privateKey,
        publicKey: authKp.publicKey,
        keyId: 'auth-k1',
        issuer: 'cinebook-core',
        audience: 'cinebook-web',
        webOrigin: 'http://localhost:5173',
        bcryptCost: 4,
        rateLimitMiddleware: false,
      });
      app = createApp({
        database: db,
        settings: { webOrigin: 'http://localhost:5173' },
        authModule,
        featureConfig: {
          enableTv2Admin: true,
          enableTv2Manager: true,
          enableTv3Protected: false,
        },
      });

      await db('roles').insert([
        { id: randomUUID(), code: 'admin', name: 'Admin' },
        { id: randomUUID(), code: 'manager', name: 'Manager' },
        { id: randomUUID(), code: 'staff', name: 'Staff' },
        { id: randomUUID(), code: 'customer', name: 'Customer' },
      ]);
      await db('cinema_clusters').insert({
        id: ids.clusterActive,
        code: 'ADM_BLK',
        name: 'Admin Blocker Cluster',
        status: 'ACTIVE',
      });
      await db('cinemas').insert([
        {
          id: ids.cinemaActive,
          cluster_id: ids.clusterActive,
          name: 'Active Cinema',
          address: '1 Main St',
          status: 'ACTIVE',
        },
        {
          id: ids.cinemaInactive,
          cluster_id: ids.clusterActive,
          name: 'Inactive Cinema',
          address: '2 Side St',
          status: 'INACTIVE',
        },
      ]);
      await db('combos').insert([
        {
          id: ids.comboActive,
          name: 'Active Combo',
          description: 'Popcorn',
          price_vnd: 50000,
          status: 'ACTIVE',
        },
        {
          id: ids.comboInactive,
          name: 'Inactive Combo',
          description: 'Old combo',
          price_vnd: 40000,
          status: 'INACTIVE',
        },
      ]);
      await db('combo_items').insert([
        { id: randomUUID(), combo_id: ids.comboActive, item_name: 'Popcorn', quantity: 1 },
        { id: randomUUID(), combo_id: ids.comboInactive, item_name: 'Drink', quantity: 1 },
      ]);

      tokens.admin = await seedUser(ids.users.admin, 'admin@blk.test', ['admin']);
      tokens.manager = await seedUser(
        ids.users.manager,
        'mgr@blk.test',
        ['manager'],
        [{ clusterId: ids.clusterActive, role: 'manager' }],
      );
      tokens.staff = await seedUser(
        ids.users.staff,
        'staff@blk.test',
        ['staff'],
        [{ clusterId: ids.clusterActive, role: 'staff' }],
      );
      tokens.customer = await seedUser(ids.users.customer, 'cust@blk.test', ['customer']);
    }, 60_000);

    afterAll(async () => {
      await context?.close();
    }, 30_000);

    it('protects GET /api/v1/admin/cinemas and supports pagination, status filters, reactivation, and public isolation', async () => {
      await request(app).get('/api/v1/admin/cinemas').expect(401);
      for (const roleKey of ['customer', 'staff', 'manager']) {
        await request(app)
          .get('/api/v1/admin/cinemas')
          .set('Authorization', `Bearer ${tokens[roleKey]}`)
          .expect(403);
      }

      // Public sees ACTIVE only and rejects INACTIVE
      const pubBefore = await request(app).get('/api/v1/cinemas').expect(200);
      expect(pubBefore.body.data.map((c) => c.id)).toEqual([ids.cinemaActive]);
      await request(app).get('/api/v1/cinemas?status=INACTIVE').expect(400);

      // Admin sees both with no-store & pagination
      const adminAll = await request(app)
        .get('/api/v1/admin/cinemas?page=1&pageSize=1&sort=name&order=asc')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminAll.headers['cache-control']).toBe('no-store');
      expect(adminAll.body.meta).toMatchObject({
        page: 1,
        pageSize: 1,
        totalItems: 2,
        totalPages: 2,
      });
      expect(adminAll.body.data[0].id).toBe(ids.cinemaActive);

      const adminInactive = await request(app)
        .get('/api/v1/admin/cinemas?status=INACTIVE')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminInactive.body.data.map((c) => c.id)).toEqual([ids.cinemaInactive]);

      // Admin reactivates inactive cinema -> appears in public list
      await request(app)
        .patch(`/api/v1/admin/cinemas/${ids.cinemaInactive}`)
        .set('Authorization', `Bearer ${tokens.admin}`)
        .send({ status: 'ACTIVE' })
        .expect(200);

      const pubAfter = await request(app).get('/api/v1/cinemas').expect(200);
      expect(pubAfter.body.data.map((c) => c.id).sort()).toEqual(
        [ids.cinemaActive, ids.cinemaInactive].sort(),
      );
    });

    it('protects GET /api/v1/admin/combos and supports pagination, status filters, reactivation, and public isolation', async () => {
      await request(app).get('/api/v1/admin/combos').expect(401);
      for (const roleKey of ['customer', 'staff', 'manager']) {
        await request(app)
          .get('/api/v1/admin/combos')
          .set('Authorization', `Bearer ${tokens[roleKey]}`)
          .expect(403);
      }

      // Public sees ACTIVE only and rejects INACTIVE
      const pubBefore = await request(app).get('/api/v1/combos').expect(200);
      expect(pubBefore.body.data.map((c) => c.id)).toEqual([ids.comboActive]);
      await request(app).get('/api/v1/combos?status=INACTIVE').expect(400);

      // Admin sees both with no-store & pagination
      const adminAll = await request(app)
        .get('/api/v1/admin/combos?page=1&pageSize=1&sort=name&order=asc')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminAll.headers['cache-control']).toBe('no-store');
      expect(adminAll.body.meta).toMatchObject({
        page: 1,
        pageSize: 1,
        totalItems: 2,
        totalPages: 2,
      });
      expect(adminAll.body.data[0].id).toBe(ids.comboActive);

      const adminInactive = await request(app)
        .get('/api/v1/admin/combos?status=INACTIVE')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .expect(200);
      expect(adminInactive.body.data.map((c) => c.id)).toEqual([ids.comboInactive]);

      // Admin reactivates inactive combo -> appears in public list
      await request(app)
        .patch(`/api/v1/admin/combos/${ids.comboInactive}`)
        .set('Authorization', `Bearer ${tokens.admin}`)
        .send({ status: 'ACTIVE' })
        .expect(200);

      const pubAfter = await request(app).get('/api/v1/combos').expect(200);
      expect(pubAfter.body.data.map((c) => c.id).sort()).toEqual(
        [ids.comboActive, ids.comboInactive].sort(),
      );
    });
  },
);
