import { createRequire } from 'node:module';
import {
  configureGovernedSessionSettings,
  parseGovernedDatabaseUrl,
  sanitizeCredentialError,
  verifyGovernedSearchPath,
} from './credential-config.js';
import { BUSINESS_SCHEMA, METADATA_SCHEMA, getServiceProfile } from './profiles.js';
import { GovernanceError } from './provision.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const defaultKnex = coreReq('knex');

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 30000;
const SAFE_APP_NAME_PATTERN = /^[a-zA-Z0-9_.-]{1,63}$/;

function assertPositiveInt(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 600_000) {
    throw new GovernanceError(
      'GOV2_INVALID_OPTION',
      `${label} must be a positive integer <= 600000`,
    );
  }
  return value;
}

export async function verifyRuntimeConnection(
  conn,
  {
    profile,
    expectedDatabase,
    lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
    statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
    applicationName = `cinebook_gov2_runtime_${profile.service}`,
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
    rows: [row],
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
             pg_catalog.pg_has_role(session_user, $1, 'MEMBER') AS member_of_owner,
             pg_catalog.pg_has_role(session_user, $2, 'MEMBER') AS member_of_migrator,
             pg_catalog.pg_has_role(session_user, $1, 'SET') AS can_set_owner,
             pg_catalog.has_schema_privilege(current_user, $3, 'USAGE') AS public_usage,
             pg_catalog.has_schema_privilege(current_user, $3, 'CREATE') AS public_create,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $4
             ) AS meta_exists,
             CASE
               WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $4)
               THEN pg_catalog.has_schema_privilege(current_user, $4, 'USAGE')
               ELSE false
             END AS meta_usage,
             CASE
               WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $4)
               THEN pg_catalog.has_schema_privilege(current_user, $4, 'CREATE')
               ELSE false
             END AS meta_create
      FROM pg_catalog.pg_roles r
      WHERE r.rolname = session_user
    `,
    [profile.ownerRole, profile.migratorRole, BUSINESS_SCHEMA, METADATA_SCHEMA],
  );

  if (!row) {
    throw new GovernanceError(
      'GOV2_RUNTIME_IDENTITY_FAILED',
      'Unable to verify runtime role catalog entry',
    );
  }
  if (expectedDatabase !== undefined && row.db !== expectedDatabase) {
    throw new GovernanceError(
      'GOV2_DATABASE_MISMATCH',
      `Runtime connected to unexpected database "${row.db}"`,
    );
  }
  if (row.session_user !== profile.appRole || row.current_user !== profile.appRole) {
    throw new GovernanceError(
      'GOV2_UNEXPECTED_DB_USER',
      `Runtime session must authenticate strictly as "${profile.appRole}"`,
    );
  }
  if (
    row.rolsuper ||
    row.rolcreatedb ||
    row.rolcreaterole ||
    row.rolreplication ||
    row.rolbypassrls ||
    !row.rolcanlogin
  ) {
    throw new GovernanceError(
      'GOV2_RUNTIME_PRIVILEGE_ESCALATION',
      `Runtime role "${profile.appRole}" has unsafe PostgreSQL role attributes`,
    );
  }
  if (row.member_of_owner || row.member_of_migrator || row.can_set_owner) {
    throw new GovernanceError(
      'GOV2_RUNTIME_PRIVILEGE_ESCALATION',
      `Runtime role "${profile.appRole}" must have no membership path to owner or migrator`,
    );
  }
  if (!row.public_usage || row.public_create) {
    throw new GovernanceError(
      'GOV2_RUNTIME_SCHEMA_DRIFT',
      `Runtime role "${profile.appRole}" must have USAGE only (no CREATE) on "${BUSINESS_SCHEMA}"`,
    );
  }
  if (!row.meta_exists) {
    throw new GovernanceError(
      'GOV2_METADATA_SCHEMA_MISSING',
      `Required metadata schema "${METADATA_SCHEMA}" does not exist`,
    );
  }
  if (row.meta_usage || row.meta_create) {
    throw new GovernanceError(
      'GOV2_METADATA_EXPOSED_TO_RUNTIME',
      `Runtime role "${profile.appRole}" must not have privileges on "${METADATA_SCHEMA}"`,
    );
  }

  await configureGovernedSessionSettings(conn, {
    searchPath: `${BUSINESS_SCHEMA}, pg_temp`,
  });
  await verifyGovernedSearchPath(conn, {
    businessSchema: BUSINESS_SCHEMA,
    contextLabel: 'Runtime',
  });
}

export function createGovernedRuntimeKnex({
  service,
  databaseUrl,
  expectedDatabase = undefined,
  ssl = undefined,
  pool = { min: 0, max: 10 },
  connectionTimeoutMillis = DEFAULT_CONNECT_TIMEOUT_MS,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
  statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS,
  knexFactory = defaultKnex,
} = {}) {
  const profile = getServiceProfile(service);
  const parsed = parseGovernedDatabaseUrl(databaseUrl, {
    label: `${profile.service.toUpperCase()}_DATABASE_URL`,
    expectedDatabase,
    expectedUser: profile.appRole,
    forbidBootstrapUsers: true,
  });

  return knexFactory({
    client: 'pg',
    connection: {
      connectionString: parsed.url,
      connectionTimeoutMillis,
      ...(ssl ? { ssl } : {}),
    },
    pool: {
      ...pool,
      afterCreate(conn, done) {
        verifyRuntimeConnection(conn, {
          profile,
          expectedDatabase: parsed.databaseName,
          lockTimeoutMs,
          statementTimeoutMs,
        })
          .then(() => done(null, conn))
          .catch((error) => done(sanitizeCredentialError('runtime_afterCreate', error), conn));
      },
    },
  });
}
