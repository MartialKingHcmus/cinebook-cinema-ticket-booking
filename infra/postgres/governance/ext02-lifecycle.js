import { createRequire } from 'node:module';
import {
  applyGovernedObjectAcls,
  inspectLiveGovernanceState,
  provisionCoreOidcGovernanceRolesAndRoutines,
  teardownCoreOidcGovernanceRolesAndRoutines,
} from './acl-policy.js';
import { runGovernedMigrations } from './migration-runner.js';
import { assertSafeIdentifier } from './profiles.js';
import { GovernanceError } from './provision.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

export const EXT02_MIGRATION_CHAIN = Object.freeze([
  '202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js',
  '202612270002_tv1_ext02_m2_oidc_foundation_tables.js',
  '202612270003_tv1_ext02_cr09_deferred_auth_invariants.js',
  '202612270004_tv1_ext02_m4_nullable_password_hash.js',
]);

// Canonical dependency-ordered lifecycle:
//   Forward:  M1 -> M2 -> CR-09 (migrator/owner) -> M4 (migrator/owner) -> CR-06 (DBA/bootstrap)
//   Reverse:  kill-switch -> M4 guard -> M4 down -> CR-09 down -> CR-06 teardown (DBA/bootstrap) -> M2 down -> M1 down
export const EXT02_REVERSE_MIGRATION_ORDER = Object.freeze([
  '202612270004_tv1_ext02_m4_nullable_password_hash.js',
  '202612270003_tv1_ext02_cr09_deferred_auth_invariants.js',
  // CR-06 teardown executes here (after CR-09 down, strictly BEFORE M2 down).
  '202612270002_tv1_ext02_m2_oidc_foundation_tables.js',
  '202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js',
]);

export async function applyExt02Lifecycle({
  adminUrl,
  migratorUrl,
  expectedDatabase,
  policyOperatorPassword,
  maintenancePassword,
  env = process.env,
  runMigrationsFn = runGovernedMigrations,
  provisionOidcFn = provisionCoreOidcGovernanceRolesAndRoutines,
  applyAclsFn = applyGovernedObjectAcls,
  inspectFn = inspectLiveGovernanceState,
  clientFactory = (opts) => new Client(opts),
} = {}) {
  assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  const migrationResult = await runMigrationsFn({
    service: 'core',
    databaseUrl: migratorUrl,
    expectedDatabase,
    action: 'latest',
    env,
  });

  const dbaClient = clientFactory({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await dbaClient.connect();
  try {
    const cr06 = await provisionOidcFn(dbaClient, {
      expectedDatabase,
      policyOperatorPassword,
      maintenancePassword,
    });
    if (!cr06.installed) {
      throw new GovernanceError(
        'GOV4_OIDC_LIFECYCLE_FAILED',
        `CR-06 governance could not be installed after migrations (${cr06.reason ?? 'unknown'})`,
      );
    }
    const acls = await applyAclsFn(dbaClient, {
      service: 'core',
      expectedDatabase,
    });
    const inspected = await inspectFn(dbaClient, {
      service: 'core',
      expectedDatabase,
      checkCoreOidc: true,
    });
    return Object.freeze({
      migrationResult,
      cr06,
      acls,
      inspected,
    });
  } finally {
    await dbaClient.end().catch(() => {});
  }
}

export async function disableOidcKillSwitchViaOperator({
  operatorUrl,
  adminUrl = undefined,
  expectedConfigVersion = undefined,
  clientFactory = (opts) => new Client(opts),
} = {}) {
  let resolvedVersion = expectedConfigVersion;
  let currentlyEnabled = true;

  // cb_core_policy_operator is intentionally routine-only (no direct SELECT on oidc_policy_versions).
  // Read current config_version via DBA/adminUrl when caller does not supply expectedConfigVersion.
  if (resolvedVersion === undefined || resolvedVersion === null) {
    if (!adminUrl) {
      throw new GovernanceError(
        'GOV4_OIDC_OPERATOR_VERSION_REQUIRED',
        'disableOidcKillSwitchViaOperator requires expectedConfigVersion or adminUrl (operator role has no direct table SELECT)',
      );
    }
    const adminClient = clientFactory({
      connectionString: adminUrl,
      connectionTimeoutMillis: 10_000,
    });
    await adminClient.connect();
    try {
      const {
        rows: [row],
      } = await adminClient.query(
        "SELECT config_version, enabled FROM public.oidc_policy_versions WHERE id = 'google_oidc'",
      );
      if (!row) {
        return Object.freeze({ updated: false, reason: 'POLICY_ROW_MISSING' });
      }
      resolvedVersion = row.config_version;
      currentlyEnabled = Boolean(row.enabled);
    } finally {
      await adminClient.end().catch(() => {});
    }
  }

  if (!currentlyEnabled) {
    return Object.freeze({
      updated: false,
      configVersion: Number(resolvedVersion),
      enabled: false,
    });
  }

  const opClient = clientFactory({
    connectionString: operatorUrl,
    connectionTimeoutMillis: 10_000,
  });
  await opClient.connect();
  try {
    await opClient.query('BEGIN');
    const {
      rows: [updated],
    } = await opClient.query(
      'SELECT * FROM public.operator_update_oidc_policy($1::bigint, false, false, false)',
      [resolvedVersion],
    );
    await opClient.query('COMMIT');
    return Object.freeze({
      updated: true,
      configVersion: Number(updated.config_version),
      enabled: Boolean(updated.enabled),
    });
  } catch (error) {
    await opClient.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await opClient.end().catch(() => {});
  }
}

export async function rollbackExt02Lifecycle({
  adminUrl,
  migratorUrl,
  expectedDatabase,
  operatorUrl = undefined,
  env = process.env,
  dropRoles = true,
  runMigrationsFn = runGovernedMigrations,
  disableKillSwitchFn = disableOidcKillSwitchViaOperator,
  teardownOidcFn = teardownCoreOidcGovernanceRolesAndRoutines,
  applyAclsFn = applyGovernedObjectAcls,
  inspectFn = inspectLiveGovernanceState,
  clientFactory = (opts) => new Client(opts),
} = {}) {
  assertSafeIdentifier(expectedDatabase, 'expectedDatabase');

  // Step 0: Optional kill-switch deactivation via operator role before pre-flight checks.
  let killSwitch = { updated: false, reason: 'NOT_INVOKED' };
  if (operatorUrl) {
    killSwitch = await disableKillSwitchFn({ operatorUrl, adminUrl, clientFactory });
  }

  // Step 1: Pre-flight M4 & kill-switch guard BEFORE rolling back any migration or role!
  const preClient = clientFactory({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await preClient.connect();
  try {
    const {
      rows: [nullRow],
    } = await preClient.query(
      'SELECT pg_catalog.count(*)::bigint AS null_count FROM public.users WHERE password_hash IS NULL',
    );
    if (Number(nullRow?.null_count ?? 0) > 0) {
      throw new GovernanceError(
        'M4_ROLLBACK_BLOCKED',
        `EXT-02 rollback blocked before any DDL: ${nullRow.null_count} passwordless account(s) exist`,
      );
    }
    const { rows: policyTable } = await preClient.query(
      `
        SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'oidc_policy_versions'
      `,
    );
    if (policyTable.length > 0) {
      const {
        rows: [policyRow],
      } = await preClient.query(
        "SELECT enabled FROM public.oidc_policy_versions WHERE id = 'google_oidc'",
      );
      if (policyRow?.enabled === true) {
        throw new GovernanceError(
          'GOV4_OIDC_TEARDOWN_BLOCKED',
          'EXT-02 rollback blocked before any DDL: oidc_policy_versions.enabled is true; disable kill-switch first',
        );
      }
    }
  } finally {
    await preClient.end().catch(() => {});
  }

  const rolledBack = [];
  // Step 2 & 3: Roll back M4, then CR-09 (strictly before CR-06 teardown).
  for (const name of EXT02_REVERSE_MIGRATION_ORDER.slice(0, 2)) {
    const res = await runMigrationsFn({
      service: 'core',
      databaseUrl: migratorUrl,
      expectedDatabase,
      action: 'down',
      migrationName: name,
      env,
    });
    rolledBack.push({ migration: name, result: res.result });
  }

  // Step 4: DBA/bootstrap teardown of CR-06 routines, grants, and unreferenced roles.
  const dbaClient = clientFactory({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  let cr06Teardown;
  await dbaClient.connect();
  try {
    cr06Teardown = await teardownOidcFn(dbaClient, { expectedDatabase, dropRoles });
  } finally {
    await dbaClient.end().catch(() => {});
  }

  // Step 5 & 6: Roll back M2, then M1.
  for (const name of EXT02_REVERSE_MIGRATION_ORDER.slice(2)) {
    const res = await runMigrationsFn({
      service: 'core',
      databaseUrl: migratorUrl,
      expectedDatabase,
      action: 'down',
      migrationName: name,
      env,
    });
    rolledBack.push({ migration: name, result: res.result });
  }

  // Step 7: Reconcile ACLs & confirm clean MVP state (zero orphan objects/routines/grants).
  const postClient = clientFactory({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await postClient.connect();
  try {
    const acls = await applyAclsFn(postClient, {
      service: 'core',
      expectedDatabase,
    });
    const inspected = await inspectFn(postClient, {
      service: 'core',
      expectedDatabase,
      checkCoreOidc: false,
    });
    return Object.freeze({
      killSwitch,
      rolledBack: Object.freeze(rolledBack),
      cr06Teardown,
      acls,
      inspected,
    });
  } finally {
    await postClient.end().catch(() => {});
  }
}
