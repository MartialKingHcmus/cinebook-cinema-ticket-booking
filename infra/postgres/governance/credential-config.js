import fs from 'node:fs';
import {
  FORBIDDEN_COMPOSE_BOOTSTRAP_USERS,
  LOOPBACK_HOSTS,
  assertSafeIdentifier,
  getServiceProfile,
} from './profiles.js';
import { GovernanceError, sanitizePgError } from './provision.js';

export const SERVICE_ENV_VARS = Object.freeze({
  core: Object.freeze({
    runtimeEnv: 'CORE_DATABASE_URL',
    migrationEnv: 'CORE_MIGRATION_DATABASE_URL',
  }),
  payment: Object.freeze({
    runtimeEnv: 'PAYMENT_DATABASE_URL',
    migrationEnv: 'PAYMENT_MIGRATION_DATABASE_URL',
  }),
  notification: Object.freeze({
    runtimeEnv: 'NOTIFICATION_DATABASE_URL',
    migrationEnv: 'NOTIFICATION_MIGRATION_DATABASE_URL',
  }),
});

const ALLOWED_GOVERNANCE_MODES = new Set(['governed', 'legacy']);
const ALLOWED_SSL_MODES = new Set(['verify-full', 'disable']);
const FORBIDDEN_BOOTSTRAP_USERS = new Set(['postgres', ...FORBIDDEN_COMPOSE_BOOTSTRAP_USERS]);
const COMPOSE_PRIVATE_DB_HOSTS = new Set(['core-db', 'payment-db', 'notification-db']);

export function resolvePostgresTlsConfig({
  rawUrl,
  env = process.env,
  nodeEnv = env?.NODE_ENV,
  governanceMode = undefined,
  requireExplicitTls = false,
} = {}) {
  const mode = resolveGovernanceMode(env, governanceMode);
  let parsed;
  if (typeof rawUrl === 'string' && rawUrl.trim() !== '') {
    try {
      parsed = new URL(rawUrl);
    } catch {
      parsed = null;
    }
  }
  const urlSslMode = parsed?.searchParams?.get('sslmode')?.toLowerCase();
  if (urlSslMode && urlSslMode !== 'verify-full') {
    throw new GovernanceError(
      'GOV2_TLS_DOWNGRADE_FORBIDDEN',
      `Connection URL ?sslmode=${urlSslMode} cannot downgrade TLS policy`,
    );
  }
  const pgSslMode =
    typeof env?.PGSSLMODE === 'string' && env.PGSSLMODE.trim() !== ''
      ? env.PGSSLMODE.trim().toLowerCase()
      : undefined;
  if (
    pgSslMode &&
    pgSslMode !== 'verify-full' &&
    (nodeEnv === 'production' || mode === 'governed')
  ) {
    throw new GovernanceError(
      'GOV2_TLS_DOWNGRADE_FORBIDDEN',
      'PGSSLMODE cannot weaken governed or production PostgreSQL TLS requirements',
    );
  }

  const rawSslMode =
    typeof env?.DB_SSL_MODE === 'string' && env.DB_SSL_MODE.trim() !== ''
      ? env.DB_SSL_MODE.trim().toLowerCase()
      : undefined;
  if (rawSslMode !== undefined && !ALLOWED_SSL_MODES.has(rawSslMode)) {
    throw new GovernanceError(
      'GOV3_TLS_POLICY_VIOLATION',
      'DB_SSL_MODE must be "verify-full" (or "disable" strictly for isolated local fixtures)',
    );
  }

  const isSharedDeployment = env?.DB_DEPLOYMENT_ENV === 'shared';
  const isLoopback = parsed?.hostname ? LOOPBACK_HOSTS.includes(parsed.hostname) : false;
  const isComposePrivateFixture =
    nodeEnv !== 'production' &&
    !isSharedDeployment &&
    env?.DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE === '1' &&
    env?.DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT === '1' &&
    Boolean(parsed?.hostname && COMPOSE_PRIVATE_DB_HOSTS.has(parsed.hostname));
  const isIsolatedPlaintextHost = isLoopback || isComposePrivateFixture;
  const allowLocalPlaintext =
    env?.DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE === '1' &&
    nodeEnv !== 'production' &&
    !isSharedDeployment &&
    isIsolatedPlaintextHost;

  const mustEnforceVerifyFull =
    nodeEnv === 'production' ||
    isSharedDeployment ||
    rawSslMode === 'verify-full' ||
    requireExplicitTls ||
    (mode === 'governed' && Boolean(parsed?.hostname) && !isIsolatedPlaintextHost);

  if (mustEnforceVerifyFull) {
    if (rawSslMode === 'disable') {
      throw new GovernanceError(
        'GOV3_TLS_DOWNGRADE_FORBIDDEN',
        'Plaintext DB_SSL_MODE=disable is forbidden in production, shared, or non-loopback deployments',
      );
    }
    const rootCert = env?.DB_SSL_ROOT_CERT;
    if (typeof rootCert !== 'string' || rootCert.trim() === '') {
      throw new GovernanceError(
        'GOV3_MISSING_TLS_ROOT_CERT',
        'DB_SSL_ROOT_CERT is required for verify-full PostgreSQL TLS',
      );
    }
    const trimmedCert = rootCert.trim();
    let ca;
    if (trimmedCert.includes('-----BEGIN CERTIFICATE-----')) {
      ca = trimmedCert;
    } else if (fs.existsSync(trimmedCert)) {
      ca = fs.readFileSync(trimmedCert, 'utf8');
    } else {
      throw new GovernanceError(
        'GOV3_INVALID_TLS_ROOT_CERT',
        'DB_SSL_ROOT_CERT path does not exist or is unreadable',
      );
    }
    if (!ca.includes('-----BEGIN CERTIFICATE-----')) {
      throw new GovernanceError(
        'GOV3_INVALID_TLS_ROOT_CERT',
        'DB_SSL_ROOT_CERT must contain a valid PEM certificate bundle',
      );
    }
    return Object.freeze({
      mode: 'verify-full',
      ssl: Object.freeze({ rejectUnauthorized: true, ca }),
    });
  }

  if (rawSslMode === 'disable' && !allowLocalPlaintext && !isIsolatedPlaintextHost) {
    throw new GovernanceError(
      'GOV3_TLS_DOWNGRADE_FORBIDDEN',
      'Plaintext PostgreSQL connection requires isolated loopback fixture configuration',
    );
  }

  return Object.freeze({
    mode: 'plaintext-isolated-fixture',
    ssl: undefined,
  });
}

const SAFE_TOKEN_REGEX = /^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_PATH_REGEX = /^[A-Za-z0-9_.[\]-]{1,64}$/;
const FORBIDDEN_RECOVERY_KEYS =
  /^(cause|stack|original|connectionstring|password|pass|secret|token|apikey|api_key|credential|credentials|rawurl|databaseurl|url|env|envvars|bindings|sql)$/i;

function scrubSecretText(text) {
  if (typeof text !== 'string') {
    return 'Sanitized credential/database error';
  }
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[REDACTED]')
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^/\s"'`@]+@[^\s"'`]+/gi, '[REDACTED_URL]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(
      /\b((?:pgpassword|password|pass|secret|token|api[_-]?key|credential|credentials|dsn|connection[_-]?string)\s*[=:]\s*)([^\s,;"'`]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\?[^\s"'`]+/g, '?[REDACTED]');
}

function toSafeToken(value, fallback = undefined) {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  return SAFE_TOKEN_REGEX.test(trimmed) ? trimmed : fallback;
}

const SAFE_STRING_META_KEYS = Object.freeze(['causeCode', 'txOutcome', 'rollbackCode']);
const SAFE_BOOLEAN_META_KEYS = Object.freeze([
  'dbLocalRolledBack',
  'dbLocalCommitted',
  'commitOutcomeUnknown',
  'connectionTainted',
  'rollbackFailed',
  'sessionLost',
  'partialEffectsPossible',
  'persistentLockMayBeHeld',
]);
const SAFE_NUMBER_META_KEYS = Object.freeze(['committedTxCount', 'autocommitWriteCount']);

function sanitizeRecoveryMetadata(value, depth = 0, seen = new WeakSet()) {
  if (depth > 3 || value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    return scrubSecretText(value);
  }
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    return value;
  }
  if (typeof value !== 'object') {
    return undefined;
  }
  if (seen.has(value)) {
    return undefined;
  }

  if (Array.isArray(value)) {
    seen.add(value);
    const items = [];
    for (const item of value) {
      const cleanItem = sanitizeRecoveryMetadata(item, depth + 1, seen);
      if (cleanItem !== undefined) {
        items.push(cleanItem);
      }
    }
    return items;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }

  seen.add(value);
  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_RECOVERY_KEYS.test(key)) {
      continue;
    }
    const cleanEntry = sanitizeRecoveryMetadata(entry, depth + 1, seen);
    if (cleanEntry !== undefined) {
      clean[key] = cleanEntry;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function copySafeGovernanceMetadata(source, target) {
  if (!source || typeof source !== 'object') {
    return target;
  }
  for (const key of SAFE_STRING_META_KEYS) {
    if (typeof source[key] === 'string' && source[key].length > 0) {
      if (key === 'causeCode' || key === 'rollbackCode') {
        const token = toSafeToken(source[key]);
        if (token !== undefined) {
          target[key] = token;
        }
      } else {
        target[key] = scrubSecretText(source[key]);
      }
    }
  }
  for (const key of SAFE_BOOLEAN_META_KEYS) {
    if (typeof source[key] === 'boolean') {
      target[key] = source[key];
    }
  }
  for (const key of SAFE_NUMBER_META_KEYS) {
    if (typeof source[key] === 'number' && Number.isFinite(source[key]) && source[key] >= 0) {
      target[key] = source[key];
    }
  }
  if (Array.isArray(source.cleanupErrors)) {
    const cleanErrors = source.cleanupErrors
      .map((item) => toSafeToken(item))
      .filter((item) => item !== undefined);
    if (cleanErrors.length > 0) {
      target.cleanupErrors = cleanErrors;
    }
  }
  if (source.recovery && typeof source.recovery === 'object' && !Array.isArray(source.recovery)) {
    const recovery = sanitizeRecoveryMetadata(source.recovery, 0);
    if (recovery && typeof recovery === 'object' && !Array.isArray(recovery)) {
      target.recovery = recovery;
    }
  }
  return target;
}

export function sanitizeCredentialError(context, error) {
  const safeContext = typeof context === 'string' ? scrubSecretText(context) : 'credential';
  if (
    error instanceof GovernanceError ||
    (error?.name === 'GovernanceError' && typeof error?.code === 'string')
  ) {
    const safeCode = toSafeToken(error.code, 'GOV_UNEXPECTED_ERROR');
    const wrapped = new GovernanceError(safeCode, scrubSecretText(error.message));
    return copySafeGovernanceMetadata(error, wrapped);
  }
  return sanitizePgError(safeContext, error);
}

export function formatSafeEnvValidationError(serviceLabel, zodError) {
  const label = toSafeToken(serviceLabel, 'Service');
  const issues = Array.isArray(zodError?.issues) ? zodError.issues : [];
  if (issues.length === 0) {
    return `${label} environment invalid`;
  }
  const summaries = issues.map((issue) => {
    const rawPath =
      Array.isArray(issue?.path) && issue.path.length > 0 ? issue.path.join('.') : 'env';
    const safePath = SAFE_PATH_REGEX.test(rawPath) ? rawPath : 'env';
    const safeCode = toSafeToken(issue?.code, 'invalid_value');
    let detail = '';
    if (safeCode === 'custom' && typeof issue?.message === 'string') {
      const scrubbed = scrubSecretText(issue.message)
        .replace(/https?:\/\/[^\s"'`]+/gi, '[REDACTED_URL]')
        .replace(/\breceived\b.*$/i, '[REDACTED]')
        .trim();
      if (/^[A-Za-z0-9 _.:/-]{1,64}$/.test(scrubbed)) {
        detail = `: ${scrubbed}`;
      }
    }
    return `${safePath} (${safeCode}${detail})`;
  });
  return `${label} environment invalid: ${summaries.join('; ')}`;
}

export function parseConfiguredSearchPath(rawSearchPath) {
  if (typeof rawSearchPath !== 'string' || rawSearchPath.trim() === '') {
    return [];
  }
  return rawSearchPath.split(',').map((part) => {
    const trimmed = part.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
      return trimmed.slice(1, -1).replaceAll('""', '"');
    }
    return trimmed;
  });
}

export async function configureGovernedSessionSettings(
  conn,
  {
    lockTimeoutMs = undefined,
    statementTimeoutMs = undefined,
    applicationName = undefined,
    searchPath = undefined,
    isLocal = false,
  } = {},
) {
  const calls = [];
  const params = [];
  let idx = 1;
  const pushSetting = (name, value) => {
    calls.push(`pg_catalog.set_config('${name}', $${idx++}, $${idx++})`);
    params.push(String(value), Boolean(isLocal));
  };
  if (lockTimeoutMs !== undefined) pushSetting('lock_timeout', `${lockTimeoutMs}ms`);
  if (statementTimeoutMs !== undefined) pushSetting('statement_timeout', `${statementTimeoutMs}ms`);
  if (applicationName !== undefined) pushSetting('application_name', applicationName);
  if (searchPath !== undefined) pushSetting('search_path', searchPath);
  if (calls.length === 0) {
    return;
  }
  await conn.query(`SELECT ${calls.join(', ')}`, params);
}

export async function verifyGovernedSearchPath(
  conn,
  { businessSchema = 'public', contextLabel = 'Session' } = {},
) {
  const {
    rows: [row],
  } = await conn.query(
    `
      SELECT pg_catalog.current_setting('search_path') AS configured_search_path,
             pg_catalog.current_schemas(false)::text[] AS explicit_schemas,
             pg_catalog.current_schemas(true)::text[] AS effective_schemas,
             pg_catalog.pg_my_temp_schema()::oid::text AS temp_schema_oid,
             COALESCE(
               (SELECT n.nspname
                FROM pg_catalog.pg_namespace n
                WHERE n.oid = pg_catalog.pg_my_temp_schema()),
               ''
             ) AS temp_schema_name
    `,
  );

  const configured = parseConfiguredSearchPath(row?.configured_search_path);
  const expectedConfigured = [businessSchema, 'pg_temp'];
  const configuredMatches =
    configured.length === expectedConfigured.length &&
    configured.every((name, index) => name === expectedConfigured[index]);
  if (!configuredMatches) {
    throw new GovernanceError(
      'GOV2_UNSAFE_SEARCH_PATH',
      `${contextLabel} configured search_path must strictly match "${expectedConfigured.join(', ')}"`,
    );
  }

  const explicit = Array.isArray(row?.explicit_schemas) ? row.explicit_schemas : [];
  const effective = Array.isArray(row?.effective_schemas) ? row.effective_schemas : [];
  const tempOid = Number(row?.temp_schema_oid ?? 0);
  const tempName = typeof row?.temp_schema_name === 'string' ? row.temp_schema_name : '';

  if (effective[0] !== 'pg_catalog' || explicit.includes('pg_catalog')) {
    throw new GovernanceError(
      'GOV2_UNSAFE_SEARCH_PATH',
      `${contextLabel} search_path must keep pg_catalog implicit first (${effective.join(',')})`,
    );
  }

  const tailMatchesExplicit =
    effective.length === explicit.length + 1 &&
    explicit.every((name, index) => effective[index + 1] === name);
  if (!tailMatchesExplicit) {
    throw new GovernanceError(
      'GOV2_UNSAFE_SEARCH_PATH',
      `${contextLabel} effective search_path diverged from configured schemas (${effective.join(',')})`,
    );
  }

  const expectedExplicit =
    tempOid === 0
      ? [businessSchema]
      : /^pg_temp_\d+$/.test(tempName)
        ? [businessSchema, tempName]
        : null;
  if (
    !expectedExplicit ||
    explicit.length !== expectedExplicit.length ||
    !explicit.every((name, index) => name === expectedExplicit[index])
  ) {
    throw new GovernanceError(
      'GOV2_UNSAFE_SEARCH_PATH',
      `${contextLabel} search_path resolved unexpected or misordered schemas (${effective.join(',')})`,
    );
  }

  return Object.freeze({
    configured: Object.freeze(configured),
    explicit: Object.freeze(explicit),
    effective: Object.freeze(effective),
    tempSchemaActive: tempOid !== 0,
  });
}

export function getServiceEnvVars(service) {
  const profile = getServiceProfile(service);
  return SERVICE_ENV_VARS[profile.service];
}

export function parseGovernedDatabaseUrl(
  rawUrl,
  {
    label = 'Database URL',
    expectedDatabase = undefined,
    expectedUser = undefined,
    forbidBootstrapUsers = true,
  } = {},
) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new GovernanceError('GOV2_MISSING_DATABASE_URL', `${label} is required`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must be a valid PostgreSQL URL`,
    );
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must use postgres:// or postgresql://`,
    );
  }
  if (!parsed.hostname) {
    throw new GovernanceError('GOV2_UNSAFE_CONNECTION_URL', `${label} must include a host`);
  }
  const portNum = parsed.port ? Number(parsed.port) : NaN;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must specify an explicit valid port`,
    );
  }
  if (parsed.search || parsed.hash) {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must not contain query parameters or fragments`,
    );
  }

  let username;
  let password;
  let databaseName;
  try {
    username = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
    databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} contains invalid percent-encoding`,
    );
  }

  if (!username || !password) {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must include explicit username and password`,
    );
  }
  if (!parsed.pathname.startsWith('/') || databaseName.includes('/')) {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} must specify a single database name`,
    );
  }
  try {
    assertSafeIdentifier(databaseName, `${label} database`);
  } catch {
    throw new GovernanceError(
      'GOV2_UNSAFE_CONNECTION_URL',
      `${label} database name is not a safe PostgreSQL identifier`,
    );
  }

  if (forbidBootstrapUsers && FORBIDDEN_BOOTSTRAP_USERS.has(username)) {
    throw new GovernanceError(
      'GOV2_FORBIDDEN_BOOTSTRAP_USER',
      `${label} must not use bootstrap/superuser identity "${username}"`,
    );
  }
  if (expectedDatabase !== undefined && databaseName !== expectedDatabase) {
    throw new GovernanceError(
      'GOV2_DATABASE_MISMATCH',
      `${label} must target database "${expectedDatabase}"`,
    );
  }
  if (expectedUser !== undefined && username !== expectedUser) {
    throw new GovernanceError(
      'GOV2_UNEXPECTED_DB_USER',
      `${label} must authenticate as role "${expectedUser}"`,
    );
  }

  return Object.freeze({
    url: rawUrl,
    host: parsed.hostname,
    port: portNum,
    user: username,
    databaseName,
  });
}

export function resolveGovernanceMode(env = process.env, explicitMode = undefined) {
  const nodeEnv = env?.NODE_ENV;
  const rawEnvMode =
    typeof env?.DB_GOVERNANCE_MODE === 'string' && env.DB_GOVERNANCE_MODE.trim() !== ''
      ? env.DB_GOVERNANCE_MODE.trim()
      : undefined;
  const rawExplicitMode =
    typeof explicitMode === 'string' && explicitMode.trim() !== ''
      ? explicitMode.trim()
      : undefined;

  if (rawEnvMode !== undefined && !ALLOWED_GOVERNANCE_MODES.has(rawEnvMode)) {
    throw new GovernanceError(
      'GOV2_INVALID_GOVERNANCE_MODE',
      `DB_GOVERNANCE_MODE must be one of: ${[...ALLOWED_GOVERNANCE_MODES].join(', ')}`,
    );
  }
  if (rawExplicitMode !== undefined && !ALLOWED_GOVERNANCE_MODES.has(rawExplicitMode)) {
    throw new GovernanceError(
      'GOV2_INVALID_GOVERNANCE_MODE',
      `governanceMode must be one of: ${[...ALLOWED_GOVERNANCE_MODES].join(', ')}`,
    );
  }

  if (nodeEnv === 'production' && (rawEnvMode === 'legacy' || rawExplicitMode === 'legacy')) {
    throw new GovernanceError(
      'GOV2_DOWNGRADE_FORBIDDEN',
      'Legacy database governance mode is forbidden when NODE_ENV=production',
    );
  }
  if (rawEnvMode === 'governed' && rawExplicitMode === 'legacy') {
    throw new GovernanceError(
      'GOV2_DOWNGRADE_FORBIDDEN',
      'Cannot downgrade DB_GOVERNANCE_MODE=governed to legacy mode',
    );
  }

  if (rawExplicitMode !== undefined) {
    return rawExplicitMode;
  }
  if (rawEnvMode !== undefined) {
    return rawEnvMode;
  }
  return nodeEnv === 'production' ? 'governed' : 'legacy';
}

export function loadGovernedMigrationConfig({
  service,
  env = process.env,
  expectedDatabase = undefined,
} = {}) {
  const profile = getServiceProfile(service);
  const { runtimeEnv, migrationEnv } = SERVICE_ENV_VARS[profile.service];
  const rawMigrationUrl = env?.[migrationEnv];

  if (typeof rawMigrationUrl !== 'string' || rawMigrationUrl.trim() === '') {
    throw new GovernanceError(
      'GOV2_MISSING_MIGRATION_URL',
      `${migrationEnv} is required for governed migrations (runtime fallback is forbidden)`,
    );
  }

  const parsedMigration = parseGovernedDatabaseUrl(rawMigrationUrl, {
    label: migrationEnv,
    expectedDatabase,
    expectedUser: profile.migratorRole,
    forbidBootstrapUsers: true,
  });

  const rawRuntimeUrl = env?.[runtimeEnv];
  if (typeof rawRuntimeUrl === 'string' && rawRuntimeUrl.trim() !== '') {
    const parsedRuntime = parseGovernedDatabaseUrl(rawRuntimeUrl, {
      label: runtimeEnv,
      forbidBootstrapUsers: true,
    });
    if (
      rawRuntimeUrl === rawMigrationUrl ||
      parsedRuntime.user === parsedMigration.user ||
      parsedRuntime.user === profile.migratorRole
    ) {
      throw new GovernanceError(
        'GOV2_SHARED_CREDENTIAL_REJECTED',
        `${runtimeEnv} and ${migrationEnv} must use distinct database credentials`,
      );
    }
    if (parsedRuntime.databaseName !== parsedMigration.databaseName) {
      throw new GovernanceError(
        'GOV2_DATABASE_MISMATCH',
        `${runtimeEnv} and ${migrationEnv} must target the same database`,
      );
    }
  }

  const tls = resolvePostgresTlsConfig({
    rawUrl: parsedMigration.url,
    env,
    governanceMode: 'governed',
  });

  return Object.freeze({
    service: profile.service,
    profile,
    databaseUrl: parsedMigration.url,
    databaseName: parsedMigration.databaseName,
    user: parsedMigration.user,
    ownerRole: profile.ownerRole,
    migratorRole: profile.migratorRole,
    appRole: profile.appRole,
    ssl: tls.ssl,
    tlsMode: tls.mode,
  });
}

export function loadGovernedRuntimeConfig({
  service,
  env = process.env,
  expectedDatabase = undefined,
  governanceMode = undefined,
} = {}) {
  const profile = getServiceProfile(service);
  const { runtimeEnv } = SERVICE_ENV_VARS[profile.service];
  const mode = resolveGovernanceMode(env, governanceMode);
  const rawRuntimeUrl = env?.[runtimeEnv];

  if (typeof rawRuntimeUrl !== 'string' || rawRuntimeUrl.trim() === '') {
    throw new GovernanceError(
      'GOV2_MISSING_RUNTIME_URL',
      `${runtimeEnv} is required (migration fallback is forbidden)`,
    );
  }

  if (mode === 'governed') {
    for (const vars of Object.values(SERVICE_ENV_VARS)) {
      const rawMigrationUrl = env?.[vars.migrationEnv];
      if (typeof rawMigrationUrl === 'string' && rawMigrationUrl.trim() !== '') {
        throw new GovernanceError(
          'GOV2_MIGRATION_URL_EXPOSED_TO_RUNTIME',
          `${vars.migrationEnv} must not be present in governed runtime environment`,
        );
      }
    }
    const parsedRuntime = parseGovernedDatabaseUrl(rawRuntimeUrl, {
      label: runtimeEnv,
      expectedDatabase,
      expectedUser: profile.appRole,
      forbidBootstrapUsers: true,
    });
    const tls = resolvePostgresTlsConfig({
      rawUrl: parsedRuntime.url,
      env,
      governanceMode: 'governed',
    });
    return Object.freeze({
      service: profile.service,
      profile,
      governanceMode: 'governed',
      databaseUrl: parsedRuntime.url,
      databaseName: parsedRuntime.databaseName,
      user: parsedRuntime.user,
      ssl: tls.ssl,
      tlsMode: tls.mode,
    });
  }

  return Object.freeze({
    service: profile.service,
    profile,
    governanceMode: 'legacy',
    databaseUrl: rawRuntimeUrl,
    databaseName: undefined,
    user: undefined,
  });
}
