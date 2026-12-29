import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  ACL_OBJECT_MANIFESTS,
  applyGovernedObjectAcls,
  discoverLiveCatalogInventory,
  inspectLiveGovernanceState,
  provisionNotificationRetentionRoleAndRoutines,
  validateDevRolePairsForService,
} from './acl-policy.js';
import { bootstrapDatabaseGovernance } from './compose-bootstrap.js';
import { resolvePostgresTlsConfig } from './credential-config.js';
import { openDisposableCluster } from './disposable-cluster.js';
import { parseInspectCliArgs } from './inspect-cli.js';
import { runGovernedMigrations, runGovernedSeedsByTier } from './migration-runner.js';
import { SERVICE_PROFILES } from './profiles.js';
import { provisionClusterGovernance } from './provision.js';
import { createGovernedRuntimeKnex } from './runtime-client.js';
import { parseSeedCliArgs } from './seed-cli.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

const REQUIRE_PG_TESTS = process.env.GOV_REQUIRE_PG_TESTS === '1';

function fixtureDbName(service, suffix = randomUUID().replaceAll('-', '').slice(0, 12)) {
  return `gov1_${service}_${suffix}`;
}

async function withPgClient(connectionString, fn) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function assertRejectsCode(fn, expectedCode) {
  let caught;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `Expected error with code ${expectedCode}, got none`);
  assert.equal(caught.code, expectedCode);
  return caught;
}

describe('GOV.3 & GOV.4 governance unit tests (TLS, seeds, CLI)', () => {
  it('enforces verify-full TLS in production/shared deployments and blocks ?sslmode downgrade', async () => {
    const prodUrl = 'postgresql://cb_core_app:pw@db.internal:5432/core_db';
    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: prodUrl,
          env: { NODE_ENV: 'production' },
        }),
      (e) => e.code === 'GOV3_MISSING_TLS_ROOT_CERT',
    );
    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: prodUrl,
          env: { NODE_ENV: 'production', DB_SSL_MODE: 'disable' },
        }),
      (e) => e.code === 'GOV3_TLS_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: `${prodUrl}?sslmode=disable`,
          env: { NODE_ENV: 'development' },
        }),
      (e) => e.code === 'GOV2_TLS_DOWNGRADE_FORBIDDEN',
    );

    const pem = '-----BEGIN CERTIFICATE-----\nFAKECERT\n-----END CERTIFICATE-----\n';
    const ok = resolvePostgresTlsConfig({
      rawUrl: prodUrl,
      env: { NODE_ENV: 'production', DB_SSL_MODE: 'verify-full', DB_SSL_ROOT_CERT: pem },
    });
    assert.equal(ok.mode, 'verify-full');
    assert.equal(ok.ssl.rejectUnauthorized, true);

    const tmpFile = path.join(os.tmpdir(), `cinebook-ca-${randomUUID()}.pem`);
    await fs.writeFile(tmpFile, pem, 'utf8');
    try {
      const fromFile = resolvePostgresTlsConfig({
        rawUrl: prodUrl,
        env: { NODE_ENV: 'development', DB_DEPLOYMENT_ENV: 'shared', DB_SSL_ROOT_CERT: tmpFile },
      });
      assert.equal(fromFile.mode, 'verify-full');
    } finally {
      await fs.rm(tmpFile, { force: true });
    }

    // Isolated Docker Compose DB service hostnames only allow plaintext when both local + compose private flags are enabled outside production/shared
    const composeUrl = 'postgresql://cb_core_app:pw@core-db:5432/core_db';
    const composeOk = resolvePostgresTlsConfig({
      rawUrl: composeUrl,
      env: {
        NODE_ENV: 'development',
        DB_GOVERNANCE_MODE: 'governed',
        DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
        DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT: '1',
        DB_SSL_MODE: 'disable',
      },
    });
    assert.equal(composeOk.mode, 'plaintext-isolated-fixture');
    assert.equal(composeOk.ssl, undefined);

    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: composeUrl,
          env: {
            NODE_ENV: 'development',
            DB_GOVERNANCE_MODE: 'governed',
            DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
            DB_SSL_MODE: 'disable',
          },
        }),
      (e) => e.code === 'GOV3_TLS_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: prodUrl,
          env: {
            NODE_ENV: 'development',
            DB_GOVERNANCE_MODE: 'governed',
            DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
            DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT: '1',
            DB_SSL_MODE: 'disable',
          },
        }),
      (e) => e.code === 'GOV3_TLS_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () =>
        resolvePostgresTlsConfig({
          rawUrl: composeUrl,
          env: {
            NODE_ENV: 'production',
            DB_GOVERNANCE_MODE: 'governed',
            DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
            DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT: '1',
            DB_SSL_MODE: 'disable',
          },
        }),
      (e) => e.code === 'GOV3_TLS_DOWNGRADE_FORBIDDEN',
    );
  });

  it('validates seed-cli & inspect-cli strict allowlists without exposing secrets', () => {
    const parsedSeed = parseSeedCliArgs(['--service', 'core', '--tier', 'reference']);
    assert.equal(parsedSeed.service, 'core');
    assert.equal(parsedSeed.tier, 'reference');
    assert.throws(
      () => parseSeedCliArgs(['--service', 'core', '--url', 'postgresql://secret@host:5432/db']),
      (e) => e.code === 'GOV2_CLI_CREDENTIALS_FORBIDDEN',
    );
    const parsedInspect = parseInspectCliArgs([
      '--service',
      'notification',
      '--database',
      'cinebook_notification_test',
      '--check-retention',
    ]);
    assert.equal(parsedInspect.checkRetention, true);
  });

  it('validates exact shared-dev identities tv1_dev..tv5_dev fail-closed without wide patterns', () => {
    const coreTv2 = validateDevRolePairsForService('core', [
      { loginRole: 'tv2_dev', groupRole: 'cb_core_tv2_dev' },
      { loginRole: 'tv5_dev', groupRole: 'cb_core_tv5_dev' },
    ]);
    assert.equal(coreTv2.length, 2);
    assert.equal(coreTv2[0].isSynthetic, false);

    // tv1_dev is explicitly default-denied across all three databases
    assert.throws(
      () =>
        validateDevRolePairsForService('core', [
          { loginRole: 'tv1_dev', groupRole: 'cb_core_tv1_dev' },
        ]),
      (e) => e.code === 'GOV_UNAUTHORIZED_DEV_SERVICE',
    );
    // tv2_dev..tv4_dev are denied on payment and notification
    for (const tv of ['tv2', 'tv3', 'tv4']) {
      assert.throws(
        () =>
          validateDevRolePairsForService('payment', [
            { loginRole: `${tv}_dev`, groupRole: `cb_payment_${tv}_dev` },
          ]),
        (e) => e.code === 'GOV_UNAUTHORIZED_DEV_SERVICE',
      );
    }
    // Overly broad role patterns or mismatched suffixes are rejected
    assert.throws(
      () =>
        validateDevRolePairsForService('core', [
          { loginRole: 'tv2_dev_extra_!bad', groupRole: 'cb_core_tv2_dev_extra_!bad' },
        ]),
      (e) => e.code === 'GOV4_INVALID_DEV_PAIR',
    );
    assert.throws(
      () =>
        validateDevRolePairsForService('core', [
          { loginRole: 'tv2_dev', groupRole: 'cb_core_tv2_dev_suffix' },
        ]),
      (e) => e.code === 'GOV4_INVALID_DEV_PAIR',
    );
  });
});

describe('GOV.3 & GOV.4 disposable PostgreSQL 17 integration & security matrix', () => {
  let cluster;

  before(async () => {
    cluster = await openDisposableCluster();
    if (!cluster && REQUIRE_PG_TESTS) {
      throw new Error(
        'GOV_REQUIRE_PG_TESTS=1 requires GOV_EPHEMERAL_PG_PACKAGE_JSON pointing to exact embedded-postgres@17.12.0-beta.19',
      );
    }
  });

  after(async () => {
    if (cluster) {
      await cluster.close();
    }
  });

  it('verifies full Core/Payment/Notification governed migrations, GOV-D03 reference seeds, GOV-D04 ACLs, GOV-D05 retention routines & GOV1-F04 inspector', async (t) => {
    if (!cluster) {
      if (REQUIRE_PG_TESTS) {
        assert.fail('Disposable PostgreSQL 17 cluster unavailable under GOV_REQUIRE_PG_TESTS=1');
      }
      t.skip('GOV_EPHEMERAL_PG_PACKAGE_JSON not set (unit-only mode)');
      return;
    }

    const coreDbName = fixtureDbName('core');
    const paymentDbName = fixtureDbName('payment');
    const notifDbName = fixtureDbName('notification');

    await cluster.createDatabase(coreDbName);
    await cluster.createDatabase(paymentDbName);
    await cluster.createDatabase(notifDbName);

    const btreeSql = await fs.readFile(
      new URL('../core/010_btree_gist.sql', import.meta.url),
      'utf8',
    );
    await cluster.withAdmin(coreDbName, async (c) => {
      await c.query(btreeSql);
    });

    const coreDevPairs = [{ groupRole: 'cb_core_tv3_dev_abcd', loginRole: 'tv3_dev_abcd' }];
    const notifDevPairs = [
      { groupRole: 'cb_notification_tv5_dev_abcd', loginRole: 'tv5_dev_abcd' },
    ];
    const devPass = `Dev#${randomUUID().replaceAll('-', '')}`;
    await cluster.withAdmin('postgres', async (dba) => {
      for (const pair of [...coreDevPairs, ...notifDevPairs]) {
        await dba.query(`CREATE ROLE "${pair.groupRole}" WITH NOLOGIN INHERIT`);
        await dba.query(
          `CREATE ROLE "${pair.loginRole}" WITH LOGIN INHERIT PASSWORD '${devPass.replaceAll("'", "''")}'`,
        );
        await dba.query(
          `GRANT "${pair.groupRole}" TO "${pair.loginRole}" WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );
      }
    });

    const capability = cluster.issueCapability([coreDbName, paymentDbName, notifDbName]);
    await cluster.withAdmin('postgres', async (maint) => {
      const targetSpecs = [
        { service: 'core', expectedDatabase: coreDbName, syntheticDevPairs: coreDevPairs },
        { service: 'payment', expectedDatabase: paymentDbName },
        {
          service: 'notification',
          expectedDatabase: notifDbName,
          syntheticDevPairs: notifDevPairs,
        },
      ];
      const openTargets = [];
      const dbClients = [];
      try {
        for (const spec of targetSpecs) {
          const client = new Client({ connectionString: cluster.urlFor(spec.expectedDatabase) });
          await client.connect();
          dbClients.push(client);
          openTargets.push({ ...spec, client });
        }
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: openTargets,
          environment: 'ci-isolated',
          capability,
        });
      } finally {
        for (const c of dbClients) {
          await c.end().catch(() => {});
        }
      }
    });

    const urls = {};
    for (const [service, dbName] of [
      ['core', coreDbName],
      ['payment', paymentDbName],
      ['notification', notifDbName],
    ]) {
      const profile = SERVICE_PROFILES[service];
      const migPass = `Mig#${randomUUID()}`;
      const appPass = `App#${randomUUID()}`;
      await cluster.withAdmin('postgres', async (c) => {
        await c.query(
          `ALTER ROLE "${profile.migratorRole}" PASSWORD '${migPass.replaceAll("'", "''")}'`,
        );
        await c.query(
          `ALTER ROLE "${profile.appRole}" PASSWORD '${appPass.replaceAll("'", "''")}'`,
        );
      });
      urls[service] = {
        migrator: `postgresql://${profile.migratorRole}:${encodeURIComponent(migPass)}@127.0.0.1:${cluster.port}/${dbName}`,
        app: `postgresql://${profile.appRole}:${encodeURIComponent(appPass)}@127.0.0.1:${cluster.port}/${dbName}`,
      };
    }

    // Run governed migrations C01..C16, P01..P03, N01..N04 on all 3 DBs
    await runGovernedMigrations({
      service: 'core',
      databaseUrl: urls.core.migrator,
      expectedDatabase: coreDbName,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });
    await runGovernedMigrations({
      service: 'payment',
      databaseUrl: urls.payment.migrator,
      expectedDatabase: paymentDbName,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });
    await runGovernedMigrations({
      service: 'notification',
      databaseUrl: urls.notification.migrator,
      expectedDatabase: notifDbName,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });

    // GOV-D03: demo seed blocked in production; reference seed succeeds idempotently even in production
    await assertRejectsCode(
      () =>
        runGovernedSeedsByTier({
          service: 'core',
          tier: 'demo',
          databaseUrl: urls.core.migrator,
          expectedDatabase: coreDbName,
          env: { NODE_ENV: 'production', DB_GOVERNANCE_MODE: 'governed' },
        }),
      'GOV2_SEED_FORBIDDEN_IN_PRODUCTION',
    );
    const refCoreSeed = await runGovernedSeedsByTier({
      service: 'core',
      tier: 'reference',
      databaseUrl: urls.core.migrator,
      expectedDatabase: coreDbName,
      env: { NODE_ENV: 'development', DB_GOVERNANCE_MODE: 'governed' },
    });
    assert.deepEqual(refCoreSeed.seededTables, ['roles', 'seat_types']);
    await runGovernedSeedsByTier({
      service: 'notification',
      tier: 'reference',
      databaseUrl: urls.notification.migrator,
      expectedDatabase: notifDbName,
      env: { NODE_ENV: 'development', DB_GOVERNANCE_MODE: 'governed' },
    });

    // GOV-D04: apply ACLs on all 3 databases & check live catalog counts (35 Core, 4 Payment, 3 Notification)
    await cluster.withAdmin(coreDbName, async (dba) => {
      const aclRes = await applyGovernedObjectAcls(dba, {
        service: 'core',
        expectedDatabase: coreDbName,
        syntheticDevPairs: coreDevPairs,
      });
      assert.equal(aclRes.classifiedTables, 35);
      const {
        rows: [rights],
      } = await dba.query(`
        SELECT has_column_privilege('cb_core_app', 'public.refund_email_outbox', 'message', 'UPDATE') AS can_clear,
               has_column_privilege('cb_core_app', 'public.refund_email_outbox', 'refund_id', 'UPDATE') AS can_rekey,
               has_table_privilege('cb_core_app', 'public.refund_email_outbox', 'DELETE') AS can_delete
      `);
      assert.deepEqual(rights, { can_clear: true, can_rekey: false, can_delete: false });
      await inspectLiveGovernanceState(dba, {
        service: 'core',
        expectedDatabase: coreDbName,
        syntheticDevPairs: coreDevPairs,
      });
    });

    await cluster.withAdmin(paymentDbName, async (dba) => {
      const aclRes = await applyGovernedObjectAcls(dba, {
        service: 'payment',
        expectedDatabase: paymentDbName,
      });
      assert.equal(aclRes.classifiedTables, 4);
      await inspectLiveGovernanceState(dba, {
        service: 'payment',
        expectedDatabase: paymentDbName,
      });
    });

    const retentionPw = `Ret_${randomUUID().replaceAll('-', '')}`;
    await cluster.withAdmin(notifDbName, async (dba) => {
      await provisionNotificationRetentionRoleAndRoutines(dba, {
        retentionPassword: retentionPw,
        expectedDatabase: notifDbName,
      });
      const aclRes = await applyGovernedObjectAcls(dba, {
        service: 'notification',
        expectedDatabase: notifDbName,
        syntheticDevPairs: notifDevPairs,
      });
      assert.equal(aclRes.classifiedTables, 3);
      await inspectLiveGovernanceState(dba, {
        service: 'notification',
        expectedDatabase: notifDbName,
        syntheticDevPairs: notifDevPairs,
        checkRetention: true,
      });
    });

    // Verify positive runtime DML on cb_core_app & negative TRUNCATE
    const runtimeCoreKnex = createGovernedRuntimeKnex({
      service: 'core',
      databaseUrl: urls.core.app,
      expectedDatabase: coreDbName,
    });
    try {
      const roles = await runtimeCoreKnex('roles').select('code').orderBy('code');
      assert.equal(roles.length, 4);
      await assert.rejects(
        () => runtimeCoreKnex.raw('TRUNCATE TABLE public.roles'),
        /permission denied/,
      );
    } finally {
      await runtimeCoreKnex.destroy();
    }

    // Verify GOV-D05 retention routine isolation + 168h PII anonymization + 30d purge
    const notifAppKnex = createGovernedRuntimeKnex({
      service: 'notification',
      databaseUrl: urls.notification.app,
      expectedDatabase: notifDbName,
    });
    const retentionUrl = `postgresql://cb_notification_retention:${encodeURIComponent(retentionPw)}@127.0.0.1:${cluster.port}/${notifDbName}`;
    try {
      const [{ id: tplId }] = await notifAppKnex('notification_templates').select('id').limit(1);
      const oldTermId = randomUUID();
      const purgeTermId = randomUUID();
      const terminal180hAgo = new Date(Date.now() - 180 * 3600 * 1000);
      const terminal35dAgo = new Date(Date.now() - 35 * 24 * 3600 * 1000);

      await notifAppKnex('notification_messages').insert([
        {
          id: oldTermId,
          template_id: tplId,
          recipient_email: 'guest-pii@example.test',
          recipient_name: 'Sensitive Guest',
          payload_fingerprint: 'a'.repeat(64),
          idempotency_key: `notify:verify-email:${oldTermId}`,
          request_id: randomUUID(),
          status: 'SENT',
          attempt_count: 1,
          next_retry_at: null,
          sent_at: terminal180hAgo,
          terminal_at: terminal180hAgo,
          fingerprint_key_version: 1,
          fingerprint_format_version: 1,
        },
        {
          id: purgeTermId,
          template_id: tplId,
          recipient_email: 'old-guest@example.test',
          recipient_name: 'Purge Guest',
          payload_fingerprint: 'b'.repeat(64),
          idempotency_key: `notify:verify-email:${purgeTermId}`,
          request_id: randomUUID(),
          status: 'SENT',
          attempt_count: 1,
          next_retry_at: null,
          sent_at: terminal35dAgo,
          terminal_at: terminal35dAgo,
          fingerprint_key_version: 1,
          fingerprint_format_version: 1,
        },
      ]);

      await assert.rejects(
        () => notifAppKnex.raw('SELECT public.retention_anonymize_notification_pii(now(), 10)'),
        /permission denied/,
      );

      // Retention role CANNOT query notification_messages directly, CAN execute routines!
      await withPgClient(retentionUrl, async (retClient) => {
        await assert.rejects(
          () => retClient.query('SELECT id FROM public.notification_messages'),
          /permission denied/,
        );
        const nowIso = new Date().toISOString();
        const {
          rows: [anonRes],
        } = await retClient.query(
          'SELECT public.retention_anonymize_notification_pii($1::timestamptz, 10) AS cnt',
          [nowIso],
        );
        assert.equal(anonRes.cnt, 2);

        const {
          rows: [purgeRes],
        } = await retClient.query(
          'SELECT public.retention_purge_expired_notifications($1::timestamptz, 10) AS cnt',
          [nowIso],
        );
        assert.equal(purgeRes.cnt, 1);
      });

      // Verify GOV.4 shared-dev column whitelist isolation on tv5_dev_abcd & tv3_dev_abcd
      const tv5DevUrl = `postgresql://tv5_dev_abcd:${encodeURIComponent(devPass)}@127.0.0.1:${cluster.port}/${notifDbName}`;
      await withPgClient(tv5DevUrl, async (devClient) => {
        const { rows } = await devClient.query(
          'SELECT status, attempt_count FROM public.notification_messages',
        );
        assert.equal(rows.length, 1);
        await assert.rejects(
          () => devClient.query('SELECT recipient_email FROM public.notification_messages'),
          /permission denied/,
        );
      });
      const tv3DevUrl = `postgresql://tv3_dev_abcd:${encodeURIComponent(devPass)}@127.0.0.1:${cluster.port}/${coreDbName}`;
      await withPgClient(tv3DevUrl, async (devClient) => {
        await assert.rejects(
          () => devClient.query('SELECT email FROM public.users'),
          /permission denied/,
        );
      });

      const remaining = await notifAppKnex('notification_messages')
        .where({ id: oldTermId })
        .first('recipient_email', 'recipient_name', 'pii_anonymized_at', 'payload_fingerprint');
      assert.ok(remaining.pii_anonymized_at);
      assert.equal(remaining.recipient_name, '[REDACTED]');
      assert.equal(remaining.payload_fingerprint, 'a'.repeat(64));
    } finally {
      await notifAppKnex.destroy();
    }

    // GOV-D04 / GOV-D07: unclassified table created by owner fails inspectLiveGovernanceState!
    await withPgClient(urls.payment.migrator, async (migClient) => {
      await migClient.query(`SET ROLE ${SERVICE_PROFILES.payment.ownerRole}`);
      await migClient.query('CREATE TABLE public.unexpected_drift_table (id integer PRIMARY KEY)');
    });
    await cluster.withAdmin(paymentDbName, async (dba) => {
      await assertRejectsCode(
        () =>
          inspectLiveGovernanceState(dba, {
            service: 'payment',
            expectedDatabase: paymentDbName,
          }),
        'GOV4_UNCLASSIFIED_CATALOG_OBJECT',
      );
      const inv = await discoverLiveCatalogInventory(dba);
      assert.ok(inv.relations.some((r) => r.object_name === 'unexpected_drift_table'));
    });
  });

  it('bootstraps fresh & repeated databases directly via compose-bootstrap.js with full PUBLIC revocations and shared-dev logins', async (t) => {
    if (!cluster) {
      if (REQUIRE_PG_TESTS) {
        assert.fail('Disposable PostgreSQL 17 cluster unavailable under GOV_REQUIRE_PG_TESTS=1');
      }
      t.skip('GOV_EPHEMERAL_PG_PACKAGE_JSON not set (unit-only mode)');
      return;
    }

    const coreComposeDb = fixtureDbName('core');
    const notifComposeDb = fixtureDbName('notification');
    await cluster.createDatabase(coreComposeDb);
    await cluster.createDatabase(notifComposeDb);

    const migPw = `MigCompose#${randomUUID().replaceAll('-', '')}`;
    const appPw = `AppCompose#${randomUUID().replaceAll('-', '')}`;
    const retPw = `RetCompose#${randomUUID().replaceAll('-', '')}`;
    const devPw = `DevCompose#${randomUUID().replaceAll('-', '')}`;

    const coreDevPairs = [
      { loginRole: 'tv2_dev', groupRole: 'cb_core_tv2_dev', password: devPw },
      { loginRole: 'tv4_dev', groupRole: 'cb_core_tv4_dev', password: devPw },
    ];
    const notifDevPairs = [
      { loginRole: 'tv5_dev', groupRole: 'cb_notification_tv5_dev', password: devPw },
    ];

    // Run compose-bootstrap directly (NOT provisionClusterGovernance) on fresh DBs, then repeat idempotently
    await bootstrapDatabaseGovernance(
      cluster.urlFor(coreComposeDb),
      'core',
      { migrator: migPw, app: appPw },
      { targetDatabase: coreComposeDb, devPairs: coreDevPairs },
    );
    const secondCoreInspect = await bootstrapDatabaseGovernance(
      cluster.urlFor(coreComposeDb),
      'core',
      { migrator: migPw, app: appPw },
      { targetDatabase: coreComposeDb, devPairs: coreDevPairs },
    );
    assert.equal(secondCoreInspect.classifiedRelationCount, 35);

    await bootstrapDatabaseGovernance(
      cluster.urlFor(notifComposeDb),
      'notification',
      { migrator: migPw, app: appPw, retention: retPw },
      { targetDatabase: notifComposeDb, devPairs: notifDevPairs },
    );

    // Real session checks on compose-bootstrapped DBs:
    // 1) Runtime login succeeds for DML, fails CREATE TABLE and fails migration_meta
    const coreAppUrl = `postgresql://cb_core_app:${encodeURIComponent(appPw)}@127.0.0.1:${cluster.port}/${coreComposeDb}`;
    await withPgClient(coreAppUrl, async (appClient) => {
      const { rows } = await appClient.query('SELECT code FROM public.roles ORDER BY code');
      assert.equal(rows.length, 4);
      await assert.rejects(
        () => appClient.query('CREATE TABLE public.bad_ddl (id int)'),
        /permission denied/,
      );
      await assert.rejects(
        () => appClient.query('SELECT * FROM migration_meta.knex_migrations'),
        /permission denied/,
      );
    });

    // 2) Migrator login cannot query public.roles directly before SET ROLE
    const coreMigUrl = `postgresql://cb_core_migrator:${encodeURIComponent(migPw)}@127.0.0.1:${cluster.port}/${coreComposeDb}`;
    await withPgClient(coreMigUrl, async (migClient) => {
      await assert.rejects(
        () => migClient.query('SELECT * FROM public.roles'),
        /permission denied/,
      );
    });

    // 3) Shared-dev login tv4_dev has projection SELECT on bookings, denied sensitive email/users
    const tv4Url = `postgresql://tv4_dev:${encodeURIComponent(devPw)}@127.0.0.1:${cluster.port}/${coreComposeDb}`;
    await withPgClient(tv4Url, async (tv4Client) => {
      await tv4Client.query('SELECT status, total_vnd FROM public.bookings LIMIT 1');
      await assert.rejects(
        () => tv4Client.query('SELECT guest_email FROM public.bookings'),
        /permission denied/,
      );
      await assert.rejects(
        () => tv4Client.query('SELECT email FROM public.users'),
        /permission denied/,
      );
    });

    // 4) Drift detection fails if PUBLIC CONNECT or schema USAGE is accidentally re-granted after compose bootstrap
    await cluster.withAdmin(coreComposeDb, async (dba) => {
      await dba.query(`GRANT USAGE ON SCHEMA public TO PUBLIC`);
      await assertRejectsCode(
        () =>
          inspectLiveGovernanceState(dba, {
            service: 'core',
            expectedDatabase: coreComposeDb,
            syntheticDevPairs: coreDevPairs,
          }),
        'GOV_SCHEMA_ACL_DRIFT',
      );
      await dba.query(`REVOKE USAGE ON SCHEMA public FROM PUBLIC`);
    });
  });

  it('grants DELETE on public.seats only for unused layout replacement while denying DELETE on booking/history/parent tables', () => {
    const coreTables = ACL_OBJECT_MANIFESTS.core.tables;
    assert.deepEqual(coreTables.seats.runtime, ['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    for (const protectedTable of [
      'users',
      'cinema_clusters',
      'cinemas',
      'rooms',
      'showtimes',
      'showtime_seats',
      'seat_holds',
      'bookings',
      'booking_seats',
      'booking_combos',
      'tickets',
      'booking_events',
      'refund_email_outbox',
      'payment_webhook_events',
    ]) {
      assert.equal(
        coreTables[protectedTable].runtime.includes('DELETE'),
        false,
        `runtime must not have DELETE on ${protectedTable}`,
      );
    }
  });
});
