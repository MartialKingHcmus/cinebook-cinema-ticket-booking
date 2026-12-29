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

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeScopedDb({ raw, onDestroy } = {}) {
  return {
    raw:
      raw ??
      vi.fn(async () => ({
        rows: [{ extname: 'btree_gist', schema_name: 'public', on_search_path: true }],
      })),
    destroy: vi.fn(async () => {
      onDestroy?.();
    }),
  };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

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

describe('PostgreSQL test database helper concurrent createSchema and close', () => {
  beforeEach(() => {
    vi.stubEnv('CORE_TEST_DATABASE_URL', TEST_URL);
    vi.mocked(knex).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('waits for a pending CREATE SCHEMA before cleanup and admin destroy, and rejects new creates while closing', async () => {
    const events = [];
    const createGate = createDeferred();
    let createdName;
    const admin = makeAdmin();
    admin.schema.createSchema.mockImplementationOnce(async (name) => {
      createdName = name;
      events.push('create:start:' + name);
      await createGate.promise;
      events.push('create:done:' + name);
    });
    admin.schema.dropSchema.mockImplementationOnce(async (name) => {
      events.push('drop:' + name);
    });
    admin.destroy.mockImplementationOnce(async () => {
      events.push('admin:destroy');
    });
    const scopedDb = makeScopedDb({
      onDestroy: () => events.push('scoped:destroy'),
    });
    vi.mocked(knex).mockReturnValueOnce(admin).mockReturnValueOnce(scopedDb);

    const context = await openIsolatedTestDatabase(databaseOptions);
    const pendingCreate = context.createSchema();
    let closeSettled = false;
    const closing = context.close().then(() => {
      closeSettled = true;
    });

    await flushMicrotasks();
    expect(closeSettled).toBe(false);
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    expect(admin.destroy).not.toHaveBeenCalled();

    await expect(context.createSchema()).rejects.toThrow(
      'Test database context is closing or already closed',
    );
    expect(admin.schema.createSchema).toHaveBeenCalledOnce();

    createGate.resolve();
    const created = await pendingCreate;
    await closing;

    expect(created.name).toBe(createdName);
    expect(scopedDb.destroy).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledWith(created.name, true);
    expect(admin.destroy).toHaveBeenCalledOnce();
    expect(events).toEqual([
      'create:start:' + created.name,
      'create:done:' + created.name,
      'scoped:destroy',
      'drop:' + created.name,
      'admin:destroy',
    ]);

    await expect(context.createSchema()).rejects.toThrow(
      'Test database context is closing or already closed',
    );
  });

  it('waits for pending post-create extension verification before cleanup and admin destroy', async () => {
    const events = [];
    const verifyGate = createDeferred();
    const admin = makeAdmin();
    admin.schema.dropSchema.mockImplementationOnce(async (name) => {
      events.push('drop:' + name);
    });
    admin.destroy.mockImplementationOnce(async () => {
      events.push('admin:destroy');
    });
    const verifyRaw = vi.fn(async () => {
      events.push('verify:start');
      const result = await verifyGate.promise;
      events.push('verify:done');
      return result;
    });
    const scopedDb = makeScopedDb({
      raw: verifyRaw,
      onDestroy: () => events.push('scoped:destroy'),
    });
    vi.mocked(knex).mockReturnValueOnce(admin).mockReturnValueOnce(scopedDb);

    const context = await openIsolatedTestDatabase(databaseOptions);
    const pendingCreate = context.createSchema();

    await flushMicrotasks();
    expect(verifyRaw).toHaveBeenCalledOnce();

    let closeSettled = false;
    const closing = context.close().then(() => {
      closeSettled = true;
    });

    await flushMicrotasks();
    expect(closeSettled).toBe(false);
    expect(scopedDb.destroy).not.toHaveBeenCalled();
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    expect(admin.destroy).not.toHaveBeenCalled();

    verifyGate.resolve({
      rows: [{ extname: 'btree_gist', schema_name: 'public', on_search_path: true }],
    });
    const created = await pendingCreate;
    await closing;

    expect(scopedDb.destroy).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledWith(created.name, true);
    expect(admin.destroy).toHaveBeenCalledOnce();
    expect(events).toEqual([
      'verify:start',
      'verify:done',
      'scoped:destroy',
      'drop:' + created.name,
      'admin:destroy',
    ]);
  });

  it('cleans up other owned schemas when a pending CREATE SCHEMA fails during close without dropping unowned schemas or causing unhandled rejections', async () => {
    const events = [];
    const createGate = createDeferred();
    const admin = makeAdmin();
    admin.schema.createSchema
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        await createGate.promise;
      });
    admin.schema.dropSchema.mockImplementationOnce(async (name) => {
      events.push('drop:' + name);
    });
    admin.destroy.mockImplementationOnce(async () => {
      events.push('admin:destroy');
    });
    const existingDb = makeScopedDb({ onDestroy: () => events.push('existing:destroy') });
    vi.mocked(knex).mockReturnValueOnce(admin).mockReturnValueOnce(existingDb);

    const context = await openIsolatedTestDatabase(databaseOptions);
    const existing = await context.createSchema();

    const failingCreate = context.createSchema();
    const failingCreateResult = failingCreate.then(
      () => ({ rejected: false }),
      (error) => ({ rejected: true, error }),
    );
    let closeSettled = false;
    const closing = context.close().then(() => {
      closeSettled = true;
    });

    await flushMicrotasks();
    expect(closeSettled).toBe(false);
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    expect(admin.destroy).not.toHaveBeenCalled();

    createGate.reject(Object.assign(new Error('sensitive ' + TEST_URL), { code: '42501' }));

    await closing;
    const outcome = await failingCreateResult;
    expect(outcome.rejected).toBe(true);
    expect(outcome.error.message).toContain('could not create isolated schema (42501)');
    expect(outcome.error.message).not.toContain('local_secret');

    expect(existingDb.destroy).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledOnce();
    expect(admin.schema.dropSchema).toHaveBeenCalledWith(existing.name, true);
    expect(admin.destroy).toHaveBeenCalledOnce();
    expect(events).toEqual(['existing:destroy', 'drop:' + existing.name, 'admin:destroy']);
  });

  it('retries failed cleanup of a pending schema whose initialization rejects during close', async () => {
    const verifyGate = createDeferred();
    const admin = makeAdmin();
    const droppedSchemas = [];
    admin.schema.dropSchema
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error('sensitive ' + TEST_URL), { code: '42501' });
      })
      .mockImplementation(async (name) => {
        droppedSchemas.push(name);
      });
    const existingDb = makeScopedDb();
    const failingRaw = vi.fn(async () => verifyGate.promise);
    const failingDb = makeScopedDb({ raw: failingRaw });
    vi.mocked(knex)
      .mockReturnValueOnce(admin)
      .mockReturnValueOnce(existingDb)
      .mockReturnValueOnce(failingDb);

    const context = await openIsolatedTestDatabase(databaseOptions);
    const existing = await context.createSchema();
    const failingInit = context.createSchema();

    await flushMicrotasks();
    expect(failingRaw).toHaveBeenCalledOnce();

    const failingInitResult = failingInit.then(
      () => ({ rejected: false }),
      (error) => ({ rejected: true, error }),
    );

    let closeSettled = false;
    const closing = context.close().then(() => {
      closeSettled = true;
    });

    await flushMicrotasks();
    expect(closeSettled).toBe(false);
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    expect(admin.destroy).not.toHaveBeenCalled();

    verifyGate.reject(Object.assign(new Error('sensitive ' + TEST_URL), { code: '08006' }));

    await closing;
    const outcome = await failingInitResult;
    expect(outcome.rejected).toBe(true);
    expect(outcome.error.message).toContain('could not initialize isolated schema (08006)');
    expect(outcome.error.message).toContain('could not drop owned schema helper_test_');
    expect(outcome.error.message).not.toContain('local_secret');

    expect(admin.schema.dropSchema).toHaveBeenCalledTimes(3);
    expect(droppedSchemas).toHaveLength(2);
    expect(droppedSchemas).toContain(existing.name);
    expect(existingDb.destroy).toHaveBeenCalledOnce();
    expect(failingDb.destroy).toHaveBeenCalledOnce();
    expect(admin.destroy).toHaveBeenCalledOnce();
  });

  it('deduplicates concurrent and repeated close calls while waiting for pending creates', async () => {
    const createGate = createDeferred();
    const admin = makeAdmin();
    admin.schema.createSchema
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        await createGate.promise;
      });
    const existingDb = makeScopedDb();
    const pendingDb = makeScopedDb();
    vi.mocked(knex)
      .mockReturnValueOnce(admin)
      .mockReturnValueOnce(existingDb)
      .mockReturnValueOnce(pendingDb);

    const context = await openIsolatedTestDatabase(databaseOptions);
    const existing = await context.createSchema();
    const pendingCreate = context.createSchema();

    let close1Settled = false;
    let close2Settled = false;
    const close1 = context.close().then(() => {
      close1Settled = true;
    });
    const close2 = context.close().then(() => {
      close2Settled = true;
    });

    await flushMicrotasks();
    expect(close1Settled).toBe(false);
    expect(close2Settled).toBe(false);
    expect(admin.schema.dropSchema).not.toHaveBeenCalled();
    expect(admin.destroy).not.toHaveBeenCalled();

    createGate.resolve();
    const created = await pendingCreate;
    await Promise.all([close1, close2]);
    await context.close();

    expect(admin.schema.dropSchema).toHaveBeenCalledTimes(2);
    expect(admin.schema.dropSchema).toHaveBeenCalledWith(existing.name, true);
    expect(admin.schema.dropSchema).toHaveBeenCalledWith(created.name, true);
    expect(existingDb.destroy).toHaveBeenCalledOnce();
    expect(pendingDb.destroy).toHaveBeenCalledOnce();
    expect(admin.destroy).toHaveBeenCalledOnce();
  });
});
