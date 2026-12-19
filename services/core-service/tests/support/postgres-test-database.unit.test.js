import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('knex', () => ({ default: vi.fn() }));

import knex from 'knex';
import { openIsolatedTestDatabase, validateTestDatabase } from './postgres-test-database.js';

const TEST_URL = 'postgresql://test_user:local_secret@127.0.0.1:5432/cinebook_core_test';
const databaseOptions = {
  envName: 'CORE_TEST_DATABASE_URL',
  expectedDatabase: 'cinebook_core_test',
  schemaPrefix: 'helper_test_',
  requiredExtension: 'btree_gist',
};

function makeAdmin({
  database = 'cinebook_core_test',
  version = 170000,
  publicTables = 0,
  extension = { extname: 'btree_gist', schema_name: 'public', on_search_path: true },
} = {}) {
  const admin = {
    raw: vi.fn(async (query) => {
      const sql = String(query);
      if (sql.includes('current_setting')) {
        return { rows: [{ db: database, version }] };
      }
      if (sql.includes('pg_tables')) {
        return { rows: [{ total: publicTables }] };
      }
      if (sql.includes('pg_extension')) {
        return { rows: extension ? [extension] : [] };
      }
      throw new Error('Unexpected query in helper unit test');
    }),
    schema: {
      createSchema: vi.fn(async () => {}),
      dropSchema: vi.fn(async () => {}),
    },
    destroy: vi.fn(async () => {}),
  };
  return admin;
}

describe('PostgreSQL test database helper validation', () => {
  beforeEach(() => {
    vi.stubEnv('CORE_TEST_DATABASE_URL', TEST_URL);
    vi.stubEnv('CORE_DATABASE_URL', 'postgresql://runtime:secret@db.example/core_db');
    vi.mocked(knex).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('requires the test URL and never falls back to the runtime URL', async () => {
    vi.stubEnv('CORE_TEST_DATABASE_URL', '');
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL is required',
    );
    expect(vi.mocked(knex)).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'wrong protocol',
      url: 'mysql://test_user:local_secret@127.0.0.1:5432/cinebook_core_test',
    },
    {
      label: 'non-loopback host',
      url: 'postgresql://test_user:local_secret@db.example:5432/cinebook_core_test',
    },
    {
      label: 'wrong database name',
      url: 'postgresql://test_user:local_secret@127.0.0.1:5432/core_db',
    },
    { label: 'query string', url: TEST_URL + '?sslmode=disable' },
    { label: 'fragment', url: TEST_URL + '#runtime' },
  ])('rejects $label before opening a connection', async ({ url }) => {
    vi.stubEnv('CORE_TEST_DATABASE_URL', url);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL must',
    );
    expect(vi.mocked(knex)).not.toHaveBeenCalled();
  });

  it('validates PostgreSQL 17 and returns only safe target metadata', async () => {
    const admin = makeAdmin();
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).resolves.toEqual({
      database: 'cinebook_core_test',
      majorVersion: 17,
    });
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('rejects a server whose actual database name differs from the URL target', async () => {
    const admin = makeAdmin({ database: 'core_db' });
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL resolved to a different database than expected',
    );
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('rejects a PostgreSQL server with a different major version', async () => {
    const admin = makeAdmin({ version: 160005 });
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL must connect to PostgreSQL 17',
    );
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('rejects a non-empty public schema', async () => {
    const admin = makeAdmin({ publicTables: 1 });
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL public schema must not contain tables',
    );
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('requires btree_gist to exist on the connection search path', async () => {
    const admin = makeAdmin({ extension: null });
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'CORE_TEST_DATABASE_URL requires extension btree_gist',
    );
  });

  it('rejects btree_gist when its schema is outside the search path', async () => {
    const admin = makeAdmin({
      extension: { extname: 'btree_gist', schema_name: 'extensions', on_search_path: false },
    });
    vi.mocked(knex).mockReturnValue(admin);
    await expect(validateTestDatabase(databaseOptions)).rejects.toThrow(
      'is not available through the connection search path',
    );
  });

  it('does not hide admin connection cleanup failure after validation failure', async () => {
    const admin = makeAdmin();
    admin.raw.mockRejectedValueOnce(
      Object.assign(new Error('sensitive ' + TEST_URL), { code: 'ECONNREFUSED' }),
    );
    admin.destroy.mockRejectedValueOnce(
      Object.assign(new Error('close failed'), { code: '08006' }),
    );
    vi.mocked(knex).mockReturnValue(admin);

    const result = validateTestDatabase(databaseOptions);
    await expect(result).rejects.toThrow('admin connection cleanup failed (08006)');
    await expect(result).rejects.not.toThrow('local_secret');
  });
});

describe('PostgreSQL test database helper setup and cleanup failures', () => {
  beforeEach(() => {
    vi.stubEnv('CORE_TEST_DATABASE_URL', TEST_URL);
    vi.mocked(knex).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('does not drop a schema when CREATE SCHEMA fails', async () => {
    const admin = makeAdmin();
    admin.schema.createSchema.mockRejectedValueOnce(
      Object.assign(new Error('create failed'), { code: '42501' }),
    );
    vi.mocked(knex).mockReturnValue(admin);
    const context = await openIsolatedTestDatabase(databaseOptions);

    await expect(context.createSchema()).rejects.toThrow(
      'could not create isolated schema (42501)',
    );
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    await context.close();
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('drops a successfully created schema when Knex initialization fails', async () => {
    const admin = makeAdmin();
    vi.mocked(knex)
      .mockReturnValueOnce(admin)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('sensitive ' + TEST_URL), { code: 'XX000' });
      });
    const context = await openIsolatedTestDatabase(databaseOptions);

    const result = context.createSchema();
    await expect(result).rejects.toThrow('could not initialize isolated schema (XX000)');
    await expect(result).rejects.not.toThrow('local_secret');
    expect(admin.schema.createSchema).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();
    await context.close();
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();
  });

  it('retains tracking when DROP SCHEMA fails and makes repeated close safe', async () => {
    const admin = makeAdmin();
    const scopedDb = {
      raw: vi.fn(async () => ({
        rows: [{ extname: 'btree_gist', schema_name: 'public', on_search_path: true }],
      })),
      destroy: vi.fn(async () => {}),
    };
    admin.schema.dropSchema.mockRejectedValueOnce(
      Object.assign(new Error('drop failed'), { code: '42501' }),
    );
    vi.mocked(knex).mockReturnValueOnce(admin).mockReturnValueOnce(scopedDb);
    const context = await openIsolatedTestDatabase(databaseOptions);
    const schema = await context.createSchema();

    await expect(schema.close()).rejects.toThrow('could not drop owned schema helper_test_');
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();

    await context.close();
    await context.close();
    await schema.close();
    expect(admin.schema.dropSchema).toHaveBeenCalledTimes(2);
    expect(scopedDb.destroy).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledTimes(2);
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('does not include the URL or password in setup and cleanup errors', async () => {
    const admin = makeAdmin();
    admin.schema.createSchema.mockRejectedValueOnce(
      Object.assign(new Error('sensitive ' + TEST_URL), { code: '42501' }),
    );
    vi.mocked(knex).mockReturnValue(admin);
    const context = await openIsolatedTestDatabase(databaseOptions);
    const result = context.createSchema();
    await expect(result).rejects.not.toThrow('local_secret');
    await context.close();
  });
});
