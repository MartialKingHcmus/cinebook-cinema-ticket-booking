import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './postgres-test-database.js';

const databaseUrl = process.env.CORE_TEST_DATABASE_URL;
const shouldRun = Boolean(databaseUrl || process.env.CI);
const describeDatabaseIntegration = describe.skipIf(!shouldRun);

describeDatabaseIntegration('PostgreSQL test database helper integration', () => {
  let context;
  let observer;

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'helper_integration_',
      requiredExtension: 'btree_gist',
    });
    observer = knex({
      client: 'pg',
      connection: { connectionString: databaseUrl, connectionTimeoutMillis: 5000 },
      pool: { min: 0, max: 1 },
    });
  });

  afterAll(async () => {
    try {
      await context?.close();
    } finally {
      await observer?.destroy();
    }
  });

  async function schemaExists(schemaName) {
    const {
      rows: [{ exists }],
    } = await observer.raw(
      'select exists(select 1 from information_schema.schemata where schema_name = ?) as exists',
      [schemaName],
    );
    return exists;
  }

  it('isolates simultaneous schemas and exposes btree_gist through each search path', async () => {
    const left = await context.createSchema();
    const right = await context.createSchema();

    try {
      expect(left.name).not.toBe(right.name);
      await left.db.schema.createTable('helper_fixture', (table) => {
        table.text('value').notNullable();
      });
      await right.db.schema.createTable('helper_fixture', (table) => {
        table.text('value').notNullable();
      });
      await left.db('helper_fixture').insert({ value: 'left-only' });
      await right.db('helper_fixture').insert({ value: 'right-only' });

      await expect(left.db('helper_fixture').select('value')).resolves.toEqual([
        { value: 'left-only' },
      ]);
      await expect(right.db('helper_fixture').select('value')).resolves.toEqual([
        { value: 'right-only' },
      ]);

      const {
        rows: [{ schemas }],
      } = await left.db.raw('select current_schemas(true) as schemas');
      expect(schemas).toContain(left.name);
      expect(schemas).toContain('public');

      const {
        rows: [extension],
      } = await left.db.raw(
        'select n.nspname = any(current_schemas(true)) as on_search_path ' +
          'from pg_extension e join pg_namespace n on n.oid = e.extnamespace ' +
          'where e.extname = ?',
        ['btree_gist'],
      );
      expect(extension.on_search_path).toBe(true);
    } finally {
      await Promise.all([left.close(), right.close()]);
    }

    await expect(schemaExists(left.name)).resolves.toBe(false);
    await expect(schemaExists(right.name)).resolves.toBe(false);
  });

  it('cleans an open schema from finally when the test body fails', async () => {
    const schema = await context.createSchema();
    let failure;

    try {
      try {
        throw new Error('simulated test body failure');
      } finally {
        await context.close();
      }
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({ message: 'simulated test body failure' });
    await expect(schemaExists(schema.name)).resolves.toBe(false);
    await expect(context.close()).resolves.toBeUndefined();
  });
});
