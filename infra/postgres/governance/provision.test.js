import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ALL_MANAGED_ROLE_NAMES,
  AUTHORIZED_DEV_TVS_BY_SERVICE,
  MAINTENANCE_DATABASES,
  SERVICE_PROFILES,
  assertSafeIdentifier,
  assertSyntheticDevPair,
  expectedRoleSpecs,
  getServiceProfile,
  isAuthorizedDevForService,
  isAuthorizedServiceDatabase,
  quoteIdent,
  validateGovernanceConnectionUrl,
} from './profiles.js';
import {
  GovernanceError,
  assertSnapshotPostconditions,
  hardenMaintenanceDatabase,
  inspectDatabaseGovernance,
  isConnectionBusy,
  isConnectionTainted,
  provisionClusterGovernance,
  provisionDatabaseGovernance,
  sanitizePgError,
} from './provision.js';
import { parseCliArgs, runProvisionCli } from './provision-cli.js';
import {
  APPROVED_EMBEDDED_POSTGRES_VERSION,
  assertUnsafeClusterRejected,
  inspectProcessState,
  openDisposableCluster,
  verifyDisposableCapability,
} from './disposable-cluster.js';

const execFileAsync = promisify(execFile);
const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

const epPkgConfigured = Boolean(process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON);
const requirePgTests = process.env.GOV_REQUIRE_PG_TESTS === '1';

async function withClient(connectionString, fn) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function expectSqlFailure(promise, expectedCodes) {
  let caught;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `Expected PostgreSQL failure in [${expectedCodes.join(', ')}]`);
  assert.ok(
    expectedCodes.includes(caught.code),
    `Expected SQLSTATE in [${expectedCodes.join(', ')}], got ${caught.code}: ${caught.message}`,
  );
  return caught;
}

async function captureCatalogState(client) {
  const { rows: roles } = await client.query(`
    SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
           rolcanlogin, rolreplication, rolbypassrls
    FROM pg_catalog.pg_roles
    ORDER BY rolname
  `);
  const { rows: memberships } = await client.query(`
    SELECT r.rolname AS role_name, m.rolname AS member_name,
           am.inherit_option, am.set_option, am.admin_option
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
    JOIN pg_catalog.pg_roles m ON m.oid = am.member
    ORDER BY r.rolname, m.rolname
  `);
  const { rows: databases } = await client.query(`
    SELECT datname, pg_catalog.pg_get_userbyid(datdba) AS owner_name,
           datacl::text[] AS acl
    FROM pg_catalog.pg_database
    WHERE datistemplate = false
    ORDER BY datname
  `);
  const { rows: schemas } = await client.query(`
    SELECT nspname, pg_catalog.pg_get_userbyid(nspowner) AS owner_name,
           nspacl::text[] AS acl
    FROM pg_catalog.pg_namespace
    WHERE nspname IN ('public', 'migration_meta')
    ORDER BY nspname
  `);
  const { rows: defaultAcls } = await client.query(`
    SELECT pg_catalog.pg_get_userbyid(d.defaclrole) AS for_role,
           COALESCE(ns.nspname, '<global>') AS schema_scope,
           d.defaclobjtype::text AS obj_type,
           d.defaclacl::text[] AS acl
    FROM pg_catalog.pg_default_acl d
    LEFT JOIN pg_catalog.pg_namespace ns ON ns.oid = d.defaclnamespace
    ORDER BY for_role, schema_scope, obj_type
  `);
  return { roles, memberships, databases, schemas, defaultAcls };
}

describe('GOV.1 governance profiles, CLI & capability trust boundary (unit)', () => {
  it('enforces own-property service lookup, postgres-only maintenance constant & exact role definitions', () => {
    for (const service of ['core', 'payment', 'notification']) {
      const profile = getServiceProfile(service);
      const specs = expectedRoleSpecs(profile);
      assert.equal(specs[profile.ownerRole].rolcanlogin, false);
      assert.equal(specs[profile.migratorRole].rolcanlogin, true);
      assert.equal(specs[profile.migratorRole].rolinherit, false);
      assert.equal(specs[profile.appRole].rolcanlogin, true);
      assert.equal(specs[profile.appRole].rolinherit, true);
    }

    assert.deepEqual([...MAINTENANCE_DATABASES], ['postgres']);
    assert.ok(!ALL_MANAGED_ROLE_NAMES.includes('cb_notification_retention'));
    for (const forbidden of ['__proto__', 'constructor', 'toString', 'retention']) {
      assert.throws(() => getServiceProfile(forbidden), /Unknown service/);
    }
    assert.equal(Object.keys(SERVICE_PROFILES).length, 3);
  });

  it('binds authorized isolated databases and rejects shared or cross-service databases', () => {
    assert.equal(isAuthorizedServiceDatabase(SERVICE_PROFILES.core, 'cinebook_core_test'), true);
    assert.equal(
      isAuthorizedServiceDatabase(SERVICE_PROFILES.core, 'gov1_core_1234567890ab'),
      true,
    );
    assert.equal(isAuthorizedServiceDatabase(SERVICE_PROFILES.core, 'core_db'), false);
    assert.equal(
      isAuthorizedServiceDatabase(SERVICE_PROFILES.core, 'cinebook_payment_test'),
      false,
    );
    assert.equal(isAuthorizedServiceDatabase(SERVICE_PROFILES.payment, 'template1'), false);
  });

  it('rejects forged/copied capabilities, CLI minting attempts & unsafe URL/flag inputs', async () => {
    assert.throws(() => assertSafeIdentifier('Bad;Name'), /must match/);
    assert.throws(
      () =>
        validateGovernanceConnectionUrl(
          'postgresql://core:pw@127.0.0.1:5432/cinebook_core_test',
          'cinebook_core_test',
        ),
      /Compose bootstrap user/,
    );
    assert.throws(
      () =>
        validateGovernanceConnectionUrl(
          'postgresql://dba:pw@db.prod.internal:5432/cinebook_core_test',
          'cinebook_core_test',
        ),
      /loopback/,
    );

    assert.throws(() => assertSyntheticDevPair('cb_core_owner', 'tv4_dev_abcd'), /pattern|collide/);
    assert.throws(
      () => assertSyntheticDevPair('cb_core_tv4_dev_abcd', 'cb_core_app'),
      /pattern|collide/,
    );
    assert.throws(
      () => assertSyntheticDevPair('cb_core_tv4_dev_abcd', 'tv5_dev_abcd'),
      /same TV identity/,
    );
    assert.throws(
      () => assertSyntheticDevPair('cb_core_tv5_dev_abcd', 'tv5_dev_abcd', 'notification'),
      /does not match target service/,
    );
    assert.deepEqual(assertSyntheticDevPair('cb_core_tv4_dev_abcd', 'tv4_dev_abcd', 'core'), {
      groupRole: 'cb_core_tv4_dev_abcd',
      loginRole: 'tv4_dev_abcd',
    });
    assert.deepEqual(
      assertSyntheticDevPair('cb_notification_tv5_dev_abcd', 'tv5_dev_abcd', 'notification'),
      {
        groupRole: 'cb_notification_tv5_dev_abcd',
        loginRole: 'tv5_dev_abcd',
      },
    );

    assert.throws(() => parseCliArgs(['--unknown-secret-flag=abc']), {
      code: 'GOV_CLI_UNKNOWN_FLAG',
    });
    assert.throws(() => parseCliArgs(['--service', 'core', '--service', 'payment']), {
      code: 'GOV_CLI_DUPLICATE_FLAG',
    });
    assert.throws(() => parseCliArgs(['--service', '--expected-db', 'cinebook_core_test']), {
      code: 'GOV_CLI_MISSING_VALUE',
    });
    assert.throws(() => parseCliArgs(['--harden-maintenance-db', '--service', 'core']), {
      code: 'GOV_CLI_CONFLICT',
    });
    assert.throws(() => parseCliArgs(['--skip-extension-check', '--service', 'core']), {
      code: 'GOV_EXTENSION_POLICY_LOCKED',
    });

    const redacted = sanitizePgError(
      'query failed',
      new Error('password secret_123 for role postgresql://u:p@127.0.0.1/db'),
    );
    assert.ok(!redacted.message.includes('secret_123'));
    assert.ok(!redacted.message.includes('postgresql://'));

    // Forged plain objects containing verified: true must NEVER pass capability check
    const forgedContext = Object.freeze({
      verified: true,
      clusterId: 'gov1_fakecluster1234',
      clusterKind: 'ephemeral-harness',
      authorizedDatabases: Object.freeze(['cinebook_core_test']),
    });
    await assert.rejects(
      () => verifyDisposableCapability(forgedContext, { expectedDatabase: 'cinebook_core_test' }),
      { code: 'GOV_UNVERIFIED_CLUSTER' },
    );

    // CLI invocation without an in-process harness capability must reject before connecting
    await assert.rejects(
      () =>
        runProvisionCli([
          '--service',
          'core',
          '--expected-db',
          'cinebook_core_test',
          '--confirm-target',
          'cinebook_core_test',
          '--environment',
          'local-isolated',
          '--cluster-id',
          'gov1_fakecluster1234',
        ]),
      { code: 'GOV_UNVERIFIED_CLUSTER' },
    );
  });

  it('enforces explicit default-deny TV/service developer authorization matrix (PR #27 TV5)', () => {
    const tvs = ['tv1', 'tv2', 'tv3', 'tv4', 'tv5'];
    const services = ['core', 'payment', 'notification'];
    assert.deepEqual(AUTHORIZED_DEV_TVS_BY_SERVICE, {
      core: ['tv2', 'tv3', 'tv4', 'tv5'],
      payment: ['tv5'],
      notification: ['tv5'],
    });

    for (const service of services) {
      for (const tv of tvs) {
        const expectedAllowed =
          (service === 'core' && ['tv2', 'tv3', 'tv4', 'tv5'].includes(tv)) ||
          (service === 'payment' && tv === 'tv5') ||
          (service === 'notification' && tv === 'tv5');

        assert.equal(
          isAuthorizedDevForService(service, tv),
          expectedAllowed,
          `Unexpected allowlist result for ${tv} on ${service}`,
        );

        const groupRole = `cb_${service}_${tv}_dev_abcd`;
        const loginRole = `${tv}_dev_abcd`;
        if (expectedAllowed) {
          assert.deepEqual(assertSyntheticDevPair(groupRole, loginRole), { groupRole, loginRole });
          assert.deepEqual(assertSyntheticDevPair(groupRole, loginRole, service), {
            groupRole,
            loginRole,
          });
        } else {
          assert.throws(() => assertSyntheticDevPair(groupRole, loginRole), {
            code: 'GOV_UNAUTHORIZED_DEV_SERVICE',
          });
          assert.throws(() => assertSyntheticDevPair(groupRole, loginRole, service), {
            code: 'GOV_UNAUTHORIZED_DEV_SERVICE',
          });
        }
      }
    }

    assert.equal(isAuthorizedDevForService('core', 'tv6'), false);
    assert.equal(isAuthorizedDevForService('payment', null), false);
    assert.throws(
      () => assertSyntheticDevPair('cb_core_tv4_dev_abcd', 'tv5_dev_abcd', 'core'),
      /same TV identity/,
    );
    assert.throws(
      () => assertSyntheticDevPair('cb_core_tv5_dev_abcd', 'tv5_dev_abcd', 'notification'),
      /does not match target service/,
    );
  });

  it('rejects external cluster admin URLs fail-closed before touching external clusters', async () => {
    const prevExternal = process.env.GOV_DISPOSABLE_CLUSTER_ADMIN_URL;
    process.env.GOV_DISPOSABLE_CLUSTER_ADMIN_URL = 'postgresql://dba:pw@127.0.0.1:5432/postgres';
    try {
      await assert.rejects(() => openDisposableCluster(), { code: 'GOV_UNVERIFIED_CLUSTER' });
    } finally {
      if (prevExternal === undefined) {
        delete process.env.GOV_DISPOSABLE_CLUSTER_ADMIN_URL;
      } else {
        process.env.GOV_DISPOSABLE_CLUSTER_ADMIN_URL = prevExternal;
      }
    }
  });

  it('enforces exact pinned embedded-postgres fixture version & installed package check (GOV1-R4-M01)', async () => {
    const tmpFixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gov1-m01-fixture-'));
    const prevPkg = process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON;
    try {
      const nmPkgDir = path.join(tmpFixtureRoot, 'node_modules', 'embedded-postgres');
      await fs.mkdir(nmPkgDir, { recursive: true });
      await fs.writeFile(path.join(nmPkgDir, 'index.js'), 'export default class Stub {}\n', 'utf8');
      await fs.writeFile(
        path.join(nmPkgDir, 'package.json'),
        JSON.stringify({
          name: 'embedded-postgres',
          version: APPROVED_EMBEDDED_POSTGRES_VERSION,
          exports: './index.js',
        }),
        'utf8',
      );
      const manifestPath = path.join(tmpFixtureRoot, 'package.json');

      // Loose ranges, wildcards, tags, and invalid JSON MUST all reject fail-closed
      for (const badSpec of [
        `^${APPROVED_EMBEDDED_POSTGRES_VERSION}`,
        `~${APPROVED_EMBEDDED_POSTGRES_VERSION}`,
        '>=17.0.0',
        '*',
        'latest',
        '17.11.0',
      ]) {
        await fs.writeFile(
          manifestPath,
          JSON.stringify({ dependencies: { 'embedded-postgres': badSpec } }),
          'utf8',
        );
        process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = manifestPath;
        await assert.rejects(() => openDisposableCluster(), { code: 'GOV_INVALID_FIXTURE' });
      }

      // Malformed JSON rejects
      await fs.writeFile(manifestPath, '{invalid json', 'utf8');
      process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = manifestPath;
      await assert.rejects(() => openDisposableCluster(), { code: 'GOV_INVALID_FIXTURE' });

      // Exact manifest version but mismatched installed node_modules version rejects
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          dependencies: { 'embedded-postgres': APPROVED_EMBEDDED_POSTGRES_VERSION },
        }),
        'utf8',
      );
      await fs.writeFile(
        path.join(nmPkgDir, 'package.json'),
        JSON.stringify({
          name: 'embedded-postgres',
          version: '17.11.0',
          exports: './index.js',
        }),
        'utf8',
      );
      process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = manifestPath;
      await assert.rejects(() => openDisposableCluster(), { code: 'GOV_INVALID_FIXTURE' });
    } finally {
      if (prevPkg === undefined) {
        delete process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON;
      } else {
        process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = prevPkg;
      }
      await fs.rm(tmpFixtureRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('distinguishes alive, confirmed exited, and unknown process states fail-closed (GOV1-R4-H02 unit)', async () => {
    assert.equal(
      await inspectProcessState({ pid: null, epProcess: null, startAttempted: false }),
      'never_started',
    );
    assert.equal(
      await inspectProcessState({ pid: null, epProcess: null, startAttempted: true }),
      'unknown',
    );
    assert.equal(
      await inspectProcessState({ pid: 0, epProcess: null, startAttempted: true }),
      'unknown',
    );
    assert.equal(
      await inspectProcessState({
        pid: 999999,
        epProcess: null,
        startAttempted: true,
        probeKill: () => {},
      }),
      'alive',
    );
    assert.equal(
      await inspectProcessState({
        pid: 999999,
        epProcess: null,
        startAttempted: true,
        probeKill: () => {
          const e = new Error('ESRCH');
          e.code = 'ESRCH';
          throw e;
        },
      }),
      'exited',
    );
    assert.equal(
      await inspectProcessState({
        pid: 999999,
        epProcess: null,
        startAttempted: true,
        probeKill: () => {
          const e = new Error('EPERM');
          e.code = 'EPERM';
          throw e;
        },
      }),
      'unknown',
    );
  });
});

if (!epPkgConfigured && requirePgTests) {
  describe('GOV.1 PostgreSQL 17 mandatory security integration suite [ENFORCED]', () => {
    it('fails when GOV_REQUIRE_PG_TESTS=1 is set without GOV_EPHEMERAL_PG_PACKAGE_JSON', () => {
      assert.fail(
        'GOV_REQUIRE_PG_TESTS=1 requires GOV_EPHEMERAL_PG_PACKAGE_JSON pointing to an isolated PG17 package',
      );
    });
  });
}

describe(
  'GOV.1 PostgreSQL 17 disposable-cluster security, coordination, drift & identity suite',
  {
    skip:
      !epPkgConfigured &&
      !requirePgTests &&
      'SKIPPED [UNIT-ONLY MODE]: Set GOV_EPHEMERAL_PG_PACKAGE_JSON (and GOV_REQUIRE_PG_TESTS=1 for CI gate) for PG17 verification',
  },
  () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const coreDb = `gov1_core_${suffix}`;
    const paymentDb = `gov1_payment_${suffix}`;
    const notificationDb = `gov1_notification_${suffix}`;
    const driftDb = `gov1_core_drift_${suffix}`;
    const unrelatedDb = `unrelated_${suffix}`;
    const noExtDb = `gov1_core_${randomUUID().replaceAll('-', '').slice(0, 12)}`;

    const devGroup = `cb_core_tv4_dev_${suffix}`;
    const devLogin = `tv4_dev_${suffix}`;
    const probeLogin = `probe_ungranted_${suffix}`;
    const nonSuperDba = `weak_dba_${suffix}`;
    const unrelatedRole = `unrelated_role_${suffix}`;
    const syntheticPassword = `Gov1Sec#${randomUUID()}`;
    const wrongPassword = `Wrong#${randomUUID()}`;

    let cluster;
    let ctx;
    let btreeSql;

    async function provisionSingleViaCoordinator(dbName, service, devPairs = [], extraOpts = {}) {
      return cluster.withAdmin('postgres', (maintClient) =>
        cluster.withAdmin(dbName, (dbClient) =>
          provisionDatabaseGovernance(dbClient, {
            maintenanceClient: maintClient,
            service,
            expectedDatabase: dbName,
            environment: extraOpts.environment ?? 'local-isolated',
            capability: extraOpts.capability ?? ctx,
            syntheticDevPairs: devPairs,
            requireExtensions: extraOpts.requireExtensions,
            lockTimeoutMs: extraOpts.lockTimeoutMs,
          }),
        ),
      );
    }

    before(async () => {
      cluster = await openDisposableCluster();
      assert.ok(cluster, 'Disposable PG17 cluster handle is required');

      btreeSql = await fs.readFile(new URL('../core/010_btree_gist.sql', import.meta.url), 'utf8');

      for (const dbName of [coreDb, paymentDb, notificationDb, driftDb, unrelatedDb, noExtDb]) {
        await cluster.createDatabase(dbName);
      }

      await cluster.withAdmin('postgres', async (admin) => {
        await admin.query(
          `CREATE ROLE ${quoteIdent(devGroup)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(devGroup);
        await admin.query(
          `CREATE ROLE ${quoteIdent(devLogin)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${syntheticPassword}'`,
        );
        cluster.trackRole(devLogin);
        await admin.query(
          `GRANT ${quoteIdent(devGroup)} TO ${quoteIdent(devLogin)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );
        await admin.query(
          `CREATE ROLE ${quoteIdent(probeLogin)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${syntheticPassword}'`,
        );
        cluster.trackRole(probeLogin);
        await admin.query(
          `CREATE ROLE ${quoteIdent(nonSuperDba)} LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${syntheticPassword}'`,
        );
        cluster.trackRole(nonSuperDba);
        await admin.query(
          `CREATE ROLE ${quoteIdent(unrelatedRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(unrelatedRole);
      });

      await cluster.withAdmin(coreDb, (c) => c.query(btreeSql));
      await cluster.withAdmin(driftDb, (c) => c.query(btreeSql));
      ctx = cluster.issueCapability(
        [coreDb, paymentDb, notificationDb, driftDb, noExtDb, 'postgres'],
        { allowPostgresMaintenance: true },
      );
    }, 60000);

    after(async () => {
      await cluster?.close();
    }, 30000);

    it('rejects fabricated contexts, cross-cluster/disposed capabilities, CLI bypass & direct DB-local bypass before mutation', async () => {
      // 1. Unsafe pre-populated cluster check
      await cluster.withAdmin('postgres', async (admin) => {
        await assert.rejects(() => assertUnsafeClusterRejected(admin, cluster.dbaUser), {
          code: 'GOV_UNSAFE_CLUSTER',
        });
      });

      // 2. Fabricated verified:true object, shallow copy, direct DB bypass without coordinator, cross-cluster A->B, and disposed capability
      const fabricatedCtx = Object.freeze({
        verified: true,
        clusterId: cluster.clusterId,
        clusterKind: 'ephemeral-harness',
        authorizedDatabases: [coreDb, 'postgres'],
      });
      const copiedCap = Object.freeze({ ...ctx });

      await cluster.withAdmin('postgres', async (maint) => {
        await cluster.withAdmin(coreDb, async (c) => {
          const before = await captureCatalogState(c);

          // Direct call without maintenanceClient cannot bypass cluster coordinator
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(c, {
                service: 'core',
                expectedDatabase: coreDb,
                environment: 'local-isolated',
                capability: ctx,
              }),
            { code: 'GOV_COORDINATOR_REQUIRED' },
          );

          // Fabricated capability rejected before mutation
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: c, service: 'core', expectedDatabase: coreDb }],
                environment: 'local-isolated',
                capability: fabricatedCtx,
              }),
            { code: 'GOV_UNVERIFIED_CLUSTER' },
          );

          // Cloned capability object rejected before mutation
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: c, service: 'core', expectedDatabase: coreDb }],
                environment: 'local-isolated',
                capability: copiedCap,
              }),
            { code: 'GOV_UNVERIFIED_CLUSTER' },
          );

          // Legacy disposableContext plain object rejected
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: c, service: 'core', expectedDatabase: coreDb }],
                environment: 'local-isolated',
                disposableContext: fabricatedCtx,
              }),
            { code: 'GOV_UNVERIFIED_CLUSTER' },
          );

          // Duplicate target rejected before mutation
          await cluster.withAdmin(coreDb, async (c2) => {
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [
                    { client: c, service: 'core', expectedDatabase: coreDb },
                    { client: c2, service: 'core', expectedDatabase: coreDb },
                  ],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_DUPLICATE_TARGET' },
            );
          });

          const after = await captureCatalogState(c);
          assert.deepEqual(after, before);
        });
      });

      // 3. External CLI subprocess invocation cannot bypass harness authorization
      const cliPath = fileURLToPath(new URL('./provision-cli.js', import.meta.url));
      const cleanEnv = { ...process.env, CORE_DBA_URL: cluster.urlFor(coreDb) };
      let cliErr;
      try {
        await execFileAsync(
          process.execPath,
          [
            cliPath,
            '--service',
            'core',
            '--expected-db',
            coreDb,
            '--confirm-target',
            coreDb,
            '--environment',
            'local-isolated',
            '--cluster-id',
            cluster.clusterId,
            '--url-env',
            'CORE_DBA_URL',
          ],
          { env: cleanEnv },
        );
      } catch (err) {
        cliErr = err;
      }
      assert.ok(cliErr && cliErr.code !== 0, 'CLI process must fail closed');
      assert.match(cliErr.stderr, /\[GOV_UNVERIFIED_CLUSTER\]/);
      assert.ok(!cliErr.stderr.includes('postgresql://'));
      await cluster.withAdmin(coreDb, async (c) => {
        const { rows } = await c.query(
          "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'migration_meta'",
        );
        assert.equal(rows.length, 0, 'Blocked CLI must leave cluster completely unmutated');
      });

      // 4. Separate cluster B: capability from A cannot authorize B (even with matching DB name); disposed B capability cannot be reused; cleanup removes temp dir
      const clusterB = await openDisposableCluster();
      const bInventory = clusterB.getTrackedInventory();
      let capB;
      try {
        await clusterB.createDatabase(coreDb);
        await clusterB.withAdmin(coreDb, (c) => c.query(btreeSql));
        capB = clusterB.issueCapability([coreDb, 'postgres'], { allowPostgresMaintenance: true });

        await clusterB.withAdmin('postgres', async (bMaint) => {
          await clusterB.withAdmin(coreDb, async (bCore) => {
            const before = await captureCatalogState(bCore);
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: bMaint,
                  targets: [{ client: bCore, service: 'core', expectedDatabase: coreDb }],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_CLUSTER_MISMATCH' },
            );
            const after = await captureCatalogState(bCore);
            assert.deepEqual(after, before);
          });
        });
      } finally {
        await clusterB.close();
      }
      assert.equal(clusterB.disposed, true);
      await assert.rejects(() => fs.stat(bInventory.clusterDir), { code: 'ENOENT' });

      // Disposed capability cannot be reused even without DB or with another client
      await assert.rejects(
        () =>
          cluster.withAdmin('postgres', (maint) =>
            cluster.withAdmin(coreDb, (c) =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: c, service: 'core', expectedDatabase: coreDb }],
                environment: 'local-isolated',
                capability: capB,
              }),
            ),
          ),
        { code: 'GOV_DISPOSED_CAPABILITY' },
      );
    });

    it('enforces environment/target restrictions, extension allowlist & trusted DBA session invariants before mutation', async () => {
      await cluster.withAdmin(coreDb, async (c) => {
        const before = await captureCatalogState(c);

        await assert.rejects(
          () =>
            provisionSingleViaCoordinator(coreDb, 'core', [], {
              environment: 'shared-dev',
            }),
          { code: 'GOV_UNSUPPORTED_ENV' },
        );
        // Unowned database must fail at issueCapability time AND at mutation entrypoint
        assert.throws(() => cluster.issueCapability(['core_db']), { code: 'GOV_UNAUTHORIZED_DB' });
        assert.throws(() => cluster.issueCapability([coreDb, 'template1']), {
          code: 'GOV_UNAUTHORIZED_DB',
        });
        assert.throws(() => cluster.issueCapability([coreDb, 'postgres']), {
          code: 'GOV_UNAUTHORIZED_DB',
        });
        await cluster.withAdmin('postgres', async (maint) => {
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: c, service: 'core', expectedDatabase: 'core_db' }],
                environment: 'local-isolated',
                capability: ctx,
              }),
            { code: 'GOV_UNAUTHORIZED_DB' },
          );
        });
        await assert.rejects(() => provisionSingleViaCoordinator(paymentDb, 'core'), {
          code: 'GOV_UNAUTHORIZED_DB',
        });

        const after = await captureCatalogState(c);
        assert.deepEqual(after, before);
      });

      // Missing btree_gist and unapproved extension (citext) must fail closed without creating cluster roles
      await cluster.withAdmin(noExtDb, async (c) => {
        const before = await captureCatalogState(c);
        await assert.rejects(() => provisionSingleViaCoordinator(noExtDb, 'core'), {
          code: 'GOV_EXTENSION_MISSING',
        });
        assert.deepEqual(await captureCatalogState(c), before);

        await c.query('CREATE SCHEMA ext_wrong');
        await c.query('CREATE EXTENSION btree_gist WITH SCHEMA ext_wrong');
        await assert.rejects(() => provisionSingleViaCoordinator(noExtDb, 'core'), {
          code: 'GOV_EXTENSION_DRIFT',
        });
        await c.query('DROP SCHEMA ext_wrong CASCADE');

        // Unapproved extension membership must NOT bypass fresh-bootstrap checks
        await c.query(btreeSql);
        await c.query('CREATE EXTENSION citext WITH SCHEMA public');
        await assert.rejects(() => provisionSingleViaCoordinator(noExtDb, 'core'), {
          code: 'GOV_EXTENSION_DRIFT',
        });
        await c.query('DROP EXTENSION citext');
        await c.query('DROP EXTENSION btree_gist');
      });

      // Non-superuser DBA, hostile search_path & SET ROLE session mismatch rejected cleanly
      await withClient(
        cluster.urlFor(driftDb, { user: nonSuperDba, password: syntheticPassword }),
        async (weakClient) => {
          await cluster.withAdmin('postgres', async (maint) => {
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [{ client: weakClient, service: 'core', expectedDatabase: driftDb }],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_UNTRUSTED_SESSION' },
            );
          });
        },
      );

      await cluster.withAdmin('postgres', async (maint) => {
        await cluster.withAdmin(driftDb, async (c) => {
          await c.query('CREATE SCHEMA hostile_shadow');
          try {
            await c.query('SET search_path = hostile_shadow, pg_catalog, public');
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [{ client: c, service: 'core', expectedDatabase: driftDb }],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_UNSAFE_SEARCH_PATH' },
            );
          } finally {
            await c.query('SET search_path = pg_catalog, public');
            await c.query('DROP SCHEMA IF EXISTS hostile_shadow');
          }

          await c.query(`SET ROLE ${quoteIdent(nonSuperDba)}`);
          try {
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [{ client: c, service: 'core', expectedDatabase: driftDb }],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_UNTRUSTED_SESSION' },
            );
          } finally {
            await c.query('RESET ROLE');
          }
        });
      });
    });

    it('serializes concurrent first-bootstrap, handles coordinator contention & partial multi-DB failure recovery', async () => {
      const clusterC = await openDisposableCluster();
      try {
        const cCore = `gov1_core_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        const cPay = `gov1_payment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        const cNotif = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await clusterC.createDatabase(cCore);
        await clusterC.createDatabase(cPay);
        await clusterC.createDatabase(cNotif);
        await clusterC.withAdmin(cCore, (c) => c.query(btreeSql));
        const capC = clusterC.issueCapability([cCore, cPay, cNotif, 'postgres'], {
          allowPostgresMaintenance: true,
        });

        // 1. Partial multi-database provisioning failure (target 2 hits lock contention in Phase C after target 1 commits)
        let blockerC;
        try {
          blockerC = new Client({
            connectionString: clusterC.urlFor(cPay),
            connectionTimeoutMillis: 5000,
          });
          await blockerC.connect();

          await clusterC.withAdmin('postgres', async (maint) => {
            await clusterC.withAdmin(cCore, async (coreCl) => {
              await clusterC.withAdmin(cPay, async (payCl) => {
                // Hold coordinator/payment lock? Hold DB lock AFTER Phase A? Wait: holding DB lock blocks Phase A!
                // Instead, verify Phase A fails cleanly BEFORE role creation when target 2 has lock contention:
                await blockerC.query(
                  "SELECT pg_catalog.pg_advisory_lock(hashtext('cinebook_gov1_db'), hashtext($1))",
                  [cPay],
                );
                await assert.rejects(
                  () =>
                    provisionClusterGovernance({
                      maintenanceClient: maint,
                      targets: [
                        { client: coreCl, service: 'core', expectedDatabase: cCore },
                        { client: payCl, service: 'payment', expectedDatabase: cPay },
                      ],
                      environment: 'ci-isolated',
                      capability: capC,
                      lockTimeoutMs: 150,
                    }),
                  { code: 'GOV_LOCK_TIMEOUT' },
                );
                // Because Phase A preflight caught Target #2 BEFORE creating roles, zero cluster roles or core migration_meta were created!
                const { rows: earlyRoles } = await maint.query(
                  'SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1::text[])',
                  [ALL_MANAGED_ROLE_NAMES],
                );
                assert.equal(earlyRoles.length, 0, 'Phase A failure must not create cluster roles');
              });
            });
          });
        } finally {
          await blockerC
            ?.query(
              "SELECT pg_catalog.pg_advisory_unlock(hashtext('cinebook_gov1_db'), hashtext($1))",
              [cPay],
            )
            .catch(() => {});
          await blockerC?.end().catch(() => {});
        }

        // 2. Real Phase C partial failure after Target #1 commits: drop payment target client cleanly during Phase C
        await clusterC.withAdmin('postgres', async (maint) => {
          await clusterC.withAdmin(cCore, async (coreCl) => {
            await clusterC.withAdmin(cNotif, async (notifCl) => {
              const payCl = new Client({
                connectionString: clusterC.urlFor(cPay),
                connectionTimeoutMillis: 5000,
              });
              payCl.on('error', () => {});
              await payCl.connect();
              const origQuery = payCl.query.bind(payCl);
              let beginCount = 0;
              payCl.query = async (sql, params) => {
                if (sql === 'BEGIN') beginCount += 1;
                if (beginCount >= 2 && typeof sql === 'string' && sql.includes('CREATE SCHEMA')) {
                  const err = new Error('simulated mid-cluster failure');
                  err.code = '57P01';
                  throw err;
                }
                return origQuery(sql, params);
              };
              try {
                let partialErr;
                try {
                  await provisionClusterGovernance({
                    maintenanceClient: maint,
                    targets: [
                      { client: coreCl, service: 'core', expectedDatabase: cCore },
                      { client: payCl, service: 'payment', expectedDatabase: cPay },
                      { client: notifCl, service: 'notification', expectedDatabase: cNotif },
                    ],
                    environment: 'ci-isolated',
                    capability: capC,
                  });
                } catch (err) {
                  partialErr = err;
                }
                assert.ok(partialErr);
                assert.equal(partialErr.code, 'GOV_PARTIAL_CLUSTER_FAILURE');
                assert.equal(partialErr.causeCode, 'PG_57P01');
                assert.equal(partialErr.recovery.crossDatabaseAtomic, false);
                assert.equal(partialErr.recovery.clusterSerialized, true);
                assert.deepEqual(partialErr.recovery.completedTargets, [
                  { service: 'core', database: cCore },
                ]);
                assert.equal(partialErr.recovery.failedTarget.expectedDatabase, cPay);
                assert.deepEqual(partialErr.recovery.remainingTargets, [
                  { service: 'notification', expectedDatabase: cNotif },
                ]);
              } finally {
                await payCl.end().catch(() => {});
              }
            });
          });
        });

        // Target #2 rolled back cleanly (no migration_meta) and safe idempotent re-run recovers whole cluster!
        await clusterC.withAdmin(cPay, async (payCheck) => {
          const { rows } = await payCheck.query(
            "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'migration_meta'",
          );
          assert.equal(rows.length, 0);
        });

        // 3. Coordinator lock contention verification + release on failure
        await clusterC.withAdmin('postgres', async (holder) => {
          await holder.query(
            "SELECT pg_catalog.pg_advisory_lock(hashtext('cinebook_gov1_cluster'), hashtext('technical_roles'))",
          );
          try {
            await clusterC.withAdmin('postgres', async (contenderMaint) => {
              await clusterC.withAdmin(cPay, async (contenderPay) => {
                await assert.rejects(
                  () =>
                    provisionClusterGovernance({
                      maintenanceClient: contenderMaint,
                      targets: [
                        { client: contenderPay, service: 'payment', expectedDatabase: cPay },
                      ],
                      environment: 'ci-isolated',
                      capability: capC,
                      lockTimeoutMs: 120,
                    }),
                  { code: 'GOV_LOCK_TIMEOUT' },
                );
              });
            });
          } finally {
            await holder.query(
              "SELECT pg_catalog.pg_advisory_unlock(hashtext('cinebook_gov1_cluster'), hashtext('technical_roles'))",
            );
          }
        });

        // 4. Concurrent first-bootstrap mixed entrypoint recovery calls (provisionClusterGovernance + provisionDatabaseGovernance)
        const [rPay, rNotif] = await Promise.all([
          clusterC.withAdmin('postgres', (m1) =>
            clusterC.withAdmin(cPay, (p1) =>
              provisionDatabaseGovernance(p1, {
                maintenanceClient: m1,
                service: 'payment',
                expectedDatabase: cPay,
                environment: 'ci-isolated',
                capability: capC,
              }),
            ),
          ),
          clusterC.withAdmin('postgres', (m2) =>
            clusterC.withAdmin(cNotif, (n1) =>
              provisionClusterGovernance({
                maintenanceClient: m2,
                targets: [{ client: n1, service: 'notification', expectedDatabase: cNotif }],
                environment: 'ci-isolated',
                capability: capC,
                hardenPostgresMaintenance: true,
              }),
            ),
          ),
        ]);
        assert.equal(rPay.database, cPay);
        assert.equal(rNotif[0].database, cNotif);
      } finally {
        await clusterC.close();
      }
    });

    it('provisions cluster, enforces postgres-only maintenance policy (preserving template0/template1/unrelated) & concurrent idempotency', async () => {
      const devPairs = [{ groupRole: devGroup, loginRole: devLogin }];

      const template1Before = await cluster.withAdmin('template1', (c) => captureCatalogState(c));
      const unrelatedBefore = await cluster.withAdmin(unrelatedDb, (c) => captureCatalogState(c));

      // Hardening template0, template1, or unrelatedDb MUST fail closed
      await cluster.withAdmin('template1', async (t1) => {
        await assert.rejects(
          () =>
            hardenMaintenanceDatabase(t1, {
              expectedDatabase: 'template1',
              environment: 'ci-isolated',
              capability: ctx,
              explicitPostgresPolicy: true,
            }),
          { code: 'GOV_UNAUTHORIZED_DB' },
        );
      });
      await cluster.withAdmin(unrelatedDb, async (uC) => {
        await assert.rejects(
          () =>
            hardenMaintenanceDatabase(uC, {
              expectedDatabase: unrelatedDb,
              environment: 'ci-isolated',
              capability: ctx,
              explicitPostgresPolicy: true,
            }),
          { code: 'GOV_UNAUTHORIZED_DB' },
        );
      });

      const clients = await Promise.all(
        ['postgres', coreDb, paymentDb, notificationDb].map(async (dbName) => {
          const c = new Client({
            connectionString: cluster.urlFor(dbName),
            connectionTimeoutMillis: 5000,
          });
          await c.connect();
          return c;
        }),
      );
      const [maintC, coreC, payC, notifC] = clients;
      try {
        const results = await provisionClusterGovernance({
          maintenanceClient: maintC,
          targets: [
            {
              service: 'core',
              expectedDatabase: coreDb,
              syntheticDevPairs: devPairs,
              client: coreC,
            },
            { service: 'payment', expectedDatabase: paymentDb, client: payC },
            { service: 'notification', expectedDatabase: notificationDb, client: notifC },
          ],
          environment: 'ci-isolated',
          capability: ctx,
          hardenPostgresMaintenance: true,
        });
        assert.equal(results.length, 3);
      } finally {
        await Promise.all(clients.map((c) => c.end().catch(() => {})));
      }

      // template0/template1 & unrelatedDb + unrelatedRole remain completely untouched
      const template1After = await cluster.withAdmin('template1', (c) => captureCatalogState(c));
      const unrelatedAfter = await cluster.withAdmin(unrelatedDb, (c) => captureCatalogState(c));
      assert.deepEqual(template1After.schemas, template1Before.schemas);
      assert.deepEqual(unrelatedAfter.schemas, unrelatedBefore.schemas);
      await cluster.withAdmin(unrelatedDb, async (c) => {
        const {
          rows: [{ pub_conn, tpl1_conn, tpl0_allow }],
        } = await c.query(`
          SELECT
            pg_catalog.has_database_privilege('public', pg_catalog.current_database(), 'CONNECT') AS pub_conn,
            pg_catalog.has_database_privilege('public', 'template1', 'CONNECT') AS tpl1_conn,
            (SELECT datallowconn FROM pg_catalog.pg_database WHERE datname = 'template0') AS tpl0_allow
        `);
        assert.equal(pub_conn, true);
        assert.equal(tpl1_conn, true);
        assert.equal(tpl0_allow, false);
      });

      // Set synthetic SCRAM passwords on managed login roles, verify repeated concurrent mixed provisioning
      await cluster.withAdmin('postgres', async (admin) => {
        for (const loginRole of [
          'cb_core_migrator',
          'cb_core_app',
          'cb_payment_migrator',
          'cb_payment_app',
          'cb_notification_migrator',
          'cb_notification_app',
        ]) {
          await admin.query(`ALTER ROLE ${quoteIdent(loginRole)} PASSWORD '${syntheticPassword}'`);
        }
      });

      const [pCore1, pCore2, pPay, pNotif] = await Promise.all([
        provisionSingleViaCoordinator(coreDb, 'core', devPairs),
        provisionSingleViaCoordinator(coreDb, 'core', devPairs),
        provisionSingleViaCoordinator(paymentDb, 'payment'),
        provisionSingleViaCoordinator(notificationDb, 'notification'),
      ]);
      assert.equal(pCore1.database, coreDb);
      assert.equal(pCore2.database, coreDb);
      assert.equal(pPay.database, paymentDb);
      assert.equal(pNotif.database, notificationDb);
    });

    it('detects and rolls back privilege, ownership, default ACL & fresh-bootstrap drift with unchanged catalog and intact unrelated resources', async () => {
      const checkDriftRollback = async (
        dbName,
        service,
        devPairs,
        setupSql,
        cleanupSql,
        expectedCode,
      ) => {
        await cluster.withAdmin(dbName, async (c) => {
          await c.query(setupSql);
          const before = await captureCatalogState(c);
          try {
            await assert.rejects(() => provisionSingleViaCoordinator(dbName, service, devPairs), {
              code: expectedCode,
            });
            const after = await captureCatalogState(c);
            assert.deepEqual(after, before);
          } finally {
            await c.query(cleanupSql);
          }
        });
      };

      const devPairs = [{ groupRole: devGroup, loginRole: devLogin }];

      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        `GRANT CONNECT ON DATABASE ${quoteIdent(coreDb)} TO cb_payment_app`,
        `REVOKE CONNECT ON DATABASE ${quoteIdent(coreDb)} FROM cb_payment_app`,
        'GOV_DB_ACL_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        `GRANT CONNECT ON DATABASE ${quoteIdent(coreDb)} TO cb_core_app WITH GRANT OPTION`,
        `REVOKE GRANT OPTION FOR CONNECT ON DATABASE ${quoteIdent(coreDb)} FROM cb_core_app`,
        'GOV_DB_GRANT_OPTION_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'ALTER SCHEMA public OWNER TO cb_core_app',
        'ALTER SCHEMA public OWNER TO pg_database_owner',
        'GOV_SCHEMA_OWNER_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'GRANT USAGE ON SCHEMA public TO cb_core_app WITH GRANT OPTION',
        'REVOKE GRANT OPTION FOR USAGE ON SCHEMA public FROM cb_core_app',
        'GOV_SCHEMA_GRANT_OPTION_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
        'GOV_DEFAULT_ACL_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner IN SCHEMA migration_meta GRANT SELECT ON TABLES TO PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner IN SCHEMA migration_meta REVOKE SELECT ON TABLES FROM PUBLIC',
        'GOV_DEFAULT_ACL_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner GRANT USAGE ON TYPES TO PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE cb_core_owner REVOKE USAGE ON TYPES FROM PUBLIC',
        'GOV_DEFAULT_ACL_DRIFT',
      );
      await checkDriftRollback(
        driftDb,
        'core',
        [],
        `ALTER DATABASE ${quoteIdent(driftDb)} OWNER TO cb_core_owner`,
        `ALTER DATABASE ${quoteIdent(driftDb)} OWNER TO ${quoteIdent(cluster.dbaUser)}`,
        'GOV_DB_OWNER_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        `GRANT ${quoteIdent(devGroup)} TO ${quoteIdent(devLogin)} WITH SET TRUE`,
        `REVOKE ${quoteIdent(devGroup)} FROM ${quoteIdent(devLogin)}; GRANT ${quoteIdent(devGroup)} TO ${quoteIdent(devLogin)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        'GOV_MEMBERSHIP_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        `ALTER ROLE ${quoteIdent(devLogin)} CREATEDB`,
        `ALTER ROLE ${quoteIdent(devLogin)} NOCREATEDB`,
        'GOV_ROLE_DRIFT',
      );
      await checkDriftRollback(
        coreDb,
        'core',
        devPairs,
        'SET ROLE cb_core_owner; CREATE TABLE public.knex_migrations (id int); RESET ROLE',
        'DROP TABLE public.knex_migrations',
        'GOV_NON_FRESH_DATABASE',
      );
      await checkDriftRollback(
        driftDb,
        'core',
        [],
        'CREATE SCHEMA migration_meta',
        'DROP SCHEMA migration_meta',
        'GOV_SCHEMA_OWNER_DRIFT',
      );

      // Unrelated role and unrelated DB survive failed operations untouched
      await cluster.withAdmin('postgres', async (admin) => {
        const { rows } = await admin.query(
          'SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = $1',
          [unrelatedRole],
        );
        assert.equal(rows.length, 1);
      });
    });

    it('verifies SCRAM authentication (28P01 vs 42501), cross-DB CONNECT denial, DDL/DCL blocking & invariant ACLs', async () => {
      await expectSqlFailure(
        withClient(cluster.urlFor(coreDb, { user: 'cb_core_app', password: wrongPassword }), () =>
          Promise.resolve(),
        ),
        ['28P01'],
      );

      const connectDenials = [
        ['cb_core_app', paymentDb],
        ['cb_core_app', notificationDb],
        ['cb_core_app', 'postgres'],
        ['cb_payment_app', coreDb],
        ['cb_payment_app', notificationDb],
        ['cb_payment_app', 'postgres'],
        ['cb_notification_app', coreDb],
        ['cb_notification_app', paymentDb],
        ['cb_notification_app', 'postgres'],
        ['cb_core_migrator', paymentDb],
        ['cb_payment_migrator', notificationDb],
        ['cb_notification_migrator', coreDb],
        [devLogin, paymentDb],
        [devLogin, 'postgres'],
        [probeLogin, coreDb],
        [probeLogin, 'postgres'],
      ];
      for (const [role, targetDb] of connectDenials) {
        await expectSqlFailure(
          withClient(cluster.urlFor(targetDb, { user: role, password: syntheticPassword }), () =>
            Promise.resolve(),
          ),
          ['42501', '28000'],
        );
      }

      for (const [service, dbName] of [
        ['core', coreDb],
        ['payment', paymentDb],
        ['notification', notificationDb],
      ]) {
        const appRole = `cb_${service}_app`;
        const migrator = `cb_${service}_migrator`;
        const ownOwner = `cb_${service}_owner`;
        const otherOwner = service === 'core' ? 'cb_payment_owner' : 'cb_core_owner';

        const catalogBeforeDcl = await cluster.withAdmin(dbName, captureCatalogState);
        await withClient(
          cluster.urlFor(dbName, { user: appRole, password: syntheticPassword }),
          async (c) => {
            await expectSqlFailure(c.query('CREATE TABLE public.bad_tbl (id int)'), ['42501']);
            await expectSqlFailure(c.query('CREATE SCHEMA bad_schema'), ['42501']);
            await expectSqlFailure(c.query('CREATE TEMP TABLE bad_tmp (id int)'), ['42501']);
            await expectSqlFailure(c.query('CREATE EXTENSION citext'), ['42501']);
            await expectSqlFailure(c.query('SET ROLE ' + quoteIdent(ownOwner)), ['42501']);
            await expectSqlFailure(c.query('SET ROLE ' + quoteIdent(migrator)), ['42501']);
            await expectSqlFailure(c.query('SET ROLE ' + quoteIdent(cluster.dbaUser)), ['42501']);
            // PostgreSQL GRANT/REVOKE by unprivileged roles emits a no-op warning instead of 42501; assert effective catalog stays unchanged
            await c.query('GRANT USAGE ON SCHEMA public TO PUBLIC');
            await expectSqlFailure(c.query('CREATE TABLE migration_meta.x (id int)'), ['42501']);
          },
        );
        const catalogAfterDcl = await cluster.withAdmin(dbName, captureCatalogState);
        assert.deepEqual(catalogAfterDcl, catalogBeforeDcl);

        await withClient(
          cluster.urlFor(dbName, { user: migrator, password: syntheticPassword }),
          async (c) => {
            await expectSqlFailure(c.query('CREATE TABLE public.premature_tbl (id int)'), [
              '42501',
            ]);
            await expectSqlFailure(c.query('CREATE TABLE migration_meta.premature_meta (id int)'), [
              '42501',
            ]);
            await expectSqlFailure(c.query(`SET ROLE ${quoteIdent(otherOwner)}`), ['42501']);
            await expectSqlFailure(c.query(`SET ROLE ${quoteIdent(cluster.dbaUser)}`), ['42501']);
            await c.query(`SET ROLE ${quoteIdent(ownOwner)}`);
            const {
              rows: [{ session_user, current_user }],
            } = await c.query('SELECT session_user, current_user');
            assert.equal(session_user, migrator);
            assert.equal(current_user, ownOwner);
            await c.query('RESET ROLE');
          },
        );
      }

      await withClient(
        cluster.urlFor(coreDb, { user: devLogin, password: syntheticPassword }),
        async (c) => {
          await expectSqlFailure(c.query('SET ROLE cb_core_owner'), ['42501']);
          await expectSqlFailure(c.query('CREATE TABLE public.dev_bad (id int)'), ['42501']);
          await expectSqlFailure(c.query('CREATE TEMP TABLE dev_tmp (id int)'), ['42501']);
        },
      );
    });

    it('enforces future-object default ACLs, migration_meta isolation, enum DML & GiST exclusion', async () => {
      for (const [service, dbName] of [
        ['core', coreDb],
        ['payment', paymentDb],
        ['notification', notificationDb],
      ]) {
        const migrator = `cb_${service}_migrator`;
        const owner = `cb_${service}_owner`;
        const app = `cb_${service}_app`;

        await withClient(
          cluster.urlFor(dbName, { user: migrator, password: syntheticPassword }),
          async (mig) => {
            await mig.query(`SET ROLE ${quoteIdent(owner)}`);
            await mig.query("CREATE TYPE public.gov1_probe_enum AS ENUM ('OPEN', 'CLOSED')");
            await mig.query('CREATE SEQUENCE public.gov1_probe_seq START 1');
            await mig.query(`
              CREATE TABLE public.gov1_probe_tbl (
                id integer PRIMARY KEY DEFAULT nextval('public.gov1_probe_seq'),
                status public.gov1_probe_enum NOT NULL
              )
            `);
            await mig.query(
              'CREATE VIEW public.gov1_probe_view AS SELECT id, status FROM public.gov1_probe_tbl',
            );
            await mig.query(
              'CREATE FUNCTION public.gov1_probe_fn() RETURNS integer LANGUAGE sql AS $$ SELECT 42 $$',
            );
            await mig.query('CREATE TABLE migration_meta.gov1_meta_tbl (version text PRIMARY KEY)');
            if (service === 'core') {
              await mig.query(`
                CREATE TABLE public.gov1_gist_probe (
                  room_id uuid NOT NULL,
                  slot tstzrange NOT NULL,
                  EXCLUDE USING gist (room_id WITH =, slot WITH &&)
                )
              `);
            }
            await mig.query('RESET ROLE');
          },
        );

        try {
          await cluster.withAdmin(dbName, async (dba) => {
            const {
              rows: [cat],
            } = await dba.query(
              `
                SELECT
                  (SELECT pg_catalog.pg_get_userbyid(relowner) FROM pg_catalog.pg_class WHERE oid = 'public.gov1_probe_tbl'::regclass) AS tbl_owner,
                  (SELECT pg_catalog.pg_get_userbyid(relowner) FROM pg_catalog.pg_class WHERE oid = 'migration_meta.gov1_meta_tbl'::regclass) AS meta_owner,
                  pg_catalog.has_table_privilege('public', 'public.gov1_probe_tbl', 'SELECT') AS pub_tbl_sel,
                  pg_catalog.has_table_privilege($1, 'public.gov1_probe_tbl', 'SELECT') AS app_tbl_sel,
                  pg_catalog.has_table_privilege($1, 'public.gov1_probe_view', 'SELECT') AS app_view_sel,
                  pg_catalog.has_sequence_privilege('public', 'public.gov1_probe_seq', 'USAGE') AS pub_seq_use,
                  pg_catalog.has_sequence_privilege($1, 'public.gov1_probe_seq', 'USAGE') AS app_seq_use,
                  pg_catalog.has_function_privilege('public', 'public.gov1_probe_fn()', 'EXECUTE') AS pub_fn_exec,
                  pg_catalog.has_function_privilege($1, 'public.gov1_probe_fn()', 'EXECUTE') AS app_fn_exec,
                  pg_catalog.has_function_privilege($2, 'public.gov1_probe_fn()', 'EXECUTE') AS probe_fn_exec,
                  pg_catalog.has_type_privilege('public', 'public.gov1_probe_enum', 'USAGE') AS pub_type_use,
                  pg_catalog.has_type_privilege($1, 'public.gov1_probe_enum', 'USAGE') AS app_type_use,
                  pg_catalog.has_type_privilege($2, 'public.gov1_probe_enum', 'USAGE') AS probe_type_use,
                  pg_catalog.has_table_privilege($1, 'migration_meta.gov1_meta_tbl', 'SELECT') AS app_meta_sel
              `,
              [app, probeLogin],
            );
            assert.equal(cat.tbl_owner, owner);
            assert.equal(cat.meta_owner, owner);
            assert.equal(cat.pub_tbl_sel, false);
            assert.equal(cat.app_tbl_sel, false);
            assert.equal(cat.app_view_sel, false);
            assert.equal(cat.pub_seq_use, false);
            assert.equal(cat.app_seq_use, false);
            assert.equal(cat.pub_fn_exec, false);
            assert.equal(cat.app_fn_exec, false);
            assert.equal(cat.probe_fn_exec, false);
            assert.equal(cat.pub_type_use, false);
            assert.equal(cat.app_type_use, false);
            assert.equal(cat.probe_type_use, false);
            assert.equal(cat.app_meta_sel, false);
          });

          await withClient(
            cluster.urlFor(dbName, { user: app, password: syntheticPassword }),
            async (appC) => {
              await expectSqlFailure(appC.query('SELECT * FROM public.gov1_probe_tbl'), ['42501']);
              await expectSqlFailure(appC.query('SELECT * FROM public.gov1_probe_view'), ['42501']);
              await expectSqlFailure(appC.query("SELECT nextval('public.gov1_probe_seq')"), [
                '42501',
              ]);
              await expectSqlFailure(appC.query('SELECT public.gov1_probe_fn()'), ['42501']);
              await expectSqlFailure(appC.query('SELECT * FROM migration_meta.gov1_meta_tbl'), [
                '42501',
              ]);
            },
          );

          if (service === 'core') {
            await cluster.withAdmin(dbName, async (dba) => {
              await dba.query('GRANT SELECT, INSERT ON public.gov1_probe_tbl TO cb_core_app');
              await dba.query('GRANT USAGE ON SEQUENCE public.gov1_probe_seq TO cb_core_app');
              await dba.query('GRANT SELECT, INSERT ON public.gov1_gist_probe TO cb_core_app');
            });

            await withClient(
              cluster.urlFor(dbName, { user: app, password: syntheticPassword }),
              async (appC) => {
                await appC.query("INSERT INTO public.gov1_probe_tbl (status) VALUES ('OPEN')");
                const { rows } = await appC.query('SELECT id, status FROM public.gov1_probe_tbl');
                assert.equal(rows[0].status, 'OPEN');

                const room = '40000000-0000-4000-8000-000000000001';
                await appC.query(
                  "INSERT INTO public.gov1_gist_probe VALUES ($1, '[2026-12-20 10:00+00, 2026-12-20 12:00+00)')",
                  [room],
                );
                await expectSqlFailure(
                  appC.query(
                    "INSERT INTO public.gov1_gist_probe VALUES ($1, '[2026-12-20 11:00+00, 2026-12-20 13:00+00)')",
                    [room],
                  ),
                  ['23P01'],
                );
              },
            );
          }

          const finalSnap = await cluster.withAdmin(dbName, (c) =>
            inspectDatabaseGovernance(c, {
              service,
              expectedDatabase: dbName,
              syntheticDevPairs:
                service === 'core' ? [{ groupRole: devGroup, loginRole: devLogin }] : [],
            }),
          );
          assert.equal(finalSnap.database.public_db_connect, false);
        } finally {
          await withClient(
            cluster.urlFor(dbName, { user: migrator, password: syntheticPassword }),
            async (mig) => {
              await mig.query(`SET ROLE ${quoteIdent(owner)}`);
              if (service === 'core') {
                await mig.query('DROP TABLE IF EXISTS public.gov1_gist_probe');
              }
              await mig.query('DROP TABLE IF EXISTS migration_meta.gov1_meta_tbl');
              await mig.query('DROP VIEW IF EXISTS public.gov1_probe_view');
              await mig.query('DROP FUNCTION IF EXISTS public.gov1_probe_fn()');
              await mig.query('DROP TABLE IF EXISTS public.gov1_probe_tbl');
              await mig.query('DROP SEQUENCE IF EXISTS public.gov1_probe_seq');
              await mig.query('DROP TYPE IF EXISTS public.gov1_probe_enum');
              await mig.query('RESET ROLE');
            },
          );
        }
      }
    });

    it('enforces exclusive connection ownership (H01) & coordinator unlock failure tainting/recovery (M04)', async () => {
      const devPairs = [{ groupRole: devGroup, loginRole: devLogin }];

      // 1. Concurrent same maintenanceClient rejected with GOV_CONNECTION_BUSY before interleaving SQL; released after completion
      await cluster.withAdmin('postgres', async (sharedMaint) => {
        await cluster.withAdmin(coreDb, async (c1) => {
          await cluster.withAdmin(coreDb, async (c2) => {
            const p1 = provisionClusterGovernance({
              maintenanceClient: sharedMaint,
              targets: [
                {
                  client: c1,
                  service: 'core',
                  expectedDatabase: coreDb,
                  syntheticDevPairs: devPairs,
                },
              ],
              environment: 'local-isolated',
              capability: ctx,
            });
            const p2 = provisionClusterGovernance({
              maintenanceClient: sharedMaint,
              targets: [
                {
                  client: c2,
                  service: 'core',
                  expectedDatabase: coreDb,
                  syntheticDevPairs: devPairs,
                },
              ],
              environment: 'local-isolated',
              capability: ctx,
            });
            const settled = await Promise.allSettled([p1, p2]);
            const fulfilled = settled.filter((r) => r.status === 'fulfilled');
            const rejected = settled.filter((r) => r.status === 'rejected');
            assert.equal(fulfilled.length, 1);
            assert.equal(rejected.length, 1);
            assert.equal(rejected[0].reason.code, 'GOV_CONNECTION_BUSY');
            assert.equal(isConnectionBusy(sharedMaint), false);
            assert.equal(isConnectionBusy(c1), false);
            assert.equal(isConnectionBusy(c2), false);

            // Also verify failure path releases ownership cleanly (maint + target reusable)
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: sharedMaint,
                  targets: [{ client: c1, service: 'core', expectedDatabase: paymentDb }],
                  environment: 'local-isolated',
                  capability: ctx,
                }),
              { code: 'GOV_UNAUTHORIZED_DB' },
            );
            assert.equal(isConnectionBusy(sharedMaint), false);
            assert.equal(isConnectionBusy(c1), false);
          });
        });
      });

      // 2. Concurrent same target client rejected with GOV_CONNECTION_BUSY; independent PG maintenance sessions serialize deterministically
      await cluster.withAdmin('postgres', async (maint1) => {
        await cluster.withAdmin('postgres', async (maint2) => {
          await cluster.withAdmin(paymentDb, async (sharedTarget) => {
            const p1 = provisionDatabaseGovernance(sharedTarget, {
              maintenanceClient: maint1,
              service: 'payment',
              expectedDatabase: paymentDb,
              environment: 'local-isolated',
              capability: ctx,
            });
            const p2 = provisionClusterGovernance({
              maintenanceClient: maint2,
              targets: [{ client: sharedTarget, service: 'payment', expectedDatabase: paymentDb }],
              environment: 'local-isolated',
              capability: ctx,
            });
            const settled = await Promise.allSettled([p1, p2]);
            assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 1);
            const busy = settled.find((r) => r.status === 'rejected');
            assert.equal(busy.reason.code, 'GOV_CONNECTION_BUSY');
            assert.equal(isConnectionBusy(maint1), false);
            assert.equal(isConnectionBusy(maint2), false);
            assert.equal(isConnectionBusy(sharedTarget), false);

            // Mixed independent sessions (provisionClusterGovernance + provisionDatabaseGovernance + hardenMaintenanceDatabase) serialize cleanly
            const mixed = await Promise.all([
              provisionDatabaseGovernance(sharedTarget, {
                maintenanceClient: maint1,
                service: 'payment',
                expectedDatabase: paymentDb,
                environment: 'ci-isolated',
                capability: ctx,
              }),
              hardenMaintenanceDatabase(maint2, {
                expectedDatabase: 'postgres',
                environment: 'ci-isolated',
                capability: ctx,
                explicitPostgresPolicy: true,
              }),
            ]);
            assert.equal(mixed[0].database, paymentDb);
            assert.equal(mixed[1].publicRevoked, true);
          });
        });
      });

      // 3. Deterministic barrier serialization between two independent maintenance sessions using deferred barrier
      let enteredContender = false;
      let releaseBarrier;
      const barrierHeld = new Promise((resolve) => {
        releaseBarrier = resolve;
      });
      await cluster.withAdmin('postgres', async (holderMaint) => {
        await holderMaint.query(
          "SELECT pg_catalog.pg_advisory_lock(hashtext('cinebook_gov1_cluster'), hashtext('technical_roles'))",
        );
        let contMaint;
        try {
          contMaint = new Client({
            connectionString: cluster.urlFor('postgres'),
            connectionTimeoutMillis: 5000,
          });
          contMaint.on('error', () => {});
          await contMaint.connect();

          const contenderPromise = (async () => {
            enteredContender = true;
            await barrierHeld;
            return hardenMaintenanceDatabase(contMaint, {
              expectedDatabase: 'postgres',
              environment: 'ci-isolated',
              capability: ctx,
              explicitPostgresPolicy: true,
              lockTimeoutMs: 250,
            });
          })();

          // Verify blocked while coordinator lock held
          await assert.rejects(
            () =>
              cluster.withAdmin('postgres', (otherMaint) =>
                hardenMaintenanceDatabase(otherMaint, {
                  expectedDatabase: 'postgres',
                  environment: 'ci-isolated',
                  capability: ctx,
                  explicitPostgresPolicy: true,
                  lockTimeoutMs: 80,
                }),
              ),
            { code: 'GOV_LOCK_TIMEOUT' },
          );
          await holderMaint.query(
            "SELECT pg_catalog.pg_advisory_unlock(hashtext('cinebook_gov1_cluster'), hashtext('technical_roles'))",
          );
          releaseBarrier();
          assert.equal(enteredContender, true);
          const res = await contenderPromise;
          assert.equal(res.publicRevoked, true);
        } finally {
          releaseBarrier?.();
          await holderMaint
            .query(
              "SELECT pg_catalog.pg_advisory_unlock(hashtext('cinebook_gov1_cluster'), hashtext('technical_roles'))",
            )
            .catch(() => {});
          await contMaint?.end().catch(() => {});
        }
      });

      // 4. Coordinator unlock failure (M04): provisioning committed + unlock fails -> GOV_COORDINATOR_UNLOCK_FAILED + connection tainted
      const unlockClient = new Client({
        connectionString: cluster.urlFor('postgres'),
        connectionTimeoutMillis: 5000,
      });
      unlockClient.on('error', () => {});
      await unlockClient.connect();
      try {
        const origQuery = unlockClient.query.bind(unlockClient);
        unlockClient.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_advisory_unlock(')) {
            await origQuery(sql, params); // release real PG lock cleanly, simulate false return from PG
            return { rows: [{ unlocked: false }] };
          }
          return origQuery(sql, params);
        };

        let unlockErr;
        try {
          await cluster.withAdmin(paymentDb, (payC) =>
            provisionClusterGovernance({
              maintenanceClient: unlockClient,
              targets: [{ client: payC, service: 'payment', expectedDatabase: paymentDb }],
              environment: 'ci-isolated',
              capability: ctx,
            }),
          );
        } catch (err) {
          unlockErr = err;
        }
        assert.ok(unlockErr);
        assert.equal(unlockErr.code, 'GOV_COORDINATOR_UNLOCK_FAILED');
        assert.equal(unlockErr.recovery.outcomeState, 'PROVISIONING_COMMITTED_UNLOCK_FAILED');
        assert.deepEqual(unlockErr.recovery.committedTargets, [
          { service: 'payment', database: paymentDb },
        ]);
        assert.equal(unlockErr.recovery.connectionTainted, true);
        assert.equal(isConnectionTainted(unlockClient), true);

        // Tainted connection must NOT be artificially returned to usable state
        await assert.rejects(
          () =>
            hardenMaintenanceDatabase(unlockClient, {
              expectedDatabase: 'postgres',
              environment: 'ci-isolated',
              capability: ctx,
              explicitPostgresPolicy: true,
            }),
          { code: 'GOV_UNSAFE_CONNECTION' },
        );
      } finally {
        await unlockClient.end().catch(() => {});
      }
    });

    it('enforces owned-cluster shutdown verification & fault-injection cleanup safety (H02) + client cleanup (M02)', async () => {
      // 1. Pinned fixture validation (M05)
      const badPkgPath = path.join(os.tmpdir(), `gov1-bad-pkg-${randomUUID().slice(0, 8)}.json`);
      await fs.writeFile(
        badPkgPath,
        JSON.stringify({ dependencies: { 'embedded-postgres': 'latest' } }),
        'utf8',
      );
      const prevPkg = process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON;
      try {
        process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = badPkgPath;
        await assert.rejects(() => openDisposableCluster(), { code: 'GOV_INVALID_FIXTURE' });
      } finally {
        process.env.GOV_EPHEMERAL_PG_PACKAGE_JSON = prevPkg;
        await fs.rm(badPkgPath, { force: true }).catch(() => {});
      }

      // 2. Partial initialization failure cleans up temp directory
      let capturedDirInit;
      await assert.rejects(
        () =>
          openDisposableCluster({
            _faultHooks: {
              start: async (realStart) => {
                await realStart();
                throw new GovernanceError('GOV_INJECTED_START_FAIL', 'simulated start failure');
              },
              removeDir: async (dir, realRm) => {
                capturedDirInit = dir;
                return realRm();
              },
            },
          }),
        { code: 'GOV_INJECTED_START_FAIL' },
      );
      assert.ok(capturedDirInit);
      await assert.rejects(() => fs.stat(capturedDirInit), { code: 'ENOENT' });

      // 3. Stop timeout & stop failure MUST NOT delete data directory; preserves recovery info without credentials
      let stopFaultMode = 'timeout';
      let capturedRealStop;
      let rmCalledOnFailedStop = false;
      const clusterFault = await openDisposableCluster({
        _faultHooks: {
          stopTimeoutMs: 60,
          stop: async (realStop) => {
            capturedRealStop = realStop;
            if (stopFaultMode === 'timeout') {
              return new Promise(() => {}); // hangs past timeout
            }
            if (stopFaultMode === 'reject') {
              throw new Error('injected stop error');
            }
            return realStop();
          },
          removeDir: async (_dir, realRm) => {
            rmCalledOnFailedStop = true;
            return realRm();
          },
        },
      });
      const faultInv = clusterFault.getTrackedInventory();
      try {
        // M02: connect() failure and callback failure both release client cleanly (activeClientCount === 0)
        await assert.rejects(() => clusterFault.withAdmin('missing_db_m02', async () => {}), {
          code: '3D000',
        });
        assert.equal(clusterFault.activeClientCount, 0);

        await assert.rejects(
          () =>
            clusterFault.withAdmin('postgres', async () => {
              assert.equal(clusterFault.activeClientCount, 1);
              throw new Error('callback exploded');
            }),
          { message: 'callback exploded' },
        );
        assert.equal(clusterFault.activeClientCount, 0);

        // close() with stop timeout rejects GOV_CLEANUP_FAILED and PRESERVES clusterDir
        let closeErr;
        try {
          await clusterFault.close();
        } catch (err) {
          closeErr = err;
        }
        assert.ok(closeErr);
        assert.equal(closeErr.code, 'GOV_CLEANUP_FAILED');
        assert.equal(closeErr.recovery.processStoppedConfirmed, false);
        assert.equal(closeErr.recovery.directoryRemoved, false);
        assert.equal(rmCalledOnFailedStop, false);
        assert.ok(!closeErr.message.includes('postgresql://'));
        const dirStat = await fs.stat(faultInv.clusterDir);
        assert.equal(dirStat.isDirectory(), true);
      } finally {
        // Test cleanup obeys the same safe stop-confirm-before-rm rule.
        if (capturedRealStop) {
          await capturedRealStop();
          const exitState = await inspectProcessState({
            pid: faultInv.serverPid,
            epProcess: null,
            startAttempted: true,
            clusterDir: faultInv.clusterDir,
          });
          assert.equal(exitState, 'exited');
          await fs.rm(faultInv.clusterDir, { recursive: true, force: true });
        }
      }

      // 3b. Failed initialise & rejected stop preserve safety invariants
      let rejectedRmCalled = false;
      let rejectedRealStop;
      const clusterRejectStop = await openDisposableCluster({
        _faultHooks: {
          stop: async (realStop) => {
            rejectedRealStop = realStop;
            throw new Error('EPERM simulated stop failure');
          },
          removeDir: async (_dir, realRm) => {
            rejectedRmCalled = true;
            return realRm();
          },
        },
      });
      const rejectInv = clusterRejectStop.getTrackedInventory();
      try {
        await assert.rejects(() => clusterRejectStop.close(), { code: 'GOV_CLEANUP_FAILED' });
        assert.equal(rejectedRmCalled, false);
        assert.equal((await fs.stat(rejectInv.clusterDir)).isDirectory(), true);
      } finally {
        if (rejectedRealStop) {
          await rejectedRealStop();
          const exitState = await inspectProcessState({
            pid: rejectInv.serverPid,
            epProcess: null,
            startAttempted: true,
            clusterDir: rejectInv.clusterDir,
          });
          assert.equal(exitState, 'exited');
          await fs.rm(rejectInv.clusterDir, { recursive: true, force: true });
        }
      }

      // 4. Failed removeDir surfaces GOV_CLEANUP_FAILED + concurrent close() is idempotent (1 stop, 1 rm)
      let stopCount = 0;
      let rmCount = 0;
      let failRmOnce = true;
      const clusterConcurrent = await openDisposableCluster({
        _faultHooks: {
          stop: async (realStop) => {
            stopCount += 1;
            return realStop();
          },
          removeDir: async (dir, realRm) => {
            rmCount += 1;
            if (failRmOnce) {
              failRmOnce = false;
              throw new Error('EBUSY simulated');
            }
            return realRm(dir);
          },
        },
      });
      const concInv = clusterConcurrent.getTrackedInventory();
      try {
        const results = await Promise.allSettled([
          clusterConcurrent.close(),
          clusterConcurrent.close(),
          clusterConcurrent.close(),
        ]);
        assert.equal(stopCount, 1, 'concurrent close() must invoke stop() only once');
        assert.equal(rmCount, 1, 'concurrent close() must invoke removeDir() only once');
        for (const r of results) {
          assert.equal(r.status, 'rejected');
          assert.equal(r.reason.code, 'GOV_CLEANUP_FAILED');
          assert.equal(r.reason.recovery.processStoppedConfirmed, true);
          assert.equal(r.reason.recovery.directoryRemoved, false);
        }
      } finally {
        await fs.rm(concInv.clusterDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it('enforces capability boundaries (H03), trusted-DBA-only extension ownership (M01) & exact postconditions (M03)', async () => {
      // 1. H03: Capability limited to [coreDb] (no postgres maintenance, no paymentDb) cannot harden maintenance or target paymentDb
      const limitedCap = cluster.issueCapability([coreDb]);
      await cluster.withAdmin('postgres', async (maint) => {
        await assert.rejects(
          () =>
            hardenMaintenanceDatabase(maint, {
              expectedDatabase: 'postgres',
              environment: 'ci-isolated',
              capability: limitedCap,
              explicitPostgresPolicy: true,
            }),
          { code: 'GOV_UNAUTHORIZED_DB' },
        );
        await cluster.withAdmin(paymentDb, async (payC) => {
          const before = await captureCatalogState(payC);
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [{ client: payC, service: 'payment', expectedDatabase: paymentDb }],
                environment: 'ci-isolated',
                capability: limitedCap,
              }),
            { code: 'GOV_UNAUTHORIZED_DB' },
          );
          assert.deepEqual(await captureCatalogState(payC), before);
        });
      });

      // 2. M01: Extension owned by ANOTHER superuser (not verified harness DBA) must fail closed in preflight and postcondition
      const otherSuper = `other_super_${suffix}`;
      await cluster.withAdmin('postgres', async (admin) => {
        await admin.query(`CREATE ROLE ${quoteIdent(otherSuper)} SUPERUSER LOGIN`);
        cluster.trackRole(otherSuper);
      });
      await cluster.withAdmin(noExtDb, async (c) => {
        await c.query(`SET ROLE ${quoteIdent(otherSuper)}`);
        await c.query(btreeSql);
        await c.query('RESET ROLE');
        const before = await captureCatalogState(c);
        try {
          await assert.rejects(() => provisionSingleViaCoordinator(noExtDb, 'core'), {
            code: 'GOV_EXTENSION_OWNER_DRIFT',
          });
          assert.deepEqual(await captureCatalogState(c), before);
        } finally {
          await c.query('DROP EXTENSION IF EXISTS btree_gist');
        }
      });

      // 3. M03: Exact pre-commit security postconditions check every attribute, edge, ACL, default ACL & extension
      const cleanSnap = await cluster.withAdmin(coreDb, (c) =>
        inspectDatabaseGovernance(c, {
          service: 'core',
          expectedDatabase: coreDb,
          syntheticDevPairs: [{ groupRole: devGroup, loginRole: devLogin }],
        }),
      );
      const profile = SERVICE_PROFILES.core;
      const devPairs = [{ groupRole: devGroup, loginRole: devLogin }];
      // Clean snapshot must pass exact validation
      assertSnapshotPostconditions(cleanSnap, profile, devPairs, true, cluster.dbaUser);

      // Mutated snapshots must reject (extra membership, wrong option, role drift, DB grant option, dev meta access, wrong ext owner)
      const withExtraEdge = structuredClone(cleanSnap);
      withExtraEdge.memberships.push({
        role_name: 'cb_core_owner',
        member_name: 'cb_core_app',
        inherit_option: true,
        set_option: true,
        admin_option: false,
      });
      assert.throws(
        () => assertSnapshotPostconditions(withExtraEdge, profile, devPairs, true, cluster.dbaUser),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withWrongRoleAttr = structuredClone(cleanSnap);
      withWrongRoleAttr.roles.find((r) => r.rolname === 'cb_core_migrator').rolinherit = true;
      assert.throws(
        () =>
          assertSnapshotPostconditions(withWrongRoleAttr, profile, devPairs, true, cluster.dbaUser),
        { code: 'GOV_ROLE_DRIFT' },
      );

      const withExtOwnerMismatch = structuredClone(cleanSnap);
      withExtOwnerMismatch.extensions[0].owner_name = otherSuper;
      assert.throws(
        () =>
          assertSnapshotPostconditions(
            withExtOwnerMismatch,
            profile,
            devPairs,
            true,
            cluster.dbaUser,
          ),
        { code: 'GOV_EXTENSION_OWNER_DRIFT' },
      );

      // [SYNTHETIC SNAPSHOT MUTATION] Expanded Round 4 postcondition checks (M03)
      const withDbGrantOption = structuredClone(cleanSnap);
      withDbGrantOption.database.acl_entries = [`${profile.appRole}:CONNECT:true`];
      assert.throws(
        () =>
          assertSnapshotPostconditions(withDbGrantOption, profile, devPairs, true, cluster.dbaUser),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withMetaAclDrift = structuredClone(cleanSnap);
      withMetaAclDrift.schemas
        .find((s) => s.schema_name === 'migration_meta')
        .acl_entries.push(`${profile.appRole}:USAGE:false`);
      assert.throws(
        () =>
          assertSnapshotPostconditions(withMetaAclDrift, profile, devPairs, true, cluster.dbaUser),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withDevPrivilegeEscalation = structuredClone(cleanSnap);
      withDevPrivilegeEscalation.devPrivileges[0].meta_usage = true;
      assert.throws(
        () =>
          assertSnapshotPostconditions(
            withDevPrivilegeEscalation,
            profile,
            devPairs,
            true,
            cluster.dbaUser,
          ),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withAdminMembershipOption = structuredClone(cleanSnap);
      withAdminMembershipOption.memberships.find(
        (m) => m.member_name === profile.migratorRole,
      ).admin_option = true;
      assert.throws(
        () =>
          assertSnapshotPostconditions(
            withAdminMembershipOption,
            profile,
            devPairs,
            true,
            cluster.dbaUser,
          ),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withPublicDefaultAclDrift = structuredClone(cleanSnap);
      withPublicDefaultAclDrift.defaultAclEntries.push({
        for_role: profile.ownerRole,
        schema_scope: 'public',
        obj_type: 'r',
        grantee: profile.appRole,
        privilege_type: 'SELECT',
        is_grantable: false,
      });
      assert.throws(
        () =>
          assertSnapshotPostconditions(
            withPublicDefaultAclDrift,
            profile,
            devPairs,
            true,
            cluster.dbaUser,
          ),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );

      const withGlobalDefaultAclDrift = structuredClone(cleanSnap);
      const globalFnEntry = withGlobalDefaultAclDrift.defaultAcls.find(
        (d) => d.schema_scope === '<global>' && d.object_type === 'f',
      );
      globalFnEntry.acl = [
        `=X/${profile.ownerRole}`,
        `${profile.ownerRole}=X/${profile.ownerRole}`,
      ];
      assert.throws(
        () =>
          assertSnapshotPostconditions(
            withGlobalDefaultAclDrift,
            profile,
            devPairs,
            true,
            cluster.dbaUser,
          ),
        { code: 'GOV_POSTCONDITION_FAILED' },
      );
    });

    it('enforces Round 4 transaction ownership/truthful recovery (GOV1-R4-H01) & coordinator lock uncertainty (M03)', async () => {
      // 1. Caller-owned active transaction MUST be rejected WITHOUT committing or rolling back caller transaction
      const callerClient = new Client({
        connectionString: cluster.urlFor(paymentDb),
        connectionTimeoutMillis: 5000,
      });
      callerClient.on('error', () => {});
      await callerClient.connect();
      try {
        await callerClient.query('BEGIN');
        await callerClient.query('CREATE TEMP TABLE gov1_caller_tx_keep(val integer)');
        await callerClient.query('INSERT INTO gov1_caller_tx_keep(val) VALUES (42)');

        let callerErr;
        try {
          await cluster.withAdmin('postgres', (maint) =>
            provisionDatabaseGovernance(callerClient, {
              maintenanceClient: maint,
              service: 'payment',
              expectedDatabase: paymentDb,
              environment: 'ci-isolated',
              capability: ctx,
            }),
          );
        } catch (err) {
          callerErr = err;
        }
        assert.ok(callerErr);
        assert.equal(callerErr.code, 'GOV_CALLER_TRANSACTION_ACTIVE');
        assert.equal(callerErr.txOutcome, 'PRE_BEGIN_REJECTED');
        assert.equal(callerErr.dbLocalRolledBack, false);
        assert.equal(isConnectionTainted(callerClient), true);

        // Caller's open transaction MUST still be intact with uncommitted temp table row
        const { rows } = await callerClient.query('SELECT val FROM gov1_caller_tx_keep');
        assert.deepEqual(rows, [{ val: 42 }]);
        await callerClient.query('ROLLBACK');
      } finally {
        await callerClient.end().catch(() => {});
      }

      // 2. BEGIN failure rejects with BEGIN_FAILED, dbLocalRolledBack: false, and taints connection
      const beginFailClient = new Client({
        connectionString: cluster.urlFor(paymentDb),
        connectionTimeoutMillis: 5000,
      });
      beginFailClient.on('error', () => {});
      await beginFailClient.connect();
      try {
        const origQuery = beginFailClient.query.bind(beginFailClient);
        let rollbackSeen = false;
        beginFailClient.query = async (sql, params) => {
          if (sql === 'BEGIN') {
            throw new Error('simulated BEGIN socket drop');
          }
          if (sql === 'ROLLBACK') {
            rollbackSeen = true;
          }
          return origQuery(sql, params);
        };

        let beginErr;
        try {
          await cluster.withAdmin('postgres', (maint) =>
            provisionDatabaseGovernance(beginFailClient, {
              maintenanceClient: maint,
              service: 'payment',
              expectedDatabase: paymentDb,
              environment: 'ci-isolated',
              capability: ctx,
            }),
          );
        } catch (err) {
          beginErr = err;
        }
        assert.ok(beginErr);
        assert.equal(beginErr.txOutcome, 'BEGIN_FAILED');
        assert.equal(beginErr.dbLocalRolledBack, false);
        assert.equal(rollbackSeen, false);
        assert.equal(isConnectionTainted(beginFailClient), true);
      } finally {
        await beginFailClient.end().catch(() => {});
      }

      // 3. ROLLBACK failure on second target preserves completedTargets & sets dbLocalRolledBack: false
      const rollbackFailDb = `gov1_payment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await cluster.createDatabase(rollbackFailDb);
      const rbCap = cluster.issueCapability([notificationDb, rollbackFailDb]);
      const rbFailClient = new Client({
        connectionString: cluster.urlFor(rollbackFailDb),
        connectionTimeoutMillis: 5000,
      });
      rbFailClient.on('error', () => {});
      await rbFailClient.connect();
      try {
        await rbFailClient.query('CREATE TABLE public.force_non_fresh(id int)');
        const origQuery = rbFailClient.query.bind(rbFailClient);
        let rollbackCount = 0;
        rbFailClient.query = async (sql, params) => {
          if (sql === 'ROLLBACK') {
            rollbackCount += 1;
            if (rollbackCount >= 1) {
              throw new Error('simulated ROLLBACK wire failure');
            }
          }
          return origQuery(sql, params);
        };

        // Fail inside Phase A preflight rollback itself -> never claims dbLocalRolledBack: true
        let rbErr;
        try {
          await cluster.withAdmin('postgres', (maint) =>
            provisionDatabaseGovernance(rbFailClient, {
              maintenanceClient: maint,
              service: 'payment',
              expectedDatabase: rollbackFailDb,
              environment: 'ci-isolated',
              capability: rbCap,
            }),
          );
        } catch (err) {
          rbErr = err;
        }
        assert.ok(rbErr);
        assert.equal(rbErr.txOutcome, 'ROLLBACK_FAILED_UNKNOWN');
        assert.equal(rbErr.dbLocalRolledBack, false);
        assert.equal(isConnectionTainted(rbFailClient), true);

        // Now verify Phase C partial cluster failure with ROLLBACK failure preserves completedTargets + dbLocalRolledBack: false
        await rbFailClient.query('ROLLBACK').catch(() => {});
      } finally {
        await rbFailClient.end().catch(() => {});
      }

      const rbFailClient2 = new Client({
        connectionString: cluster.urlFor(rollbackFailDb),
        connectionTimeoutMillis: 5000,
      });
      rbFailClient2.on('error', () => {});
      await rbFailClient2.connect();
      try {
        // Fresh enough for preflight (`drift` not injected until Phase C write check? Wait: inject error inside Phase C DDL + ROLLBACK fail!)
        const cleanPayRbDb = `gov1_payment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        await cluster.createDatabase(cleanPayRbDb);
        const partialRbCap = cluster.issueCapability([notificationDb, cleanPayRbDb]);
        const partialTargetClient = new Client({
          connectionString: cluster.urlFor(cleanPayRbDb),
          connectionTimeoutMillis: 5000,
        });
        partialTargetClient.on('error', () => {});
        await partialTargetClient.connect();
        try {
          const origQuery = partialTargetClient.query.bind(partialTargetClient);
          let seenBeginCount = 0;
          partialTargetClient.query = async (sql, params) => {
            if (typeof sql === 'string' && sql.includes('CREATE SCHEMA IF NOT EXISTS')) {
              throw new Error('injected DDL failure in Phase C');
            }
            if (sql === 'ROLLBACK') {
              // Phase A preflight rolls back first; let Phase A succeed and fail ROLLBACK in Phase C
              if (seenBeginCount >= 2) {
                throw new Error('simulated Phase C ROLLBACK failure');
              }
            }
            if (sql === 'BEGIN') {
              seenBeginCount += 1;
            }
            return origQuery(sql, params);
          };

          let partialRbErr;
          try {
            await cluster.withAdmin('postgres', (maint) =>
              cluster.withAdmin(notificationDb, (notifClient) =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [
                    {
                      client: notifClient,
                      service: 'notification',
                      expectedDatabase: notificationDb,
                    },
                    {
                      client: partialTargetClient,
                      service: 'payment',
                      expectedDatabase: cleanPayRbDb,
                    },
                  ],
                  environment: 'ci-isolated',
                  capability: partialRbCap,
                }),
              ),
            );
          } catch (err) {
            partialRbErr = err;
          }
          assert.ok(partialRbErr);
          assert.equal(partialRbErr.code, 'GOV_PARTIAL_CLUSTER_FAILURE');
          assert.equal(partialRbErr.recovery.outcomeState, 'ROLLBACK_FAILED_UNKNOWN');
          assert.deepEqual(partialRbErr.recovery.completedTargets, [
            { service: 'notification', database: notificationDb },
          ]);
          assert.equal(partialRbErr.recovery.failedTarget.txOutcome, 'ROLLBACK_FAILED_UNKNOWN');
          assert.equal(partialRbErr.recovery.failedTarget.dbLocalRolledBack, false);
          assert.equal(isConnectionTainted(partialTargetClient), true);
        } finally {
          await partialTargetClient.query('ROLLBACK').catch(() => {});
          await partialTargetClient.end().catch(() => {});
        }
      } finally {
        await rbFailClient2.end().catch(() => {});
      }

      // 4. Lost COMMIT acknowledgement: execute real COMMIT in PG, then lose ack -> COMMIT_OUTCOME_UNKNOWN & taint
      const commitLostDb = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await cluster.createDatabase(commitLostDb);
      const commitCap = cluster.issueCapability([commitLostDb]);
      const commitClient = new Client({
        connectionString: cluster.urlFor(commitLostDb),
        connectionTimeoutMillis: 5000,
      });
      commitClient.on('error', () => {});
      await commitClient.connect();
      try {
        const origQuery = commitClient.query.bind(commitClient);
        let rollbackAfterCommitFail = false;
        let commitFailed = false;
        let realCommitExecuted = false;
        commitClient.query = async (sql, params) => {
          if (sql === 'COMMIT') {
            await origQuery(sql, params);
            realCommitExecuted = true;
            commitFailed = true;
            throw new Error('simulated lost COMMIT acknowledgement');
          }
          if (sql === 'ROLLBACK' && commitFailed) {
            rollbackAfterCommitFail = true;
          }
          return origQuery(sql, params);
        };

        let commitErr;
        try {
          await cluster.withAdmin('postgres', (maint) =>
            provisionDatabaseGovernance(commitClient, {
              maintenanceClient: maint,
              service: 'notification',
              expectedDatabase: commitLostDb,
              environment: 'ci-isolated',
              capability: commitCap,
            }),
          );
        } catch (err) {
          commitErr = err;
        }
        assert.ok(commitErr);
        assert.equal(realCommitExecuted, true);
        assert.equal(commitErr.txOutcome, 'COMMIT_OUTCOME_UNKNOWN');
        assert.equal(commitErr.recovery.outcomeState, 'COMMIT_OUTCOME_UNKNOWN');
        assert.equal(commitErr.recovery.failedTarget.dbLocalRolledBack, false);
        assert.equal(commitErr.recovery.failedTarget.dbLocalCommitted, 'unknown');
        assert.equal(rollbackAfterCommitFail, false);
        assert.equal(isConnectionTainted(commitClient), true);

        // Confirm PostgreSQL actually persisted the committed schemas despite lost ack
        await cluster.withAdmin(commitLostDb, async (verifyClient) => {
          const { rows } = await verifyClient.query(
            "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'migration_meta'",
          );
          assert.equal(rows.length, 1);
        });
      } finally {
        await commitClient.query('ROLLBACK').catch(() => {});
        await commitClient.end().catch(() => {});
      }

      // 5. Coordinator lock lost acknowledgement: execute real pg_try_advisory_lock in PG, then lose ack (GOV1-R4-M03)
      const lockUncertainClient = new Client({
        connectionString: cluster.urlFor('postgres'),
        connectionTimeoutMillis: 5000,
      });
      lockUncertainClient.on('error', () => {});
      await lockUncertainClient.connect();
      try {
        const {
          rows: [{ pid: lockBackendPid }],
        } = await lockUncertainClient.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const origQuery = lockUncertainClient.query.bind(lockUncertainClient);
        let unlockAllCalled = false;
        let realTryLockExecuted = false;
        lockUncertainClient.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_advisory_unlock_all')) {
            unlockAllCalled = true;
          }
          if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
            const realRes = await origQuery(sql, params);
            assert.equal(realRes.rows[0].acquired, true);
            realTryLockExecuted = true;
            throw new Error('simulated wire drop during pg_try_advisory_lock acknowledgement');
          }
          return origQuery(sql, params);
        };

        let lockErr;
        try {
          await hardenMaintenanceDatabase(lockUncertainClient, {
            expectedDatabase: 'postgres',
            environment: 'ci-isolated',
            capability: ctx,
            explicitPostgresPolicy: true,
          });
        } catch (err) {
          lockErr = err;
        }
        assert.ok(lockErr);
        assert.equal(realTryLockExecuted, true);
        assert.equal(lockErr.lockAcquisitionUncertain, true);
        assert.equal(unlockAllCalled, false);
        assert.equal(isConnectionTainted(lockUncertainClient), true);

        // Confirm advisory lock really exists on that backend session before closing tainted client
        await cluster.withAdmin('postgres', async (inspector) => {
          const { rows } = await inspector.query(
            "SELECT count(*)::int AS cnt FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND pid = $1 AND granted",
            [lockBackendPid],
          );
          assert.equal(rows[0].cnt, 1);
        });
      } finally {
        await lockUncertainClient.end().catch(() => {});
      }

      // 6. Aborted caller transaction (25P02) during capability verification on target & maintenance clients
      const abortedTarget = new Client({
        connectionString: cluster.urlFor(paymentDb),
        connectionTimeoutMillis: 5000,
      });
      abortedTarget.on('error', () => {});
      await abortedTarget.connect();
      try {
        await abortedTarget.query('BEGIN');
        await expectSqlFailure(abortedTarget.query('SELECT 1 / 0'), ['22012']);
        let coordinatorLockAttempted = false;
        await cluster.withAdmin('postgres', async (maintSpy) => {
          const origMaintQuery = maintSpy.query.bind(maintSpy);
          maintSpy.query = async (sql, params) => {
            if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
              coordinatorLockAttempted = true;
            }
            return origMaintQuery(sql, params);
          };
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maintSpy,
                targets: [
                  { client: abortedTarget, service: 'payment', expectedDatabase: paymentDb },
                ],
                environment: 'ci-isolated',
                capability: ctx,
              }),
            { code: 'GOV_CALLER_TRANSACTION_ACTIVE', txOutcome: 'PRE_BEGIN_REJECTED' },
          );
        });
        assert.equal(coordinatorLockAttempted, false);
        assert.equal(isConnectionTainted(abortedTarget), true);
        // Aborted caller transaction MUST still be 25P02 (never committed or rolled back)
        await expectSqlFailure(abortedTarget.query('SELECT 1'), ['25P02']);
        await abortedTarget.query('ROLLBACK');
        await cluster.withAdmin('postgres', (maint) =>
          assert.rejects(
            () =>
              provisionDatabaseGovernance(abortedTarget, {
                maintenanceClient: maint,
                service: 'payment',
                expectedDatabase: paymentDb,
                environment: 'ci-isolated',
                capability: ctx,
              }),
            { code: 'GOV_UNSAFE_CONNECTION' },
          ),
        );
      } finally {
        await abortedTarget.end().catch(() => {});
      }

      const abortedMaint = new Client({
        connectionString: cluster.urlFor('postgres'),
        connectionTimeoutMillis: 5000,
      });
      abortedMaint.on('error', () => {});
      await abortedMaint.connect();
      try {
        await abortedMaint.query('BEGIN');
        await expectSqlFailure(abortedMaint.query('SELECT 1 / 0'), ['22012']);
        const origQuery = abortedMaint.query.bind(abortedMaint);
        let lockAttemptedOnAbortedMaint = false;
        abortedMaint.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
            lockAttemptedOnAbortedMaint = true;
          }
          return origQuery(sql, params);
        };
        await cluster.withAdmin(paymentDb, (payC) =>
          assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: abortedMaint,
                targets: [{ client: payC, service: 'payment', expectedDatabase: paymentDb }],
                environment: 'ci-isolated',
                capability: ctx,
              }),
            { code: 'GOV_CALLER_TRANSACTION_ACTIVE', txOutcome: 'PRE_BEGIN_REJECTED' },
          ),
        );
        assert.equal(lockAttemptedOnAbortedMaint, false);
        assert.equal(isConnectionTainted(abortedMaint), true);
        await expectSqlFailure(abortedMaint.query('SELECT 1'), ['25P02']);
        await abortedMaint.query('ROLLBACK');
      } finally {
        await abortedMaint.end().catch(() => {});
      }

      const abortedHardener = new Client({
        connectionString: cluster.urlFor('postgres'),
        connectionTimeoutMillis: 5000,
      });
      abortedHardener.on('error', () => {});
      await abortedHardener.connect();
      try {
        await abortedHardener.query('BEGIN');
        await expectSqlFailure(abortedHardener.query('SELECT 1 / 0'), ['22012']);
        await assert.rejects(
          () =>
            hardenMaintenanceDatabase(abortedHardener, {
              expectedDatabase: 'postgres',
              environment: 'ci-isolated',
              capability: ctx,
              explicitPostgresPolicy: true,
            }),
          { code: 'GOV_CALLER_TRANSACTION_ACTIVE', txOutcome: 'PRE_BEGIN_REJECTED' },
        );
        assert.equal(isConnectionTainted(abortedHardener), true);
        await expectSqlFailure(abortedHardener.query('SELECT 1'), ['25P02']);
        await abortedHardener.query('ROLLBACK');
      } finally {
        await abortedHardener.end().catch(() => {});
      }
    });

    it('enforces mandatory Core btree_gist across direct, cluster & CLI APIs (GOV1-R4-H03)', async () => {
      await cluster.withAdmin('postgres', async (maint) => {
        await cluster.withAdmin(noExtDb, async (noExtClient) => {
          const before = await captureCatalogState(noExtClient);

          await assert.rejects(
            () =>
              provisionDatabaseGovernance(noExtClient, {
                maintenanceClient: maint,
                service: 'core',
                expectedDatabase: noExtDb,
                environment: 'ci-isolated',
                capability: ctx,
                requireExtensions: false,
              }),
            { code: 'GOV_EXTENSION_POLICY_LOCKED' },
          );

          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [
                  {
                    client: noExtClient,
                    service: 'core',
                    expectedDatabase: noExtDb,
                    requireExtensions: false,
                  },
                ],
                environment: 'ci-isolated',
                capability: ctx,
              }),
            { code: 'GOV_EXTENSION_POLICY_LOCKED' },
          );

          await assert.rejects(
            () =>
              runProvisionCli(
                [
                  '--service',
                  'core',
                  '--expected-db',
                  noExtDb,
                  '--confirm-target',
                  noExtDb,
                  '--environment',
                  'ci-isolated',
                  '--skip-extension-check',
                ],
                { capability: ctx, maintenanceClient: maint, targetClient: noExtClient },
              ),
            { code: 'GOV_EXTENSION_POLICY_LOCKED' },
          );

          // Standard call still fails GOV_EXTENSION_MISSING and leaves catalog untouched
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(noExtClient, {
                maintenanceClient: maint,
                service: 'core',
                expectedDatabase: noExtDb,
                environment: 'ci-isolated',
                capability: ctx,
              }),
            { code: 'GOV_EXTENSION_MISSING' },
          );

          assert.deepEqual(await captureCatalogState(noExtClient), before);
        });
      });
    });

    it('enforces Round 4 process-unknown preservation & active-callback shutdown (GOV1-R4-H02 & M02)', async () => {
      // 1. Unknown process identity preserves data directory
      let stopRealForUnknown;
      const clusterUnknown = await openDisposableCluster({
        _faultHooks: {
          stop: async (realStop) => {
            stopRealForUnknown = realStop;
            return realStop();
          },
          inspectProcess: async () => 'unknown',
        },
      });
      const unknownInv = clusterUnknown.getTrackedInventory();
      try {
        let errUnknown;
        try {
          await clusterUnknown.close();
        } catch (err) {
          errUnknown = err;
        }
        assert.ok(errUnknown);
        assert.equal(errUnknown.code, 'GOV_CLEANUP_FAILED');
        assert.equal(errUnknown.recovery.processState, 'unknown');
        assert.equal(errUnknown.recovery.processStoppedConfirmed, false);
        assert.equal(errUnknown.recovery.directoryRemoved, false);
        assert.equal((await fs.stat(unknownInv.clusterDir)).isDirectory(), true);
      } finally {
        if (stopRealForUnknown) {
          await stopRealForUnknown();
          assert.equal(
            await inspectProcessState({
              pid: unknownInv.serverPid,
              epProcess: null,
              startAttempted: true,
              clusterDir: unknownInv.clusterDir,
            }),
            'exited',
          );
          await fs.rm(unknownInv.clusterDir, { recursive: true, force: true });
        }
      }

      // 2. Partial startup before PID confirmed + unknown state preserves clusterDir without credentials
      let cleanupAttemptedDir;
      let startPartialErr;
      try {
        await openDisposableCluster({
          _faultHooks: {
            start: async () => {
              throw new GovernanceError('GOV_PARTIAL_START', 'simulated crash before PID captured');
            },
            removeDir: async (dir, realRm) => {
              cleanupAttemptedDir = dir;
              return realRm();
            },
          },
        });
      } catch (err) {
        startPartialErr = err;
      }
      assert.ok(startPartialErr);
      assert.equal(startPartialErr.code, 'GOV_PARTIAL_START');
      assert.equal(startPartialErr.cleanupError, 'GOV_CLEANUP_FAILED');
      assert.equal(startPartialErr.recovery.processState, 'unknown');
      assert.equal(startPartialErr.recovery.processStoppedConfirmed, false);
      assert.equal(startPartialErr.recovery.directoryRemoved, false);
      assert.equal(cleanupAttemptedDir, undefined);
      assert.ok(!startPartialErr.message.includes('postgresql://'));
      await fs.rm(startPartialErr.recovery.clusterDir, { recursive: true, force: true });

      // 3. Concurrent close() during active withAdmin callback: zero competing client.end() calls (M02)
      let endInvocationCount = 0;
      const endCountsByClient = new WeakMap();
      const clusterActive = await openDisposableCluster({
        _faultHooks: {
          activeCallbackGraceMs: 40,
          endClient: async (client, realEnd) => {
            endInvocationCount += 1;
            endCountsByClient.set(client, (endCountsByClient.get(client) ?? 0) + 1);
            return realEnd();
          },
        },
      });
      let markInCallback;
      const enteredCallback = new Promise((resolve) => {
        markInCallback = resolve;
      });
      const activeTask = clusterActive.withAdmin('postgres', async (c) => {
        markInCallback();
        await c.query('SELECT pg_sleep(5)');
      });
      await enteredCallback;
      const closeDuringActive = clusterActive.close();
      const [taskOutcome, closeOutcome] = await Promise.allSettled([activeTask, closeDuringActive]);
      assert.equal(taskOutcome.status, 'rejected');
      assert.equal(closeOutcome.status, 'fulfilled');
      assert.equal(clusterActive.activeClientCount, 0);
      assert.ok(
        endInvocationCount <= 2,
        `unexpected competing client.end() count: ${endInvocationCount}`,
      );

      // 4. Combined client cleanup error + PG stop error preserves ALL cleanup diagnostics + recovery metadata
      let failClientEnd = false;
      let stopRealCombined;
      let capturedActiveClient;
      const clusterCombined = await openDisposableCluster({
        _faultHooks: {
          activeCallbackGraceMs: 20,
          endClient: async (_client, realEnd) => {
            if (failClientEnd) {
              throw new Error('simulated client end socket hang');
            }
            return realEnd();
          },
          stop: async (realStop) => {
            stopRealCombined = realStop;
            throw new Error('simulated PG stop failure');
          },
        },
      });
      const combinedInv = clusterCombined.getTrackedInventory();
      let markInCombined;
      const enteredCombined = new Promise((resolve) => {
        markInCombined = resolve;
      });
      const danglingTask = clusterCombined.withAdmin('postgres', async (c) => {
        capturedActiveClient = c;
        markInCombined();
        await new Promise((r) => setTimeout(r, 150));
      });
      await enteredCombined;
      failClientEnd = true;
      let combinedCloseErr;
      try {
        await clusterCombined.close();
      } catch (err) {
        combinedCloseErr = err;
      } finally {
        failClientEnd = false;
        await danglingTask.catch(() => {});
        await capturedActiveClient?.end().catch(() => {});
        if (stopRealCombined) {
          await stopRealCombined();
          assert.equal(
            await inspectProcessState({
              pid: combinedInv.serverPid,
              epProcess: null,
              startAttempted: true,
              clusterDir: combinedInv.clusterDir,
            }),
            'exited',
          );
          await fs.rm(combinedInv.clusterDir, { recursive: true, force: true });
        }
      }
      assert.ok(combinedCloseErr);
      assert.equal(combinedCloseErr.code, 'GOV_CLEANUP_FAILED');
      assert.equal(combinedCloseErr.cleanupErrors.length, 2);
      assert.equal(combinedCloseErr.recovery.cleanupErrorCodes.length, 2);
      assert.equal(combinedCloseErr.recovery.remainingActiveClients, 1);
      assert.equal(combinedCloseErr.recovery.processStoppedConfirmed, false);
      assert.equal(combinedCloseErr.recovery.directoryRemoved, false);
      assert.ok(!combinedCloseErr.message.includes('postgresql://'));
    });

    it('enforces synthetic developer TV-pair and service-profile binding on Notification without mutating catalog on rejection (PR #27 TV5)', async () => {
      const notifValidDb = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const notifRejectDb = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      await cluster.createDatabase(notifValidDb);
      await cluster.createDatabase(notifRejectDb);
      const bindCap = cluster.issueCapability([notifValidDb, notifRejectDb]);

      const notifGroupTv5 = `cb_notification_tv5_dev_${suffix}`;
      const notifLoginTv5 = `tv5_dev_${suffix}`;
      const coreGroupTv5 = `cb_core_tv5_dev_${suffix}`;
      const loginTv4Mismatch = `tv4_dev_bind${suffix.slice(0, 8)}`;

      await cluster.withAdmin('postgres', async (admin) => {
        await admin.query(
          `CREATE ROLE ${quoteIdent(notifGroupTv5)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(notifGroupTv5);
        await admin.query(
          `CREATE ROLE ${quoteIdent(notifLoginTv5)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${syntheticPassword}'`,
        );
        cluster.trackRole(notifLoginTv5);
        await admin.query(
          `GRANT ${quoteIdent(notifGroupTv5)} TO ${quoteIdent(notifLoginTv5)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );

        await admin.query(
          `CREATE ROLE ${quoteIdent(coreGroupTv5)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(coreGroupTv5);
        await admin.query(
          `CREATE ROLE ${quoteIdent(loginTv4Mismatch)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(loginTv4Mismatch);
      });

      // 1. Valid Notification binding: cb_notification_tv5_dev_* + tv5_dev_* on notification passes provisioning & inspection
      const validPairs = [{ groupRole: notifGroupTv5, loginRole: notifLoginTv5 }];
      const validResult = await provisionSingleViaCoordinator(
        notifValidDb,
        'notification',
        validPairs,
        { capability: bindCap },
      );
      assert.equal(validResult.service, 'notification');
      assert.equal(validResult.database, notifValidDb);
      const validDevPrivs = validResult.snapshot.devPrivileges.find(
        (d) => d.role_name === notifLoginTv5,
      );
      assert.equal(validDevPrivs.db_connect, true);
      assert.equal(validDevPrivs.public_usage, true);
      assert.equal(validDevPrivs.meta_usage, false);

      await cluster.withAdmin(notifValidDb, async (c) => {
        const inspected = await inspectDatabaseGovernance(c, {
          service: 'notification',
          expectedDatabase: notifValidDb,
          syntheticDevPairs: validPairs,
        });
        assert.equal(inspected.database.database_name, notifValidDb);
      });

      // 2. Wrong TV & Wrong service MUST reject BEFORE coordinator lock/grants and keep PG17 catalog untouched
      await cluster.withAdmin('postgres', async (maint) => {
        const origMaintQuery = maint.query.bind(maint);
        let coordinatorLockCalls = 0;
        maint.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
            coordinatorLockCalls += 1;
          }
          return origMaintQuery(sql, params);
        };

        await cluster.withAdmin(notifRejectDb, async (targetC) => {
          const beforeCatalog = await captureCatalogState(targetC);

          // 2a. Mismatched TV (notification tv5 group + tv4 login)
          const wrongTvPairs = [{ groupRole: notifGroupTv5, loginRole: loginTv4Mismatch }];
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(targetC, {
                maintenanceClient: maint,
                service: 'notification',
                expectedDatabase: notifRejectDb,
                environment: 'ci-isolated',
                capability: bindCap,
                syntheticDevPairs: wrongTvPairs,
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /must belong to the same TV identity/ },
          );
          await assert.rejects(
            () =>
              inspectDatabaseGovernance(targetC, {
                service: 'notification',
                expectedDatabase: notifRejectDb,
                syntheticDevPairs: wrongTvPairs,
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /must belong to the same TV identity/ },
          );

          // 2b. Mismatched service (core tv5 group + tv5 login targeted at notification)
          const wrongServicePairs = [{ groupRole: coreGroupTv5, loginRole: notifLoginTv5 }];
          await assert.rejects(
            () =>
              provisionClusterGovernance({
                maintenanceClient: maint,
                targets: [
                  {
                    client: targetC,
                    service: 'notification',
                    expectedDatabase: notifRejectDb,
                    syntheticDevPairs: wrongServicePairs,
                  },
                ],
                environment: 'ci-isolated',
                capability: bindCap,
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /does not match target service/ },
          );
          await assert.rejects(
            () =>
              inspectDatabaseGovernance(targetC, {
                service: 'notification',
                expectedDatabase: notifRejectDb,
                syntheticDevPairs: wrongServicePairs,
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /does not match target service/ },
          );

          assert.equal(coordinatorLockCalls, 0);
          assert.deepEqual(await captureCatalogState(targetC), beforeCatalog);

          // Confirm zero explicit ACL grants were added to notifRejectDb
          const {
            rows: [dbAclRow],
          } = await targetC.query(
            'SELECT datacl FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()',
          );
          assert.equal(dbAclRow.datacl, null);
        });

        // 2c. Also confirm already-provisioned notifValidDb rejects mismatched service/TV cleanly without granting CONNECT
        await cluster.withAdmin(notifValidDb, async (validC) => {
          const beforeValidCatalog = await captureCatalogState(validC);
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(validC, {
                maintenanceClient: maint,
                service: 'notification',
                expectedDatabase: notifValidDb,
                environment: 'ci-isolated',
                capability: bindCap,
                syntheticDevPairs: [{ groupRole: coreGroupTv5, loginRole: notifLoginTv5 }],
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /does not match target service/ },
          );
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(validC, {
                maintenanceClient: maint,
                service: 'notification',
                expectedDatabase: notifValidDb,
                environment: 'ci-isolated',
                capability: bindCap,
                syntheticDevPairs: [{ groupRole: notifGroupTv5, loginRole: loginTv4Mismatch }],
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /must belong to the same TV identity/ },
          );
          await assert.rejects(
            () =>
              inspectDatabaseGovernance(validC, {
                service: 'notification',
                expectedDatabase: notifValidDb,
                syntheticDevPairs: [{ groupRole: notifGroupTv5, loginRole: loginTv4Mismatch }],
              }),
            { code: 'GOV_INVALID_FIXTURE', message: /must belong to the same TV identity/ },
          );
          assert.equal(coordinatorLockCalls, 0);
          const {
            rows: [validPrivsAfter],
          } = await validC.query(
            `
              SELECT
                pg_catalog.has_database_privilege($1, pg_catalog.current_database(), 'CONNECT') AS core_group_connect,
                pg_catalog.has_database_privilege($2, pg_catalog.current_database(), 'CONNECT') AS wrong_tv_login_connect
            `,
            [coreGroupTv5, loginTv4Mismatch],
          );
          assert.equal(validPrivsAfter.core_group_connect, false);
          assert.equal(validPrivsAfter.wrong_tv_login_connect, false);
          assert.deepEqual(await captureCatalogState(validC), beforeValidCatalog);
        });
      });
    });

    it('enforces full TV/service developer allowlist on PG17 with real SCRAM login checks and preserves membership drift rejection (PR #27 TV5)', async () => {
      const matSuffix = randomUUID().replaceAll('-', '').slice(0, 6);
      const coreAuthDb = `gov1_core_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const payAuthDb = `gov1_payment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const notifAuthDb = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const payRejectDb = `gov1_payment_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const notifRejectDb = `gov1_notification_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const coreRejectDb = `gov1_core_${randomUUID().replaceAll('-', '').slice(0, 12)}`;

      for (const db of [
        coreAuthDb,
        payAuthDb,
        notifAuthDb,
        payRejectDb,
        notifRejectDb,
        coreRejectDb,
      ]) {
        await cluster.createDatabase(db);
      }
      const btreeSql = await fs.readFile(
        new URL('../core/010_btree_gist.sql', import.meta.url),
        'utf8',
      );
      await cluster.withAdmin(coreAuthDb, (c) => c.query(btreeSql));
      await cluster.withAdmin(coreRejectDb, (c) => c.query(btreeSql));

      const authCap = cluster.issueCapability([
        coreAuthDb,
        payAuthDb,
        notifAuthDb,
        payRejectDb,
        notifRejectDb,
        coreRejectDb,
      ]);

      const tvPasswords = new Map();
      const createSynthPair = async (admin, service, tv, tag) => {
        const groupRole = `cb_${service}_${tv}_dev_${tag}`;
        const loginRole = `${tv}_dev_${tag}`;
        const pw = `Synth#${randomUUID()}`;
        await admin.query(
          `CREATE ROLE ${quoteIdent(groupRole)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
        );
        cluster.trackRole(groupRole);
        await admin.query(
          `CREATE ROLE ${quoteIdent(loginRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${pw}'`,
        );
        cluster.trackRole(loginRole);
        await admin.query(
          `GRANT ${quoteIdent(groupRole)} TO ${quoteIdent(loginRole)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );
        tvPasswords.set(loginRole, pw);
        return { groupRole, loginRole };
      };

      const pairs = {};
      await cluster.withAdmin('postgres', async (admin) => {
        // Allowed pairs (service-specific synthetic logins for TV5 to respect GOV.1 single-service drift guard)
        pairs.coreTv2 = await createSynthPair(admin, 'core', 'tv2', `c2${matSuffix}`);
        pairs.coreTv3 = await createSynthPair(admin, 'core', 'tv3', `c3${matSuffix}`);
        pairs.coreTv4 = await createSynthPair(admin, 'core', 'tv4', `c4${matSuffix}`);
        pairs.coreTv5 = await createSynthPair(admin, 'core', 'tv5', `c5${matSuffix}`);
        pairs.payTv5 = await createSynthPair(admin, 'payment', 'tv5', `p5${matSuffix}`);
        pairs.notifTv5 = await createSynthPair(admin, 'notification', 'tv5', `n5${matSuffix}`);

        // Denied pairs across matrix (including TV4 on Payment & Notification per TV5 review)
        pairs.coreTv1 = await createSynthPair(admin, 'core', 'tv1', `c1${matSuffix}`);
        pairs.payTv1 = await createSynthPair(admin, 'payment', 'tv1', `p1${matSuffix}`);
        pairs.payTv2 = await createSynthPair(admin, 'payment', 'tv2', `p2${matSuffix}`);
        pairs.payTv3 = await createSynthPair(admin, 'payment', 'tv3', `p3${matSuffix}`);
        pairs.payTv4 = await createSynthPair(admin, 'payment', 'tv4', `p4${matSuffix}`);
        pairs.notifTv1 = await createSynthPair(admin, 'notification', 'tv1', `n1${matSuffix}`);
        pairs.notifTv2 = await createSynthPair(admin, 'notification', 'tv2', `n2${matSuffix}`);
        pairs.notifTv3 = await createSynthPair(admin, 'notification', 'tv3', `n3${matSuffix}`);
        pairs.notifTv4 = await createSynthPair(admin, 'notification', 'tv4', `n4${matSuffix}`);

        // Pre-revoke PUBLIC CONNECT on reject DBs so real SCRAM login confirms 42501 stays enforced
        for (const rdb of [payRejectDb, notifRejectDb, coreRejectDb]) {
          await admin.query(
            `REVOKE CONNECT, TEMPORARY, CREATE ON DATABASE ${quoteIdent(rdb)} FROM PUBLIC`,
          );
        }
      });

      const verifyRealLogin = async (dbName, loginRole, shouldConnect) => {
        const client = new Client({
          connectionString: cluster.urlFor(dbName, {
            user: loginRole,
            password: tvPasswords.get(loginRole),
          }),
          connectionTimeoutMillis: 5000,
        });
        try {
          await client.connect();
          assert.equal(shouldConnect, true, `Expected ${loginRole} to be denied on ${dbName}`);
          const { rows } = await client.query('SELECT 1 AS ok');
          assert.equal(rows[0].ok, 1);
          await assert.rejects(
            () => client.query('CREATE TABLE public.dev_illegal (id int)'),
            (err) => err.code === '42501',
          );
          const { rows: metaRows } = await client.query(
            'SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname = $1 AND pg_catalog.has_schema_privilege(current_user, nspname, $2)',
            ['migration_meta', 'USAGE'],
          );
          assert.equal(metaRows.length, 0, 'Developer must not have USAGE on migration_meta');
        } catch (err) {
          if (shouldConnect) {
            throw err;
          }
          assert.equal(
            err.code,
            '42501',
            `Expected 42501 for ${loginRole} on ${dbName}, got ${err.code}`,
          );
        } finally {
          await client.end().catch(() => {});
        }
      };

      // 1. Denied matrix MUST reject BEFORE coordinator lock and leave unprovisioned catalogs & ACL unchanged
      const deniedMatrix = [
        ['payment', payRejectDb, pairs.payTv4],
        ['notification', notifRejectDb, pairs.notifTv4],
        ['payment', payRejectDb, pairs.payTv1],
        ['payment', payRejectDb, pairs.payTv2],
        ['payment', payRejectDb, pairs.payTv3],
        ['notification', notifRejectDb, pairs.notifTv1],
        ['notification', notifRejectDb, pairs.notifTv2],
        ['notification', notifRejectDb, pairs.notifTv3],
        ['core', coreRejectDb, pairs.coreTv1],
      ];

      await cluster.withAdmin('postgres', async (maint) => {
        const origMaintQuery = maint.query.bind(maint);
        let coordinatorLockCalls = 0;
        maint.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
            coordinatorLockCalls += 1;
          }
          return origMaintQuery(sql, params);
        };

        for (const [service, dbName, pair] of deniedMatrix) {
          await cluster.withAdmin(dbName, async (targetC) => {
            const beforeCatalog = await captureCatalogState(targetC);
            await assert.rejects(
              () =>
                provisionDatabaseGovernance(targetC, {
                  maintenanceClient: maint,
                  service,
                  expectedDatabase: dbName,
                  environment: 'ci-isolated',
                  capability: authCap,
                  syntheticDevPairs: [pair],
                }),
              { code: 'GOV_UNAUTHORIZED_DEV_SERVICE' },
            );
            await assert.rejects(
              () =>
                provisionClusterGovernance({
                  maintenanceClient: maint,
                  targets: [
                    {
                      client: targetC,
                      service,
                      expectedDatabase: dbName,
                      syntheticDevPairs: [pair],
                    },
                  ],
                  environment: 'ci-isolated',
                  capability: authCap,
                }),
              { code: 'GOV_UNAUTHORIZED_DEV_SERVICE' },
            );
            await assert.rejects(
              () =>
                inspectDatabaseGovernance(targetC, {
                  service,
                  expectedDatabase: dbName,
                  syntheticDevPairs: [pair],
                }),
              { code: 'GOV_UNAUTHORIZED_DEV_SERVICE' },
            );
            assert.deepEqual(await captureCatalogState(targetC), beforeCatalog);
          });
          await verifyRealLogin(dbName, pair.loginRole, false);
        }
        assert.equal(coordinatorLockCalls, 0);
      });

      // 2. Allowed matrix provisions cleanly and real SCRAM logins succeed (TV5 on Core/Payment/Notification; TV2/TV3/TV4 on Core)
      await provisionSingleViaCoordinator(
        coreAuthDb,
        'core',
        [pairs.coreTv2, pairs.coreTv3, pairs.coreTv4, pairs.coreTv5],
        { capability: authCap },
      );
      await provisionSingleViaCoordinator(payAuthDb, 'payment', [pairs.payTv5], {
        capability: authCap,
      });
      await provisionSingleViaCoordinator(notifAuthDb, 'notification', [pairs.notifTv5], {
        capability: authCap,
      });

      for (const pair of [pairs.coreTv2, pairs.coreTv3, pairs.coreTv4, pairs.coreTv5]) {
        await verifyRealLogin(coreAuthDb, pair.loginRole, true);
      }
      await verifyRealLogin(payAuthDb, pairs.payTv5.loginRole, true);
      await verifyRealLogin(notifAuthDb, pairs.notifTv5.loginRole, true);

      // 3. Re-checking denied TV4 on already-provisioned Payment & Notification leaves ACL unchanged and denies login
      await cluster.withAdmin('postgres', async (maint) => {
        const origMaintQuery = maint.query.bind(maint);
        let coordinatorLockCalls = 0;
        maint.query = async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_try_advisory_lock')) {
            coordinatorLockCalls += 1;
          }
          return origMaintQuery(sql, params);
        };

        for (const [service, dbName, pair] of [
          ['payment', payAuthDb, pairs.payTv4],
          ['notification', notifAuthDb, pairs.notifTv4],
          ['core', coreAuthDb, pairs.coreTv1],
        ]) {
          await cluster.withAdmin(dbName, async (targetC) => {
            const before = await captureCatalogState(targetC);
            await assert.rejects(
              () =>
                provisionDatabaseGovernance(targetC, {
                  maintenanceClient: maint,
                  service,
                  expectedDatabase: dbName,
                  environment: 'ci-isolated',
                  capability: authCap,
                  syntheticDevPairs: [pair],
                }),
              { code: 'GOV_UNAUTHORIZED_DEV_SERVICE' },
            );
            await assert.rejects(
              () =>
                inspectDatabaseGovernance(targetC, {
                  service,
                  expectedDatabase: dbName,
                  syntheticDevPairs: [pair],
                }),
              { code: 'GOV_UNAUTHORIZED_DEV_SERVICE' },
            );
            assert.deepEqual(await captureCatalogState(targetC), before);
          });
          await verifyRealLogin(dbName, pair.loginRole, false);
        }
        assert.equal(coordinatorLockCalls, 0);
      });

      // 4. Preserve membership drift rejection when one synthetic login belongs to two service groups
      await cluster.withAdmin('postgres', async (admin) => {
        await admin.query(
          `GRANT ${quoteIdent(pairs.notifTv5.groupRole)} TO ${quoteIdent(pairs.payTv5.loginRole)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );
      });
      await cluster.withAdmin('postgres', async (maint) => {
        await cluster.withAdmin(payAuthDb, async (targetC) => {
          await assert.rejects(
            () =>
              provisionDatabaseGovernance(targetC, {
                maintenanceClient: maint,
                service: 'payment',
                expectedDatabase: payAuthDb,
                environment: 'ci-isolated',
                capability: authCap,
                syntheticDevPairs: [pairs.payTv5],
              }),
            { code: 'GOV_MEMBERSHIP_DRIFT' },
          );
        });
      });
    });
  },
);
