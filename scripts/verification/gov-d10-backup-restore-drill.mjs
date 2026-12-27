import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { bootstrapDatabaseGovernance } from '../../infra/postgres/governance/compose-bootstrap.js';
import {
  buildPgRestoreCommandArgs,
  createEncryptedLogicalBackup,
  decryptAndVerifyBackupEnvelope,
  executeIsolatedRestoreDrill,
  parseBackupEncryptionKey,
} from '../../infra/postgres/governance/backup-restore.js';
import {
  BUSINESS_SCHEMA,
  SERVICE_PROFILES,
  assertSafeIdentifier,
  quoteIdent,
} from '../../infra/postgres/governance/profiles.js';
import { GovernanceError, sanitizePgError } from '../../infra/postgres/governance/provision.js';

const coreReq = createRequire(new URL('../../services/core-service/package.json', import.meta.url));
const { Client } = coreReq('pg');

function makeMaintenanceUrl(adminUrl) {
  const url = new URL(adminUrl);
  url.pathname = '/postgres';
  return url.toString();
}

function makeTargetUrl(adminUrl, targetDatabase) {
  assertSafeIdentifier(targetDatabase, 'targetDatabase');
  const url = new URL(adminUrl);
  url.pathname = `/${targetDatabase}`;
  return url.toString();
}

function makeRetentionUrl(adminUrl, targetDatabase, retentionPassword) {
  assertSafeIdentifier(targetDatabase, 'targetDatabase');
  const url = new URL(adminUrl);
  url.username = 'cb_notification_retention';
  url.password = retentionPassword;
  url.pathname = `/${targetDatabase}`;
  return url.toString();
}

async function readBusinessTableCounts(client, tableNames) {
  const counts = {};
  for (const tableName of tableNames) {
    assertSafeIdentifier(tableName, 'tableName');
    const {
      rows: [row],
    } = await client.query(
      `SELECT COUNT(*)::integer AS cnt FROM ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(tableName)}`,
    );
    counts[tableName] = row?.cnt ?? 0;
  }
  return counts;
}

export async function runGovD10DrillForService(
  { service, sourceAdminUrl, passwords, encryptionKey, keyId = 'gov-d10-local-k1' },
  { log = console.log } = {},
) {
  const profile = SERVICE_PROFILES[service];
  if (!profile) {
    throw new GovernanceError('GOV_INVALID_OPTION', `Unknown service "${service}"`);
  }
  parseBackupEncryptionKey(encryptionKey);

  const drillSuffix = randomBytes(6).toString('hex');
  const targetDatabase = `gov1_${profile.service}_${drillSuffix}`;
  const maintenanceUrl = makeMaintenanceUrl(sourceAdminUrl);
  const targetAdminUrl = makeTargetUrl(sourceAdminUrl, targetDatabase);

  // Guard: automated restore against live shared DB must be refused
  assert.throws(
    () =>
      buildPgRestoreCommandArgs({
        databaseName: profile.sharedDatabase,
        host: '127.0.0.1',
        port: 5432,
        user: 'dba',
        inputFile: '/tmp/dummy.dump',
      }),
    (err) => err?.code === 'GOV5_FORBIDDEN_RESTORE_TARGET',
  );

  // 1. Read-only repeatable-read encrypted logical backup from live source DB
  const srcClient = new Client({
    connectionString: sourceAdminUrl,
    connectionTimeoutMillis: 10_000,
  });
  await srcClient.connect();
  let backupBundle;
  let sourceCounts = {};
  try {
    backupBundle = await createEncryptedLogicalBackup(srcClient, {
      service: profile.service,
      expectedDatabase: profile.sharedDatabase,
      encryptionKey,
      keyId,
    });
    const payload = decryptAndVerifyBackupEnvelope(backupBundle.envelope, {
      encryptionKey,
      expectedService: profile.service,
    });
    sourceCounts = await readBusinessTableCounts(srcClient, Object.keys(payload.tables).sort());
  } finally {
    await srcClient.end().catch(() => {});
  }

  // 2. Negative tamper test (flip 1 byte of base64 ciphertext payload)
  const rawCipher = Buffer.from(backupBundle.envelope.ciphertextBase64, 'base64');
  if (rawCipher.length > 0) {
    rawCipher[0] ^= 0xff;
  }
  const tamperedEnvelope = {
    ...backupBundle.envelope,
    ciphertextBase64: rawCipher.toString('base64'),
  };
  assert.throws(
    () =>
      decryptAndVerifyBackupEnvelope(tamperedEnvelope, {
        encryptionKey,
        expectedService: profile.service,
      }),
    (err) => err?.code === 'GOV5_BACKUP_TAMPERED',
  );

  // 3. Create isolated drill DB, bootstrap schema/migrations/ACLs, execute restore drill, verify parity
  const maintClient = new Client({
    connectionString: maintenanceUrl,
    connectionTimeoutMillis: 10_000,
  });
  await maintClient.connect();
  try {
    await maintClient.query(`CREATE DATABASE ${quoteIdent(targetDatabase)}`);
  } finally {
    await maintClient.end().catch(() => {});
  }

  try {
    await bootstrapDatabaseGovernance(targetAdminUrl, profile.service, passwords, {
      targetDatabase,
    });

    const targetDbaClient = new Client({
      connectionString: targetAdminUrl,
      connectionTimeoutMillis: 10_000,
    });
    let retentionClient = null;
    await targetDbaClient.connect();
    try {
      if (profile.service === 'notification') {
        const retUrl = makeRetentionUrl(sourceAdminUrl, targetDatabase, passwords.retention);
        retentionClient = new Client({ connectionString: retUrl, connectionTimeoutMillis: 10_000 });
        await retentionClient.connect();
      }

      const restoreSummary = await executeIsolatedRestoreDrill({
        adminClient: targetDbaClient,
        retentionClient,
        service: profile.service,
        targetDatabase,
        envelope: backupBundle.envelope,
        encryptionKey,
        workersOffline: true,
      });

      const restoredCounts = await readBusinessTableCounts(
        targetDbaClient,
        Object.keys(sourceCounts),
      );
      assert.deepEqual(
        restoredCounts,
        sourceCounts,
        `Table row counts mismatch on ${profile.service} after restore drill`,
      );

      const summary = {
        service: profile.service,
        sourceDatabase: profile.sharedDatabase,
        isolatedTargetDatabase: targetDatabase,
        payloadSha256: restoreSummary.payloadSha256,
        envelopeSha256: backupBundle.manifest.envelopeSha256,
        tableCount: restoreSummary.restoredTables,
        restoredRowCount: restoreSummary.restoredRowCount,
        preservedMigrations: restoreSummary.preservedMigrations,
        classifiedRelationCount: restoreSummary.classifiedRelationCount,
        aclVerified: restoreSummary.aclVerified,
        tamperDetected: true,
        sharedRestoreForbiddenGuard: true,
        tableRowParity: true,
      };
      log(JSON.stringify(summary));
      return summary;
    } finally {
      await retentionClient?.end().catch(() => {});
      await targetDbaClient.end().catch(() => {});
    }
  } finally {
    const cleanupClient = new Client({
      connectionString: maintenanceUrl,
      connectionTimeoutMillis: 10_000,
    });
    await cleanupClient.connect();
    try {
      await cleanupClient.query(
        `SELECT pg_catalog.pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE datname = $1 AND pid <> pg_catalog.pg_backend_pid()`,
        [targetDatabase],
      );
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(targetDatabase)}`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  }
}

export async function runAllGovD10Drills(env = process.env) {
  const encryptionKey = env.GOV_BACKUP_ENCRYPTION_KEY?.trim() || randomBytes(32).toString('hex');
  const results = [];
  results.push(
    await runGovD10DrillForService({
      service: 'core',
      sourceAdminUrl: env.COMPOSE_CORE_ADMIN_URL,
      passwords: {
        migrator: env.CB_CORE_MIGRATOR_PASSWORD,
        app: env.CB_CORE_APP_PASSWORD,
      },
      encryptionKey,
    }),
  );
  results.push(
    await runGovD10DrillForService({
      service: 'payment',
      sourceAdminUrl: env.COMPOSE_PAYMENT_ADMIN_URL,
      passwords: {
        migrator: env.CB_PAYMENT_MIGRATOR_PASSWORD,
        app: env.CB_PAYMENT_APP_PASSWORD,
      },
      encryptionKey,
    }),
  );
  results.push(
    await runGovD10DrillForService({
      service: 'notification',
      sourceAdminUrl: env.COMPOSE_NOTIFICATION_ADMIN_URL,
      passwords: {
        migrator: env.CB_NOTIFICATION_MIGRATOR_PASSWORD,
        app: env.CB_NOTIFICATION_APP_PASSWORD,
        retention: env.CB_NOTIFICATION_RETENTION_PASSWORD,
      },
      encryptionKey,
    }),
  );
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runAllGovD10Drills()
    .then((results) => {
      console.log(
        JSON.stringify(
          {
            status: 'GOV_D10_LOCAL_DRILL_PASS',
            timestamp: new Date().toISOString(),
            sourceCheckpoint: {
              gitHead: process.env.GIT_SHA || process.env.GITHUB_SHA || 'docker-runtime',
            },
            runtimeManifest: {
              isolatedTargetPattern: 'gov1_<service>_<12hex>',
              liveSharedDatabasesUntouched: true,
              servicesVerified: results.length,
            },
            results,
          },
          null,
          2,
        ),
      );
    })
    .catch((err) => {
      const safe = sanitizePgError('gov-d10-backup-restore-drill', err);
      console.error(JSON.stringify({ code: safe.code || err?.code, message: safe.message }));
      process.exitCode = 1;
    });
}
