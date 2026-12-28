import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  configureGovernedSessionSettings,
  loadGovernedMigrationConfig,
  parseGovernedDatabaseUrl,
  resolvePostgresTlsConfig,
  sanitizeCredentialError,
  verifyGovernedSearchPath,
} from './credential-config.js';
import { verifyDisposableCapability } from './disposable-cluster.js';
import { BUSINESS_SCHEMA, METADATA_SCHEMA, getServiceProfile, quoteIdent } from './profiles.js';
import {
  GovernanceError,
  attachRollbackOutcome,
  beginVerifiedTransaction,
  commitVerifiedTransaction,
  safeRollback,
  withExclusiveClient,
} from './provision.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const defaultKnex = coreReq('knex');
const { Client } = coreReq('pg');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SERVICE_DIRS = Object.freeze({
  core: path.resolve(HERE, '../../../services/core-service'),
  payment: path.resolve(HERE, '../../../services/payment-service'),
  notification: path.resolve(HERE, '../../../services/notification-service'),
});

export const MIGRATION_LOCK_NAMESPACE = 'cinebook_gov2_migrate';
export const MIGRATION_TABLE_NAME = 'knex_migrations';
export const MIGRATION_LOCK_TABLE_NAME = 'knex_migrations_lock';
const MIGRATION_SEQ_NAME = 'knex_migrations_id_seq';
const MIGRATION_LOCK_SEQ_NAME = 'knex_migrations_lock_index_seq';
const LEDGER_OBJECT_NAMES = Object.freeze([
  MIGRATION_TABLE_NAME,
  MIGRATION_LOCK_TABLE_NAME,
  MIGRATION_SEQ_NAME,
  MIGRATION_LOCK_SEQ_NAME,
]);
const EXPECTED_LEDGER_RELKINDS = Object.freeze({
  [MIGRATION_TABLE_NAME]: 'r',
  [MIGRATION_LOCK_TABLE_NAME]: 'r',
  [MIGRATION_SEQ_NAME]: 'S',
  [MIGRATION_LOCK_SEQ_NAME]: 'S',
});
const LEDGER_TABLES = Object.freeze([MIGRATION_TABLE_NAME, MIGRATION_LOCK_TABLE_NAME]);

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30000;
const DEFAULT_ADVISORY_LOCK_WAIT_MS = 5000;
const DEFAULT_DESTROY_TIMEOUT_MS = 5000;
const LOCK_POLL_INTERVAL_MS = 25;
const SAFE_APP_NAME_PATTERN = /^[a-zA-Z0-9_.-]{1,63}$/;
const PINNED_SESSION_POOLS = new WeakSet();
const READ_ONLY_SQL_START_PATTERN =
  /^(SELECT|SHOW|EXPLAIN|VALUES|TABLE|SET|RESET|DISCARD|SAVEPOINT|RELEASE|BEGIN|START|COMMIT|END|ROLLBACK|ABORT|PREPARE|DEALLOCATE|LISTEN|UNLISTEN|NOTIFY|CHECKPOINT|COMMENT|SECURITY|REASSIGN)\b/i;
const AUTOCOMMIT_WRITE_SQL_PATTERN =
  /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|MERGE|DO|CALL|COPY|REFRESH|WITH)\b/i;
const LEDGER_ONLY_DDL_DML_PATTERN = /\b(knex_migrations|knex_migrations_lock)\b/i;
const NON_LEDGER_SCHEMA_WRITE_PATTERN =
  /^(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|SEQUENCE|TYPE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|PROCEDURE|TRIGGER|SCHEMA)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?!["']?migration_meta["']?\.)["']?(?!knex_migrations(?:_lock)?\b)/i;

function assertPositiveInt(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 600_000) {
    throw new GovernanceError(
      'GOV2_INVALID_OPTION',
      `${label} must be a positive integer <= 600000`,
    );
  }
  return value;
}

async function withTimeout(promise, ms, code, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new GovernanceError(code, message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyAndElevateMigratorConnection(
  conn,
  {
    profile,
    expectedDatabase,
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
    applicationName = `cinebook_gov2_migrator_${profile.service}`,
  },
) {
  assertPositiveInt(lockTimeoutMs, 'lockTimeoutMs');
  assertPositiveInt(statementTimeoutMs, 'statementTimeoutMs');
  if (!SAFE_APP_NAME_PATTERN.test(applicationName)) {
    throw new GovernanceError('GOV2_INVALID_OPTION', 'Invalid application_name');
  }

  await configureGovernedSessionSettings(conn, {
    lockTimeoutMs,
    statementTimeoutMs,
    applicationName,
    searchPath: 'pg_catalog',
  });

  const {
    rows: [pre],
  } = await conn.query(
    `
      SELECT pg_catalog.current_database() AS db,
             session_user AS session_user,
             current_user AS current_user,
             r.rolsuper,
             r.rolcreatedb,
             r.rolcreaterole,
             r.rolreplication,
             r.rolbypassrls,
             r.rolcanlogin,
             r.rolinherit,
             pg_catalog.pg_has_role(session_user, $1, 'SET') AS can_set_owner,
             pg_catalog.pg_has_role(session_user, $1, 'USAGE') AS inherits_owner,
             COALESCE((
               SELECT m.admin_option
               FROM pg_catalog.pg_auth_members m
               JOIN pg_catalog.pg_roles owner_r ON owner_r.oid = m.roleid
               JOIN pg_catalog.pg_roles member_r ON member_r.oid = m.member
               WHERE owner_r.rolname = $1 AND member_r.rolname = session_user
               LIMIT 1
             ), false) AS has_admin_option,
             pg_catalog.has_schema_privilege(session_user, $2, 'CREATE') AS pre_public_create,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $3
             ) AS meta_exists,
             CASE
               WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $3)
               THEN pg_catalog.has_schema_privilege(session_user, $3, 'USAGE')
               ELSE false
             END AS pre_meta_usage,
             CASE
               WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $3)
               THEN pg_catalog.has_schema_privilege(session_user, $3, 'CREATE')
               ELSE false
             END AS pre_meta_create
      FROM pg_catalog.pg_roles r
      WHERE r.rolname = session_user
    `,
    [profile.ownerRole, BUSINESS_SCHEMA, METADATA_SCHEMA],
  );

  if (!pre) {
    throw new GovernanceError(
      'GOV2_MIGRATOR_IDENTITY_FAILED',
      'Unable to verify migrator role catalog entry',
    );
  }
  if (expectedDatabase !== undefined && pre.db !== expectedDatabase) {
    throw new GovernanceError(
      'GOV2_DATABASE_MISMATCH',
      `Migrator connected to unexpected database "${pre.db}"`,
    );
  }
  if (pre.session_user !== profile.migratorRole || pre.current_user !== profile.migratorRole) {
    throw new GovernanceError(
      'GOV2_UNEXPECTED_DB_USER',
      `Migrator session must authenticate strictly as "${profile.migratorRole}"`,
    );
  }
  if (
    pre.rolsuper ||
    pre.rolcreatedb ||
    pre.rolcreaterole ||
    pre.rolreplication ||
    pre.rolbypassrls ||
    !pre.rolcanlogin ||
    pre.rolinherit
  ) {
    throw new GovernanceError(
      'GOV2_MIGRATOR_ATTRIBUTE_DRIFT',
      `Migrator role "${profile.migratorRole}" must be non-privileged, LOGIN, NOINHERIT`,
    );
  }
  if (!pre.can_set_owner || pre.inherits_owner || pre.has_admin_option) {
    throw new GovernanceError(
      'GOV2_MIGRATOR_MEMBERSHIP_DRIFT',
      `Migrator "${profile.migratorRole}" must have INHERIT FALSE, SET TRUE, ADMIN FALSE on "${profile.ownerRole}"`,
    );
  }
  if (!pre.meta_exists) {
    throw new GovernanceError(
      'GOV2_METADATA_SCHEMA_MISSING',
      `Required metadata schema "${METADATA_SCHEMA}" does not exist`,
    );
  }
  if (pre.pre_public_create || pre.pre_meta_usage || pre.pre_meta_create) {
    throw new GovernanceError(
      'GOV2_MIGRATOR_PRE_ROLE_PRIVILEGE_DRIFT',
      `Migrator "${profile.migratorRole}" must not hold DDL or metadata privileges before SET ROLE`,
    );
  }

  await conn.query(`SET ROLE ${quoteIdent(profile.ownerRole)}`);

  const {
    rows: [post],
  } = await conn.query(
    `
      SELECT session_user AS session_user,
             current_user AS current_user,
             pg_catalog.pg_backend_pid() AS backend_pid,
             pg_catalog.current_setting('server_version') AS server_version,
             r.rolsuper,
             r.rolcreatedb,
             r.rolcreaterole,
             r.rolreplication,
             r.rolbypassrls,
             r.rolcanlogin,
             pg_catalog.has_schema_privilege(current_user, $1, 'USAGE') AS public_usage,
             pg_catalog.has_schema_privilege(current_user, $1, 'CREATE') AS public_create,
             (
               SELECT pg_catalog.pg_get_userbyid(n.nspowner)
               FROM pg_catalog.pg_namespace n
               WHERE n.nspname = $2
             ) AS meta_owner,
             pg_catalog.has_schema_privilege(current_user, $2, 'USAGE') AS meta_usage,
             pg_catalog.has_schema_privilege(current_user, $2, 'CREATE') AS meta_create
      FROM pg_catalog.pg_roles r
      WHERE r.rolname = current_user
    `,
    [BUSINESS_SCHEMA, METADATA_SCHEMA],
  );

  if (
    !post ||
    post.session_user !== profile.migratorRole ||
    post.current_user !== profile.ownerRole
  ) {
    throw new GovernanceError(
      'GOV2_SET_ROLE_VERIFICATION_FAILED',
      `SET ROLE to "${profile.ownerRole}" did not take effect`,
    );
  }
  if (
    post.rolsuper ||
    post.rolcreatedb ||
    post.rolcreaterole ||
    post.rolreplication ||
    post.rolbypassrls ||
    post.rolcanlogin
  ) {
    throw new GovernanceError(
      'GOV2_OWNER_ATTRIBUTE_DRIFT',
      `Owner role "${profile.ownerRole}" must be non-privileged NOLOGIN`,
    );
  }
  if (!post.public_usage || !post.public_create) {
    throw new GovernanceError(
      'GOV2_OWNER_SCHEMA_DRIFT',
      `Owner "${profile.ownerRole}" requires USAGE and CREATE on "${BUSINESS_SCHEMA}"`,
    );
  }
  if (post.meta_owner !== profile.ownerRole || !post.meta_usage || !post.meta_create) {
    throw new GovernanceError(
      'GOV2_METADATA_SCHEMA_DRIFT',
      `Schema "${METADATA_SCHEMA}" must be owned by "${profile.ownerRole}" with USAGE/CREATE`,
    );
  }

  for (const extName of profile.requiredExtensions) {
    const {
      rows: [ext],
    } = await conn.query(
      `
        SELECT e.extname,
               n.nspname AS schema_name,
               r.rolsuper AS owner_is_super
        FROM pg_catalog.pg_extension e
        JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
        JOIN pg_catalog.pg_roles r ON r.oid = e.extowner
        WHERE e.extname = $1
      `,
      [extName],
    );
    if (!ext || ext.schema_name !== BUSINESS_SCHEMA || !ext.owner_is_super) {
      throw new GovernanceError(
        'GOV2_REQUIRED_EXTENSION_MISSING',
        `Required extension "${extName}" must be provisioned in "${BUSINESS_SCHEMA}" by a DBA superuser`,
      );
    }
  }

  // Leave pg_catalog implicit first so unqualified DDL targets public (not pg_catalog)
  // while btree_gist in public stays on current_schemas(true) and pg_temp stays last.
  await configureGovernedSessionSettings(conn, {
    searchPath: `${BUSINESS_SCHEMA}, pg_temp`,
  });
  await verifyGovernedSearchPath(conn, {
    businessSchema: BUSINESS_SCHEMA,
    contextLabel: 'Migrator',
  });

  const versionMatch = /^(\d+\.\d+)/.exec(String(post.server_version ?? ''));
  const serverVersion = versionMatch ? versionMatch[1] : undefined;
  return Object.freeze({
    backendPid: Number(post.backend_pid),
    serverVersion,
  });
}

function makePoolError(code, message, extra = {}) {
  const err = new GovernanceError(code, message);
  Object.assign(err, extra);
  return err;
}

export function createPinnedSessionPool(
  client,
  { acquireTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS, sessionId = 'gov2_pinned_1' } = {},
) {
  if (!client || typeof client.query !== 'function') {
    throw new GovernanceError(
      'GOV2_INVALID_OPTION',
      'createPinnedSessionPool requires a valid connected PostgreSQL client',
    );
  }
  assertPositiveInt(acquireTimeoutMs, 'acquireTimeoutMs');

  let state = 'idle'; // 'idle' | 'checked_out' | 'broken' | 'destroyed'
  let brokenReason = null;
  let acquireCount = 0;
  let releaseCount = 0;
  const waiters = [];

  function isSecondaryAlive() {
    return !client.__knex__disposed && !client._ending && !client._ended;
  }

  function isAlive() {
    return state !== 'broken' && state !== 'destroyed' && isSecondaryAlive();
  }

  function clearWaiter(waiter) {
    if (waiter.timer) {
      clearTimeout(waiter.timer);
      waiter.timer = null;
    }
  }

  function rejectAllWaiters(errorFactory) {
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      clearWaiter(waiter);
      waiter.reject(errorFactory());
    }
  }

  function markBroken(reason = 'Pinned advisory-lock session lost') {
    if (state === 'destroyed') {
      return;
    }
    if (state !== 'broken') {
      state = 'broken';
      brokenReason = typeof reason === 'string' && reason ? reason : 'Pinned session lost';
    }
    if (!client.__knex__disposed) {
      client.__knex__disposed = makePoolError('GOV2_LOCK_SESSION_LOST', brokenReason, {
        sessionLost: true,
      });
    }
    rejectAllWaiters(() =>
      makePoolError('GOV2_LOCK_SESSION_LOST', brokenReason, {
        sessionLost: true,
      }),
    );
  }

  function acquire() {
    if (state === 'destroyed') {
      return {
        promise: Promise.reject(
          makePoolError('GOV2_POOL_DESTROYED', 'Pinned migration session pool is destroyed'),
        ),
        abort() {},
      };
    }
    if (state === 'broken' || !isSecondaryAlive()) {
      markBroken(brokenReason ?? 'Pinned advisory-lock session is no longer usable');
      return {
        promise: Promise.reject(
          makePoolError(
            'GOV2_LOCK_SESSION_LOST',
            brokenReason ?? 'Pinned advisory-lock session is no longer usable',
            { sessionLost: true },
          ),
        ),
        abort() {},
      };
    }
    if (state === 'idle') {
      state = 'checked_out';
      client.__knexUid = sessionId;
      acquireCount += 1;
      return {
        promise: Promise.resolve(client),
        abort() {},
      };
    }

    let settled = false;
    let waiter;
    const promise = new Promise((resolve, reject) => {
      waiter = {
        resolve(conn) {
          if (settled) return;
          settled = true;
          clearWaiter(waiter);
          resolve(conn);
        },
        reject(err) {
          if (settled) return;
          settled = true;
          clearWaiter(waiter);
          reject(err);
        },
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        const idx = waiters.indexOf(waiter);
        if (idx >= 0) waiters.splice(idx, 1);
        waiter.reject(
          makePoolError(
            'GOV2_SINGLE_SESSION_BUSY',
            `Timed out after ${acquireTimeoutMs}ms waiting for the pinned single migration session`,
            { causeCode: 'SINGLE_SESSION_BUSY' },
          ),
        );
      }, acquireTimeoutMs);
      // Keep the timeout timer referenced while the waiter is active so the event loop stays alive
      // until acquireTimeoutMs rejects or clearWaiter clears it on settlement/abort/destroy.
      waiters.push(waiter);
    });

    return {
      promise,
      abort() {
        if (settled) return;
        const idx = waiters.indexOf(waiter);
        if (idx >= 0) waiters.splice(idx, 1);
        waiter.reject(
          makePoolError('GOV2_ACQUIRE_ABORTED', 'Pending single-session acquire was aborted'),
        );
      },
    };
  }

  function release(conn) {
    if (conn !== client || state !== 'checked_out') {
      return false;
    }
    releaseCount += 1;
    if (!isSecondaryAlive()) {
      markBroken('Pinned session closed while checked out');
      return false;
    }
    while (waiters.length > 0) {
      const next = waiters.shift();
      clearWaiter(next);
      client.__knexUid = sessionId;
      acquireCount += 1;
      next.resolve(client);
      return true;
    }
    state = 'idle';
    return true;
  }

  function destroy() {
    if (state === 'destroyed') {
      return Promise.resolve();
    }
    state = 'destroyed';
    rejectAllWaiters(() =>
      makePoolError('GOV2_POOL_DESTROYED', 'Pinned migration session pool was destroyed'),
    );
    return Promise.resolve();
  }

  const pool = Object.freeze({
    acquire,
    release,
    destroy,
    markBroken,
    numFree: () => (state === 'idle' && isAlive() ? 1 : 0),
    numUsed: () => (state === 'checked_out' ? 1 : 0),
    numPendingAcquires: () => waiters.length,
    isBroken: () => state === 'broken' || (state !== 'destroyed' && !isSecondaryAlive()),
    getState: () => state,
    getStats: () =>
      Object.freeze({
        state,
        createCount: 1,
        acquireCount,
        releaseCount,
        pendingAcquires: waiters.length,
      }),
  });

  PINNED_SESSION_POOLS.add(pool);
  return pool;
}

function extractSqlText(queryArg) {
  if (typeof queryArg === 'string') {
    return queryArg;
  }
  if (queryArg && typeof queryArg.text === 'string') {
    return queryArg.text;
  }
  return '';
}

function stripLeadingSqlComments(sql) {
  let text = sql.trimStart();
  for (;;) {
    if (text.startsWith('--')) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1).trimStart() : '';
      continue;
    }
    if (text.startsWith('/*')) {
      const end = text.indexOf('*/');
      text = end >= 0 ? text.slice(end + 2).trimStart() : '';
      continue;
    }
    return text;
  }
}

function classifyTxStatement(rawSql) {
  const cleaned = stripLeadingSqlComments(rawSql);
  if (!cleaned) return 'noop';
  if (/^(?:BEGIN|START\s+TRANSACTION)\b/i.test(cleaned)) return 'begin';
  if (/^(?:COMMIT|END)\b/i.test(cleaned)) return 'commit';
  if (/^ROLLBACK\s+TO\b/i.test(cleaned)) return 'rollback_to';
  if (/^(?:ROLLBACK|ABORT)\b/i.test(cleaned)) return 'rollback';
  if (READ_ONLY_SQL_START_PATTERN.test(cleaned)) return 'other_non_write';
  if (AUTOCOMMIT_WRITE_SQL_PATTERN.test(cleaned)) {
    if (
      LEDGER_ONLY_DDL_DML_PATTERN.test(cleaned) &&
      !NON_LEDGER_SCHEMA_WRITE_PATTERN.test(cleaned)
    ) {
      return 'ledger_write';
    }
    return 'business_write';
  }
  return 'unknown_write';
}

function attachSessionWireObserver(client, { onSessionBroken }) {
  const originalQuery = client.query.bind(client);
  const tracker = {
    active: false,
    detached: false,
    inTx: false,
    commitOutcomeUnknown: false,
    rollbackFailed: false,
    committedTxCount: 0,
    rollbackConfirmedCount: 0,
    ledgerBootstrapAutocommitCount: 0,
    businessAutocommitWriteCount: 0,
  };

  function beforeStatement(sql) {
    if (!tracker.active) return 'inactive';
    const kind = classifyTxStatement(sql);
    if (kind === 'begin') {
      tracker.inTx = true;
    } else if (!tracker.inTx) {
      if (kind === 'ledger_write') {
        tracker.ledgerBootstrapAutocommitCount += 1;
      } else if (kind === 'business_write' || kind === 'unknown_write') {
        tracker.businessAutocommitWriteCount += 1;
      }
    }
    return kind;
  }

  function afterStatement(kind, err) {
    if (!tracker.active || kind === 'inactive') return;
    if (kind === 'begin' && err) {
      tracker.inTx = false;
      return;
    }
    if (kind === 'commit') {
      if (err) {
        tracker.commitOutcomeUnknown = true;
        tracker.inTx = false;
        onSessionBroken('COMMIT acknowledgement failed; outcome is unknown');
      } else {
        tracker.inTx = false;
        tracker.committedTxCount += 1;
      }
      return;
    }
    if (kind === 'rollback') {
      if (err) {
        tracker.rollbackFailed = true;
        tracker.inTx = false;
      } else {
        tracker.inTx = false;
        tracker.rollbackConfirmedCount += 1;
      }
    }
  }

  function observedQuery(...args) {
    const sql = extractSqlText(args[0]);
    const kind = beforeStatement(sql);
    const lastIdx = args.length - 1;
    const maybeCb = lastIdx >= 0 && typeof args[lastIdx] === 'function' ? args[lastIdx] : null;

    if (maybeCb) {
      let called = false;
      const wrappedCb = (err, res) => {
        if (called) return;
        called = true;
        afterStatement(kind, err);
        maybeCb(err, res);
      };
      const nextArgs = [...args];
      nextArgs[lastIdx] = wrappedCb;
      return originalQuery(...nextArgs);
    }

    const result = originalQuery(...args);
    if (result && typeof result.then === 'function') {
      return result.then(
        (res) => {
          afterStatement(kind, null);
          return res;
        },
        (err) => {
          afterStatement(kind, err);
          throw err;
        },
      );
    }
    return result;
  }

  client.query = observedQuery;

  return {
    tracker,
    startExecution() {
      tracker.active = true;
    },
    stopExecution() {
      tracker.active = false;
    },
    detach() {
      if (!tracker.detached) {
        tracker.active = false;
        tracker.detached = true;
        if (client.query === observedQuery) {
          client.query = originalQuery;
        }
      }
    },
    snapshot() {
      return Object.freeze({
        inTx: tracker.inTx,
        commitOutcomeUnknown: tracker.commitOutcomeUnknown,
        rollbackFailed: tracker.rollbackFailed,
        committedTxCount: tracker.committedTxCount,
        rollbackConfirmedCount: tracker.rollbackConfirmedCount,
        ledgerBootstrapAutocommitCount: tracker.ledgerBootstrapAutocommitCount,
        businessAutocommitWriteCount: tracker.businessAutocommitWriteCount,
        autocommitWriteCount:
          tracker.ledgerBootstrapAutocommitCount + tracker.businessAutocommitWriteCount,
      });
    },
  };
}

export function createGovernedMigratorKnex({
  service,
  pinnedPool,
  serverVersion = undefined,
  migrationsDirectory = undefined,
  seedsDirectory = undefined,
  knexFactory = defaultKnex,
} = {}) {
  const profile = getServiceProfile(service);
  if (!pinnedPool || !PINNED_SESSION_POOLS.has(pinnedPool)) {
    throw new GovernanceError(
      'GOV2_INVALID_OPTION',
      'createGovernedMigratorKnex requires a PinnedSessionPool created by createPinnedSessionPool',
    );
  }
  const serviceDir = DEFAULT_SERVICE_DIRS[profile.service];
  const resolvedMigrationsDir = migrationsDirectory ?? path.join(serviceDir, 'src/db/migrations');
  const resolvedSeedsDir = seedsDirectory ?? path.join(serviceDir, 'src/db/seeds');

  return knexFactory({
    client: 'pg',
    ...(serverVersion ? { version: serverVersion } : {}),
    connectionPool: pinnedPool,
    migrations: {
      directory: resolvedMigrationsDir,
      extension: 'js',
      schemaName: METADATA_SCHEMA,
      tableName: MIGRATION_TABLE_NAME,
    },
    seeds: {
      directory: resolvedSeedsDir,
      extension: 'js',
    },
    log: {
      warn(message) {
        const safe = sanitizeCredentialError(
          'knex_migrator_warn',
          new GovernanceError('GOV2_KNEX_WARN', String(message)),
        );
        console.warn(safe.message);
      },
      error(message) {
        const safe = sanitizeCredentialError(
          'knex_migrator_error',
          new GovernanceError('GOV2_KNEX_ERROR', String(message)),
        );
        console.error(safe.message);
      },
      deprecate() {},
      debug() {},
    },
  });
}

function assertNoUnexpectedAclGrants(rawAcl, ownerRole, objectLabel) {
  if (!Array.isArray(rawAcl)) {
    return;
  }
  for (const entry of rawAcl) {
    if (!entry) continue;
    const eqIdx = entry.indexOf('=');
    const grantee = eqIdx >= 0 ? entry.slice(0, eqIdx) : entry;
    if (grantee !== ownerRole) {
      throw new GovernanceError(
        'GOV2_LEDGER_ACL_DRIFT',
        `Unexpected ACL grant on ledger object "${objectLabel}"`,
      );
    }
  }
}

export async function inspectMigrationLedgerState(client, profile) {
  const { rows } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             c.relname AS object_name,
             c.relkind::text AS object_kind,
             pg_catalog.pg_get_userbyid(c.relowner) AS owner_name,
             COALESCE(ARRAY(SELECT x::text FROM pg_catalog.unnest(c.relacl) AS x), ARRAY[]::text[]) AS acl
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT LIKE 'pg_%'
        AND n.nspname <> 'information_schema'
        AND c.relname = ANY($1::text[])
      ORDER BY n.nspname, c.relname
    `,
    [LEDGER_OBJECT_NAMES],
  );

  const foreignRows = rows.filter((r) => r.schema_name !== METADATA_SCHEMA);
  if (foreignRows.length > 0) {
    const locations = foreignRows.map((r) => `${r.schema_name}.${r.object_name}`).join(', ');
    throw new GovernanceError(
      'GOV2_LEGACY_LEDGER_DETECTED',
      `Detected migration ledger object(s) outside "${METADATA_SCHEMA}": ${locations}`,
    );
  }

  if (rows.length === 0) {
    return Object.freeze({ state: 'empty', objects: Object.freeze([]), lockRowCount: 0 });
  }

  const foundNames = new Set(rows.map((r) => r.object_name));
  const missingNames = LEDGER_OBJECT_NAMES.filter((name) => !foundNames.has(name));
  if (missingNames.length > 0) {
    throw new GovernanceError(
      'GOV2_INCONSISTENT_LEDGER',
      `Incomplete migration ledger in "${METADATA_SCHEMA}"; missing: ${missingNames.join(', ')}`,
    );
  }

  for (const row of rows) {
    const expectedKind = EXPECTED_LEDGER_RELKINDS[row.object_name];
    if (row.object_kind !== expectedKind) {
      throw new GovernanceError(
        'GOV2_INCONSISTENT_LEDGER',
        `Ledger object "${row.schema_name}.${row.object_name}" has invalid relkind "${row.object_kind}", expected "${expectedKind}"`,
      );
    }
    if (row.owner_name !== profile.ownerRole) {
      throw new GovernanceError(
        'GOV2_LEDGER_OWNERSHIP_DRIFT',
        `Ledger object "${row.schema_name}.${row.object_name}" is owned by "${row.owner_name}", expected "${profile.ownerRole}"`,
      );
    }
    assertNoUnexpectedAclGrants(
      row.acl,
      profile.ownerRole,
      `${row.schema_name}.${row.object_name}`,
    );
  }

  const { rows: lockRows } = await client.query(
    `SELECT is_locked FROM ${quoteIdent(METADATA_SCHEMA)}.${quoteIdent(MIGRATION_LOCK_TABLE_NAME)}`,
  );
  if (lockRows.length !== 1) {
    throw new GovernanceError(
      'GOV2_INCONSISTENT_LEDGER',
      `Expected exactly 1 row in "${METADATA_SCHEMA}.${MIGRATION_LOCK_TABLE_NAME}", found ${lockRows.length}`,
    );
  }
  if (Number(lockRows[0].is_locked) !== 0) {
    throw new GovernanceError(
      'GOV2_MIGRATION_LOCKED',
      `Migration ledger "${METADATA_SCHEMA}.${MIGRATION_LOCK_TABLE_NAME}" is currently locked`,
    );
  }

  return Object.freeze({
    state: 'ready',
    objects: Object.freeze(rows.map((r) => `${r.schema_name}.${r.object_name}`)),
    lockRowCount: lockRows.length,
  });
}

// Approved non-owner routine owners provisioned exclusively by DBA/bootstrap (CR-06 V2.1).
export const APPROVED_GOVERNED_ROUTINE_OWNERS = Object.freeze({
  core: Object.freeze({
    operator_update_oidc_policy: 'cb_core_policy_definer',
    maintenance_expire_stale_oidc_transactions: 'cb_core_cleanup_definer',
    maintenance_purge_expired_oidc_records: 'cb_core_cleanup_definer',
  }),
});
const MIGRATION_FILE_NAME_PATTERN = /^[0-9]{12}_[a-z0-9_]+\.js$/;

export async function verifyPostMigrationOwnership(client, profile) {
  const allowedExts = profile.requiredExtensions;

  const { rows: classes } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             c.relname AS object_name,
             c.relkind AS object_kind,
             pg_catalog.pg_get_userbyid(c.relowner) AS owner_name,
             r.rolsuper AS owner_is_super,
             (
               SELECT e.extname
               FROM pg_catalog.pg_depend d
               JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
               WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
                 AND d.objid = c.oid
                 AND d.deptype = 'e'
               LIMIT 1
             ) AS extension_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
      ORDER BY n.nspname, c.relname
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );

  for (const obj of classes) {
    if (obj.extension_name) {
      if (!allowedExts.includes(obj.extension_name) || !obj.owner_is_super) {
        throw new GovernanceError(
          'GOV2_EXTENSION_OWNERSHIP_DRIFT',
          `Unexpected extension object "${obj.schema_name}.${obj.object_name}"`,
        );
      }
      continue;
    }
    if (obj.schema_name === BUSINESS_SCHEMA && LEDGER_OBJECT_NAMES.includes(obj.object_name)) {
      throw new GovernanceError(
        'GOV2_LEGACY_LEDGER_DETECTED',
        `Ledger object "${obj.schema_name}.${obj.object_name}" must not exist in "${BUSINESS_SCHEMA}"`,
      );
    }
    if (obj.schema_name === METADATA_SCHEMA && !LEDGER_OBJECT_NAMES.includes(obj.object_name)) {
      throw new GovernanceError(
        'GOV2_UNEXPECTED_METADATA_OBJECT',
        `Unexpected object "${obj.schema_name}.${obj.object_name}" in "${METADATA_SCHEMA}"`,
      );
    }
    if (obj.owner_name !== profile.ownerRole) {
      throw new GovernanceError(
        'GOV2_OBJECT_OWNERSHIP_DRIFT',
        `Object "${obj.schema_name}.${obj.object_name}" owned by "${obj.owner_name}", expected "${profile.ownerRole}"`,
      );
    }
  }

  const { rows: types } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             t.typname AS type_name,
             pg_catalog.pg_get_userbyid(t.typowner) AS owner_name,
             r.rolsuper AS owner_is_super,
             (
               SELECT e.extname
               FROM pg_catalog.pg_depend d
               JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
               WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass
                 AND d.objid = t.oid
                 AND d.deptype = 'e'
               LIMIT 1
             ) AS extension_name
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_catalog.pg_roles r ON r.oid = t.typowner
      WHERE n.nspname = ANY($1::text[])
        AND t.typtype IN ('e', 'd')
      ORDER BY n.nspname, t.typname
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );

  for (const typ of types) {
    if (typ.extension_name) {
      if (!allowedExts.includes(typ.extension_name) || !typ.owner_is_super) {
        throw new GovernanceError(
          'GOV2_EXTENSION_OWNERSHIP_DRIFT',
          `Unexpected extension type "${typ.schema_name}.${typ.type_name}"`,
        );
      }
      continue;
    }
    if (typ.owner_name !== profile.ownerRole) {
      throw new GovernanceError(
        'GOV2_OBJECT_OWNERSHIP_DRIFT',
        `Type "${typ.schema_name}.${typ.type_name}" owned by "${typ.owner_name}", expected "${profile.ownerRole}"`,
      );
    }
  }

  const { rows: procs } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             p.proname AS proc_name,
             pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
             r.rolsuper AS owner_is_super,
             (
               SELECT e.extname
               FROM pg_catalog.pg_depend d
               JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
               WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
                 AND d.objid = p.oid
                 AND d.deptype = 'e'
               LIMIT 1
             ) AS extension_name
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      WHERE n.nspname = ANY($1::text[])
      ORDER BY n.nspname, p.proname
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );

  for (const proc of procs) {
    if (proc.extension_name) {
      if (!allowedExts.includes(proc.extension_name) || !proc.owner_is_super) {
        throw new GovernanceError(
          'GOV2_EXTENSION_OWNERSHIP_DRIFT',
          `Unexpected extension routine "${proc.schema_name}.${proc.proc_name}"`,
        );
      }
      continue;
    }
    const approvedNonOwner = APPROVED_GOVERNED_ROUTINE_OWNERS[profile.service]?.[proc.proc_name];
    const expectedOwner =
      proc.schema_name === BUSINESS_SCHEMA && approvedNonOwner
        ? approvedNonOwner
        : profile.ownerRole;
    if (proc.owner_name !== expectedOwner) {
      throw new GovernanceError(
        'GOV2_OBJECT_OWNERSHIP_DRIFT',
        `Routine "${proc.schema_name}.${proc.proc_name}" owned by "${proc.owner_name}", expected "${expectedOwner}"`,
      );
    }
  }

  return Object.freeze({
    businessTables: classes.filter(
      (o) => !o.extension_name && o.schema_name === BUSINESS_SCHEMA && o.object_kind === 'r',
    ).length,
    businessEnums: types.filter((t) => !t.extension_name && t.schema_name === BUSINESS_SCHEMA)
      .length,
    ledgerObjects: classes.filter((o) => !o.extension_name && o.schema_name === METADATA_SCHEMA)
      .length,
  });
}

async function acquireMigrationAdvisoryLock(client, lockKey, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let locked;
    try {
      const {
        rows: [row],
      } = await client.query(
        'SELECT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext($1), pg_catalog.hashtext($2)) AS locked',
        [MIGRATION_LOCK_NAMESPACE, lockKey],
      );
      if (typeof row?.locked !== 'boolean') {
        throw new GovernanceError(
          'GOV2_ADVISORY_LOCK_UNCERTAIN',
          'Unexpected non-boolean result from pg_try_advisory_lock',
        );
      }
      locked = row.locked;
    } catch (err) {
      throw sanitizeCredentialError('acquire_migration_lock', err);
    }
    if (locked) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new GovernanceError(
        'GOV2_ADVISORY_LOCK_TIMEOUT',
        `Timed out waiting for migration advisory lock on "${lockKey}"`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_INTERVAL_MS));
  }
}

async function releaseMigrationAdvisoryLock(client, lockKey) {
  const {
    rows: [row],
  } = await client.query(
    'SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext($1), pg_catalog.hashtext($2)) AS unlocked',
    [MIGRATION_LOCK_NAMESPACE, lockKey],
  );
  if (row?.unlocked !== true) {
    throw new GovernanceError(
      'GOV2_ADVISORY_UNLOCK_FAILED',
      `Failed to confirm release of migration advisory lock on "${lockKey}"`,
    );
  }
}

async function assertLockStillHeldOnSession(client, lockKey, expectedBackendPid = undefined) {
  const {
    rows: [row],
  } = await client.query(
    `
      SELECT pg_catalog.pg_backend_pid() AS backend_pid,
             EXISTS (
               SELECT 1
               FROM pg_catalog.pg_locks
               WHERE pid = pg_catalog.pg_backend_pid()
                 AND locktype = 'advisory'
                 AND granted = true
                 AND classid = pg_catalog.hashtext($1)::oid
                 AND objid = pg_catalog.hashtext($2)::oid
             ) AS held
    `,
    [MIGRATION_LOCK_NAMESPACE, lockKey],
  );
  if (expectedBackendPid !== undefined && Number(row?.backend_pid) !== expectedBackendPid) {
    throw new GovernanceError(
      'GOV2_LOCK_SESSION_LOST',
      `Migration session PID changed unexpectedly (expected ${expectedBackendPid})`,
    );
  }
  if (row?.held !== true) {
    throw new GovernanceError(
      'GOV2_LOCK_SESSION_LOST',
      `Migration advisory lock is no longer held on lock session for "${lockKey}"`,
    );
  }
}

function classifyMigrationFailure(error, { action, executionStarted, poolBroken, snap }) {
  const safe = sanitizeCredentialError(`run_governed_${action}`, error);
  if (snap.commitOutcomeUnknown) {
    const out = new GovernanceError(
      'GOV2_COMMIT_OUTCOME_UNKNOWN',
      `COMMIT acknowledgement failed during "${action}"; database state must be verified independently`,
    );
    out.causeCode = safe.code;
    out.txOutcome = 'COMMIT_OUTCOME_UNKNOWN';
    out.commitOutcomeUnknown = true;
    out.dbLocalCommitted = false;
    out.dbLocalRolledBack = false;
    out.partialEffectsPossible = true;
    out.persistentLockMayBeHeld = true;
    out.sessionLost = poolBroken;
    out.committedTxCount = snap.committedTxCount;
    out.autocommitWriteCount = snap.autocommitWriteCount;
    return out;
  }

  if (poolBroken || safe.code === 'GOV2_LOCK_SESSION_LOST') {
    const hasPartialEffects =
      snap.committedTxCount > 0 ||
      snap.businessAutocommitWriteCount > 0 ||
      snap.ledgerBootstrapAutocommitCount > 0;
    const out = new GovernanceError(
      'GOV2_LOCK_SESSION_LOST',
      safe.code === 'GOV2_LOCK_SESSION_LOST'
        ? safe.message
        : `Advisory-lock session was lost during "${action}" (${safe.code})`,
    );
    out.causeCode = safe.code;
    out.sessionLost = true;
    out.dbLocalCommitted = false;
    out.dbLocalRolledBack = false;
    out.partialEffectsPossible = hasPartialEffects;
    out.persistentLockMayBeHeld = executionStarted || hasPartialEffects;
    out.committedTxCount = snap.committedTxCount;
    out.autocommitWriteCount = snap.autocommitWriteCount;
    out.txOutcome = hasPartialEffects
      ? 'SESSION_LOST_WITH_PARTIAL_EFFECTS'
      : 'SESSION_LOST_BEFORE_COMMIT';
    return out;
  }

  if (snap.rollbackFailed) {
    safe.txOutcome = 'ROLLBACK_FAILED_UNKNOWN';
    safe.rollbackFailed = true;
    safe.dbLocalRolledBack = false;
    safe.dbLocalCommitted = false;
    safe.partialEffectsPossible = true;
    safe.persistentLockMayBeHeld = true;
    safe.committedTxCount = snap.committedTxCount;
    safe.autocommitWriteCount = snap.autocommitWriteCount;
    return safe;
  }

  if (executionStarted && (snap.committedTxCount > 0 || snap.businessAutocommitWriteCount > 0)) {
    safe.txOutcome =
      snap.committedTxCount === 0 ? 'AUTOCOMMIT_PARTIAL_OR_UNKNOWN' : 'PARTIAL_EFFECTS_ON_FAILURE';
    safe.dbLocalRolledBack = false;
    safe.dbLocalCommitted = false;
    safe.partialEffectsPossible = true;
    safe.committedTxCount = snap.committedTxCount;
    safe.autocommitWriteCount = snap.autocommitWriteCount;
    return safe;
  }

  if (executionStarted && snap.rollbackConfirmedCount > 0 && !snap.inTx) {
    safe.txOutcome = 'CONFIRMED_ROLLED_BACK';
    safe.dbLocalRolledBack = true;
    safe.dbLocalCommitted = false;
    safe.partialEffectsPossible = snap.ledgerBootstrapAutocommitCount > 0;
    safe.committedTxCount = 0;
    safe.autocommitWriteCount = snap.autocommitWriteCount;
    return safe;
  }

  safe.txOutcome = executionStarted ? 'EXECUTION_FAILED_UNKNOWN' : 'PRE_EXECUTION_FAILED';
  safe.dbLocalRolledBack = false;
  safe.dbLocalCommitted = false;
  safe.partialEffectsPossible =
    executionStarted &&
    (snap.ledgerBootstrapAutocommitCount > 0 || snap.businessAutocommitWriteCount > 0);
  safe.committedTxCount = snap.committedTxCount;
  safe.autocommitWriteCount = snap.autocommitWriteCount;
  return safe;
}

export async function runGovernedMigrations({
  service,
  env = process.env,
  databaseUrl = undefined,
  expectedDatabase = undefined,
  action = 'latest',
  all = false,
  migrationName = undefined,
  migrationsDirectory = undefined,
  seedsDirectory = undefined,
  seedSpecific = undefined,
  lockAcquireTimeoutMs = DEFAULT_ADVISORY_LOCK_WAIT_MS,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  acquireTimeoutMs = undefined,
  statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
  connectionTimeoutMillis = DEFAULT_CONNECT_TIMEOUT_MS,
  knexFactory = defaultKnex,
  clientFactory = (opts) => new Client(opts),
} = {}) {
  const profile = getServiceProfile(service);
  if (!['latest', 'rollback', 'down', 'status', 'seed'].includes(action)) {
    throw new GovernanceError(
      'GOV2_INVALID_ACTION',
      'Migration action must be one of: latest, rollback, down, status, seed',
    );
  }
  if (
    action === 'down' &&
    (typeof migrationName !== 'string' || !MIGRATION_FILE_NAME_PATTERN.test(migrationName))
  ) {
    throw new GovernanceError(
      'GOV2_INVALID_OPTION',
      'Migration action "down" requires an exact migrationName matching ^[0-9]{12}_[a-z0-9_]+\\.js$',
    );
  }
  if (action === 'seed' && env?.NODE_ENV === 'production') {
    throw new GovernanceError(
      'GOV2_SEED_FORBIDDEN_IN_PRODUCTION',
      'Governed seed execution is forbidden when NODE_ENV=production',
    );
  }
  assertPositiveInt(lockAcquireTimeoutMs, 'lockAcquireTimeoutMs');
  const effectiveAcquireTimeoutMs = acquireTimeoutMs ?? lockTimeoutMs;
  assertPositiveInt(effectiveAcquireTimeoutMs, 'acquireTimeoutMs');

  const resolvedConfig =
    databaseUrl !== undefined
      ? (() => {
          const parsed = parseGovernedDatabaseUrl(databaseUrl, {
            label: `${profile.service.toUpperCase()}_MIGRATION_DATABASE_URL`,
            expectedDatabase,
            expectedUser: profile.migratorRole,
            forbidBootstrapUsers: true,
          });
          const tls = resolvePostgresTlsConfig({
            rawUrl: parsed.url,
            env,
            governanceMode: 'governed',
          });
          return {
            profile,
            databaseUrl: parsed.url,
            databaseName: parsed.databaseName,
            ssl: tls.ssl,
          };
        })()
      : loadGovernedMigrationConfig({ service: profile.service, env, expectedDatabase });

  const lockKey = `${profile.service}:${resolvedConfig.databaseName}`;
  const sessionClient = clientFactory({
    connectionString: resolvedConfig.databaseUrl,
    connectionTimeoutMillis,
    ...(resolvedConfig.ssl ? { ssl: resolvedConfig.ssl } : {}),
  });
  const pinnedPool = createPinnedSessionPool(sessionClient, {
    acquireTimeoutMs: effectiveAcquireTimeoutMs,
    sessionId: `gov2_pinned_${profile.service}`,
  });

  if (typeof sessionClient.on === 'function') {
    sessionClient.on('error', () => {
      pinnedPool.markBroken(`Advisory-lock session error during "${action}"`);
    });
    sessionClient.on('end', () => {
      pinnedPool.markBroken(`Advisory-lock session ended during "${action}"`);
    });
  }

  let observer = null;
  let lockAcquired = false;
  let executionStarted = false;
  let backendPid = null;
  let migratorKnex = null;
  let sessionEnded = false;
  let primaryError = null;
  const cleanupErrors = [];
  let result = null;
  let ownershipSummary = null;

  try {
    await withTimeout(
      sessionClient.connect(),
      connectionTimeoutMillis,
      'GOV2_CONNECT_TIMEOUT',
      'Migrator session connect timed out',
    );
    const verified = await verifyAndElevateMigratorConnection(sessionClient, {
      profile,
      expectedDatabase: resolvedConfig.databaseName,
      lockTimeoutMs,
      statementTimeoutMs,
      applicationName: `cinebook_gov2_migrator_${profile.service}`,
    });
    backendPid = verified.backendPid;

    await acquireMigrationAdvisoryLock(sessionClient, lockKey, lockAcquireTimeoutMs);
    lockAcquired = true;
    await assertLockStillHeldOnSession(sessionClient, lockKey, backendPid);

    await inspectMigrationLedgerState(sessionClient, profile);

    observer = attachSessionWireObserver(sessionClient, {
      onSessionBroken: (reason) => pinnedPool.markBroken(reason),
    });
    migratorKnex = createGovernedMigratorKnex({
      service: profile.service,
      pinnedPool,
      serverVersion: verified.serverVersion,
      migrationsDirectory,
      seedsDirectory,
      knexFactory,
    });

    executionStarted = true;
    observer.startExecution();
    if (action === 'latest') {
      const [batchNo, log] = await migratorKnex.migrate.latest();
      result = { batchNo, applied: log };
    } else if (action === 'rollback') {
      const [batchNo, log] = await migratorKnex.migrate.rollback(undefined, all);
      result = { batchNo, rolledBack: log };
    } else if (action === 'down') {
      const [batchNo, log] = await migratorKnex.migrate.down({ name: migrationName });
      result = { batchNo, rolledBack: log };
    } else if (action === 'status') {
      const [completed, pending] = await migratorKnex.migrate.list();
      result = {
        completed: completed.map((entry) => entry.name ?? entry.file ?? String(entry)),
        pending: pending.map((entry) => entry.name ?? entry.file ?? String(entry)),
      };
    } else if (action === 'seed') {
      const [log] = await migratorKnex.seed.run(
        seedSpecific ? { specific: seedSpecific } : undefined,
      );
      result = { seeds: log.map((file) => path.basename(file)) };
    }
    observer.stopExecution();

    if (pinnedPool.isBroken()) {
      throw new GovernanceError(
        'GOV2_LOCK_SESSION_LOST',
        `Advisory-lock session dropped during "${action}"`,
      );
    }
    await assertLockStillHeldOnSession(sessionClient, lockKey, backendPid);

    const {
      rows: [idRow],
    } = await sessionClient.query(
      'SELECT session_user AS session_user, current_user AS current_user',
    );
    if (idRow?.session_user !== profile.migratorRole || idRow?.current_user !== profile.ownerRole) {
      throw new GovernanceError(
        'GOV2_SET_ROLE_VERIFICATION_FAILED',
        `Migration session drifted away from "${profile.ownerRole}"`,
      );
    }
    await verifyGovernedSearchPath(sessionClient, {
      businessSchema: BUSINESS_SCHEMA,
      contextLabel: 'Migrator',
    });

    await inspectMigrationLedgerState(sessionClient, profile);
    ownershipSummary = await verifyPostMigrationOwnership(sessionClient, profile);
  } catch (error) {
    const snap = observer
      ? observer.snapshot()
      : {
          inTx: false,
          commitOutcomeUnknown: false,
          rollbackFailed: false,
          committedTxCount: 0,
          rollbackConfirmedCount: 0,
          ledgerBootstrapAutocommitCount: 0,
          businessAutocommitWriteCount: 0,
          autocommitWriteCount: 0,
        };
    primaryError = classifyMigrationFailure(error, {
      action,
      executionStarted,
      poolBroken: pinnedPool.isBroken(),
      snap,
    });
  } finally {
    if (observer) {
      observer.detach();
    }
    if (migratorKnex) {
      try {
        await withTimeout(
          migratorKnex.destroy(),
          DEFAULT_DESTROY_TIMEOUT_MS,
          'GOV2_CLEANUP_TIMEOUT',
          'Timed out destroying migrator Knex wrapper',
        );
      } catch (err) {
        cleanupErrors.push(sanitizeCredentialError('destroy_migrator_knex', err));
      }
    }
    await pinnedPool.destroy();

    const skipUnlock =
      !lockAcquired || pinnedPool.isBroken() || Boolean(observer?.snapshot().commitOutcomeUnknown);
    if (!skipUnlock) {
      try {
        await withTimeout(
          releaseMigrationAdvisoryLock(sessionClient, lockKey),
          DEFAULT_DESTROY_TIMEOUT_MS,
          'GOV2_CLEANUP_TIMEOUT',
          'Timed out releasing migration advisory lock',
        );
      } catch (err) {
        cleanupErrors.push(sanitizeCredentialError('release_migration_lock', err));
      }
    }

    if (!sessionEnded) {
      sessionEnded = true;
      try {
        await withTimeout(
          sessionClient.end(),
          DEFAULT_DESTROY_TIMEOUT_MS,
          'GOV2_CLEANUP_TIMEOUT',
          'Timed out closing migration session',
        );
      } catch (err) {
        cleanupErrors.push(sanitizeCredentialError('close_migration_session', err));
      }
    }
  }

  if (primaryError) {
    if (cleanupErrors.length > 0) {
      primaryError.cleanupErrors = cleanupErrors.map((e) => e.code);
    }
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    throw cleanupErrors[0];
  }

  return Object.freeze({
    service: profile.service,
    databaseName: resolvedConfig.databaseName,
    action,
    backendPid,
    result,
    ownership: ownershipSummary,
  });
}

async function assertMaintenanceIsolation(client) {
  const {
    rows: [row],
  } = await client.query(
    `
      SELECT COUNT(*)::int AS active_others
      FROM pg_catalog.pg_stat_activity
      WHERE datname = pg_catalog.current_database()
        AND pid <> pg_catalog.pg_backend_pid()
        AND backend_type = 'client backend'
    `,
  );
  if (Number(row?.active_others ?? 0) > 0) {
    throw new GovernanceError(
      'GOV2_MAINTENANCE_ISOLATION_REQUIRED',
      `Database has ${row.active_others} other active client backend(s); isolate before ledger transfer`,
    );
  }
}

export async function transferLegacyMigrationLedger({
  client,
  service,
  databaseName,
  capability,
  confirmExplicitTransfer = false,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
} = {}) {
  const profile = getServiceProfile(service);
  if (confirmExplicitTransfer !== true) {
    throw new GovernanceError(
      'GOV2_EXPLICIT_TRANSFER_REQUIRED',
      'Explicit confirmExplicitTransfer: true is required for DBA legacy ledger transfer',
    );
  }
  assertPositiveInt(lockTimeoutMs, 'lockTimeoutMs');
  assertPositiveInt(statementTimeoutMs, 'statementTimeoutMs');

  if (!client || typeof client.query !== 'function') {
    throw new GovernanceError('GOV2_INVALID_OPTION', 'Valid connected DBA client is required');
  }

  return withExclusiveClient(client, 'transferLegacyMigrationLedger', async ({ taintSet }) => {
    const contextLabel = `Legacy ledger transfer ${databaseName}`;
    try {
      await verifyDisposableCapability(capability, { client, expectedDatabase: databaseName });
      await beginVerifiedTransaction(client, taintSet, contextLabel);
    } catch (preError) {
      if (preError?.connectionTainted === true) {
        taintSet.add(client);
      }
      throw sanitizeCredentialError('transfer_legacy_ledger', preError);
    }

    const lockKey = `${profile.service}:${databaseName}`;
    const ownerIdent = quoteIdent(profile.ownerRole);
    const appIdent = quoteIdent(profile.appRole);
    const migratorIdent = quoteIdent(profile.migratorRole);
    const pubIdent = quoteIdent(BUSINESS_SCHEMA);
    const metaIdent = quoteIdent(METADATA_SCHEMA);

    let committing = false;
    try {
      await configureGovernedSessionSettings(client, {
        lockTimeoutMs,
        statementTimeoutMs,
        searchPath: 'pg_catalog',
        isLocal: true,
      });

      const {
        rows: [xactLock],
      } = await client.query(
        'SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext($1), pg_catalog.hashtext($2)) AS locked',
        [MIGRATION_LOCK_NAMESPACE, lockKey],
      );
      if (xactLock?.locked !== true) {
        throw new GovernanceError(
          'GOV2_ADVISORY_LOCK_TIMEOUT',
          'Could not acquire transaction advisory lock for ledger transfer',
        );
      }

      await assertMaintenanceIsolation(client);

      const {
        rows: [metaExists],
      } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1) AS ok`,
        [METADATA_SCHEMA],
      );
      if (!metaExists?.ok) {
        throw new GovernanceError(
          'GOV2_METADATA_SCHEMA_MISSING',
          `Target schema "${METADATA_SCHEMA}" does not exist`,
        );
      }

      const { rows: existingMeta } = await client.query(
        `
          SELECT c.relname
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
        `,
        [METADATA_SCHEMA, LEDGER_OBJECT_NAMES],
      );
      if (existingMeta.length > 0) {
        throw new GovernanceError(
          'GOV2_TARGET_LEDGER_EXISTS',
          `Target schema "${METADATA_SCHEMA}" already contains ledger object(s)`,
        );
      }

      const { rows: legacyRows } = await client.query(
        `
          SELECT c.relname, c.relkind::text AS relkind
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
        `,
        [BUSINESS_SCHEMA, LEDGER_OBJECT_NAMES],
      );
      if (legacyRows.length === 0) {
        throw new GovernanceError(
          'GOV2_LEGACY_LEDGER_NOT_FOUND',
          `No legacy migration ledger found in "${BUSINESS_SCHEMA}"`,
        );
      }
      const foundLegacy = new Set(legacyRows.map((r) => r.relname));
      const missingLegacy = LEDGER_OBJECT_NAMES.filter((name) => !foundLegacy.has(name));
      if (missingLegacy.length > 0) {
        throw new GovernanceError(
          'GOV2_PARTIAL_LEGACY_LEDGER',
          `Partial legacy ledger in "${BUSINESS_SCHEMA}"; missing: ${missingLegacy.join(', ')}`,
        );
      }
      for (const row of legacyRows) {
        const expectedKind = EXPECTED_LEDGER_RELKINDS[row.relname];
        if (row.relkind !== expectedKind) {
          throw new GovernanceError(
            'GOV2_INCONSISTENT_LEGACY_LEDGER',
            `Legacy ledger object "${BUSINESS_SCHEMA}.${row.relname}" has invalid relkind "${row.relkind}", expected "${expectedKind}"`,
          );
        }
      }

      await client.query(
        `LOCK TABLE ${pubIdent}.${quoteIdent(MIGRATION_TABLE_NAME)}, ${pubIdent}.${quoteIdent(MIGRATION_LOCK_TABLE_NAME)} IN ACCESS EXCLUSIVE MODE`,
      );

      const { rows: lockStateRows } = await client.query(
        `SELECT index, is_locked FROM ${pubIdent}.${quoteIdent(MIGRATION_LOCK_TABLE_NAME)}`,
      );
      if (lockStateRows.length !== 1) {
        throw new GovernanceError(
          'GOV2_INCONSISTENT_LEGACY_LEDGER',
          `Expected exactly 1 row in "${BUSINESS_SCHEMA}.${MIGRATION_LOCK_TABLE_NAME}", found ${lockStateRows.length}`,
        );
      }
      if (Number(lockStateRows[0].is_locked) !== 0) {
        throw new GovernanceError(
          'GOV2_LEGACY_LEDGER_LOCKED',
          `Legacy ledger "${BUSINESS_SCHEMA}.${MIGRATION_LOCK_TABLE_NAME}" is locked (is_locked=${lockStateRows[0].is_locked})`,
        );
      }

      const { rows: beforeMigrations } = await client.query(
        `SELECT id, name, batch, migration_time::text AS migration_time FROM ${pubIdent}.${quoteIdent(MIGRATION_TABLE_NAME)} ORDER BY id ASC`,
      );
      const seenNames = new Set();
      for (const row of beforeMigrations) {
        if (
          row.id == null ||
          typeof row.name !== 'string' ||
          row.name === '' ||
          row.batch == null
        ) {
          throw new GovernanceError(
            'GOV2_INCONSISTENT_LEGACY_LEDGER',
            `Legacy "${MIGRATION_TABLE_NAME}" contains invalid null/empty record`,
          );
        }
        if (seenNames.has(row.name)) {
          throw new GovernanceError(
            'GOV2_INCONSISTENT_LEGACY_LEDGER',
            `Legacy "${MIGRATION_TABLE_NAME}" contains duplicate migration name`,
          );
        }
        seenNames.add(row.name);
      }

      const {
        rows: [beforeMigSeq],
      } = await client.query(
        `SELECT last_value::text AS last_value, is_called FROM ${pubIdent}.${quoteIdent(MIGRATION_SEQ_NAME)}`,
      );
      const {
        rows: [beforeLockSeq],
      } = await client.query(
        `SELECT last_value::text AS last_value, is_called FROM ${pubIdent}.${quoteIdent(MIGRATION_LOCK_SEQ_NAME)}`,
      );

      for (const tbl of LEDGER_TABLES) {
        await client.query(`ALTER TABLE ${pubIdent}.${quoteIdent(tbl)} SET SCHEMA ${metaIdent}`);
        await client.query(`ALTER TABLE ${metaIdent}.${quoteIdent(tbl)} OWNER TO ${ownerIdent}`);
        await client.query(`REVOKE ALL ON TABLE ${metaIdent}.${quoteIdent(tbl)} FROM PUBLIC`);
        await client.query(
          `REVOKE ALL ON TABLE ${metaIdent}.${quoteIdent(tbl)} FROM ${appIdent}, ${migratorIdent}`,
        );
      }
      for (const seq of [MIGRATION_SEQ_NAME, MIGRATION_LOCK_SEQ_NAME]) {
        await client.query(`ALTER SEQUENCE ${metaIdent}.${quoteIdent(seq)} OWNER TO ${ownerIdent}`);
        await client.query(`REVOKE ALL ON SEQUENCE ${metaIdent}.${quoteIdent(seq)} FROM PUBLIC`);
        await client.query(
          `REVOKE ALL ON SEQUENCE ${metaIdent}.${quoteIdent(seq)} FROM ${appIdent}, ${migratorIdent}`,
        );
      }

      // Re-check maintenance isolation and verify lossless transfer before COMMIT.
      await assertMaintenanceIsolation(client);

      const { rows: leftoverPublic } = await client.query(
        `
          SELECT c.relname
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
        `,
        [BUSINESS_SCHEMA, LEDGER_OBJECT_NAMES],
      );
      if (leftoverPublic.length > 0) {
        throw new GovernanceError(
          'GOV2_TRANSFER_POSTCONDITION_FAILED',
          `Ledger objects still remain in "${BUSINESS_SCHEMA}" after transfer`,
        );
      }

      const { rows: afterMigrations } = await client.query(
        `SELECT id, name, batch, migration_time::text AS migration_time FROM ${metaIdent}.${quoteIdent(MIGRATION_TABLE_NAME)} ORDER BY id ASC`,
      );
      if (JSON.stringify(afterMigrations) !== JSON.stringify(beforeMigrations)) {
        throw new GovernanceError(
          'GOV2_TRANSFER_POSTCONDITION_FAILED',
          'Transferred migration history rows do not match pre-transfer snapshot',
        );
      }

      const {
        rows: [afterMigSeq],
      } = await client.query(
        `SELECT last_value::text AS last_value, is_called FROM ${metaIdent}.${quoteIdent(MIGRATION_SEQ_NAME)}`,
      );
      const {
        rows: [afterLockSeq],
      } = await client.query(
        `SELECT last_value::text AS last_value, is_called FROM ${metaIdent}.${quoteIdent(MIGRATION_LOCK_SEQ_NAME)}`,
      );
      if (
        afterMigSeq?.last_value !== beforeMigSeq?.last_value ||
        afterMigSeq?.is_called !== beforeMigSeq?.is_called ||
        afterLockSeq?.last_value !== beforeLockSeq?.last_value ||
        afterLockSeq?.is_called !== beforeLockSeq?.is_called
      ) {
        throw new GovernanceError(
          'GOV2_TRANSFER_POSTCONDITION_FAILED',
          'Transferred sequence state does not match pre-transfer snapshot',
        );
      }

      await inspectMigrationLedgerState(client, profile);

      committing = true;
      await commitVerifiedTransaction(client, taintSet, contextLabel);

      return Object.freeze({
        service: profile.service,
        databaseName,
        ownerRole: profile.ownerRole,
        transferredObjects: LEDGER_OBJECT_NAMES,
        preservedMigrationCount: beforeMigrations.length,
        txOutcome: 'CONFIRMED_COMMITTED',
        dbLocalCommitted: true,
      });
    } catch (error) {
      if (committing) {
        taintSet.add(client);
        const wrapped = sanitizeCredentialError('transfer_legacy_ledger', error);
        wrapped.txOutcome = 'COMMIT_OUTCOME_UNKNOWN';
        wrapped.commitOutcomeUnknown = true;
        wrapped.dbLocalCommitted = false;
        wrapped.dbLocalRolledBack = false;
        wrapped.connectionTainted = true;
        wrapped.partialEffectsPossible = true;
        throw wrapped;
      }
      const rb = await safeRollback(client, taintSet);
      const wrapped = sanitizeCredentialError('transfer_legacy_ledger', error);
      attachRollbackOutcome(wrapped, rb);
      if (!rb.confirmed) {
        wrapped.partialEffectsPossible = true;
      }
      throw wrapped;
    }
  });
}

export const SERVICE_SEED_TIERS = Object.freeze({
  core: Object.freeze({
    reference: Object.freeze(['roles', 'seat_types']),
    demo: Object.freeze([
      '01_tv1_roles_and_demo_users.js',
      '02_tv2_cinema_room_seat.js',
      '03_tv1_demo_cluster_assignments.js',
      '04_tv2_pricing_combo.js',
      '05_tv3_movie_genre.js',
      '06_tv3_showtime.js',
      '07_tv4_showtime_seats.js',
      '08_tv3_ui_demo_catalogue.js',
    ]),
  }),
  payment: Object.freeze({
    reference: Object.freeze([]),
    demo: Object.freeze([]),
  }),
  notification: Object.freeze({
    reference: Object.freeze(['01_tv5_notification_templates.js']),
    demo: Object.freeze([]),
  }),
});

export async function runGovernedSeedsByTier({
  service,
  tier = 'reference',
  env = process.env,
  databaseUrl = undefined,
  expectedDatabase = undefined,
  clientFactory = (opts) => new Client(opts),
  knexFactory = defaultKnex,
} = {}) {
  const profile = getServiceProfile(service);
  if (!['reference', 'demo', 'all'].includes(tier)) {
    throw new GovernanceError(
      'GOV3_INVALID_SEED_TIER',
      'Seed tier must be one of: reference, demo, all',
    );
  }
  if ((tier === 'demo' || tier === 'all') && env?.NODE_ENV === 'production') {
    throw new GovernanceError(
      'GOV2_SEED_FORBIDDEN_IN_PRODUCTION',
      'Demo seed execution is strictly forbidden when NODE_ENV=production',
    );
  }

  if (tier === 'demo' || tier === 'all') {
    const demoRes = await runGovernedMigrations({
      service: profile.service,
      env,
      databaseUrl,
      expectedDatabase,
      action: 'seed',
      clientFactory,
      knexFactory,
    });
    return Object.freeze({
      service: profile.service,
      tier,
      ...demoRes,
    });
  }

  if (profile.service === 'payment') {
    return Object.freeze({
      service: profile.service,
      tier: 'reference',
      seededTables: Object.freeze([]),
    });
  }

  if (profile.service === 'notification') {
    const refRes = await runGovernedMigrations({
      service: 'notification',
      env: { ...env, NODE_ENV: env?.NODE_ENV === 'production' ? 'test' : env?.NODE_ENV },
      databaseUrl,
      expectedDatabase,
      action: 'seed',
      seedSpecific: '01_tv5_notification_templates.js',
      clientFactory,
      knexFactory,
    });
    return Object.freeze({
      service: 'notification',
      tier: 'reference',
      seededTables: Object.freeze(['notification_templates']),
      backendPid: refRes.backendPid,
    });
  }

  // Core reference-only tier (roles + seat_types): safe even when NODE_ENV=production (zero demo users/cinemas).
  const resolvedConfig =
    databaseUrl !== undefined
      ? (() => {
          const parsed = parseGovernedDatabaseUrl(databaseUrl, {
            label: 'CORE_MIGRATION_DATABASE_URL',
            expectedDatabase,
            expectedUser: profile.migratorRole,
            forbidBootstrapUsers: true,
          });
          const tls = resolvePostgresTlsConfig({
            rawUrl: parsed.url,
            env,
            governanceMode: 'governed',
          });
          return { databaseUrl: parsed.url, databaseName: parsed.databaseName, ssl: tls.ssl };
        })()
      : loadGovernedMigrationConfig({ service: 'core', env, expectedDatabase });

  const client = clientFactory({
    connectionString: resolvedConfig.databaseUrl,
    connectionTimeoutMillis: DEFAULT_CONNECT_TIMEOUT_MS,
    ...(resolvedConfig.ssl ? { ssl: resolvedConfig.ssl } : {}),
  });

  try {
    await client.connect();
    return await withExclusiveClient(client, 'runGovernedReferenceSeed', async () => {
      await verifyAndElevateMigratorConnection(client, {
        profile,
        expectedDatabase: resolvedConfig.databaseName,
      });
      await client.query('BEGIN');
      try {
        await client.query(`
          INSERT INTO public.roles (id, code, name)
          VALUES
            ('00000000-0000-4000-8000-000000000001', 'customer', 'Khách hàng'),
            ('00000000-0000-4000-8000-000000000002', 'staff', 'Nhân viên'),
            ('00000000-0000-4000-8000-000000000003', 'manager', 'Quản lý'),
            ('00000000-0000-4000-8000-000000000004', 'admin', 'Quản trị viên')
          ON CONFLICT DO NOTHING
        `);
        await client.query(`
          INSERT INTO public.seat_types (id, code, name, description)
          VALUES
            ('51000000-0000-4000-8000-000000000001', 'NORMAL', 'Ghế thường', 'Ghế tiêu chuẩn'),
            ('51000000-0000-4000-8000-000000000002', 'VIP', 'Ghế VIP', 'Ghế vị trí trung tâm'),
            ('51000000-0000-4000-8000-000000000003', 'COUPLE', 'Ghế đôi', 'Cặp ghế đôi bán nguyên cặp')
          ON CONFLICT DO NOTHING
        `);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw sanitizeCredentialError('run_governed_reference_seed', err);
      }
      return Object.freeze({
        service: 'core',
        tier: 'reference',
        seededTables: Object.freeze(['roles', 'seat_types']),
      });
    });
  } finally {
    await client.end().catch(() => {});
  }
}
