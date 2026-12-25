import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  applyGovernedObjectAcls,
  provisionNotificationRetentionRoleAndRoutines,
} from './acl-policy.js';
import {
  buildPgDumpCommandArgs,
  buildPgRestoreCommandArgs,
  createEncryptedLogicalBackup,
  decryptAndVerifyBackupEnvelope,
  executeIsolatedRestoreDrill,
  parseBackupEncryptionKey,
} from './backup-restore.js';
import {
  runDbSec01VerificationMatrix,
  verifyDeploymentReadinessEnv,
} from './deployment-readiness.js';
import { openDisposableCluster } from './disposable-cluster.js';
import { runGovernedMigrations, runGovernedSeedsByTier } from './migration-runner.js';
import { parseOpsReadinessCliArgs } from './ops-readiness-cli.js';
import { SERVICE_PROFILES } from './profiles.js';
import { provisionClusterGovernance } from './provision.js';
import { createGovernedRuntimeKnex } from './runtime-client.js';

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

describe('GOV.5 unit readiness: backup crypto/commands, deployment env & CLI guards', () => {
  it('validates AES-256-GCM key parsing and safe pg_dump/pg_restore command builders', () => {
    const hexKey = randomBytes(32).toString('hex');
    const b64Key = randomBytes(32).toString('base64');
    assert.equal(parseBackupEncryptionKey(hexKey).length, 32);
    assert.equal(parseBackupEncryptionKey(b64Key).length, 32);
    assert.throws(
      () => parseBackupEncryptionKey('too-short'),
      (e) => e.code === 'GOV5_INVALID_BACKUP_KEY',
    );

    const dumpArgs = buildPgDumpCommandArgs({
      databaseName: 'core_db',
      host: '127.0.0.1',
      port: 5433,
      user: 'tv1_dba',
      outputFile: '/backups/core.dump',
    });
    assert.ok(dumpArgs.includes('--no-owner'));
    assert.ok(dumpArgs.includes('--no-privileges'));

    assert.throws(
      () =>
        buildPgRestoreCommandArgs({
          databaseName: 'core_db',
          host: '127.0.0.1',
          port: 5433,
          user: 'tv1_dba',
          inputFile: '/backups/core.dump',
        }),
      (e) => e.code === 'GOV5_FORBIDDEN_RESTORE_TARGET',
    );
  });

  it('enforces production deployment readiness checks without exposing secrets', async () => {
    const pem = '-----BEGIN CERTIFICATE-----\nFAKECERT\n-----END CERTIFICATE-----\n';
    const keyHex = randomBytes(32).toString('hex');
    const validEnv = {
      NODE_ENV: 'production',
      DB_GOVERNANCE_MODE: 'governed',
      DB_SSL_MODE: 'verify-full',
      DB_SSL_ROOT_CERT: pem,
      CORE_DATABASE_URL: 'postgresql://cb_core_app:SuperSecretApp12345@db.internal:5432/core_db',
      WEB_ORIGIN: 'https://cinebook.example',
      JWT_ACCESS_TTL_SECONDS: '900',
      BCRYPT_COST: '12',
      JWT_ACCESS_PRIVATE_KEY: 'stub-private-pem',
      JWT_ACCESS_PUBLIC_KEY: 'stub-public-pem',
      GOV_BACKUP_ENCRYPTION_KEY: keyHex,
    };

    const ok = verifyDeploymentReadinessEnv({
      service: 'core',
      env: validEnv,
      requireBackupKey: true,
    });
    assert.equal(ok.ready, true);
    assert.equal(ok.tlsMode, 'verify-full');

    const bad = verifyDeploymentReadinessEnv({
      service: 'core',
      env: {
        ...validEnv,
        CORE_MIGRATION_DATABASE_URL:
          'postgresql://cb_core_migrator:MigSecret12345@db.internal:5432/core_db',
        WEB_ORIGIN: 'http://cinebook.example',
        DB_SSL_MODE: 'disable',
      },
      requireBackupKey: true,
    });
    assert.equal(bad.ready, false);
    assert.ok(bad.errors.some((e) => e.includes('GOV2_MIGRATION_URL_EXPOSED_TO_RUNTIME')));
    assert.ok(bad.errors.some((e) => e.includes('https://')));
    assert.equal(bad.errors.join(' ').includes('MigSecret12345'), false);

    assert.throws(
      () =>
        parseOpsReadinessCliArgs([
          '--action',
          'verify-env',
          '--service',
          'core',
          '--key',
          'secret',
        ]),
      (e) => e.code === 'GOV2_CLI_CREDENTIALS_FORBIDDEN',
    );

    assert.throws(
      () => parseOpsReadinessCliArgs(['--action', 'verify-env', '--service', 'core', '--secret-x']),
      (e) => e.code === 'GOV5_CLI_UNKNOWN_FLAG' && !e.message.includes('secret-x'),
    );

    assert.throws(
      () => parseOpsReadinessCliArgs(['--action', 'verify-backup', '--service', 'core']),
      (e) => e.code === 'GOV5_CLI_INVALID_OPTION',
    );
  });

  it('captures sequences, validates envelope/AAD tampering & wrong 32-byte keys, and rejects schema mismatch before TRUNCATE', async () => {
    const validKey = randomBytes(32).toString('hex');
    const wrongKey = randomBytes(32).toString('hex');
    const fakeBackupClient = {
      async query(sql, params) {
        if (sql.includes('current_database()')) return { rows: [{ db: 'core_db' }] };
        if (sql.includes('pg_class') && sql.includes('relkind')) {
          return {
            rows: [
              { schema_name: 'public', object_name: 'roles', relkind: 'r' },
              { schema_name: 'public', object_name: 'audit_seq', relkind: 'S' },
            ],
          };
        }
        if (sql.includes('pg_attribute') && params?.[1] === 'roles') {
          return {
            rows: [{ column_name: 'code', typname: 'text', typcategory: 'S' }],
          };
        }
        if (sql.includes('SELECT * FROM "public"."roles"')) {
          return { rows: [{ code: 'admin' }] };
        }
        if (sql.includes('SELECT last_value, is_called FROM "public"."audit_seq"')) {
          return { rows: [{ last_value: '42', is_called: true }] };
        }
        if (sql.includes('"migration_meta"."knex_migrations_lock"')) {
          return { rows: [{ index: 1, is_locked: 0 }] };
        }
        if (sql.includes('"migration_meta"."knex_migrations"')) {
          return {
            rows: [
              {
                id: 1,
                name: '202612140001_tv1_create_users_and_roles.js',
                batch: 1,
                migration_time: new Date('2026-12-14T00:00:00.000Z'),
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const { envelope } = await createEncryptedLogicalBackup(fakeBackupClient, {
      service: 'core',
      expectedDatabase: 'core_db',
      encryptionKey: validKey,
      keyId: 'unit-k1',
    });

    const verified = decryptAndVerifyBackupEnvelope(envelope, {
      encryptionKey: validKey,
      expectedService: 'core',
    });
    assert.deepEqual(verified.sequences.audit_seq, { lastValue: '42', isCalled: true });
    assert.equal(verified.tables.roles.rows.length, 1);

    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(envelope, {
          encryptionKey: wrongKey,
          expectedService: 'core',
        }),
      'GOV5_BACKUP_TAMPERED',
    );
    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(
          { ...envelope, header: { ...envelope.header, keyId: 'tampered-key' } },
          { encryptionKey: validKey, expectedService: 'core' },
        ),
      'GOV5_BACKUP_TAMPERED',
    );
    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(
          { ...envelope, ivBase64: Buffer.from('short').toString('base64') },
          { encryptionKey: validKey, expectedService: 'core' },
        ),
      'GOV5_INVALID_BACKUP_ENVELOPE',
    );
    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(
          { ...envelope, ciphertextBase64: 12345 },
          { encryptionKey: validKey, expectedService: 'core' },
        ),
      'GOV5_INVALID_BACKUP_ENVELOPE',
    );
    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(
          { ...envelope, header: { ...envelope.header, tableCount: 99 } },
          { encryptionKey: validKey, expectedService: 'core' },
        ),
      'GOV5_BACKUP_TAMPERED',
    );
    await assertRejectsCode(
      () =>
        decryptAndVerifyBackupEnvelope(
          {
            ...envelope,
            authTagBase64: Buffer.alloc(16, 0xff).toString('base64'),
          },
          { encryptionKey: validKey, expectedService: 'core' },
        ),
      'GOV5_BACKUP_TAMPERED',
    );

    const executedSql = [];
    const schemaMismatchAdminClient = {
      async query(sql, params) {
        executedSql.push(sql);
        if (sql.includes('current_database()')) return { rows: [{ db: 'gov5_core_isolated' }] };
        if (sql.includes('pg_attribute') && params?.[1] === 'roles') {
          return { rows: [] };
        }
        return { rows: [] };
      },
    };

    await assertRejectsCode(
      () =>
        executeIsolatedRestoreDrill({
          adminClient: schemaMismatchAdminClient,
          service: 'core',
          targetDatabase: 'gov5_core_isolated',
          envelope,
          encryptionKey: validKey,
          workersOffline: true,
        }),
      'GOV5_RESTORE_SCHEMA_MISMATCH',
    );
    assert.equal(
      executedSql.some((q) => q.includes('TRUNCATE TABLE')),
      false,
      'Schema mismatch must fail before TRUNCATE TABLE',
    );
    assert.equal(
      executedSql.some((q) => q === 'ROLLBACK'),
      true,
    );
  });
});

describe('GOV.5 isolated PostgreSQL 17 encrypted backup/restore drill & live DB-SEC-01 matrix', () => {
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

  it('executes full multi-identity DB-SEC-01 matrix and isolated encrypted restore drill on PG17', async (t) => {
    if (!cluster) {
      if (REQUIRE_PG_TESTS) {
        assert.fail('Disposable PostgreSQL 17 cluster unavailable under GOV_REQUIRE_PG_TESTS=1');
      }
      t.skip('GOV_EPHEMERAL_PG_PACKAGE_JSON not set (unit-only mode)');
      return;
    }

    const coreDb = fixtureDbName('core');
    const payDb = fixtureDbName('payment');
    const notifDb = fixtureDbName('notification');
    const notifRestoreDb = fixtureDbName('notification');

    await cluster.createDatabase(coreDb);
    await cluster.createDatabase(payDb);
    await cluster.createDatabase(notifDb);
    await cluster.createDatabase(notifRestoreDb);

    const btreeSql = await fs.readFile(
      new URL('../core/010_btree_gist.sql', import.meta.url),
      'utf8',
    );
    await cluster.withAdmin(coreDb, async (c) => c.query(btreeSql));

    const coreDevPairs = [{ groupRole: 'cb_core_tv3_dev_sec1', loginRole: 'tv3_dev_sec1' }];
    const notifDevPairs = [
      { groupRole: 'cb_notification_tv5_dev_sec1', loginRole: 'tv5_dev_sec1' },
    ];
    const restoreDevPairs = [
      { groupRole: 'cb_notification_tv5_dev_sec2', loginRole: 'tv5_dev_sec2' },
    ];
    const devPass = `Dev#${randomUUID().replaceAll('-', '')}`;

    await cluster.withAdmin('postgres', async (dba) => {
      for (const pair of [...coreDevPairs, ...notifDevPairs, ...restoreDevPairs]) {
        await dba.query(`CREATE ROLE "${pair.groupRole}" WITH NOLOGIN INHERIT`);
        await dba.query(
          `CREATE ROLE "${pair.loginRole}" WITH LOGIN INHERIT PASSWORD '${devPass.replaceAll("'", "''")}'`,
        );
        await dba.query(
          `GRANT "${pair.groupRole}" TO "${pair.loginRole}" WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
        );
      }
    });

    const capability = cluster.issueCapability([coreDb, payDb, notifDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const specs = [
        { service: 'core', expectedDatabase: coreDb, syntheticDevPairs: coreDevPairs },
        { service: 'payment', expectedDatabase: payDb },
        { service: 'notification', expectedDatabase: notifDb, syntheticDevPairs: notifDevPairs },
      ];
      const clients = [];
      const targets = [];
      try {
        for (const s of specs) {
          const c = new Client({ connectionString: cluster.urlFor(s.expectedDatabase) });
          await c.connect();
          clients.push(c);
          targets.push({ ...s, client: c });
        }
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets,
          environment: 'ci-isolated',
          capability,
        });
      } finally {
        for (const c of clients) {
          await c.end().catch(() => {});
        }
      }
    });

    const restoreCap = cluster.issueCapability([notifRestoreDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const restoreClient = new Client({ connectionString: cluster.urlFor(notifRestoreDb) });
      await restoreClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [
            {
              service: 'notification',
              expectedDatabase: notifRestoreDb,
              syntheticDevPairs: restoreDevPairs,
              client: restoreClient,
            },
          ],
          environment: 'ci-isolated',
          capability: restoreCap,
        });
      } finally {
        await restoreClient.end().catch(() => {});
      }
    });

    const urls = {};
    for (const [service, dbName] of [
      ['core', coreDb],
      ['payment', payDb],
      ['notification', notifDb],
    ]) {
      const profile = SERVICE_PROFILES[service];
      const migPw = `Mig#${randomUUID()}`;
      const appPw = `App#${randomUUID()}`;
      await cluster.withAdmin('postgres', async (dba) => {
        await dba.query(
          `ALTER ROLE "${profile.migratorRole}" PASSWORD '${migPw.replaceAll("'", "''")}'`,
        );
        await dba.query(
          `ALTER ROLE "${profile.appRole}" PASSWORD '${appPw.replaceAll("'", "''")}'`,
        );
      });
      urls[service] = {
        migrator: `postgresql://${profile.migratorRole}:${encodeURIComponent(migPw)}@127.0.0.1:${cluster.port}/${dbName}`,
        app: `postgresql://${profile.appRole}:${encodeURIComponent(appPw)}@127.0.0.1:${cluster.port}/${dbName}`,
      };
    }

    await runGovernedMigrations({
      service: 'core',
      databaseUrl: urls.core.migrator,
      expectedDatabase: coreDb,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });
    await runGovernedMigrations({
      service: 'payment',
      databaseUrl: urls.payment.migrator,
      expectedDatabase: payDb,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });
    await runGovernedMigrations({
      service: 'notification',
      databaseUrl: urls.notification.migrator,
      expectedDatabase: notifDb,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });

    // Migrate isolated restore target before schema-matched logical restore
    const notifRestoreMig = urls.notification.migrator.replace(`/${notifDb}`, `/${notifRestoreDb}`);
    await runGovernedMigrations({
      service: 'notification',
      databaseUrl: notifRestoreMig,
      expectedDatabase: notifRestoreDb,
      action: 'latest',
      env: { NODE_ENV: 'test', DB_GOVERNANCE_MODE: 'governed' },
    });

    await runGovernedSeedsByTier({
      service: 'core',
      tier: 'reference',
      databaseUrl: urls.core.migrator,
      expectedDatabase: coreDb,
      env: {
        NODE_ENV: 'development',
        DB_GOVERNANCE_MODE: 'governed',
        DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
      },
    });
    await runGovernedSeedsByTier({
      service: 'notification',
      tier: 'reference',
      databaseUrl: urls.notification.migrator,
      expectedDatabase: notifDb,
      env: {
        NODE_ENV: 'development',
        DB_GOVERNANCE_MODE: 'governed',
        DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
      },
    });

    const retentionPw = `Ret_${randomUUID().replaceAll('-', '')}`;
    await cluster.withAdmin(coreDb, (dba) =>
      applyGovernedObjectAcls(dba, {
        service: 'core',
        expectedDatabase: coreDb,
        syntheticDevPairs: coreDevPairs,
      }),
    );
    await cluster.withAdmin(payDb, (dba) =>
      applyGovernedObjectAcls(dba, { service: 'payment', expectedDatabase: payDb }),
    );
    await cluster.withAdmin(notifDb, async (dba) => {
      await provisionNotificationRetentionRoleAndRoutines(dba, {
        retentionPassword: retentionPw,
        expectedDatabase: notifDb,
      });
      await applyGovernedObjectAcls(dba, {
        service: 'notification',
        expectedDatabase: notifDb,
        syntheticDevPairs: notifDevPairs,
      });
    });

    // Also grant CONNECT on notifRestoreDb to cb_notification_retention before provisioning routines there
    await cluster.withAdmin(notifRestoreDb, async (dba) => {
      await provisionNotificationRetentionRoleAndRoutines(dba, {
        retentionPassword: retentionPw,
        expectedDatabase: notifRestoreDb,
      });
      await applyGovernedObjectAcls(dba, {
        service: 'notification',
        expectedDatabase: notifRestoreDb,
        syntheticDevPairs: restoreDevPairs,
      });
    });

    const retentionUrl = `postgresql://cb_notification_retention:${encodeURIComponent(retentionPw)}@127.0.0.1:${cluster.port}/${notifDb}`;
    const retentionRestoreUrl = retentionUrl.replace(`/${notifDb}`, `/${notifRestoreDb}`);

    // 1. Run real-login DB-SEC-01 positive & negative privilege matrix
    const secMatrix = await runDbSec01VerificationMatrix({
      withPgClient,
      urls,
      retentionUrl,
      devUrls: {
        coreTv3: `postgresql://tv3_dev_sec1:${encodeURIComponent(devPass)}@127.0.0.1:${cluster.port}/${coreDb}`,
        notifTv5: `postgresql://tv5_dev_sec1:${encodeURIComponent(devPass)}@127.0.0.1:${cluster.port}/${notifDb}`,
      },
    });
    assert.equal(
      secMatrix.allPassed,
      true,
      `Failed checks: ${JSON.stringify(secMatrix.failedChecks)}`,
    );
    assert.ok(secMatrix.totalChecks >= 25);

    // 2. Seed overdue Day-7 / Day-30 notification messages, encrypt backup, verify tamper fail, then restore drill
    const notifApp = createGovernedRuntimeKnex({
      service: 'notification',
      databaseUrl: urls.notification.app,
      expectedDatabase: notifDb,
    });
    const backupKey = randomBytes(32).toString('hex');
    let backupBundle;
    const oldTermId = randomUUID();
    const purgeTermId = randomUUID();
    try {
      const [{ id: tplId }] = await notifApp('notification_templates').select('id').limit(1);
      const t180hAgo = new Date(Date.now() - 180 * 3600 * 1000);
      const t35dAgo = new Date(Date.now() - 35 * 24 * 3600 * 1000);
      await notifApp('notification_messages').insert([
        {
          id: oldTermId,
          template_id: tplId,
          recipient_email: 'overdue-anon@example.test',
          recipient_name: 'Overdue Anon',
          payload_fingerprint: 'c'.repeat(64),
          idempotency_key: `notify:verify-email:${oldTermId}`,
          request_id: randomUUID(),
          status: 'SENT',
          attempt_count: 1,
          next_retry_at: null,
          sent_at: t180hAgo,
          terminal_at: t180hAgo,
          created_at: t180hAgo,
          updated_at: t180hAgo,
          fingerprint_key_version: 1,
          fingerprint_format_version: 1,
        },
        {
          id: purgeTermId,
          template_id: tplId,
          recipient_email: 'overdue-purge@example.test',
          recipient_name: 'Overdue Purge',
          payload_fingerprint: 'd'.repeat(64),
          idempotency_key: `notify:verify-email:${purgeTermId}`,
          request_id: randomUUID(),
          status: 'SENT',
          attempt_count: 1,
          next_retry_at: null,
          sent_at: t35dAgo,
          terminal_at: t35dAgo,
          created_at: t35dAgo,
          updated_at: t35dAgo,
          fingerprint_key_version: 1,
          fingerprint_format_version: 1,
        },
      ]);

      backupBundle = await cluster.withAdmin(notifDb, (dba) =>
        createEncryptedLogicalBackup(dba, {
          service: 'notification',
          expectedDatabase: notifDb,
          encryptionKey: backupKey,
          keyId: 'gov5-k1',
        }),
      );
    } finally {
      await notifApp.destroy();
    }

    assert.equal(
      JSON.stringify(backupBundle.envelope).includes('overdue-anon@example.test'),
      false,
    );
    const decryptedCheck = decryptAndVerifyBackupEnvelope(backupBundle.envelope, {
      encryptionKey: backupKey,
      expectedService: 'notification',
    });
    assert.equal(decryptedCheck.tables.notification_messages.rows.length, 2);

    // Tampered ciphertext must fail closed
    const tampered = {
      ...backupBundle.envelope,
      ciphertextBase64: `${backupBundle.envelope.ciphertextBase64.slice(0, -4)}AAAA`,
    };
    assert.throws(
      () =>
        decryptAndVerifyBackupEnvelope(tampered, {
          encryptionKey: backupKey,
          expectedService: 'notification',
        }),
      (e) => e.code === 'GOV5_BACKUP_TAMPERED',
    );

    // Drill must reject workersOffline !== true and reject shared core_db/notification_db
    await cluster.withAdmin(notifRestoreDb, async (dba) => {
      await assertRejectsCode(
        () =>
          executeIsolatedRestoreDrill({
            adminClient: dba,
            service: 'notification',
            targetDatabase: notifRestoreDb,
            envelope: backupBundle.envelope,
            encryptionKey: backupKey,
            workersOffline: false,
          }),
        'GOV5_WORKERS_MUST_BE_OFFLINE',
      );
      await assertRejectsCode(
        () =>
          executeIsolatedRestoreDrill({
            adminClient: dba,
            service: 'notification',
            targetDatabase: 'notification_db',
            envelope: backupBundle.envelope,
            encryptionKey: backupKey,
            workersOffline: true,
          }),
        'GOV5_FORBIDDEN_RESTORE_TARGET',
      );
    });

    // Execute clean isolated restore drill + ACL check + overdue retention catch-up via cb_notification_retention
    const drillSummary = await cluster.withAdmin(notifRestoreDb, async (dba) =>
      withPgClient(retentionRestoreUrl, (retClient) =>
        executeIsolatedRestoreDrill({
          adminClient: dba,
          retentionClient: retClient,
          service: 'notification',
          targetDatabase: notifRestoreDb,
          envelope: backupBundle.envelope,
          encryptionKey: backupKey,
          workersOffline: true,
          syntheticDevPairs: restoreDevPairs,
        }),
      ),
    );

    assert.equal(drillSummary.aclVerified, true);
    assert.equal(drillSummary.retentionAnonymizedCount, 2);
    assert.equal(drillSummary.retentionPurgedCount, 1);

    // Verify restored database now has Day-30 row purged and Day-7 row redacted while preserving fingerprint
    const notifRestoreAppUrl = urls.notification.app.replace(`/${notifDb}`, `/${notifRestoreDb}`);
    const restoredApp = createGovernedRuntimeKnex({
      service: 'notification',
      databaseUrl: notifRestoreAppUrl,
      expectedDatabase: notifRestoreDb,
    });
    try {
      const rows = await restoredApp('notification_messages').select('*');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, oldTermId);
      assert.equal(rows[0].recipient_name, '[REDACTED]');
      assert.equal(rows[0].payload_fingerprint, 'c'.repeat(64));
      assert.ok(rows[0].pii_anonymized_at);
    } finally {
      await restoredApp.destroy();
    }

    // Write manifest snapshot to temp file to verify ops-readiness CLI helper can inspect non-secret outputs if desired
    const tmpEnvelopePath = path.join(os.tmpdir(), `gov5-backup-${randomUUID()}.json`);
    await fs.writeFile(tmpEnvelopePath, JSON.stringify(backupBundle.envelope), 'utf8');
    await fs.rm(tmpEnvelopePath, { force: true });
  });
});
