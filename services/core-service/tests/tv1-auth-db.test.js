import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_USERS, ROLE_IDS } from '../src/db/fixtures/auth-demo.js';
import { seed as seedRoles } from '../src/db/seeds/01_tv1_roles_and_demo_users.js';
import { CLUSTER_IDS, seed as seedCatalog } from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedAssignments } from '../src/db/seeds/03_tv1_demo_cluster_assignments.js';

const url = process.env.CORE_TEST_DATABASE_URL;
const demoPassword = randomUUID();
const expiresAt = '2026-12-20T00:00:00Z';
const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 10)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const slots = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'];
const allMigrations = [...migrations.keys()];
const tv1Slots = new Set(['01', '02', '03', '05']);
const existingMigrations = allMigrations.filter((name) => !tv1Slots.has(name.slice(10, 12)));
let admin;

function options(schema, names = allMigrations) {
  return {
    schemaName: schema,
    migrationSource: {
      getMigrations: () => names,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

async function createTestSchema() {
  const name = 'tv1_test_' + randomUUID().replaceAll('-', '');
  await admin.schema.createSchema(name);
  const db = knex({
    client: 'pg',
    connection: { connectionString: url, connectionTimeoutMillis: 5000 },
    searchPath: [name, 'public'],
    pool: { min: 0, max: 4 },
  });
  return { db, name };
}

async function dropTestSchema({ db, name }) {
  try {
    await db.destroy();
  } finally {
    await admin.raw('DROP SCHEMA ?? CASCADE', [name]);
  }
}

async function withSchema(run) {
  const schema = await createTestSchema();
  try {
    await run(schema);
  } finally {
    await dropTestSchema(schema);
  }
}

async function withRows(db, run) {
  const trx = await db.transaction();
  try {
    await run(trx);
  } finally {
    await trx.rollback();
  }
}

function user(email = randomUUID() + '@example.test') {
  return { id: randomUUID(), email, full_name: 'Auth DB test', password_hash: 'fixture-hash' };
}

async function insertUser(trx) {
  const row = user();
  await trx('users').insert(row);
  return row;
}

async function insertRole(trx) {
  const row = { id: randomUUID(), code: 'staff', name: 'Staff fixture' };
  await trx('roles').insert(row);
  return row;
}

async function insertFamily(trx) {
  const row = { id: randomUUID(), user_id: (await insertUser(trx)).id };
  await trx('refresh_token_families').insert(row);
  return row;
}

function rejectDb(trx, statement, code, constraint) {
  // The savepoint rolls back the failed statement so the parent transaction stays usable.
  return expect(trx.transaction(statement)).rejects.toMatchObject({ code, constraint });
}

describe.skipIf(!url && !process.env.CI)('TV1 PostgreSQL 17 database foundation', () => {
  let schema;

  beforeAll(async () => {
    if (!url) throw new Error('CI requires CORE_TEST_DATABASE_URL for TV1 PostgreSQL tests');
    const endpoint = new URL(url);
    if (
      !['postgresql:', 'postgres:'].includes(endpoint.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
      endpoint.pathname !== '/cinebook_core_test' ||
      endpoint.search
    ) {
      throw new Error('CORE_TEST_DATABASE_URL must target a loopback cinebook_core_test database');
    }
    admin = knex({
      client: 'pg',
      connection: { connectionString: url, connectionTimeoutMillis: 5000 },
    });
    const {
      rows: [server],
    } = await admin.raw(
      "select current_database() as db, current_setting('server_version_num')::integer as version",
    );
    expect(server.db).toBe('cinebook_core_test');
    expect(Math.floor(server.version / 10000)).toBe(17);
    const {
      rows: [publicTables],
    } = await admin.raw(
      "select count(*)::integer as total from pg_tables where schemaname = 'public'",
    );
    expect(publicTables.total).toBe(0);

    schema = await createTestSchema();
    expect(allMigrations.map((name) => name.slice(10, 12))).toEqual(slots);
    await schema.db.migrate.latest(options(schema.name));
  });

  afterAll(async () => {
    try {
      if (schema) await dropTestSchema(schema);
    } finally {
      await admin?.destroy();
    }
  });

  it('migrates a blank schema in slot order and persists its Knex ledger', async () => {
    const ledger = await schema.db('knex_migrations').withSchema(schema.name).orderBy('id');
    expect(ledger.map(({ name }) => name)).toEqual(allMigrations);
    for (const table of [
      'users',
      'roles',
      'user_roles',
      'refresh_token_families',
      'refresh_tokens',
      'email_verification_tokens',
      'password_reset_tokens',
      'user_cluster_assignments',
      'cinema_clusters',
      'rooms',
      'seats',
      'movies',
      'movie_genres',
    ]) {
      expect(await schema.db.schema.withSchema(schema.name).hasTable(table)).toBe(true);
    }
  });

  it('upgrades the already applied TV2/TV3 ledger and rolls back only the TV1 batch', async () => {
    await withSchema(async ({ db, name }) => {
      await db.migrate.latest(options(name, existingMigrations));
      await seedCatalog(db);
      const movieId = randomUUID();
      await db('movies').insert({
        id: movieId,
        title: 'Upgrade fixture',
        slug: 'upgrade-fixture',
        duration_minutes: 90,
        status: 'hidden',
      });
      const [, applied] = await db.migrate.latest(options(name));
      expect(applied.map((file) => file.slice(10, 12))).toEqual(['01', '02', '03', '05']);
      const account = user();
      await db('users').insert(account);
      await db('user_cluster_assignments').insert({
        id: randomUUID(),
        user_id: account.id,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: 'manager',
      });
      const [, reverted] = await db.migrate.rollback(options(name));
      expect(reverted.map((file) => file.slice(10, 12))).toEqual(['05', '03', '02', '01']);
      expect(await db.schema.withSchema(name).hasTable('users')).toBe(false);
      expect(
        await db('cinema_clusters').where({ id: CLUSTER_IDS.HCM_CENTRAL }).first(),
      ).toBeDefined();
      expect(await db('movies').where({ id: movieId }).first()).toBeDefined();
    });
  });

  it('rebuilds from empty after up, full down and up', async () => {
    await withSchema(async ({ db, name }) => {
      await db.migrate.latest(options(name));
      const [, reverted] = await db.migrate.rollback(options(name), true);
      expect(reverted.map((file) => file.slice(10, 12))).toEqual([...slots].reverse());
      expect(await db.schema.withSchema(name).hasTable('users')).toBe(false);
      expect(await db.schema.withSchema(name).hasTable('cinema_clusters')).toBe(false);
      const [, reapplied] = await db.migrate.latest(options(name));
      expect(reapplied).toEqual(allMigrations);
    });
  });

  it('enforces email uniqueness across case and trim', async () => {
    await withRows(schema.db, async (trx) => {
      await trx('users').insert(user('user@example.test'));
      for (const email of ['User@Example.test', ' user@example.test ']) {
        await rejectDb(
          trx,
          (tx) => tx('users').insert(user(email)),
          '23505',
          'uq_users_email_normalized',
        );
      }
    });
  });

  it('enforces role and status values and defaults', async () => {
    await withRows(schema.db, async (trx) => {
      const account = await insertUser(trx);
      const row = await trx('users').where({ id: account.id }).first();
      expect(row.status).toBe('PENDING_VERIFICATION');
      expect(row.created_at).toBeInstanceOf(Date);
      await rejectDb(
        trx,
        (tx) => tx('users').where({ id: account.id }).update({ status: 'INVALID' }),
        '23514',
        'ck_users_status',
      );
      await rejectDb(
        trx,
        (tx) => tx('roles').insert({ id: randomUUID(), code: 'guest', name: 'Invalid' }),
        '23514',
        'ck_roles_code',
      );
      const role = await insertRole(trx);
      await rejectDb(
        trx,
        (tx) => tx('roles').insert({ ...role, id: randomUUID() }),
        '23505',
        'uq_roles_code',
      );
    });
  });

  it('enforces role links, both foreign keys and restricted deletion', async () => {
    await withRows(schema.db, async (trx) => {
      const account = await insertUser(trx);
      const role = await insertRole(trx);
      const link = { user_id: account.id, role_id: role.id };
      await trx('user_roles').insert(link);
      await rejectDb(trx, (tx) => tx('user_roles').insert(link), '23505', 'pk_user_roles');
      await rejectDb(
        trx,
        (tx) => tx('user_roles').insert({ ...link, user_id: randomUUID() }),
        '23503',
        'fk_user_roles_user',
      );
      await rejectDb(
        trx,
        (tx) => tx('user_roles').insert({ ...link, role_id: randomUUID() }),
        '23503',
        'fk_user_roles_role',
      );
      await rejectDb(
        trx,
        (tx) => tx('users').where({ id: account.id }).del(),
        '23503',
        'fk_user_roles_user',
      );
      await rejectDb(
        trx,
        (tx) => tx('roles').where({ id: role.id }).del(),
        '23503',
        'fk_user_roles_role',
      );
    });
  });

  it('enforces assignment role, scope uniqueness and real cluster references', async () => {
    await withRows(schema.db, async (trx) => {
      await seedCatalog(trx);
      const account = await insertUser(trx);
      const data = {
        user_id: account.id,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: 'staff',
      };
      await trx('user_cluster_assignments').insert({ id: randomUUID(), ...data });
      expect((await trx('user_cluster_assignments').where(data).first()).active).toBe(true);
      await rejectDb(
        trx,
        (tx) => tx('user_cluster_assignments').insert({ id: randomUUID(), ...data }),
        '23505',
        'uq_user_cluster_assignments_scope',
      );
      await rejectDb(
        trx,
        (tx) =>
          tx('user_cluster_assignments').insert({
            id: randomUUID(),
            ...data,
            assignment_role: 'admin',
          }),
        '23514',
        'ck_user_cluster_assignments_role',
      );
      await rejectDb(
        trx,
        (tx) =>
          tx('user_cluster_assignments').insert({
            id: randomUUID(),
            ...data,
            cluster_id: randomUUID(),
          }),
        '23503',
        'fk_user_cluster_assignments_cluster',
      );
      await rejectDb(
        trx,
        (tx) =>
          tx('user_cluster_assignments').insert({
            id: randomUUID(),
            ...data,
            user_id: randomUUID(),
          }),
        '23503',
        'fk_user_cluster_assignments_user',
      );
    });
  });

  it('enforces refresh family, token uniqueness and replacement SET NULL', async () => {
    await withRows(schema.db, async (trx) => {
      const family = await insertFamily(trx);
      const first = {
        id: randomUUID(),
        family_id: family.id,
        token_hash: 'first-hash',
        expires_at: expiresAt,
      };
      const next = { ...first, id: randomUUID(), token_hash: 'next-hash' };
      await trx('refresh_tokens').insert([first, next]);
      await rejectDb(
        trx,
        (tx) => tx('refresh_token_families').insert({ id: randomUUID(), user_id: randomUUID() }),
        '23503',
        'fk_refresh_token_families_user',
      );
      await rejectDb(
        trx,
        (tx) => tx('refresh_tokens').insert({ ...next, id: randomUUID() }),
        '23505',
        'uq_refresh_tokens_hash',
      );
      await rejectDb(
        trx,
        (tx) =>
          tx('refresh_tokens').insert({
            ...next,
            id: randomUUID(),
            token_hash: 'other-hash',
            family_id: randomUUID(),
          }),
        '23503',
        'fk_refresh_tokens_family',
      );
      await rejectDb(
        trx,
        (tx) =>
          tx('refresh_tokens').where({ id: first.id }).update({ replaced_by_id: randomUUID() }),
        '23503',
        'fk_refresh_tokens_replaced_by',
      );
      await rejectDb(
        trx,
        (tx) => tx('refresh_token_families').where({ id: family.id }).del(),
        '23503',
        'fk_refresh_tokens_family',
      );
      await trx('refresh_tokens').where({ id: first.id }).update({ replaced_by_id: next.id });
      await trx('refresh_tokens').where({ id: next.id }).del();
      expect(
        (await trx('refresh_tokens').where({ id: first.id }).first()).replaced_by_id,
      ).toBeNull();
    });
  });

  it.each(['email_verification_tokens', 'password_reset_tokens'])(
    'enforces constraints on %s',
    async (table) => {
      await withRows(schema.db, async (trx) => {
        const token = {
          id: randomUUID(),
          user_id: (await insertUser(trx)).id,
          expires_at: expiresAt,
          token_hash: 'fixture-token-hash',
        };
        await trx(table).insert(token);
        await rejectDb(
          trx,
          (tx) => tx(table).insert({ ...token, id: randomUUID() }),
          '23505',
          `uq_${table}_hash`,
        );
        await rejectDb(
          trx,
          (tx) =>
            tx(table).insert({
              ...token,
              id: randomUUID(),
              user_id: randomUUID(),
              token_hash: 'another-hash',
            }),
          '23503',
          `fk_${table}_user`,
        );
        await expect(
          trx.transaction((tx) =>
            tx(table).insert({
              ...token,
              id: randomUUID(),
              token_hash: 'missing-expiry',
              expires_at: null,
            }),
          ),
        ).rejects.toMatchObject({ code: '23502', column: 'expires_at' });
      });
    },
  );

  it('runs and reruns only Core 01, TV2 02 and Core 03 seeds in dependency order', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('CORE_SEED_DEMO_PASSWORD', demoPassword);
    try {
      await withRows(schema.db, async (trx) => {
        await seedRoles(trx);
        await seedCatalog(trx);
        await seedAssignments(trx);
        const before = await trx('users').orderBy('id');
        await seedRoles(trx);
        await seedCatalog(trx);
        await seedAssignments(trx);
        expect(await trx('users').orderBy('id')).toEqual(before);
        expect(before).toHaveLength(4);
        expect(await trx('user_roles')).toHaveLength(4);
        const assignments = await trx('user_cluster_assignments');
        expect(assignments).toHaveLength(2);
        expect(assignments.every(({ cluster_id }) => cluster_id === CLUSTER_IDS.HCM_CENTRAL)).toBe(
          true,
        );
        expect(
          await trx('cinema_clusters').where({ id: CLUSTER_IDS.HN_CENTRAL }).first(),
        ).toBeDefined();
        expect(
          before.every(({ status, email_verified_at }) => status === 'ACTIVE' && email_verified_at),
        ).toBe(true);
        expect(await bcrypt.compare(demoPassword, before[0].password_hash)).toBe(true);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 20000);

  it.each(['id', 'email', 'both'])(
    'rejects a demo fixture collision on %s without granting roles',
    async (key) => {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('CORE_SEED_DEMO_PASSWORD', demoPassword);
      try {
        await withRows(schema.db, async (trx) => {
          const existing = user();
          if (key !== 'email') existing.id = DEMO_USERS.admin.id;
          if (key !== 'id') existing.email = DEMO_USERS.admin.email;
          await trx('users').insert(existing);
          await expect(seedRoles(trx)).rejects.toThrow('TV1 demo user fixture conflict');
          expect(await trx('users')).toHaveLength(1);
          expect(
            await trx('users').where({ id: existing.id }).first('email', 'password_hash'),
          ).toEqual({
            email: existing.email,
            password_hash: existing.password_hash,
          });
          expect(await trx('user_roles')).toHaveLength(0);
          expect(await trx('roles')).toHaveLength(0);
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(['inactive-assignment', 'extra-role', 'wrong-role', 'extra-cluster-assignment'])(
    'rejects the %s demo fixture without repairing access',
    async (conflict) => {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('CORE_SEED_DEMO_PASSWORD', demoPassword);
      try {
        await withRows(schema.db, async (trx) => {
          await seedRoles(trx);
          await seedCatalog(trx);
          await seedAssignments(trx);

          const managerId = DEMO_USERS.manager.id;
          const assignment = await trx('user_cluster_assignments')
            .where({ user_id: managerId })
            .first();
          if (conflict === 'inactive-assignment') {
            await trx('user_cluster_assignments')
              .where({ id: assignment.id })
              .update({ active: false });
          } else if (conflict === 'extra-role') {
            await trx('user_roles').insert({
              user_id: managerId,
              role_id: ROLE_IDS.customer,
            });
          } else if (conflict === 'wrong-role') {
            await trx('user_roles').where({ user_id: managerId, role_id: ROLE_IDS.manager }).del();
            await trx('user_roles').insert({
              user_id: managerId,
              role_id: ROLE_IDS.customer,
            });
          } else {
            await trx('user_cluster_assignments').insert({
              id: randomUUID(),
              user_id: managerId,
              cluster_id: CLUSTER_IDS.HN_CENTRAL,
              assignment_role: 'manager',
              active: true,
            });
          }

          const rolesBefore = await trx('user_roles')
            .where({ user_id: managerId })
            .orderBy('role_id');
          const assignmentsBefore = await trx('user_cluster_assignments')
            .where({ user_id: managerId })
            .orderBy('id');
          const expectedError = ['extra-role', 'wrong-role'].includes(conflict)
            ? 'TV1 demo user fixture conflict for manager'
            : 'TV1 demo assignment fixture conflict for manager';

          await expect(seedAssignments(trx)).rejects.toThrow(expectedError);
          expect(await trx('user_roles').where({ user_id: managerId }).orderBy('role_id')).toEqual(
            rolesBefore,
          );
          expect(
            await trx('user_cluster_assignments').where({ user_id: managerId }).orderBy('id'),
          ).toEqual(assignmentsBefore);
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(['admin', 'customer'])(
    'rejects a cluster assignment outside the %s demo fixture without removing it',
    async (role) => {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('CORE_SEED_DEMO_PASSWORD', demoPassword);
      try {
        await withRows(schema.db, async (trx) => {
          await seedRoles(trx);
          await seedCatalog(trx);
          await seedAssignments(trx);
          const userId = DEMO_USERS[role].id;
          await trx('user_cluster_assignments').insert({
            id: randomUUID(),
            user_id: userId,
            cluster_id: CLUSTER_IDS.HN_CENTRAL,
            assignment_role: 'staff',
            active: true,
          });
          const before = await trx('user_cluster_assignments')
            .where({ user_id: userId })
            .orderBy('id');

          await expect(seedAssignments(trx)).rejects.toThrow(
            'TV1 demo assignment fixture conflict for ' + role,
          );
          expect(
            await trx('user_cluster_assignments').where({ user_id: userId }).orderBy('id'),
          ).toEqual(before);
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('creates production roles without demo rows even when a demo password is present', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CORE_SEED_DEMO_PASSWORD', demoPassword);
    try {
      await withRows(schema.db, async (trx) => {
        await seedRoles(trx);
        await seedAssignments(trx);
        expect((await trx('roles')).map(({ id }) => id).sort()).toEqual(
          Object.values(ROLE_IDS).sort(),
        );
        expect(await trx('users')).toHaveLength(0);
        expect(await trx('user_cluster_assignments')).toHaveLength(0);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('requires btree_gist provisioning before C11 and exercises a GiST exclusion', async () => {
    expect(await admin('pg_extension').where({ extname: 'btree_gist' }).first()).toBeDefined();
    await withRows(schema.db, async (trx) => {
      await trx.raw(`
        CREATE TABLE provision_probe (
          room_id uuid NOT NULL,
          occupied tstzrange NOT NULL,
          CONSTRAINT ex_provision_probe EXCLUDE USING gist (room_id WITH =, occupied WITH &&)
        )
      `);
      const room_id = randomUUID();
      await trx('provision_probe').insert({
        room_id,
        occupied: '[2026-12-19 08:00+00,2026-12-19 10:00+00)',
      });
      await rejectDb(
        trx,
        (tx) =>
          tx('provision_probe').insert({
            room_id,
            occupied: '[2026-12-19 09:00+00,2026-12-19 11:00+00)',
          }),
        '23P01',
        'ex_provision_probe',
      );
    });
  });
});
