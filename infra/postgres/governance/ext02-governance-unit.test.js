import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ACL_OBJECT_MANIFESTS,
  CORE_OIDC_CLEANUP_DEFINER_ROLE,
  CORE_OIDC_GOVERNANCE_ROLES,
  CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS,
  CORE_OIDC_MAINTENANCE_ROLE,
  CORE_OIDC_POLICY_DEFINER_ROLE,
  CORE_OIDC_POLICY_OPERATOR_ROLE,
  provisionCoreOidcGovernanceRolesAndRoutines,
  teardownCoreOidcGovernanceRolesAndRoutines,
} from './acl-policy.js';
import {
  EXT02_MIGRATION_CHAIN,
  EXT02_REVERSE_MIGRATION_ORDER,
  applyExt02Lifecycle,
  rollbackExt02Lifecycle,
} from './ext02-lifecycle.js';
import {
  APPROVED_GOVERNED_ROUTINE_OWNERS,
  runGovernedMigrations,
  verifyPostMigrationOwnership,
} from './migration-runner.js';

function createMockClient(handler) {
  const queries = [];
  return {
    queries,
    async connect() {},
    async end() {},
    async query(sql, params) {
      const text = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: text, params });
      return handler(text, params, queries);
    },
  };
}

describe('EXT-02 CR-06/CR-09/M4 governance & lifecycle (unit, no PG17)', () => {
  it('registers CR-09 and all 3 CR-06 routines in ACL_OBJECT_MANIFESTS.core and owner allowlist', () => {
    const coreRoutines = ACL_OBJECT_MANIFESTS.core.routines;
    assert.ok(coreRoutines.includes('fn_cr09_assert_user_auth_invariants'));
    assert.ok(coreRoutines.includes('operator_update_oidc_policy'));
    assert.ok(coreRoutines.includes('maintenance_expire_stale_oidc_transactions'));
    assert.ok(coreRoutines.includes('maintenance_purge_expired_oidc_records'));
    assert.deepEqual(APPROVED_GOVERNED_ROUTINE_OWNERS.core, CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS);
    assert.deepEqual(EXT02_MIGRATION_CHAIN, [
      '202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js',
      '202612270002_tv1_ext02_m2_oidc_foundation_tables.js',
      '202612270003_tv1_ext02_cr09_deferred_auth_invariants.js',
      '202612270004_tv1_ext02_m4_nullable_password_hash.js',
    ]);
    assert.deepEqual([...EXT02_REVERSE_MIGRATION_ORDER], [...EXT02_MIGRATION_CHAIN].reverse());
  });

  it('skips CR-06 installation cleanly when M2 tables are absent', async () => {
    const client = createMockClient(() => ({ rows: [] }));
    const res = await provisionCoreOidcGovernanceRolesAndRoutines(client, {
      expectedDatabase: 'core_db',
    });
    assert.equal(res.installed, false);
    assert.equal(res.reason, 'M2_TABLES_MISSING');
    assert.ok(!client.queries.some((q) => q.sql.includes('CREATE ROLE')));
  });

  it('provisions CR-06 idempotently without overwriting existing login passwords when omitted', async () => {
    const existingRoles = new Set([
      CORE_OIDC_POLICY_DEFINER_ROLE,
      CORE_OIDC_POLICY_OPERATOR_ROLE,
      CORE_OIDC_CLEANUP_DEFINER_ROLE,
      CORE_OIDC_MAINTENANCE_ROLE,
    ]);
    const client = createMockClient((sql, params) => {
      if (sql.includes('FROM pg_catalog.pg_class c')) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('SELECT 1 FROM pg_catalog.pg_roles')) {
        return { rows: existingRoles.has(params[0]) ? [{ '?column?': 1 }] : [] };
      }
      return { rows: [] };
    });

    const res = await provisionCoreOidcGovernanceRolesAndRoutines(client, {
      expectedDatabase: 'core_db',
    });
    assert.equal(res.installed, true);
    assert.deepEqual(res.roles, CORE_OIDC_GOVERNANCE_ROLES);
    const alterOps = client.queries.filter((q) => q.sql.startsWith('ALTER ROLE'));
    assert.equal(alterOps.length, 4);
    assert.ok(alterOps.every((q) => !q.sql.includes('PASSWORD')));
    assert.ok(alterOps.every((q) => q.sql.includes('NOINHERIT')));
    assert.ok(
      client.queries.some(
        (q) =>
          q.sql.includes('OWNER TO "cb_core_policy_definer"') &&
          q.sql.includes('operator_update_oidc_policy'),
      ),
    );
    assert.ok(
      client.queries.some(
        (q) =>
          q.sql.includes('REVOKE ALL ON FUNCTION "public".operator_update_oidc_policy') &&
          q.sql.includes('PUBLIC'),
      ),
    );
  });

  it('rejects teardown on passwordless users, enabled kill-switch, or unexpected object ownership, and retains roles with external deps', async () => {
    const nullClient = createMockClient((sql) => {
      if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '1' }] };
      return { rows: [] };
    });
    await assert.rejects(
      () => teardownCoreOidcGovernanceRolesAndRoutines(nullClient, { expectedDatabase: 'core_db' }),
      { code: 'GOV4_OIDC_TEARDOWN_BLOCKED' },
    );

    const enabledClient = createMockClient((sql) => {
      if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '0' }] };
      if (sql.includes('FROM pg_catalog.pg_class c')) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('FROM public.oidc_policy_versions')) return { rows: [{ enabled: true }] };
      return { rows: [] };
    });
    await assert.rejects(
      () =>
        teardownCoreOidcGovernanceRolesAndRoutines(enabledClient, { expectedDatabase: 'core_db' }),
      { code: 'GOV4_OIDC_TEARDOWN_BLOCKED' },
    );

    const ownedClient = createMockClient((sql) => {
      if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '0' }] };
      if (sql.includes('FROM pg_catalog.pg_class c')) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('FROM public.oidc_policy_versions')) return { rows: [{ enabled: false }] };
      if (sql.includes('AS object_kind')) {
        return {
          rows: [
            {
              owner_name: CORE_OIDC_POLICY_DEFINER_ROLE,
              object_name: 'stray_table',
              object_kind: 'relation',
            },
          ],
        };
      }
      return { rows: [] };
    });
    await assert.rejects(
      () =>
        teardownCoreOidcGovernanceRolesAndRoutines(ownedClient, { expectedDatabase: 'core_db' }),
      { code: 'GOV4_OIDC_ROLE_HAS_DEPENDENCIES' },
    );

    const sharedDepClient = createMockClient((sql, params) => {
      if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '0' }] };
      if (sql.includes('AS object_kind')) return { rows: [] };
      if (sql.includes('FROM pg_catalog.pg_class c')) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('FROM public.oidc_policy_versions')) return { rows: [{ enabled: false }] };
      if (sql.startsWith('SELECT rolname FROM pg_catalog.pg_roles')) {
        return { rows: CORE_OIDC_GOVERNANCE_ROLES.map((rolname) => ({ rolname })) };
      }
      if (sql.includes('FROM pg_catalog.pg_shdepend')) {
        return params[0] === CORE_OIDC_POLICY_OPERATOR_ROLE
          ? { rows: [{ dbid: 99, current_db_oid: 10, deptype: 'a' }] }
          : { rows: [] };
      }
      return { rows: [] };
    });
    const td = await teardownCoreOidcGovernanceRolesAndRoutines(sharedDepClient, {
      expectedDatabase: 'core_db',
    });
    assert.deepEqual(td.retainedRoles, [
      { role: CORE_OIDC_POLICY_OPERATOR_ROLE, dependencyCount: 1 },
    ]);
    assert.equal(td.droppedRoles.length, 3);
    assert.ok(!td.droppedRoles.includes(CORE_OIDC_POLICY_OPERATOR_ROLE));
  });

  it('orchestrates full forward and reverse EXT-02 sequence and blocks rollback before any DDL when NULL passwords exist', async () => {
    const events = [];
    const clientFactory = () =>
      createMockClient((sql) => {
        if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '0' }] };
        if (sql.includes('FROM pg_catalog.pg_class c')) return { rows: [{ '?column?': 1 }] };
        if (sql.includes('FROM public.oidc_policy_versions')) return { rows: [{ enabled: false }] };
        return { rows: [] };
      });

    await applyExt02Lifecycle({
      adminUrl: 'postgresql://dba:pw@127.0.0.1:5432/cinebook_core_test',
      migratorUrl: 'postgresql://cb_core_migrator:pw@127.0.0.1:5432/cinebook_core_test',
      expectedDatabase: 'cinebook_core_test',
      clientFactory,
      runMigrationsFn: async (opts) => {
        events.push(`migrate:${opts.action}`);
        return { result: { applied: EXT02_MIGRATION_CHAIN } };
      },
      provisionOidcFn: async () => {
        events.push('cr06:provision');
        return { installed: true };
      },
      applyAclsFn: async () => {
        events.push('acl:apply');
        return { classifiedTables: 34 };
      },
      inspectFn: async (_c, opts) => {
        events.push(`inspect:${opts.checkCoreOidc}`);
        return { classifiedRelationCount: 34 };
      },
    });
    assert.deepEqual(events, ['migrate:latest', 'cr06:provision', 'acl:apply', 'inspect:true']);

    const rbEvents = [];
    await rollbackExt02Lifecycle({
      adminUrl: 'postgresql://dba:pw@127.0.0.1:5432/cinebook_core_test',
      migratorUrl: 'postgresql://cb_core_migrator:pw@127.0.0.1:5432/cinebook_core_test',
      expectedDatabase: 'cinebook_core_test',
      operatorUrl: 'postgresql://cb_core_policy_operator:pw@127.0.0.1:5432/cinebook_core_test',
      clientFactory,
      disableKillSwitchFn: async () => {
        rbEvents.push('kill-switch');
        return { updated: true, enabled: false };
      },
      runMigrationsFn: async (opts) => {
        rbEvents.push(`down:${opts.migrationName}`);
        return { result: { rolledBack: [opts.migrationName] } };
      },
      teardownOidcFn: async () => {
        rbEvents.push('cr06:teardown');
        return { droppedRoles: CORE_OIDC_GOVERNANCE_ROLES, retainedRoles: [] };
      },
      applyAclsFn: async () => {
        rbEvents.push('acl:apply');
        return { classifiedTables: 30 };
      },
      inspectFn: async (_c, opts) => {
        rbEvents.push(`inspect:${opts.checkCoreOidc}`);
        return { classifiedRelationCount: 30 };
      },
    });
    assert.deepEqual(rbEvents, [
      'kill-switch',
      'down:202612270004_tv1_ext02_m4_nullable_password_hash.js',
      'down:202612270003_tv1_ext02_cr09_deferred_auth_invariants.js',
      'cr06:teardown',
      'down:202612270002_tv1_ext02_m2_oidc_foundation_tables.js',
      'down:202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js',
      'acl:apply',
      'inspect:false',
    ]);

    const blockedEvents = [];
    await assert.rejects(
      () =>
        rollbackExt02Lifecycle({
          adminUrl: 'postgresql://dba:pw@127.0.0.1:5432/cinebook_core_test',
          migratorUrl: 'postgresql://cb_core_migrator:pw@127.0.0.1:5432/cinebook_core_test',
          expectedDatabase: 'cinebook_core_test',
          clientFactory: () =>
            createMockClient((sql) => {
              if (sql.includes('password_hash IS NULL')) return { rows: [{ null_count: '2' }] };
              return { rows: [] };
            }),
          runMigrationsFn: async () => {
            blockedEvents.push('migrate-ran');
          },
          teardownOidcFn: async () => {
            blockedEvents.push('teardown-ran');
          },
        }),
      { code: 'M4_ROLLBACK_BLOCKED' },
    );
    assert.deepEqual(blockedEvents, []);
  });

  it('validates approved CR-06 routine ownership and rejects invalid migrationName on action=down', async () => {
    const coreProfile = { service: 'core', ownerRole: 'cb_core_owner', requiredExtensions: [] };
    const okClient = createMockClient((sql) => {
      if (sql.includes('FROM pg_catalog.pg_proc p')) {
        return {
          rows: [
            {
              schema_name: 'public',
              proc_name: 'operator_update_oidc_policy',
              owner_name: CORE_OIDC_POLICY_DEFINER_ROLE,
              owner_is_super: false,
              extension_name: null,
            },
            {
              schema_name: 'public',
              proc_name: 'fn_cr09_assert_user_auth_invariants',
              owner_name: 'cb_core_owner',
              owner_is_super: false,
              extension_name: null,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const summary = await verifyPostMigrationOwnership(okClient, coreProfile);
    assert.equal(summary.businessTables, 0);

    const badOwnerClient = createMockClient((sql) => {
      if (sql.includes('FROM pg_catalog.pg_proc p')) {
        return {
          rows: [
            {
              schema_name: 'public',
              proc_name: 'operator_update_oidc_policy',
              owner_name: 'cb_core_cleanup_definer',
              owner_is_super: false,
              extension_name: null,
            },
          ],
        };
      }
      return { rows: [] };
    });
    await assert.rejects(() => verifyPostMigrationOwnership(badOwnerClient, coreProfile), {
      code: 'GOV2_OBJECT_OWNERSHIP_DRIFT',
    });

    await assert.rejects(
      () =>
        runGovernedMigrations({
          service: 'core',
          action: 'down',
          migrationName: '../evil.js',
          databaseUrl: 'postgresql://cb_core_migrator:pw@127.0.0.1:5432/cinebook_core_test',
          expectedDatabase: 'cinebook_core_test',
        }),
      { code: 'GOV2_INVALID_OPTION' },
    );
  });
});
