import { randomUUID } from 'node:crypto';
import knex from 'knex';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function connectionDetails(envName, expectedDatabase) {
  const value = process.env[envName];
  if (!value) throw new Error(envName + ' is required to run PostgreSQL integration tests');

  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error(envName + ' must be a valid PostgreSQL URL');
  }

  if (
    !['postgres:', 'postgresql:'].includes(endpoint.protocol) ||
    !LOOPBACK_HOSTS.has(endpoint.hostname) ||
    !endpoint.port ||
    endpoint.pathname !== '/' + expectedDatabase ||
    !endpoint.username ||
    !endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error(
      envName +
        ' must use explicit credentials and port on loopback, target /' +
        expectedDatabase +
        ', and have no query or fragment',
    );
  }

  return value;
}

function safeCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
    ? ' (' + error.code + ')'
    : '';
}

function safeFailure(envName, action, error) {
  return new Error(envName + ' ' + action + safeCode(error));
}

async function verifyExtensionOnSearchPath(db, envName, requiredExtension) {
  if (!requiredExtension) return;

  const {
    rows: [extension],
  } = await db.raw(
    'select e.extname, n.nspname as schema_name, ' +
      'n.nspname = any(current_schemas(true)) as on_search_path ' +
      'from pg_extension e join pg_namespace n on n.oid = e.extnamespace ' +
      'where e.extname = ?',
    [requiredExtension],
  );

  if (!extension) {
    throw new Error(envName + ' requires extension ' + requiredExtension);
  }
  if (!extension.on_search_path) {
    throw new Error(
      envName +
        ' extension ' +
        requiredExtension +
        ' is not available through the connection search path',
    );
  }
}

async function connectAndValidate({ envName, expectedDatabase, requiredExtension }) {
  const connectionString = connectionDetails(envName, expectedDatabase);
  let admin;

  try {
    admin = knex({
      client: 'pg',
      connection: { connectionString, connectionTimeoutMillis: 5000 },
      pool: { min: 0, max: 2 },
    });

    const {
      rows: [server],
    } = await admin.raw(
      "select current_database() as db, current_setting('server_version_num')::integer as version",
    );
    if (server.db !== expectedDatabase) {
      throw new Error(envName + ' resolved to a different database than expected');
    }
    if (Math.floor(server.version / 10000) !== 17) {
      throw new Error(envName + ' must connect to PostgreSQL 17');
    }

    const {
      rows: [publicTables],
    } = await admin.raw(
      "select count(*)::integer as total from pg_tables where schemaname = 'public'",
    );
    if (publicTables.total !== 0) {
      throw new Error(envName + ' public schema must not contain tables');
    }

    await verifyExtensionOnSearchPath(admin, envName, requiredExtension);
    return { admin, connectionString, server };
  } catch (error) {
    const primaryMessage =
      error instanceof Error && error.message.startsWith(envName)
        ? error.message
        : envName + ' connection or safety validation failed' + safeCode(error);

    if (admin) {
      try {
        await admin.destroy();
      } catch (cleanupError) {
        throw new Error(
          primaryMessage +
            '; ' +
            envName +
            ' admin connection cleanup failed' +
            safeCode(cleanupError),
        );
      }
    }

    throw new Error(primaryMessage);
  }
}

async function closeAdmin(admin, envName) {
  try {
    await admin.destroy();
  } catch (error) {
    throw safeFailure(envName, 'admin connection cleanup failed', error);
  }
}

export async function validateTestDatabase(options) {
  const { admin, server } = await connectAndValidate(options);
  await closeAdmin(admin, options.envName);
  return { database: server.db, majorVersion: Math.floor(server.version / 10000) };
}

export async function openIsolatedTestDatabase({
  envName,
  expectedDatabase,
  schemaPrefix,
  requiredExtension,
}) {
  const { admin, connectionString } = await connectAndValidate({
    envName,
    expectedDatabase,
    requiredExtension,
  });
  const schemas = new Map();
  const pendingCreates = new Set();
  let closeStarted = false;
  let closed = false;
  let closePromise;

  async function waitForPendingCreates() {
    while (pendingCreates.size > 0) {
      await Promise.allSettled([...pendingCreates]);
    }
  }

  async function cleanupSchema(schemaName) {
    const entry = schemas.get(schemaName);
    if (!entry) return;
    if (entry.cleanupPromise) return entry.cleanupPromise;

    const cleanupPromise = (async () => {
      if (entry.db && !entry.dbDestroyed) {
        try {
          await entry.db.destroy();
          entry.dbDestroyed = true;
        } catch (error) {
          throw safeFailure(envName, 'scoped connection cleanup failed', error);
        }
      }

      try {
        await admin.schema.dropSchema(schemaName, true);
      } catch (error) {
        throw safeFailure(envName, 'could not drop owned schema ' + schemaName, error);
      }

      schemas.delete(schemaName);
    })();

    entry.cleanupPromise = cleanupPromise;
    try {
      await cleanupPromise;
    } finally {
      if (entry.cleanupPromise === cleanupPromise) entry.cleanupPromise = undefined;
    }
  }

  async function closeContext() {
    await waitForPendingCreates();

    const failures = [];
    for (const schemaName of [...schemas.keys()]) {
      try {
        await cleanupSchema(schemaName);
      } catch (error) {
        failures.push(error.message);
      }
    }

    if (failures.length) {
      throw new Error(envName + ' schema cleanup failed: ' + failures.join('; '));
    }

    await closeAdmin(admin, envName);
    closed = true;
  }

  function createSchema() {
    if (closeStarted || closed) {
      return Promise.reject(new Error('Test database context is closing or already closed'));
    }

    const schemaName = schemaPrefix + randomUUID().replaceAll('-', '');
    const operation = (async () => {
      let created = false;
      try {
        await admin.schema.createSchema(schemaName);
        created = true;
        const entry = { db: null, dbDestroyed: false, cleanupPromise: undefined };
        schemas.set(schemaName, entry);

        const db = knex({
          client: 'pg',
          connection: { connectionString, connectionTimeoutMillis: 5000 },
          searchPath: [schemaName, 'public'],
          pool: { min: 0, max: 4 },
        });
        entry.db = db;
        await verifyExtensionOnSearchPath(db, envName, requiredExtension);

        return {
          db,
          name: schemaName,
          close: () => cleanupSchema(schemaName),
        };
      } catch (error) {
        const primaryMessage = safeFailure(
          envName,
          created ? 'could not initialize isolated schema' : 'could not create isolated schema',
          error,
        ).message;

        if (created) {
          try {
            await cleanupSchema(schemaName);
          } catch (cleanupError) {
            throw new Error(primaryMessage + '; ' + cleanupError.message);
          }
        }
        throw new Error(primaryMessage);
      }
    })();

    const tracked = operation
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        pendingCreates.delete(tracked);
      });
    pendingCreates.add(tracked);

    return operation;
  }

  return {
    createSchema,
    async close() {
      if (closed) return;
      closeStarted = true;
      if (closePromise) return closePromise;

      closePromise = closeContext();
      try {
        await closePromise;
      } finally {
        closePromise = undefined;
      }
    },
  };
}
