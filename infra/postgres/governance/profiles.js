const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
const ENV_VAR_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const SYNTHETIC_DEV_GROUP_PATTERN = /^cb_(core|payment|notification)_(tv[1-5])_dev_[a-z0-9]{4,32}$/;
const SYNTHETIC_DEV_LOGIN_PATTERN = /^(tv[1-5])_dev_[a-z0-9]{4,32}$/;

export const BUSINESS_SCHEMA = 'public';
export const METADATA_SCHEMA = 'migration_meta';
export const MAINTENANCE_DATABASES = Object.freeze(['postgres']);
export const ALLOWED_PROVISION_ENVIRONMENTS = Object.freeze(['local-isolated', 'ci-isolated']);
export const FORBIDDEN_COMPOSE_BOOTSTRAP_USERS = Object.freeze(['core', 'payment', 'notification']);
export const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '[::1]']);

// Explicit default-deny TV/service allowlist approved by TV1 based on governance §3 and §8.
// tv1_dev is denied direct DB access on all three databases (admin tasks use TV1's separate DBA login).
export const AUTHORIZED_DEV_TVS_BY_SERVICE = Object.freeze({
  core: Object.freeze(['tv2', 'tv3', 'tv4', 'tv5']),
  payment: Object.freeze(['tv5']),
  notification: Object.freeze(['tv5']),
});

export const SAFE_LOGIN_ATTRIBUTES = Object.freeze({
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolreplication: false,
  rolbypassrls: false,
});

export const SERVICE_PROFILES = Object.freeze({
  core: Object.freeze({
    service: 'core',
    sharedDatabase: 'core_db',
    testDatabase: 'cinebook_core_test',
    ownerRole: 'cb_core_owner',
    migratorRole: 'cb_core_migrator',
    appRole: 'cb_core_app',
    requiredExtensions: Object.freeze(['btree_gist']),
  }),
  payment: Object.freeze({
    service: 'payment',
    sharedDatabase: 'payment_db',
    testDatabase: 'cinebook_payment_test',
    ownerRole: 'cb_payment_owner',
    migratorRole: 'cb_payment_migrator',
    appRole: 'cb_payment_app',
    requiredExtensions: Object.freeze([]),
  }),
  notification: Object.freeze({
    service: 'notification',
    sharedDatabase: 'notification_db',
    testDatabase: 'cinebook_notification_test',
    ownerRole: 'cb_notification_owner',
    migratorRole: 'cb_notification_migrator',
    appRole: 'cb_notification_app',
    requiredExtensions: Object.freeze([]),
  }),
});

export const FORBIDDEN_SHARED_DATABASES = Object.freeze(
  Object.values(SERVICE_PROFILES).map((p) => p.sharedDatabase),
);

export const ALL_MANAGED_ROLE_NAMES = Object.freeze(
  Object.values(SERVICE_PROFILES).flatMap((profile) => [
    profile.ownerRole,
    profile.migratorRole,
    profile.appRole,
  ]),
);

export function assertSafeIdentifier(value, label = 'PostgreSQL identifier') {
  if (typeof value !== 'string' || !IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`${label} must match ${IDENTIFIER_PATTERN.source}`);
  }
  return value;
}

export function assertSafeEnvVarName(value) {
  if (typeof value !== 'string' || !ENV_VAR_PATTERN.test(value)) {
    throw new Error(`Environment variable name must match ${ENV_VAR_PATTERN.source}`);
  }
  return value;
}

export function quoteIdent(identifier, label = 'PostgreSQL identifier') {
  assertSafeIdentifier(identifier, label);
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function getServiceProfile(service) {
  if (typeof service !== 'string' || !Object.hasOwn(SERVICE_PROFILES, service)) {
    throw new Error(
      `Unknown service; expected one of: ${Object.keys(SERVICE_PROFILES).join(', ')}`,
    );
  }
  return SERVICE_PROFILES[service];
}

export function isAuthorizedServiceDatabase(profile, databaseName) {
  assertSafeIdentifier(databaseName, 'databaseName');
  if (FORBIDDEN_SHARED_DATABASES.includes(databaseName)) {
    return false;
  }
  const serviceFixturePattern = new RegExp(`^gov1_${profile.service}(_drift)?_[a-f0-9]{12}$`);
  return databaseName === profile.testDatabase || serviceFixturePattern.test(databaseName);
}

export function isAuthorizedDevForService(service, tvIdentity) {
  const profile = getServiceProfile(service);
  if (typeof tvIdentity !== 'string') {
    return false;
  }
  const allowlist = AUTHORIZED_DEV_TVS_BY_SERVICE[profile.service];
  return Array.isArray(allowlist) && allowlist.includes(tvIdentity);
}

export function assertSyntheticDevPair(groupRole, loginRole, expectedService = undefined) {
  const groupMatch =
    typeof groupRole === 'string' ? groupRole.match(SYNTHETIC_DEV_GROUP_PATTERN) : null;
  if (!groupMatch) {
    throw new Error(
      'Synthetic developer group role must match isolated fixture pattern cb_<service>_tv<n>_dev_<id>',
    );
  }
  const loginMatch =
    typeof loginRole === 'string' ? loginRole.match(SYNTHETIC_DEV_LOGIN_PATTERN) : null;
  if (!loginMatch) {
    throw new Error(
      'Synthetic developer login role must match isolated fixture pattern tv<n>_dev_<id>',
    );
  }
  if (ALL_MANAGED_ROLE_NAMES.includes(groupRole) || ALL_MANAGED_ROLE_NAMES.includes(loginRole)) {
    throw new Error('Synthetic developer role cannot collide with managed technical roles');
  }
  const [, groupService, groupTv] = groupMatch;
  const [, loginTv] = loginMatch;
  if (groupTv !== loginTv) {
    throw new Error(
      `Synthetic developer group "${groupRole}" (${groupTv}) and login "${loginRole}" (${loginTv}) must belong to the same TV identity`,
    );
  }
  const targetService =
    expectedService !== undefined && expectedService !== null
      ? getServiceProfile(expectedService).service
      : groupService;
  if (expectedService !== undefined && expectedService !== null && groupService !== targetService) {
    throw new Error(
      `Synthetic developer group "${groupRole}" (${groupService}) does not match target service "${targetService}"`,
    );
  }
  if (!isAuthorizedDevForService(targetService, groupTv)) {
    const err = new Error(
      `Synthetic developer identity "${groupTv}" is not authorized for service "${targetService}"`,
    );
    err.code = 'GOV_UNAUTHORIZED_DEV_SERVICE';
    throw err;
  }
  return Object.freeze({ groupRole, loginRole });
}

export function validateGovernanceConnectionUrl(rawUrl, expectedDatabase, label = 'Database URL') {
  if (typeof rawUrl !== 'string' || !rawUrl) {
    throw new Error(`${label} is required`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${label} must be a valid PostgreSQL URL`);
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error(`${label} must use postgres:// or postgresql://`);
  }
  if (!LOOPBACK_HOSTS.includes(parsed.hostname)) {
    throw new Error(`${label} must target a loopback host`);
  }
  if (!parsed.port) {
    throw new Error(`${label} must specify an explicit port`);
  }
  if (!parsed.username || !parsed.password) {
    throw new Error(`${label} must include explicit credentials`);
  }
  if (FORBIDDEN_COMPOSE_BOOTSTRAP_USERS.includes(parsed.username)) {
    throw new Error(`${label} cannot use Cinebook Compose bootstrap user "${parsed.username}"`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${label} must not contain query parameters or fragments`);
  }
  assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  if (parsed.pathname !== `/${expectedDatabase}`) {
    throw new Error(`${label} must target /${expectedDatabase}`);
  }
  return rawUrl;
}

export function expectedRoleSpecs(profile) {
  return Object.freeze({
    [profile.ownerRole]: Object.freeze({
      ...SAFE_LOGIN_ATTRIBUTES,
      rolcanlogin: false,
      rolinherit: true,
    }),
    [profile.migratorRole]: Object.freeze({
      ...SAFE_LOGIN_ATTRIBUTES,
      rolcanlogin: true,
      rolinherit: false,
    }),
    [profile.appRole]: Object.freeze({
      ...SAFE_LOGIN_ATTRIBUTES,
      rolcanlogin: true,
      rolinherit: true,
    }),
  });
}
