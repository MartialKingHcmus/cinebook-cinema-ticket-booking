import {
  ALL_MANAGED_ROLE_NAMES,
  ALLOWED_PROVISION_ENVIRONMENTS,
  BUSINESS_SCHEMA,
  FORBIDDEN_COMPOSE_BOOTSTRAP_USERS,
  MAINTENANCE_DATABASES,
  METADATA_SCHEMA,
  SAFE_LOGIN_ATTRIBUTES,
  assertSafeIdentifier,
  assertSyntheticDevPair,
  expectedRoleSpecs,
  getServiceProfile,
  isAuthorizedServiceDatabase,
  quoteIdent,
} from './profiles.js';
import { verifyDisposableCapability } from './disposable-cluster.js';

const CLUSTER_ROLE_LOCK_NAMESPACE = 'cinebook_gov1_cluster';
const CLUSTER_ROLE_LOCK_KEY = 'technical_roles';
const DB_LOCK_NAMESPACE = 'cinebook_gov1_db';

const ROLE_ATTRIBUTE_KEYS = Object.freeze([
  'rolsuper',
  'rolinherit',
  'rolcreaterole',
  'rolcreatedb',
  'rolcanlogin',
  'rolreplication',
  'rolbypassrls',
]);
const CHECKED_DEFAULT_ACL_TYPES = new Set(['r', 'S', 'f', 'T', 'n']);
const SYSTEM_OWNERS_ALLOWED = Object.freeze(['pg_database_owner']);
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30000;
const LOCK_POLL_INTERVAL_MS = 25;

// Exclusive connection ownership tracking prevents two concurrent JS invocations from interleaving
// SQL over the same pg.Client session (PostgreSQL advisory locks are reentrant within one session).
const ACTIVE_CLIENT_OWNERS = new Map();
const TAINTED_CLIENTS = new WeakSet();

export class GovernanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GovernanceError';
    this.code = code;
  }
}

export function isConnectionBusy(client) {
  return ACTIVE_CLIENT_OWNERS.has(client);
}

export function isConnectionTainted(client) {
  return TAINTED_CLIENTS.has(client);
}

function acquireExclusiveConnections(clients, operationName) {
  const uniqueClients = [];
  for (const client of clients) {
    if (!client || typeof client.query !== 'function') {
      throw new GovernanceError(
        'GOV_INVALID_OPTION',
        `${operationName} requires valid connected PostgreSQL clients`,
      );
    }
    if (TAINTED_CLIENTS.has(client)) {
      throw new GovernanceError(
        'GOV_UNSAFE_CONNECTION',
        `${operationName} refused tainted connection from prior incomplete cleanup/unlock`,
      );
    }
    if (ACTIVE_CLIENT_OWNERS.has(client)) {
      throw new GovernanceError(
        'GOV_CONNECTION_BUSY',
        `${operationName} refused concurrent operation on already-owned connection`,
      );
    }
    if (!uniqueClients.includes(client)) {
      uniqueClients.push(client);
    }
  }
  const ownerToken = { operationName, acquiredAt: Date.now() };
  for (const client of uniqueClients) {
    ACTIVE_CLIENT_OWNERS.set(client, ownerToken);
  }
  return uniqueClients;
}

function releaseExclusiveConnections(clients, taintSet = null) {
  for (const client of clients) {
    if (taintSet?.has(client)) {
      TAINTED_CLIENTS.add(client);
    }
    ACTIVE_CLIENT_OWNERS.delete(client);
  }
}

export async function withExclusiveClient(client, operationName, fn) {
  if (typeof fn !== 'function') {
    throw new GovernanceError(
      'GOV_INVALID_OPTION',
      'withExclusiveClient requires a callback function',
    );
  }
  const label =
    typeof operationName === 'string' && operationName.trim() !== ''
      ? operationName.trim()
      : 'withExclusiveClient';
  const reservedClients = acquireExclusiveConnections([client], label);
  const ownedClient = reservedClients[0];
  const taintSet = new Set();
  try {
    return await fn({
      client: ownedClient,
      taintSet,
      markTainted: () => taintSet.add(ownedClient),
    });
  } catch (error) {
    if (error?.connectionTainted === true) {
      taintSet.add(ownedClient);
    }
    throw error;
  } finally {
    releaseExclusiveConnections(reservedClients, taintSet);
  }
}

function normalizePgSqlState(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : null;
}

export function sanitizePgError(context, error) {
  if (error instanceof GovernanceError) {
    return error;
  }
  if (error?.name === 'GovernanceError' && typeof error?.code === 'string') {
    const wrapped = new GovernanceError(error.code, error.message);
    if (error.recovery) wrapped.recovery = error.recovery;
    if (error.causeCode) wrapped.causeCode = error.causeCode;
    if (error.txOutcome !== undefined) wrapped.txOutcome = error.txOutcome;
    if (error.dbLocalRolledBack !== undefined) wrapped.dbLocalRolledBack = error.dbLocalRolledBack;
    if (error.dbLocalCommitted !== undefined) wrapped.dbLocalCommitted = error.dbLocalCommitted;
    if (error.connectionTainted !== undefined) wrapped.connectionTainted = error.connectionTainted;
    return wrapped;
  }
  const sqlState = normalizePgSqlState(error);
  if (sqlState === '55P03') {
    return new GovernanceError(
      'GOV_LOCK_TIMEOUT',
      `${context} (${sqlState}): lock timeout exceeded`,
    );
  }
  if (sqlState) {
    return new GovernanceError(
      `PG_${sqlState}`,
      `${context} (${sqlState}): PostgreSQL operation failed`,
    );
  }
  return new GovernanceError('GOV_UNEXPECTED_ERROR', `${context}: PostgreSQL operation failed`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function assertDedicatedIdleConnection(client, taintSet, contextLabel) {
  if (client?._ending || client?._ended) {
    taintSet?.add(client);
    const err = new GovernanceError(
      'GOV_UNSAFE_CONNECTION',
      `${contextLabel}: connection is closing or closed`,
    );
    err.txOutcome = 'PRE_BEGIN_REJECTED';
    err.dbLocalRolledBack = false;
    err.dbLocalCommitted = false;
    err.connectionTainted = true;
    throw err;
  }

  let savepointSucceeded = false;
  try {
    await client.query('SAVEPOINT gov1_idle_tx_probe');
    savepointSucceeded = true;
  } catch (probeErr) {
    const sqlState = normalizePgSqlState(probeErr);
    if (sqlState === '25P01') {
      // Expected: SAVEPOINT fails outside a transaction block -> confirmed idle connection.
      return;
    }
    taintSet?.add(client);
    if (sqlState === '25P02') {
      const err = new GovernanceError(
        'GOV_CALLER_TRANSACTION_ACTIVE',
        `${contextLabel}: connection has an aborted caller-owned transaction; tainting connection without ROLLBACK`,
      );
      err.txOutcome = 'PRE_BEGIN_REJECTED';
      err.dbLocalRolledBack = false;
      err.dbLocalCommitted = false;
      err.connectionTainted = true;
      throw err;
    }
    const sanitized = sanitizePgError(
      `${contextLabel}: idle connection verification failed`,
      probeErr,
    );
    sanitized.txOutcome = 'PRE_BEGIN_REJECTED';
    sanitized.dbLocalRolledBack = false;
    sanitized.dbLocalCommitted = false;
    sanitized.connectionTainted = true;
    throw sanitized;
  }

  if (savepointSucceeded) {
    // Release ONLY our probe savepoint; never COMMIT or ROLLBACK caller's open transaction.
    await client.query('RELEASE SAVEPOINT gov1_idle_tx_probe').catch(() => {});
    taintSet?.add(client);
    const err = new GovernanceError(
      'GOV_CALLER_TRANSACTION_ACTIVE',
      `${contextLabel}: connection already has an active caller-owned transaction; leaving caller transaction intact and tainting connection`,
    );
    err.txOutcome = 'PRE_BEGIN_REJECTED';
    err.dbLocalRolledBack = false;
    err.dbLocalCommitted = false;
    err.connectionTainted = true;
    throw err;
  }
}

export async function beginVerifiedTransaction(client, taintSet, contextLabel) {
  await assertDedicatedIdleConnection(client, taintSet, contextLabel);
  try {
    await client.query('BEGIN');
  } catch (beginError) {
    taintSet?.add(client);
    const err = sanitizePgError(`${contextLabel}: BEGIN failed`, beginError);
    err.txOutcome = 'BEGIN_FAILED';
    err.dbLocalRolledBack = false;
    err.dbLocalCommitted = false;
    err.connectionTainted = true;
    throw err;
  }
}

export async function safeRollback(client, taintSet) {
  try {
    await client.query('ROLLBACK');
    return { confirmed: true, error: null };
  } catch (rollbackError) {
    taintSet?.add(client);
    return {
      confirmed: false,
      error: sanitizePgError('Transaction ROLLBACK failed; connection tainted', rollbackError),
    };
  }
}

export function attachRollbackOutcome(error, rollbackResult) {
  if (!error || typeof error !== 'object') {
    return error;
  }
  if (rollbackResult?.confirmed) {
    error.txOutcome = 'CONFIRMED_ROLLED_BACK';
    error.dbLocalRolledBack = true;
  } else {
    error.txOutcome = 'ROLLBACK_FAILED_UNKNOWN';
    error.dbLocalRolledBack = false;
    error.rollbackFailed = true;
    error.rollbackCode = rollbackResult?.error?.code ?? 'GOV_ROLLBACK_FAILED';
    error.connectionTainted = true;
  }
  error.dbLocalCommitted = false;
  return error;
}

export async function commitVerifiedTransaction(client, taintSet, contextLabel) {
  try {
    await client.query('COMMIT');
  } catch (commitError) {
    taintSet?.add(client);
    const err = sanitizePgError(`${contextLabel}: COMMIT acknowledgement failed`, commitError);
    err.txOutcome = 'COMMIT_OUTCOME_UNKNOWN';
    err.dbLocalCommitted = false;
    err.dbLocalRolledBack = false;
    err.commitOutcomeUnknown = true;
    err.connectionTainted = true;
    throw err;
  }
}

async function verifyCapabilityWithTaint(capability, opts, taintSet) {
  try {
    return await verifyDisposableCapability(capability, opts);
  } catch (error) {
    if (error?.code === 'GOV_CALLER_TRANSACTION_ACTIVE' || normalizePgSqlState(error) === '25P02') {
      if (opts?.client) {
        taintSet?.add(opts.client);
      }
      const govErr =
        error?.code === 'GOV_CALLER_TRANSACTION_ACTIVE'
          ? sanitizePgError('GOV.1 capability verification rejected caller transaction', error)
          : new GovernanceError(
              'GOV_CALLER_TRANSACTION_ACTIVE',
              'Client has an aborted caller-owned transaction (25P02) during capability verification; leaving caller transaction untouched and tainting connection',
            );
      govErr.txOutcome = 'PRE_BEGIN_REJECTED';
      govErr.dbLocalRolledBack = false;
      govErr.dbLocalCommitted = false;
      govErr.connectionTainted = true;
      throw govErr;
    }
    throw error;
  }
}

function validateSyntheticDevPairs(syntheticDevPairs, expectedService) {
  if (!Array.isArray(syntheticDevPairs)) {
    throw new GovernanceError('GOV_INVALID_FIXTURE', 'syntheticDevPairs must be an array');
  }
  if (!expectedService && syntheticDevPairs.length > 0) {
    throw new GovernanceError(
      'GOV_INVALID_FIXTURE',
      'syntheticDevPairs require a service target profile',
    );
  }
  return syntheticDevPairs.map((pair) => {
    try {
      return assertSyntheticDevPair(pair?.groupRole, pair?.loginRole, expectedService);
    } catch (error) {
      throw new GovernanceError(error?.code ?? 'GOV_INVALID_FIXTURE', error.message);
    }
  });
}

async function assertValidTargetContext({
  profile,
  expectedDatabase,
  environment,
  capability,
  client,
  taintSet = null,
  mode = 'service-target',
  syntheticDevPairs = [],
}) {
  assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  if (!ALLOWED_PROVISION_ENVIRONMENTS.includes(environment)) {
    throw new GovernanceError(
      'GOV_UNSUPPORTED_ENV',
      `Environment "${String(environment)}" is unsupported in GOV.1; allowed: ${ALLOWED_PROVISION_ENVIRONMENTS.join(', ')}`,
    );
  }
  if (profile && !isAuthorizedServiceDatabase(profile, expectedDatabase)) {
    throw new GovernanceError(
      'GOV_UNAUTHORIZED_DB',
      `Database "${expectedDatabase}" is not an authorized isolated target for service "${profile.service}"`,
    );
  }
  const validatedPairs = validateSyntheticDevPairs(syntheticDevPairs, profile?.service ?? null);
  const clusterIdentity = await verifyCapabilityWithTaint(
    capability,
    {
      client,
      expectedDatabase,
      mode,
    },
    taintSet,
  );
  return { validatedPairs, clusterIdentity };
}

async function configureSafeSession(client, { lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS } = {}) {
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 50 || lockTimeoutMs > 60000) {
    throw new GovernanceError(
      'GOV_INVALID_OPTION',
      'lockTimeoutMs must be an integer between 50 and 60000',
    );
  }
  const {
    rows: [prePath],
  } = await client.query('SELECT pg_catalog.current_schemas(false)::text[] AS schemas');
  const unexpectedSchemas = (prePath?.schemas ?? []).filter(
    (s) => s !== 'pg_catalog' && s !== 'public',
  );
  if (unexpectedSchemas.length > 0) {
    throw new GovernanceError(
      'GOV_UNSAFE_SEARCH_PATH',
      `Refusing session with unexpected search_path schemas: ${unexpectedSchemas.join(', ')}`,
    );
  }

  await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
  await client.query(`SET LOCAL statement_timeout = '${DEFAULT_STATEMENT_TIMEOUT_MS}ms'`);
  await client.query('SET LOCAL search_path = pg_catalog, public');
}

async function verifyTrustedBootstrapSession(client, expectedDatabase, trustedDba) {
  const {
    rows: [info],
  } = await client.query(`
    SELECT
      pg_catalog.current_database() AS database_name,
      pg_catalog.current_setting('server_version_num')::integer AS server_version_num,
      session_user AS session_user,
      current_user AS current_user,
      pg_catalog.pg_get_userbyid(d.datdba) AS db_owner,
      r.rolsuper,
      r.rolcreaterole,
      r.rolcreatedb
    FROM pg_catalog.pg_roles r
    JOIN pg_catalog.pg_database d ON d.datname = pg_catalog.current_database()
    WHERE r.rolname = current_user
  `);

  if (!info || info.database_name !== expectedDatabase) {
    throw new GovernanceError(
      'GOV_TARGET_MISMATCH',
      `Connected database "${info?.database_name ?? '<unknown>'}" does not match expected "${expectedDatabase}"`,
    );
  }
  if (Math.floor(info.server_version_num / 10000) !== 17) {
    throw new GovernanceError(
      'GOV_UNSUPPORTED_PG_VERSION',
      `PostgreSQL 17 is required (found version ${info.server_version_num})`,
    );
  }
  if (info.session_user !== info.current_user) {
    throw new GovernanceError(
      'GOV_UNTRUSTED_SESSION',
      `Session user "${info.session_user}" must match current_user "${info.current_user}" (no active SET ROLE allowed)`,
    );
  }
  if (trustedDba && info.current_user !== trustedDba) {
    throw new GovernanceError(
      'GOV_UNTRUSTED_SESSION',
      `Current user "${info.current_user}" does not match verified harness DBA "${trustedDba}"`,
    );
  }
  if (
    FORBIDDEN_COMPOSE_BOOTSTRAP_USERS.includes(info.session_user) ||
    ALL_MANAGED_ROLE_NAMES.includes(info.session_user)
  ) {
    throw new GovernanceError(
      'GOV_FORBIDDEN_BOOTSTRAP_USER',
      `Refusing bootstrap under forbidden role "${info.session_user}"`,
    );
  }
  if (!info.rolsuper) {
    throw new GovernanceError(
      'GOV_UNTRUSTED_BOOTSTRAP_ROLE',
      `Bootstrap identity "${info.current_user}" must hold SUPERUSER capability (CREATEROLE+CREATEDB alone is insufficient)`,
    );
  }
  if (
    FORBIDDEN_COMPOSE_BOOTSTRAP_USERS.includes(info.db_owner) ||
    ALL_MANAGED_ROLE_NAMES.includes(info.db_owner)
  ) {
    throw new GovernanceError(
      'GOV_DB_OWNER_DRIFT',
      `Database "${expectedDatabase}" is owned by disallowed role "${info.db_owner}"`,
    );
  }
  return info;
}

async function acquireDatabaseLock(client, databaseName) {
  await client.query('SELECT pg_catalog.pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
    DB_LOCK_NAMESPACE,
    databaseName,
  ]);
}

async function acquireBoundedCoordinatorLock(maintenanceClient, lockTimeoutMs, taintSet) {
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 50 || lockTimeoutMs > 60000) {
    throw new GovernanceError(
      'GOV_INVALID_OPTION',
      'lockTimeoutMs must be an integer between 50 and 60000',
    );
  }
  const deadline = Date.now() + lockTimeoutMs;
  while (true) {
    let lockResult;
    try {
      lockResult = await maintenanceClient.query(
        'SELECT pg_catalog.pg_try_advisory_lock(hashtext($1), hashtext($2)) AS acquired',
        [CLUSTER_ROLE_LOCK_NAMESPACE, CLUSTER_ROLE_LOCK_KEY],
      );
    } catch (lockErr) {
      taintSet?.add(maintenanceClient);
      const err = sanitizePgError(
        'Cluster coordinator advisory lock acquisition failed with uncertain outcome; connection tainted',
        lockErr,
      );
      err.lockAcquisitionUncertain = true;
      err.connectionTainted = true;
      throw err;
    }
    const acquired = lockResult?.rows?.[0]?.acquired;
    if (acquired === true) {
      return;
    }
    if (acquired !== false) {
      taintSet?.add(maintenanceClient);
      const err = new GovernanceError(
        'GOV_LOCK_ACQUISITION_UNCERTAIN',
        'Cluster coordinator pg_try_advisory_lock returned non-boolean outcome; connection tainted',
      );
      err.lockAcquisitionUncertain = true;
      err.connectionTainted = true;
      throw err;
    }
    if (Date.now() >= deadline) {
      throw new GovernanceError(
        'GOV_LOCK_TIMEOUT',
        'Cluster coordinator lock acquisition timed out',
      );
    }
    await sleep(LOCK_POLL_INTERVAL_MS);
  }
}

async function releaseCoordinatorLock(maintenanceClient) {
  let unlockResult;
  try {
    const { rows } = await maintenanceClient.query(
      'SELECT pg_catalog.pg_advisory_unlock(hashtext($1), hashtext($2)) AS unlocked',
      [CLUSTER_ROLE_LOCK_NAMESPACE, CLUSTER_ROLE_LOCK_KEY],
    );
    unlockResult = rows?.[0]?.unlocked;
  } catch (error) {
    TAINTED_CLIENTS.add(maintenanceClient);
    throw sanitizePgError(
      'Cluster coordinator advisory unlock query failed; connection tainted',
      error,
    );
  }
  if (unlockResult !== true) {
    TAINTED_CLIENTS.add(maintenanceClient);
    throw new GovernanceError(
      'GOV_COORDINATOR_UNLOCK_FAILED',
      'Cluster coordinator pg_advisory_unlock returned false; connection marked unsafe for reuse',
    );
  }
}

async function queryRoleSnapshot(client, roleNames) {
  const { rows: roles } = await client.query(
    `
      SELECT oid, rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
             rolcanlogin, rolreplication, rolbypassrls
      FROM pg_catalog.pg_roles
      WHERE rolname = ANY($1::text[])
      ORDER BY rolname
    `,
    [roleNames],
  );
  const { rows: memberships } = await client.query(
    `
      SELECT r.rolname AS role_name,
             m.rolname AS member_name,
             am.inherit_option,
             am.set_option,
             am.admin_option
      FROM pg_catalog.pg_auth_members am
      JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
      JOIN pg_catalog.pg_roles m ON m.oid = am.member
      WHERE r.rolname = ANY($1::text[]) OR m.rolname = ANY($1::text[])
      ORDER BY r.rolname, m.rolname
    `,
    [roleNames],
  );
  return { roles, memberships };
}

function assertRoleAttributesExact(actual, expected, roleName) {
  for (const key of ROLE_ATTRIBUTE_KEYS) {
    if (actual[key] !== expected[key]) {
      throw new GovernanceError(
        'GOV_ROLE_DRIFT',
        `Privilege drift on role "${roleName}": expected ${key}=${expected[key]}, found ${actual[key]}`,
      );
    }
  }
}

async function detectRoleAndMembershipDrift(client, profile, validatedDevPairs) {
  const roleSpecs = expectedRoleSpecs(profile);
  const serviceRoleNames = Object.keys(roleSpecs);
  const devPairMap = new Map();
  const extraRoleNames = [];
  for (const { groupRole, loginRole } of validatedDevPairs) {
    devPairMap.set(`${groupRole}:${loginRole}`, true);
    extraRoleNames.push(groupRole, loginRole);
  }

  const { roles, memberships } = await queryRoleSnapshot(client, [
    ...serviceRoleNames,
    ...extraRoleNames,
  ]);
  const roleMap = new Map(roles.map((r) => [r.rolname, r]));

  for (const [roleName, expected] of Object.entries(roleSpecs)) {
    const actual = roleMap.get(roleName);
    if (actual) {
      assertRoleAttributesExact(actual, expected, roleName);
    }
  }

  for (const { groupRole, loginRole } of validatedDevPairs) {
    const gActual = roleMap.get(groupRole);
    const lActual = roleMap.get(loginRole);
    if (!gActual || !lActual) {
      throw new GovernanceError(
        'GOV_MISSING_SYNTHETIC_ROLE',
        `Synthetic developer fixture "${groupRole}" / "${loginRole}" must exist before attaching`,
      );
    }
    assertRoleAttributesExact(
      gActual,
      { ...SAFE_LOGIN_ATTRIBUTES, rolcanlogin: false, rolinherit: true },
      groupRole,
    );
    assertRoleAttributesExact(
      lActual,
      { ...SAFE_LOGIN_ATTRIBUTES, rolcanlogin: true, rolinherit: true },
      loginRole,
    );
  }

  for (const m of memberships) {
    const isExpectedMigrator =
      m.role_name === profile.ownerRole &&
      m.member_name === profile.migratorRole &&
      m.inherit_option === false &&
      m.set_option === true &&
      m.admin_option === false;

    const isExpectedSyntheticDev =
      devPairMap.has(`${m.role_name}:${m.member_name}`) &&
      m.inherit_option === true &&
      m.set_option === false &&
      m.admin_option === false;

    if (!isExpectedMigrator && !isExpectedSyntheticDev) {
      throw new GovernanceError(
        'GOV_MEMBERSHIP_DRIFT',
        `Unsafe membership drift: "${m.member_name}" -> "${m.role_name}" (inherit=${m.inherit_option}, set=${m.set_option}, admin=${m.admin_option})`,
      );
    }
  }
}

async function detectDatabaseAclDrift(client, profile, allowedExtraRoles, trustedDba) {
  const { rows: acls } = await client.query(`
    SELECT COALESCE(r.rolname, 'PUBLIC') AS grantee,
           x.privilege_type,
           x.is_grantable
    FROM pg_catalog.pg_database d
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))) x
    LEFT JOIN pg_catalog.pg_roles r ON r.oid = x.grantee
    WHERE d.datname = pg_catalog.current_database()
  `);

  const allowedConnect = new Set([
    trustedDba,
    profile.migratorRole,
    profile.appRole,
    ...allowedExtraRoles,
  ]);
  for (const entry of acls) {
    if (entry.grantee === trustedDba) continue;
    if (entry.is_grantable) {
      throw new GovernanceError(
        'GOV_DB_GRANT_OPTION_DRIFT',
        `Unexpected database GRANT OPTION held by "${entry.grantee}" on ${entry.privilege_type}`,
      );
    }
    if (entry.grantee === 'PUBLIC') {
      if (entry.privilege_type === 'CREATE') {
        throw new GovernanceError('GOV_DB_ACL_DRIFT', 'Unexpected PUBLIC CREATE grant on database');
      }
      continue;
    }
    if (entry.privilege_type !== 'CONNECT' || !allowedConnect.has(entry.grantee)) {
      throw new GovernanceError(
        'GOV_DB_ACL_DRIFT',
        `Unexpected database ${entry.privilege_type} grant held by "${entry.grantee}"`,
      );
    }
  }
}

async function detectSchemaAndObjectDrift(client, profile, allowedExtraRoles, trustedDba) {
  const { rows: schemas } = await client.query(
    `
      SELECT n.nspname,
             pg_catalog.pg_get_userbyid(n.nspowner) AS owner_name,
             COALESCE(
               (
                 SELECT array_agg(
                   coalesce(r.rolname, 'PUBLIC') || ':' || x.privilege_type || ':' || x.is_grantable::text
                   ORDER BY coalesce(r.rolname, 'PUBLIC'), x.privilege_type
                 )
                 FROM pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) x
                 LEFT JOIN pg_catalog.pg_roles r ON r.oid = x.grantee
               ),
               ARRAY[]::text[]
             ) AS acl_entries
      FROM pg_catalog.pg_namespace n
      WHERE n.nspname = ANY($1::text[])
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );
  const schemaMap = new Map(schemas.map((s) => [s.nspname, s]));

  const metaSchema = schemaMap.get(METADATA_SCHEMA);
  if (metaSchema) {
    if (metaSchema.owner_name !== profile.ownerRole) {
      throw new GovernanceError(
        'GOV_SCHEMA_OWNER_DRIFT',
        `Schema "${METADATA_SCHEMA}" owner drift: expected "${profile.ownerRole}", found "${metaSchema.owner_name}"`,
      );
    }
    for (const raw of metaSchema.acl_entries) {
      const [grantee, priv, grantable] = raw.split(':');
      if (grantee !== profile.ownerRole || grantable === 'true') {
        throw new GovernanceError(
          'GOV_SCHEMA_ACL_DRIFT',
          `Unexpected ACL "${grantee}:${priv} (grantable=${grantable})" on "${METADATA_SCHEMA}"`,
        );
      }
    }
  }

  const publicSchema = schemaMap.get(BUSINESS_SCHEMA);
  if (!publicSchema) {
    throw new GovernanceError('GOV_MISSING_SCHEMA', `Schema "${BUSINESS_SCHEMA}" does not exist`);
  }
  const allowedPublicOwners = new Set([...SYSTEM_OWNERS_ALLOWED, trustedDba]);
  if (!allowedPublicOwners.has(publicSchema.owner_name)) {
    throw new GovernanceError(
      'GOV_SCHEMA_OWNER_DRIFT',
      `Schema "${BUSINESS_SCHEMA}" owner drift: unexpected owner "${publicSchema.owner_name}"`,
    );
  }
  const allowedExtraSet = new Set(allowedExtraRoles);
  for (const raw of publicSchema.acl_entries) {
    const [grantee, priv, grantable] = raw.split(':');
    const isBootstrapSchemaOwner = grantee === publicSchema.owner_name;
    if (grantable === 'true' && !isBootstrapSchemaOwner) {
      throw new GovernanceError(
        'GOV_SCHEMA_GRANT_OPTION_DRIFT',
        `Unexpected GRANT OPTION on "${BUSINESS_SCHEMA}" (${priv}) held by "${grantee}"`,
      );
    }
    if (grantee === 'PUBLIC' && priv === 'CREATE') {
      throw new GovernanceError(
        'GOV_SCHEMA_ACL_DRIFT',
        `Unexpected PUBLIC CREATE on schema "${BUSINESS_SCHEMA}"`,
      );
    }
    if (grantee === 'PUBLIC' || isBootstrapSchemaOwner || grantee === profile.ownerRole) {
      continue;
    }
    if (
      priv === 'CREATE' ||
      (priv === 'USAGE' && grantee !== profile.appRole && !allowedExtraSet.has(grantee))
    ) {
      throw new GovernanceError(
        'GOV_SCHEMA_ACL_DRIFT',
        `Unexpected schema "${BUSINESS_SCHEMA}" ${priv} held by "${grantee}"`,
      );
    }
  }

  // Validate all non-plpgsql extensions first: disallow unapproved extensions and require exact trustedDba ownership.
  const approvedExtensions = [...profile.requiredExtensions];
  const { rows: extRows } = await client.query(`
    SELECT e.extname,
           n.nspname AS schema_name,
           pg_catalog.pg_get_userbyid(e.extowner) AS owner_name,
           r.rolsuper AS owner_is_super
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    JOIN pg_catalog.pg_roles r ON r.oid = e.extowner
    WHERE e.extname <> 'plpgsql'
  `);
  const approvedSet = new Set(approvedExtensions);
  for (const ext of extRows) {
    if (!approvedSet.has(ext.extname)) {
      throw new GovernanceError(
        'GOV_EXTENSION_DRIFT',
        `Unexpected unapproved extension "${ext.extname}" in schema "${ext.schema_name}"`,
      );
    }
    if (ext.schema_name !== BUSINESS_SCHEMA) {
      throw new GovernanceError(
        'GOV_EXTENSION_DRIFT',
        `Extension "${ext.extname}" must reside in "${BUSINESS_SCHEMA}", found "${ext.schema_name}"`,
      );
    }
    if (
      !ext.owner_is_super ||
      ext.owner_name !== trustedDba ||
      ALL_MANAGED_ROLE_NAMES.includes(ext.owner_name) ||
      FORBIDDEN_COMPOSE_BOOTSTRAP_USERS.includes(ext.owner_name)
    ) {
      throw new GovernanceError(
        'GOV_EXTENSION_OWNER_DRIFT',
        `Extension "${ext.extname}" must be owned by verified DBA "${trustedDba}", found "${ext.owner_name}"`,
      );
    }
  }

  // Only explicitly approved extensions may exempt objects via deptype = 'e' in public/migration_meta.
  const { rows: nonExtensionObjects } = await client.query(
    `
      SELECT kind, schema_name, object_name, owner_name
      FROM (
        SELECT c.relkind::text AS kind,
               n.nspname AS schema_name,
               c.relname AS object_name,
               pg_catalog.pg_get_userbyid(c.relowner) AS owner_name
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[])
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
          AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension ext ON ext.oid = d.refobjid
            WHERE d.classid = 'pg_catalog.pg_class'::regclass
              AND d.objid = c.oid
              AND d.refclassid = 'pg_catalog.pg_extension'::regclass
              AND d.deptype = 'e'
              AND ext.extname = ANY($2::text[])
          )
        UNION ALL
        SELECT 'proc' AS kind,
               n.nspname AS schema_name,
               p.proname AS object_name,
               pg_catalog.pg_get_userbyid(p.proowner) AS owner_name
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1::text[])
          AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension ext ON ext.oid = d.refobjid
            WHERE d.classid = 'pg_catalog.pg_proc'::regclass
              AND d.objid = p.oid
              AND d.refclassid = 'pg_catalog.pg_extension'::regclass
              AND d.deptype = 'e'
              AND ext.extname = ANY($2::text[])
          )
        UNION ALL
        SELECT 'type' AS kind,
               n.nspname AS schema_name,
               t.typname AS object_name,
               pg_catalog.pg_get_userbyid(t.typowner) AS owner_name
        FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = ANY($1::text[])
          AND t.typtype IN ('e', 'd', 'c', 'r', 'm')
          AND t.typarray <> 0
          AND t.typrelid = 0
          AND NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension ext ON ext.oid = d.refobjid
            WHERE d.classid = 'pg_catalog.pg_type'::regclass
              AND d.objid = t.oid
              AND d.refclassid = 'pg_catalog.pg_extension'::regclass
              AND d.deptype = 'e'
              AND ext.extname = ANY($2::text[])
          )
      ) objs
      LIMIT 5
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA], approvedExtensions],
  );
  if (nonExtensionObjects.length > 0) {
    const sample = nonExtensionObjects[0];
    throw new GovernanceError(
      'GOV_NON_FRESH_DATABASE',
      `GOV.1 requires a fresh bootstrap database; found existing ${sample.kind} "${sample.schema_name}.${sample.object_name}" (owner "${sample.owner_name}")`,
    );
  }
  return {
    alreadyProvisioned: Boolean(metaSchema),
    installedApproved: extRows.map((e) => e.extname),
  };
}

async function detectDefaultAclDrift(client, profile, allowedExtraRoles, alreadyProvisioned) {
  const checkedRoles = [...new Set([profile.ownerRole, ...allowedExtraRoles])];
  const { rows: defAcls } = await client.query(
    `
      SELECT owner_r.rolname AS for_role,
             COALESCE(ns.nspname, '<global>') AS schema_scope,
             d.defaclobjtype::text AS obj_type,
             coalesce(grantee_r.rolname, 'PUBLIC') AS grantee,
             x.privilege_type,
             x.is_grantable
      FROM pg_catalog.pg_default_acl d
      JOIN pg_catalog.pg_roles owner_r ON owner_r.oid = d.defaclrole
      LEFT JOIN pg_catalog.pg_namespace ns ON ns.oid = d.defaclnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) x
      LEFT JOIN pg_catalog.pg_roles grantee_r ON grantee_r.oid = x.grantee
      WHERE owner_r.rolname = ANY($1::text[])
    `,
    [checkedRoles],
  );

  for (const row of defAcls) {
    if (!CHECKED_DEFAULT_ACL_TYPES.has(row.obj_type)) continue;
    if (row.grantee !== row.for_role || row.is_grantable) {
      throw new GovernanceError(
        'GOV_DEFAULT_ACL_DRIFT',
        `Default ACL drift for "${row.for_role}" in ${row.schema_scope} (${row.obj_type}): unexpected "${row.grantee}:${row.privilege_type} (grantable=${row.is_grantable})"`,
      );
    }
  }
  if (alreadyProvisioned) {
    const ownerGlobalTypes = new Set(
      defAcls
        .filter((row) => row.for_role === profile.ownerRole && row.schema_scope === '<global>')
        .map((row) => row.obj_type),
    );
    for (const requiredType of ['f', 'T']) {
      if (!ownerGlobalTypes.has(requiredType)) {
        throw new GovernanceError(
          'GOV_DEFAULT_ACL_DRIFT',
          `Default ACL drift for "${profile.ownerRole}": missing global PUBLIC revocation for "${requiredType}"`,
        );
      }
    }
  }
}

export function assertSnapshotPostconditions(
  snapshot,
  profile,
  validatedDevPairs,
  requireExtensions,
  trustedDba,
) {
  validateSyntheticDevPairs(validatedDevPairs, profile.service);
  // 1. Exact role attributes across managed technical roles and synthetic developer fixtures
  const roleSpecs = expectedRoleSpecs(profile);
  const roleMap = new Map((snapshot.roles ?? []).map((r) => [r.rolname, r]));
  for (const [roleName, expected] of Object.entries(roleSpecs)) {
    const actual = roleMap.get(roleName);
    if (!actual) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Missing managed role "${roleName}" in post-provision catalog`,
      );
    }
    assertRoleAttributesExact(actual, expected, roleName);
  }
  for (const { groupRole, loginRole } of validatedDevPairs) {
    const gActual = roleMap.get(groupRole);
    const lActual = roleMap.get(loginRole);
    if (!gActual || !lActual) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Missing synthetic developer role "${groupRole}" / "${loginRole}"`,
      );
    }
    assertRoleAttributesExact(
      gActual,
      { ...SAFE_LOGIN_ATTRIBUTES, rolcanlogin: false, rolinherit: true },
      groupRole,
    );
    assertRoleAttributesExact(
      lActual,
      { ...SAFE_LOGIN_ATTRIBUTES, rolcanlogin: true, rolinherit: true },
      loginRole,
    );
  }

  // 2. Exact role membership edges and options (never just count)
  const expectedEdgeKeys = new Set([
    `${profile.ownerRole}:${profile.migratorRole}:false:true:false`,
    ...validatedDevPairs.map((p) => `${p.groupRole}:${p.loginRole}:true:false:false`),
  ]);
  const actualMemberships = snapshot.memberships ?? [];
  if (actualMemberships.length !== expectedEdgeKeys.size) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'Role membership count mismatch');
  }
  for (const m of actualMemberships) {
    const key = `${m.role_name}:${m.member_name}:${m.inherit_option}:${m.set_option}:${m.admin_option}`;
    if (!expectedEdgeKeys.has(key)) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Unexpected role membership edge or options: ${key}`,
      );
    }
  }

  // 3. Database ownership, exact ACL (zero grant options, allowed CONNECT only), and dev privileges
  const db = snapshot.database;
  if (
    !db ||
    FORBIDDEN_COMPOSE_BOOTSTRAP_USERS.includes(db.owner_name) ||
    ALL_MANAGED_ROLE_NAMES.includes(db.owner_name) ||
    (trustedDba && db.owner_name !== trustedDba)
  ) {
    throw new GovernanceError(
      'GOV_POSTCONDITION_FAILED',
      `Invalid database owner "${db?.owner_name}" in postcondition`,
    );
  }
  if (db.public_db_connect || db.public_db_temp || db.public_db_create) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'PUBLIC retained database privileges');
  }
  if (!db.migrator_db_connect || db.migrator_db_create || db.migrator_db_temp) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'Migrator database privileges mismatch');
  }
  if (!db.app_db_connect || db.app_db_create || db.app_db_temp) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'Runtime database privileges mismatch');
  }
  const allowedDbConnectGrantees = new Set([
    ...(trustedDba ? [trustedDba] : []),
    profile.migratorRole,
    profile.appRole,
    ...validatedDevPairs.map((p) => p.groupRole),
  ]);
  for (const raw of db.acl_entries ?? []) {
    const [grantee, priv, grantable] = raw.split(':');
    if (grantee === db.owner_name) continue;
    if (grantable === 'true' || priv !== 'CONNECT' || !allowedDbConnectGrantees.has(grantee)) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Unexpected database ACL entry "${raw}" in postcondition`,
      );
    }
  }

  // 4. Schemas (ownership, effective USAGE/CREATE, zero unauthorized grant options, migration_meta isolation, dev privileges)
  const bySchema = new Map((snapshot.schemas ?? []).map((s) => [s.schema_name, s]));
  const pub = bySchema.get(BUSINESS_SCHEMA);
  const meta = bySchema.get(METADATA_SCHEMA);
  const allowedPublicOwners = new Set([
    ...SYSTEM_OWNERS_ALLOWED,
    ...(trustedDba ? [trustedDba] : []),
  ]);
  if (
    !pub ||
    !allowedPublicOwners.has(pub.owner_name) ||
    pub.public_usage ||
    pub.public_create ||
    !pub.owner_usage ||
    !pub.owner_create ||
    pub.migrator_usage ||
    pub.migrator_create ||
    !pub.app_usage ||
    pub.app_create
  ) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'Business schema privileges mismatch');
  }
  const allowedPublicUsage = new Set([
    pub.owner_name,
    profile.ownerRole,
    profile.appRole,
    ...validatedDevPairs.map((p) => p.groupRole),
  ]);
  for (const raw of pub.acl_entries ?? []) {
    const [grantee, priv, grantable] = raw.split(':');
    if (grantee === pub.owner_name) continue;
    if (
      grantable === 'true' ||
      (priv === 'CREATE' && grantee !== profile.ownerRole) ||
      (priv === 'USAGE' && !allowedPublicUsage.has(grantee))
    ) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Unexpected public schema ACL "${raw}" in postcondition`,
      );
    }
  }

  if (
    !meta ||
    meta.owner_name !== profile.ownerRole ||
    meta.public_usage ||
    meta.public_create ||
    !meta.owner_usage ||
    !meta.owner_create ||
    meta.migrator_usage ||
    meta.migrator_create ||
    meta.app_usage ||
    meta.app_create
  ) {
    throw new GovernanceError('GOV_POSTCONDITION_FAILED', 'Metadata schema privileges mismatch');
  }
  for (const raw of meta.acl_entries ?? []) {
    const [grantee, , grantable] = raw.split(':');
    if (grantee !== profile.ownerRole || grantable === 'true') {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Unexpected migration_meta ACL "${raw}" in postcondition`,
      );
    }
  }

  // Synthetic developer effective privileges must match group-inherited DB CONNECT + public USAGE only, never CREATE or migration_meta
  const devPrivs = new Map((snapshot.devPrivileges ?? []).map((d) => [d.role_name, d]));
  for (const { groupRole, loginRole } of validatedDevPairs) {
    for (const devRole of [groupRole, loginRole]) {
      const p = devPrivs.get(devRole);
      if (
        !p ||
        !p.db_connect ||
        p.db_create ||
        p.db_temp ||
        !p.public_usage ||
        p.public_create ||
        p.meta_usage ||
        p.meta_create
      ) {
        throw new GovernanceError(
          'GOV_POSTCONDITION_FAILED',
          `Synthetic developer effective privileges mismatch for "${devRole}"`,
        );
      }
    }
  }

  // 5. Global AND per-schema default ACLs (all checked object types, zero unexpected grants / grant options)
  const explodedDefaults = snapshot.defaultAclEntries ?? [];
  for (const row of explodedDefaults) {
    if (!CHECKED_DEFAULT_ACL_TYPES.has(row.obj_type)) continue;
    if (row.grantee !== row.for_role || row.is_grantable) {
      throw new GovernanceError(
        'GOV_POSTCONDITION_FAILED',
        `Default ACL postcondition failed for "${row.for_role}" in ${row.schema_scope} (${row.obj_type}): "${row.grantee}"`,
      );
    }
  }
  const globalDef = new Map(
    (snapshot.defaultAcls ?? [])
      .filter((d) => d.schema_scope === '<global>')
      .map((d) => [d.object_type, d.acl]),
  );
  if (
    JSON.stringify(globalDef.get('f')) !==
      JSON.stringify([`${profile.ownerRole}=X/${profile.ownerRole}`]) ||
    JSON.stringify(globalDef.get('T')) !==
      JSON.stringify([`${profile.ownerRole}=U/${profile.ownerRole}`])
  ) {
    throw new GovernanceError(
      'GOV_POSTCONDITION_FAILED',
      'Global default ACL postcondition failed for FUNCTIONS or TYPES',
    );
  }

  // 6. Extension allowlist, schema, and exact trusted DBA owner verification
  const approvedSet = new Set(profile.requiredExtensions);
  for (const ext of snapshot.extensions ?? []) {
    if (!approvedSet.has(ext.extname)) {
      throw new GovernanceError(
        'GOV_EXTENSION_DRIFT',
        `Unapproved extension "${ext.extname}" present in postcondition`,
      );
    }
    if (ext.schema_name !== BUSINESS_SCHEMA) {
      throw new GovernanceError(
        'GOV_EXTENSION_DRIFT',
        `Extension "${ext.extname}" not in "${BUSINESS_SCHEMA}"`,
      );
    }
    if (!ext.owner_is_super || (trustedDba && ext.owner_name !== trustedDba)) {
      throw new GovernanceError(
        'GOV_EXTENSION_OWNER_DRIFT',
        `Extension "${ext.extname}" owner "${ext.owner_name}" does not match trusted DBA "${trustedDba}"`,
      );
    }
  }
  if (profile.requiredExtensions.length > 0 && requireExtensions === false) {
    throw new GovernanceError(
      'GOV_EXTENSION_POLICY_LOCKED',
      `Service "${profile.service}" mandatory extensions (${profile.requiredExtensions.join(', ')}) cannot be bypassed`,
    );
  }
  if (requireExtensions || profile.requiredExtensions.length > 0) {
    for (const reqExt of profile.requiredExtensions) {
      const ext = (snapshot.extensions ?? []).find((e) => e.extname === reqExt);
      if (!ext) {
        throw new GovernanceError(
          'GOV_EXTENSION_MISSING',
          `Required extension "${reqExt}" must be provisioned in "${BUSINESS_SCHEMA}" by DBA prior to GOV.1`,
        );
      }
    }
  }
}

export async function applyBaselineDatabasePrivileges(
  client,
  { profile, expectedDatabase, devGroupRoles = [] } = {},
) {
  const ownerIdent = quoteIdent(profile.ownerRole);
  const migratorIdent = quoteIdent(profile.migratorRole);
  const appIdent = quoteIdent(profile.appRole);
  const dbIdent = quoteIdent(expectedDatabase);
  const businessSchemaIdent = quoteIdent(BUSINESS_SCHEMA);
  const metaSchemaIdent = quoteIdent(METADATA_SCHEMA);

  await client.query(`REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE ${dbIdent} FROM PUBLIC`);
  await client.query(
    `REVOKE ALL PRIVILEGES ON DATABASE ${dbIdent} FROM ${ownerIdent}, ${migratorIdent}, ${appIdent}`,
  );
  await client.query(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${migratorIdent}, ${appIdent}`);

  if (devGroupRoles.length > 0) {
    const groupList = devGroupRoles.map((r) => quoteIdent(r)).join(', ');
    await client.query(`REVOKE ALL PRIVILEGES ON DATABASE ${dbIdent} FROM ${groupList}`);
    await client.query(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${groupList}`);
  }

  await client.query(`REVOKE USAGE, CREATE ON SCHEMA ${businessSchemaIdent} FROM PUBLIC`);
  await client.query(`REVOKE USAGE, CREATE ON SCHEMA ${businessSchemaIdent} FROM ${migratorIdent}`);
  await client.query(`REVOKE CREATE ON SCHEMA ${businessSchemaIdent} FROM ${appIdent}`);
  await client.query(`GRANT USAGE, CREATE ON SCHEMA ${businessSchemaIdent} TO ${ownerIdent}`);
  await client.query(`GRANT USAGE ON SCHEMA ${businessSchemaIdent} TO ${appIdent}`);

  if (devGroupRoles.length > 0) {
    const groupList = devGroupRoles.map((r) => quoteIdent(r)).join(', ');
    await client.query(`REVOKE CREATE ON SCHEMA ${businessSchemaIdent} FROM ${groupList}`);
    await client.query(`GRANT USAGE ON SCHEMA ${businessSchemaIdent} TO ${groupList}`);
  }

  await client.query(`CREATE SCHEMA IF NOT EXISTS ${metaSchemaIdent} AUTHORIZATION ${ownerIdent}`);
  await client.query(`REVOKE ALL ON SCHEMA ${metaSchemaIdent} FROM PUBLIC`);
  await client.query(`REVOKE ALL ON SCHEMA ${metaSchemaIdent} FROM ${migratorIdent}, ${appIdent}`);
  if (devGroupRoles.length > 0) {
    const groupList = devGroupRoles.map((r) => quoteIdent(r)).join(', ');
    await client.query(`REVOKE ALL ON SCHEMA ${metaSchemaIdent} FROM ${groupList}`);
  }

  for (const scopeClause of ['', `IN SCHEMA ${businessSchemaIdent} `]) {
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ownerIdent} ${scopeClause}REVOKE ALL ON TABLES FROM PUBLIC`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ownerIdent} ${scopeClause}REVOKE ALL ON SEQUENCES FROM PUBLIC`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ownerIdent} ${scopeClause}REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ownerIdent} ${scopeClause}REVOKE USAGE ON TYPES FROM PUBLIC`,
    );
  }
}

async function ensureRole(client, roleName, createClause) {
  const { rows } = await client.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [
    roleName,
  ]);
  if (rows.length === 0) {
    await client.query(`CREATE ROLE ${quoteIdent(roleName)} ${createClause}`);
  }
}

async function ensureClusterTechnicalRolesInternal(client, profiles) {
  for (const profile of profiles) {
    await ensureRole(
      client,
      profile.ownerRole,
      'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    );
    await ensureRole(
      client,
      profile.migratorRole,
      'LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    );
    await ensureRole(
      client,
      profile.appRole,
      'LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    );
    await client.query(
      `GRANT ${quoteIdent(profile.ownerRole)} TO ${quoteIdent(profile.migratorRole)} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`,
    );
  }
}

async function preflightTargetDatabaseInternal(target, trustedDba, lockTimeoutMs, taintSet) {
  const { profile, expectedDatabase, validatedPairs, requireExtensions, client } = target;
  const devGroupRoles = validatedPairs.map((p) => p.groupRole);
  const contextLabel = `GOV.1 preflight ${profile.service}/${expectedDatabase}`;
  await beginVerifiedTransaction(client, taintSet, contextLabel);
  try {
    await configureSafeSession(client, { lockTimeoutMs });
    const sessionInfo = await verifyTrustedBootstrapSession(client, expectedDatabase, trustedDba);
    await acquireDatabaseLock(client, expectedDatabase);
    await detectRoleAndMembershipDrift(client, profile, validatedPairs);
    await detectDatabaseAclDrift(client, profile, devGroupRoles, sessionInfo.db_owner);
    const { alreadyProvisioned, installedApproved } = await detectSchemaAndObjectDrift(
      client,
      profile,
      devGroupRoles,
      trustedDba,
    );
    await detectDefaultAclDrift(
      client,
      profile,
      [...devGroupRoles, ...validatedPairs.map((p) => p.loginRole)],
      alreadyProvisioned,
    );
    if (requireExtensions || profile.requiredExtensions.length > 0) {
      for (const reqExt of profile.requiredExtensions) {
        if (!installedApproved.includes(reqExt)) {
          throw new GovernanceError(
            'GOV_EXTENSION_MISSING',
            `Required extension "${reqExt}" must be provisioned in "${BUSINESS_SCHEMA}" by DBA prior to GOV.1`,
          );
        }
      }
    }
  } catch (error) {
    const rb = await safeRollback(client, taintSet);
    const sanitized = sanitizePgError(
      `GOV.1 preflight failed for ${profile.service}/${expectedDatabase}`,
      error,
    );
    throw attachRollbackOutcome(sanitized, rb);
  }

  const preflightRb = await safeRollback(client, taintSet);
  if (!preflightRb.confirmed) {
    preflightRb.error.txOutcome = 'ROLLBACK_FAILED_UNKNOWN';
    preflightRb.error.dbLocalRolledBack = false;
    preflightRb.error.dbLocalCommitted = false;
    preflightRb.error.rollbackFailed = true;
    preflightRb.error.connectionTainted = true;
    throw preflightRb.error;
  }
}

async function provisionVerifiedDatabaseTargetInternal(
  target,
  { capability, trustedDba, lockTimeoutMs, taintSet },
) {
  const { profile, expectedDatabase, validatedPairs, requireExtensions, client } = target;
  const devGroupRoles = validatedPairs.map((p) => p.groupRole);
  const contextLabel = `GOV.1 provisioning ${profile.service}/${expectedDatabase}`;

  await verifyDisposableCapability(capability, {
    client,
    expectedDatabase,
    mode: 'service-target',
  });
  await beginVerifiedTransaction(client, taintSet, contextLabel);
  let sessionInfo;
  let snapshot;
  try {
    await configureSafeSession(client, { lockTimeoutMs });
    sessionInfo = await verifyTrustedBootstrapSession(client, expectedDatabase, trustedDba);
    await acquireDatabaseLock(client, expectedDatabase);

    await detectRoleAndMembershipDrift(client, profile, validatedPairs);
    await detectDatabaseAclDrift(client, profile, devGroupRoles, sessionInfo.db_owner);
    const { alreadyProvisioned } = await detectSchemaAndObjectDrift(
      client,
      profile,
      devGroupRoles,
      trustedDba,
    );
    await detectDefaultAclDrift(
      client,
      profile,
      [...devGroupRoles, ...validatedPairs.map((p) => p.loginRole)],
      alreadyProvisioned,
    );

    await applyBaselineDatabasePrivileges(client, {
      profile,
      expectedDatabase,
      devGroupRoles,
    });

    snapshot = await inspectDatabaseGovernance(client, {
      service: profile.service,
      expectedDatabase,
      syntheticDevPairs: validatedPairs,
    });
    assertSnapshotPostconditions(snapshot, profile, validatedPairs, requireExtensions, trustedDba);
  } catch (error) {
    const rb = await safeRollback(client, taintSet);
    const sanitized = sanitizePgError(
      `GOV.1 provisioning failed for ${profile.service}/${expectedDatabase}`,
      error,
    );
    throw attachRollbackOutcome(sanitized, rb);
  }

  await commitVerifiedTransaction(client, taintSet, contextLabel);
  return {
    service: profile.service,
    database: sessionInfo.database_name,
    serverVersionNum: sessionInfo.server_version_num,
    provisionedBy: sessionInfo.current_user,
    lockScope: 'coordinator-plus-database-lock',
    txOutcome: 'CONFIRMED_COMMITTED',
    snapshot,
  };
}

export async function provisionClusterGovernance({
  maintenanceClient,
  targets,
  environment,
  capability,
  disposableContext,
  hardenPostgresMaintenance = false,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
}) {
  const effectiveCapability = capability ?? disposableContext;
  if (!maintenanceClient) {
    throw new GovernanceError(
      'GOV_COORDINATOR_REQUIRED',
      'maintenanceClient connected to postgres is required for cluster coordination',
    );
  }
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new GovernanceError('GOV_INVALID_OPTION', 'targets must be a non-empty array');
  }
  if (!ALLOWED_PROVISION_ENVIRONMENTS.includes(environment)) {
    throw new GovernanceError(
      'GOV_UNSUPPORTED_ENV',
      `Environment "${String(environment)}" is unsupported`,
    );
  }

  // Reserve exclusive ownership across every participating pg.Client synchronously before any await.
  const reservedClients = acquireExclusiveConnections(
    [maintenanceClient, ...targets.map((t) => t?.client)],
    'provisionClusterGovernance',
  );
  const taintSet = new Set();

  try {
    const seenServices = new Set();
    const seenDatabases = new Set();
    const seenClients = new Set([maintenanceClient]);
    const preparedTargets = [];

    for (const rawTarget of targets) {
      const profile = getServiceProfile(rawTarget?.service);
      if (seenServices.has(profile.service)) {
        throw new GovernanceError(
          'GOV_DUPLICATE_TARGET',
          `Duplicate service target "${profile.service}" in cluster provisioning request`,
        );
      }
      if (seenDatabases.has(rawTarget.expectedDatabase)) {
        throw new GovernanceError(
          'GOV_DUPLICATE_TARGET',
          `Duplicate database target "${rawTarget.expectedDatabase}" in cluster provisioning request`,
        );
      }
      if (seenClients.has(rawTarget.client)) {
        throw new GovernanceError(
          'GOV_DUPLICATE_TARGET',
          `Duplicate or coordinator client reused for target "${rawTarget.expectedDatabase}"`,
        );
      }
      seenServices.add(profile.service);
      seenDatabases.add(rawTarget.expectedDatabase);
      seenClients.add(rawTarget.client);

      const requiresMandatoryExtensions = profile.requiredExtensions.length > 0;
      if (requiresMandatoryExtensions && rawTarget.requireExtensions === false) {
        throw new GovernanceError(
          'GOV_EXTENSION_POLICY_LOCKED',
          `Service "${profile.service}" mandatory extensions (${profile.requiredExtensions.join(', ')}) cannot be bypassed via requireExtensions: false`,
        );
      }

      const { validatedPairs } = await assertValidTargetContext({
        profile,
        expectedDatabase: rawTarget.expectedDatabase,
        environment,
        capability: effectiveCapability,
        client: rawTarget.client,
        taintSet,
        mode: 'service-target',
        syntheticDevPairs: rawTarget.syntheticDevPairs ?? [],
      });

      preparedTargets.push({
        profile,
        expectedDatabase: rawTarget.expectedDatabase,
        client: rawTarget.client,
        validatedPairs,
        requireExtensions: requiresMandatoryExtensions,
      });
    }

    const maintIdentity = await verifyCapabilityWithTaint(
      effectiveCapability,
      {
        client: maintenanceClient,
        expectedDatabase: 'postgres',
        mode: hardenPostgresMaintenance ? 'maintenance' : 'coordinator',
      },
      taintSet,
    );
    const trustedDba = maintIdentity.dbaUser;

    await acquireBoundedCoordinatorLock(maintenanceClient, lockTimeoutMs, taintSet);

    let clusterRolesCommitted = false;
    const completedTargets = [];
    let primaryError = null;
    let results = null;

    try {
      // Phase A: Read-only preflight across maintenance DB and ALL targets before any cluster role commit.
      await beginVerifiedTransaction(
        maintenanceClient,
        taintSet,
        'GOV.1 cluster coordinator preflight',
      );
      try {
        await configureSafeSession(maintenanceClient, { lockTimeoutMs });
        await verifyTrustedBootstrapSession(maintenanceClient, 'postgres', trustedDba);
        for (const target of preparedTargets) {
          await detectRoleAndMembershipDrift(
            maintenanceClient,
            target.profile,
            target.validatedPairs,
          );
        }
      } catch (error) {
        const rb = await safeRollback(maintenanceClient, taintSet);
        const sanitized = sanitizePgError('GOV.1 cluster coordinator preflight failed', error);
        throw attachRollbackOutcome(sanitized, rb);
      }
      const maintPreflightRb = await safeRollback(maintenanceClient, taintSet);
      if (!maintPreflightRb.confirmed) {
        maintPreflightRb.error.txOutcome = 'ROLLBACK_FAILED_UNKNOWN';
        maintPreflightRb.error.dbLocalRolledBack = false;
        maintPreflightRb.error.dbLocalCommitted = false;
        maintPreflightRb.error.rollbackFailed = true;
        maintPreflightRb.error.connectionTainted = true;
        throw maintPreflightRb.error;
      }

      for (const target of preparedTargets) {
        await preflightTargetDatabaseInternal(target, trustedDba, lockTimeoutMs, taintSet);
      }

      // Phase B: Create/verify technical roles (+ optional postgres maintenance policy) and COMMIT
      // so separate DB connections see the roles via MVCC while coordinator lock stays active.
      await beginVerifiedTransaction(
        maintenanceClient,
        taintSet,
        'GOV.1 cluster role coordination',
      );
      try {
        await configureSafeSession(maintenanceClient, { lockTimeoutMs });
        await verifyTrustedBootstrapSession(maintenanceClient, 'postgres', trustedDba);
        for (const target of preparedTargets) {
          await detectRoleAndMembershipDrift(
            maintenanceClient,
            target.profile,
            target.validatedPairs,
          );
        }
        await ensureClusterTechnicalRolesInternal(
          maintenanceClient,
          preparedTargets.map((t) => t.profile),
        );
        if (hardenPostgresMaintenance) {
          await maintenanceClient.query(
            'REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE "postgres" FROM PUBLIC',
          );
        }
      } catch (error) {
        const rb = await safeRollback(maintenanceClient, taintSet);
        const sanitized = sanitizePgError('GOV.1 cluster role coordination failed', error);
        throw attachRollbackOutcome(sanitized, rb);
      }
      await commitVerifiedTransaction(
        maintenanceClient,
        taintSet,
        'GOV.1 cluster role coordination',
      );
      clusterRolesCommitted = true;

      // Phase C: Provision each target DB inside its own DB-local transaction under active coordinator lock.
      results = [];
      for (let i = 0; i < preparedTargets.length; i += 1) {
        const target = preparedTargets[i];
        try {
          const res = await provisionVerifiedDatabaseTargetInternal(target, {
            capability: effectiveCapability,
            trustedDba,
            lockTimeoutMs,
            taintSet,
          });
          results.push(res);
          completedTargets.push({ service: res.service, database: res.database });
        } catch (error) {
          const sanitized = sanitizePgError(
            `GOV.1 target provisioning failed for ${target.profile.service}/${target.expectedDatabase}`,
            error,
          );
          const txOutcome = error?.txOutcome ?? 'PRE_BEGIN_REJECTED';
          const dbLocalRolledBack = error?.dbLocalRolledBack === true;
          const dbLocalCommitted =
            txOutcome === 'COMMIT_OUTCOME_UNKNOWN' ? 'unknown' : error?.dbLocalCommitted === true;
          const connectionTainted =
            error?.connectionTainted === true || taintSet.has(target.client);

          let outcomeState;
          if (txOutcome === 'COMMIT_OUTCOME_UNKNOWN') {
            outcomeState = 'COMMIT_OUTCOME_UNKNOWN';
          } else if (txOutcome === 'ROLLBACK_FAILED_UNKNOWN') {
            outcomeState = 'ROLLBACK_FAILED_UNKNOWN';
          } else if (completedTargets.length > 0) {
            outcomeState = 'PARTIAL_CLUSTER_COMMIT';
          } else if (dbLocalRolledBack) {
            outcomeState = 'DB_LOCAL_ROLLBACK_ONLY';
          } else {
            outcomeState = 'DB_LOCAL_NO_TX_STARTED';
          }

          const recovery = Object.freeze({
            outcomeState,
            clusterRolesCommitted: true,
            clusterSerialized: true,
            crossDatabaseAtomic: false,
            completedTargets: [...completedTargets],
            failedTarget: {
              service: target.profile.service,
              expectedDatabase: target.expectedDatabase,
              code: sanitized.code,
              txOutcome,
              dbLocalRolledBack,
              dbLocalCommitted,
              connectionTainted,
            },
            remainingTargets: preparedTargets.slice(i + 1).map((t) => ({
              service: t.profile.service,
              expectedDatabase: t.expectedDatabase,
            })),
            recoveryAction:
              txOutcome === 'COMMIT_OUTCOME_UNKNOWN' || txOutcome === 'ROLLBACK_FAILED_UNKNOWN'
                ? 'Target transaction outcome is unknown; discard tainted connection, inspect target PostgreSQL state, and re-run only after verification.'
                : 'Cluster roles committed cleanly; remediate failedTarget and re-run provisionClusterGovernance.',
          });
          if (completedTargets.length > 0) {
            const partialErr = new GovernanceError(
              'GOV_PARTIAL_CLUSTER_FAILURE',
              `Cluster provisioning stopped after ${completedTargets.length} target(s); failed on ${target.profile.service}/${target.expectedDatabase} (${sanitized.code})`,
            );
            partialErr.causeCode = sanitized.code;
            partialErr.txOutcome = txOutcome;
            partialErr.dbLocalRolledBack = dbLocalRolledBack;
            partialErr.connectionTainted = connectionTainted;
            partialErr.recovery = recovery;
            throw partialErr;
          }
          sanitized.txOutcome = txOutcome;
          sanitized.dbLocalRolledBack = dbLocalRolledBack;
          sanitized.connectionTainted = connectionTainted;
          sanitized.recovery = recovery;
          throw sanitized;
        }
      }
    } catch (error) {
      primaryError = error;
    } finally {
      try {
        await releaseCoordinatorLock(maintenanceClient);
      } catch (unlockError) {
        taintSet.add(maintenanceClient);
        if (primaryError) {
          if (typeof primaryError === 'object') {
            primaryError.unlockFailed = true;
            primaryError.unlockCode = unlockError.code;
            primaryError.connectionTainted = true;
          }
        } else {
          const postUnlockErr = new GovernanceError(
            'GOV_COORDINATOR_UNLOCK_FAILED',
            `Provisioning committed ${completedTargets.length} target(s) but coordinator unlock failed; close and discard maintenanceClient`,
          );
          postUnlockErr.causeCode = unlockError.code;
          postUnlockErr.recovery = Object.freeze({
            outcomeState: 'PROVISIONING_COMMITTED_UNLOCK_FAILED',
            clusterRolesCommitted,
            committedTargets: [...completedTargets],
            connectionTainted: true,
          });
          primaryError = postUnlockErr;
        }
      }
    }

    if (primaryError) {
      throw primaryError;
    }
    return results;
  } finally {
    releaseExclusiveConnections(reservedClients, taintSet);
  }
}

export async function provisionDatabaseGovernance(client, options) {
  const {
    maintenanceClient,
    service,
    expectedDatabase,
    environment,
    capability,
    disposableContext,
    syntheticDevPairs = [],
    requireExtensions = service === 'core',
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  } = options ?? {};

  if (!maintenanceClient) {
    throw new GovernanceError(
      'GOV_COORDINATOR_REQUIRED',
      'Direct database-local provisioning cannot bypass cluster coordinator; supply maintenanceClient',
    );
  }
  const profile = getServiceProfile(service);
  if (profile.requiredExtensions.length > 0 && requireExtensions === false) {
    throw new GovernanceError(
      'GOV_EXTENSION_POLICY_LOCKED',
      `Service "${profile.service}" mandatory extensions (${profile.requiredExtensions.join(', ')}) cannot be bypassed via requireExtensions: false`,
    );
  }

  const results = await provisionClusterGovernance({
    maintenanceClient,
    targets: [
      {
        client,
        service,
        expectedDatabase,
        syntheticDevPairs,
        requireExtensions,
      },
    ],
    environment,
    capability: capability ?? disposableContext,
    hardenPostgresMaintenance: false,
    lockTimeoutMs,
  });
  return results[0];
}

export async function hardenMaintenanceDatabase(client, options) {
  const {
    expectedDatabase = 'postgres',
    environment,
    capability,
    disposableContext,
    explicitPostgresPolicy = false,
    explicitClusterScope = false,
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  } = options ?? {};

  if (!explicitPostgresPolicy && !explicitClusterScope) {
    throw new GovernanceError(
      'GOV_INVALID_OPTION',
      'hardenMaintenanceDatabase requires explicitPostgresPolicy: true',
    );
  }
  if (!MAINTENANCE_DATABASES.includes(expectedDatabase)) {
    throw new GovernanceError(
      'GOV_UNAUTHORIZED_DB',
      `Refusing to harden "${expectedDatabase}"; only explicit "${MAINTENANCE_DATABASES.join(', ')}" policy is permitted in GOV.1 (template0/template1/unrelated DBs remain untouched)`,
    );
  }

  const reservedClients = acquireExclusiveConnections([client], 'hardenMaintenanceDatabase');
  const taintSet = new Set();

  try {
    const { clusterIdentity } = await assertValidTargetContext({
      profile: null,
      expectedDatabase,
      environment,
      capability: capability ?? disposableContext,
      client,
      taintSet,
      mode: 'maintenance',
    });

    await acquireBoundedCoordinatorLock(client, lockTimeoutMs, taintSet);

    let committed = false;
    let primaryError = null;
    let outcome = null;

    try {
      await beginVerifiedTransaction(client, taintSet, `Maintenance hardening ${expectedDatabase}`);
      try {
        await configureSafeSession(client, { lockTimeoutMs });
        await verifyTrustedBootstrapSession(client, expectedDatabase, clusterIdentity.dbaUser);
        await acquireDatabaseLock(client, expectedDatabase);
        const dbIdent = quoteIdent(expectedDatabase);
        await client.query(`REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE ${dbIdent} FROM PUBLIC`);
        const {
          rows: [maintCheck],
        } = await client.query(`
          SELECT
            pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CONNECT') AS pub_connect,
            pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'TEMPORARY') AS pub_temp,
            pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CREATE') AS pub_create
        `);
        if (maintCheck.pub_connect || maintCheck.pub_temp || maintCheck.pub_create) {
          throw new GovernanceError(
            'GOV_POSTCONDITION_FAILED',
            `PUBLIC retained privileges on maintenance database "${expectedDatabase}"`,
          );
        }
      } catch (error) {
        const rb = await safeRollback(client, taintSet);
        const sanitized = sanitizePgError(
          `Maintenance database hardening failed for ${expectedDatabase}`,
          error,
        );
        throw attachRollbackOutcome(sanitized, rb);
      }
      await commitVerifiedTransaction(
        client,
        taintSet,
        `Maintenance hardening ${expectedDatabase}`,
      );
      committed = true;
      outcome = {
        database: expectedDatabase,
        publicRevoked: true,
        txOutcome: 'CONFIRMED_COMMITTED',
      };
    } catch (error) {
      primaryError = error;
    } finally {
      try {
        await releaseCoordinatorLock(client);
      } catch (unlockError) {
        taintSet.add(client);
        if (primaryError) {
          if (typeof primaryError === 'object') {
            primaryError.unlockFailed = true;
            primaryError.unlockCode = unlockError.code;
            primaryError.connectionTainted = true;
          }
        } else {
          const postUnlockErr = new GovernanceError(
            'GOV_COORDINATOR_UNLOCK_FAILED',
            'Maintenance hardening committed but coordinator unlock failed; discard session',
          );
          postUnlockErr.causeCode = unlockError.code;
          postUnlockErr.recovery = Object.freeze({
            outcomeState: committed
              ? 'PROVISIONING_COMMITTED_UNLOCK_FAILED'
              : 'PRE_COMMIT_UNLOCK_FAILED',
            committed,
            database: expectedDatabase,
            connectionTainted: true,
          });
          primaryError = postUnlockErr;
        }
      }
    }

    if (primaryError) {
      throw primaryError;
    }
    return outcome;
  } finally {
    releaseExclusiveConnections(reservedClients, taintSet);
  }
}

export async function inspectDatabaseGovernance(client, options) {
  const { service, expectedDatabase, syntheticDevPairs = [] } = options;
  const profile = getServiceProfile(service);
  const validatedDevPairs = validateSyntheticDevPairs(syntheticDevPairs, profile.service);
  const extraRoles = validatedDevPairs.flatMap((p) => [p.groupRole, p.loginRole]);
  const roleNames = [profile.ownerRole, profile.migratorRole, profile.appRole, ...extraRoles];

  const {
    rows: [dbInfo],
  } = await client.query(
    `
      SELECT
        pg_catalog.current_database() AS database_name,
        pg_catalog.pg_get_userbyid(d.datdba) AS owner_name,
        COALESCE(
          (
            SELECT array_agg(
              coalesce(r.rolname, 'PUBLIC') || ':' || x.privilege_type || ':' || x.is_grantable::text
              ORDER BY coalesce(r.rolname, 'PUBLIC'), x.privilege_type
            )
            FROM pg_catalog.aclexplode(COALESCE(d.datacl, pg_catalog.acldefault('d', d.datdba))) x
            LEFT JOIN pg_catalog.pg_roles r ON r.oid = x.grantee
          ),
          ARRAY[]::text[]
        ) AS acl_entries,
        pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CONNECT') AS public_db_connect,
        pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'TEMPORARY') AS public_db_temp,
        pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CREATE') AS public_db_create,
        pg_catalog.has_database_privilege($1, pg_catalog.current_database(), 'CONNECT') AS migrator_db_connect,
        pg_catalog.has_database_privilege($1, pg_catalog.current_database(), 'CREATE') AS migrator_db_create,
        pg_catalog.has_database_privilege($1, pg_catalog.current_database(), 'TEMPORARY') AS migrator_db_temp,
        pg_catalog.has_database_privilege($2, pg_catalog.current_database(), 'CONNECT') AS app_db_connect,
        pg_catalog.has_database_privilege($2, pg_catalog.current_database(), 'CREATE') AS app_db_create,
        pg_catalog.has_database_privilege($2, pg_catalog.current_database(), 'TEMPORARY') AS app_db_temp
      FROM pg_catalog.pg_database d
      WHERE d.datname = pg_catalog.current_database()
    `,
    [profile.migratorRole, profile.appRole],
  );

  if (dbInfo.database_name !== expectedDatabase) {
    throw new GovernanceError(
      'GOV_TARGET_MISMATCH',
      `inspectDatabaseGovernance connected to "${dbInfo.database_name}" instead of "${expectedDatabase}"`,
    );
  }

  const { roles, memberships } = await queryRoleSnapshot(client, roleNames);

  const { rows: schemaPrivs } = await client.query(
    `
      SELECT
        n.nspname AS schema_name,
        pg_catalog.pg_get_userbyid(n.nspowner) AS owner_name,
        COALESCE(
          (
            SELECT array_agg(
              coalesce(r.rolname, 'PUBLIC') || ':' || x.privilege_type || ':' || x.is_grantable::text
              ORDER BY coalesce(r.rolname, 'PUBLIC'), x.privilege_type
            )
            FROM pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) x
            LEFT JOIN pg_catalog.pg_roles r ON r.oid = x.grantee
          ),
          ARRAY[]::text[]
        ) AS acl_entries,
        pg_catalog.has_schema_privilege('public', n.nspname, 'USAGE') AS public_usage,
        pg_catalog.has_schema_privilege('public', n.nspname, 'CREATE') AS public_create,
        pg_catalog.has_schema_privilege($1, n.nspname, 'USAGE') AS owner_usage,
        pg_catalog.has_schema_privilege($1, n.nspname, 'CREATE') AS owner_create,
        pg_catalog.has_schema_privilege($2, n.nspname, 'USAGE') AS migrator_usage,
        pg_catalog.has_schema_privilege($2, n.nspname, 'CREATE') AS migrator_create,
        pg_catalog.has_schema_privilege($3, n.nspname, 'USAGE') AS app_usage,
        pg_catalog.has_schema_privilege($3, n.nspname, 'CREATE') AS app_create
      FROM pg_catalog.pg_namespace n
      WHERE n.nspname = ANY($4::text[])
      ORDER BY n.nspname
    `,
    [profile.ownerRole, profile.migratorRole, profile.appRole, [BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );

  let devPrivileges = [];
  if (extraRoles.length > 0) {
    const { rows } = await client.query(
      `
        SELECT r.rolname AS role_name,
               pg_catalog.has_database_privilege(r.rolname, pg_catalog.current_database(), 'CONNECT') AS db_connect,
               pg_catalog.has_database_privilege(r.rolname, pg_catalog.current_database(), 'CREATE') AS db_create,
               pg_catalog.has_database_privilege(r.rolname, pg_catalog.current_database(), 'TEMPORARY') AS db_temp,
               pg_catalog.has_schema_privilege(r.rolname, 'public', 'USAGE') AS public_usage,
               pg_catalog.has_schema_privilege(r.rolname, 'public', 'CREATE') AS public_create,
               pg_catalog.has_schema_privilege(r.rolname, 'migration_meta', 'USAGE') AS meta_usage,
               pg_catalog.has_schema_privilege(r.rolname, 'migration_meta', 'CREATE') AS meta_create
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = ANY($1::text[])
        ORDER BY r.rolname
      `,
      [extraRoles],
    );
    devPrivileges = rows;
  }

  const { rows: defaultAcls } = await client.query(
    `
      SELECT COALESCE(ns.nspname, '<global>') AS schema_scope,
             d.defaclobjtype::text AS object_type,
             d.defaclacl::text[] AS acl
      FROM pg_catalog.pg_default_acl d
      JOIN pg_catalog.pg_roles r ON r.oid = d.defaclrole
      LEFT JOIN pg_catalog.pg_namespace ns ON ns.oid = d.defaclnamespace
      WHERE r.rolname = $1
      ORDER BY schema_scope, d.defaclobjtype
    `,
    [profile.ownerRole],
  );

  const { rows: defaultAclEntries } = await client.query(
    `
      SELECT owner_r.rolname AS for_role,
             COALESCE(ns.nspname, '<global>') AS schema_scope,
             d.defaclobjtype::text AS obj_type,
             coalesce(grantee_r.rolname, 'PUBLIC') AS grantee,
             x.privilege_type,
             x.is_grantable
      FROM pg_catalog.pg_default_acl d
      JOIN pg_catalog.pg_roles owner_r ON owner_r.oid = d.defaclrole
      LEFT JOIN pg_catalog.pg_namespace ns ON ns.oid = d.defaclnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) x
      LEFT JOIN pg_catalog.pg_roles grantee_r ON grantee_r.oid = x.grantee
      WHERE owner_r.rolname = ANY($1::text[])
      ORDER BY for_role, schema_scope, obj_type, grantee
    `,
    [[profile.ownerRole, ...extraRoles]],
  );

  const { rows: extensions } = await client.query(
    `
      SELECT e.extname,
             n.nspname AS schema_name,
             pg_catalog.pg_get_userbyid(e.extowner) AS owner_name,
             r.rolsuper AS owner_is_super
      FROM pg_catalog.pg_extension e
      JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
      JOIN pg_catalog.pg_roles r ON r.oid = e.extowner
      WHERE e.extname <> 'plpgsql'
      ORDER BY e.extname
    `,
  );

  return {
    database: dbInfo,
    roles,
    memberships,
    schemas: schemaPrivs,
    devPrivileges,
    defaultAcls,
    defaultAclEntries,
    extensions,
  };
}
