import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  loadConfig as loadCoreConfig,
  loadMigrationConfig as loadCoreMigrationConfig,
} from '../../../services/core-service/src/config/env.js';
import {
  loadConfig as loadPaymentConfig,
  loadMigrationConfig as loadPaymentMigrationConfig,
} from '../../../services/payment-service/src/config/env.js';
import {
  loadConfig as loadNotificationConfig,
  loadMigrationConfig as loadNotificationMigrationConfig,
} from '../../../services/notification-service/src/config/env.js';
import {
  SERVICE_ENV_VARS,
  configureGovernedSessionSettings,
  formatSafeEnvValidationError,
  loadGovernedMigrationConfig,
  loadGovernedRuntimeConfig,
  parseConfiguredSearchPath,
  parseGovernedDatabaseUrl,
  resolveGovernanceMode,
  sanitizeCredentialError,
  verifyGovernedSearchPath,
} from './credential-config.js';
import { openDisposableCluster } from './disposable-cluster.js';
import { parseMigrateCliArgs } from './migrate-cli.js';
import { EventEmitter } from 'node:events';
import {
  MIGRATION_LOCK_NAMESPACE,
  createGovernedMigratorKnex,
  createPinnedSessionPool,
  inspectMigrationLedgerState,
  runGovernedMigrations,
  transferLegacyMigrationLedger,
  verifyAndElevateMigratorConnection,
} from './migration-runner.js';
import { SERVICE_PROFILES } from './profiles.js';
import * as provisionModule from './provision.js';
import {
  GovernanceError,
  hardenMaintenanceDatabase,
  isConnectionBusy,
  isConnectionTainted,
  provisionClusterGovernance,
} from './provision.js';
import { createGovernedRuntimeKnex, verifyRuntimeConnection } from './runtime-client.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');
const knex = coreReq('knex');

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
  assert.ok(caught, `Expected error with code ${expectedCode}, but operation succeeded`);
  assert.equal(
    caught.code,
    expectedCode,
    `Expected code ${expectedCode}, got ${caught.code}: ${caught.message}`,
  );
  return caught;
}

describe('GOV.2 credential separation — unit tests', () => {
  it('enforces zero fallback between runtime and migration URLs across all 3 services', () => {
    const cases = [
      [
        'core',
        'CORE_DATABASE_URL',
        'CORE_MIGRATION_DATABASE_URL',
        'cb_core_app',
        'cb_core_migrator',
        loadCoreMigrationConfig,
      ],
      [
        'payment',
        'PAYMENT_DATABASE_URL',
        'PAYMENT_MIGRATION_DATABASE_URL',
        'cb_payment_app',
        'cb_payment_migrator',
        loadPaymentMigrationConfig,
      ],
      [
        'notification',
        'NOTIFICATION_DATABASE_URL',
        'NOTIFICATION_MIGRATION_DATABASE_URL',
        'cb_notification_app',
        'cb_notification_migrator',
        loadNotificationMigrationConfig,
      ],
    ];

    for (const [service, runtimeKey, migrationKey, appUser, migratorUser, serviceLoader] of cases) {
      const dbName = `cinebook_${service}_test`;
      const runtimeUrl = `postgresql://${appUser}:secret_app_pw@127.0.0.1:5432/${dbName}`;
      const migrationUrl = `postgresql://${migratorUser}:secret_mig_pw@127.0.0.1:5432/${dbName}`;

      assert.throws(
        () => loadGovernedMigrationConfig({ service, env: { [runtimeKey]: runtimeUrl } }),
        (err) => err.code === 'GOV2_MISSING_MIGRATION_URL',
      );
      assert.throws(
        () => serviceLoader({ [runtimeKey]: runtimeUrl }),
        (err) => err.code === 'GOV2_MISSING_MIGRATION_URL',
      );
      assert.throws(
        () =>
          loadGovernedRuntimeConfig({
            service,
            env: { [migrationKey]: migrationUrl },
            governanceMode: 'governed',
          }),
        (err) => err.code === 'GOV2_MISSING_RUNTIME_URL',
      );
      assert.throws(
        () =>
          loadGovernedRuntimeConfig({
            service,
            env: { [runtimeKey]: runtimeUrl, [migrationKey]: migrationUrl },
            governanceMode: 'governed',
          }),
        (err) => err.code === 'GOV2_MIGRATION_URL_EXPOSED_TO_RUNTIME',
      );
    }
  });

  it('blocks governed-to-legacy downgrade and invalid governance modes', () => {
    assert.equal(resolveGovernanceMode({ NODE_ENV: 'production' }), 'governed');
    assert.equal(resolveGovernanceMode({ NODE_ENV: 'development' }), 'legacy');
    assert.equal(
      resolveGovernanceMode({ NODE_ENV: 'development', DB_GOVERNANCE_MODE: 'governed' }),
      'governed',
    );

    assert.throws(
      () => resolveGovernanceMode({ NODE_ENV: 'production', DB_GOVERNANCE_MODE: 'legacy' }),
      (err) => err.code === 'GOV2_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () => resolveGovernanceMode({ NODE_ENV: 'production' }, 'legacy'),
      (err) => err.code === 'GOV2_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () => resolveGovernanceMode({ DB_GOVERNANCE_MODE: 'governed' }, 'legacy'),
      (err) => err.code === 'GOV2_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () => resolveGovernanceMode({ DB_GOVERNANCE_MODE: 'relaxed' }),
      (err) => err.code === 'GOV2_INVALID_GOVERNANCE_MODE',
    );
    assert.throws(
      () =>
        loadCoreConfig({
          NODE_ENV: 'production',
          DB_GOVERNANCE_MODE: 'legacy',
          CORE_DATABASE_URL: 'postgresql://core:pw@127.0.0.1:5432/core_db',
        }),
      (err) => err.code === 'GOV2_DOWNGRADE_FORBIDDEN',
    );
    assert.throws(
      () =>
        loadPaymentConfig({
          NODE_ENV: 'production',
          PAYMENT_DATABASE_URL: 'postgresql://payment:pw@127.0.0.1:5432/payment_db',
        }),
      (err) => err.code === 'GOV2_FORBIDDEN_BOOTSTRAP_USER',
    );
    assert.throws(
      () =>
        loadNotificationConfig({
          NODE_ENV: 'production',
          NOTIFICATION_DATABASE_URL:
            'postgresql://cb_notification_migrator:pw@127.0.0.1:5432/notification_db',
        }),
      (err) => err.code === 'GOV2_UNEXPECTED_DB_USER',
    );
  });

  it('rejects shared credentials, query-param injection, fragments, and bootstrap users without leaking secrets', () => {
    const secret = 'SuperSecretPassword!99';
    const unsafeCases = [
      [
        `postgresql://cb_core_migrator:${secret}@127.0.0.1:5432/gov1_core_abcdef012345?options=-c%20role%3Dpostgres`,
        'GOV2_UNSAFE_CONNECTION_URL',
      ],
      [
        `postgresql://cb_core_migrator:${secret}@127.0.0.1:5432/gov1_core_abcdef012345#frag`,
        'GOV2_UNSAFE_CONNECTION_URL',
      ],
      [
        `postgresql://postgres:${secret}@127.0.0.1:5432/gov1_core_abcdef012345`,
        'GOV2_FORBIDDEN_BOOTSTRAP_USER',
      ],
      [
        `postgresql://core:${secret}@127.0.0.1:5432/gov1_core_abcdef012345`,
        'GOV2_FORBIDDEN_BOOTSTRAP_USER',
      ],
      [
        `postgresql://cb_core_app:${secret}@127.0.0.1:5432/gov1_core_abcdef012345`,
        'GOV2_UNEXPECTED_DB_USER',
      ],
    ];
    for (const [url, expectedCode] of unsafeCases) {
      let caught;
      try {
        parseGovernedDatabaseUrl(url, { expectedUser: 'cb_core_migrator' });
      } catch (err) {
        caught = err;
      }
      assert.equal(caught?.code, expectedCode);
      assert.ok(!caught.message.includes(secret), 'Error message must not leak password');
      assert.ok(!caught.message.includes('postgresql://'), 'Error message must not leak raw URL');
    }

    assert.throws(
      () =>
        loadGovernedMigrationConfig({
          service: 'core',
          env: {
            CORE_DATABASE_URL: `postgresql://cb_core_migrator:${secret}@127.0.0.1:5432/gov1_core_abcdef012345`,
            CORE_MIGRATION_DATABASE_URL: `postgresql://cb_core_migrator:${secret}@127.0.0.1:5432/gov1_core_abcdef012345`,
          },
        }),
      (err) => err.code === 'GOV2_SHARED_CREDENTIAL_REJECTED' && !err.message.includes(secret),
    );

    const scrubbed = sanitizeCredentialError(
      'unit',
      new GovernanceError(
        'GOV2_TEST',
        `boom postgresql://u:${secret}@127.0.0.1:5432/db password=${secret}`,
      ),
    );
    assert.ok(!scrubbed.message.includes(secret));
    assert.equal(scrubbed.code, 'GOV2_TEST');
  });

  it('parses migrate-cli allowlist strictly and rejects credential flags', () => {
    assert.deepEqual(parseMigrateCliArgs(['--service', 'core', '--action', 'latest']), {
      service: 'core',
      action: 'latest',
      all: false,
      expectedDatabase: undefined,
    });
    assert.throws(
      () =>
        parseMigrateCliArgs(['--service', 'core', '--url', 'postgresql://x:y@127.0.0.1:5432/db']),
      (err) => err.code === 'GOV2_CLI_CREDENTIALS_FORBIDDEN',
    );
    assert.throws(
      () => parseMigrateCliArgs(['--service', 'core', '--password=secret']),
      (err) => err.code === 'GOV2_CLI_CREDENTIALS_FORBIDDEN',
    );
    assert.throws(
      () => parseMigrateCliArgs(['--service', 'core', '--action', 'seed']),
      (err) => err.code === 'GOV2_CLI_INVALID_ACTION',
    );
    assert.throws(
      () => parseMigrateCliArgs(['--service', 'core', '--all']),
      (err) => err.code === 'GOV2_CLI_INVALID_OPTION',
    );
  });

  it('preserves safe F01/F03 outcome and cleanup metadata through sanitizeCredentialError while scrubbing secrets', () => {
    const secret = 'VerySensitivePass#42';
    const err = new GovernanceError(
      'GOV2_LOCK_SESSION_LOST',
      `lost postgresql://u:${secret}@127.0.0.1:5432/db password=${secret}`,
    );
    err.causeCode = 'PG_57P01';
    err.txOutcome = 'SESSION_LOST_WITH_PARTIAL_EFFECTS';
    err.dbLocalRolledBack = false;
    err.dbLocalCommitted = false;
    err.commitOutcomeUnknown = false;
    err.connectionTainted = true;
    err.rollbackFailed = false;
    err.rollbackCode = 'PG_25P02';
    err.sessionLost = true;
    err.partialEffectsPossible = true;
    err.persistentLockMayBeHeld = true;
    err.committedTxCount = 1;
    err.autocommitWriteCount = 2;
    err.cleanupErrors = ['GOV2_CLEANUP_TIMEOUT', 'GOV2_ADVISORY_UNLOCK_FAILED'];
    err.recovery = {
      preservedDir: true,
      note: `manual check password=${secret}`,
      errors: [`boom postgresql://u:${secret}@127.0.0.1:5432/db`],
    };

    const sanitized = sanitizeCredentialError('unit_f03', err);
    assert.ok(sanitized instanceof GovernanceError);
    assert.equal(sanitized.code, 'GOV2_LOCK_SESSION_LOST');
    assert.ok(!sanitized.message.includes(secret));
    assert.equal(sanitized.causeCode, 'PG_57P01');
    assert.equal(sanitized.txOutcome, 'SESSION_LOST_WITH_PARTIAL_EFFECTS');
    assert.equal(sanitized.dbLocalRolledBack, false);
    assert.equal(sanitized.dbLocalCommitted, false);
    assert.equal(sanitized.commitOutcomeUnknown, false);
    assert.equal(sanitized.connectionTainted, true);
    assert.equal(sanitized.rollbackFailed, false);
    assert.equal(sanitized.rollbackCode, 'PG_25P02');
    assert.equal(sanitized.sessionLost, true);
    assert.equal(sanitized.partialEffectsPossible, true);
    assert.equal(sanitized.persistentLockMayBeHeld, true);
    assert.equal(sanitized.committedTxCount, 1);
    assert.equal(sanitized.autocommitWriteCount, 2);
    assert.deepEqual(sanitized.cleanupErrors, [
      'GOV2_CLEANUP_TIMEOUT',
      'GOV2_ADVISORY_UNLOCK_FAILED',
    ]);
    assert.equal(sanitized.recovery.preservedDir, true);
    assert.ok(!sanitized.recovery.note.includes(secret));
    assert.ok(!sanitized.recovery.errors[0].includes(secret));
  });

  it('enforces PinnedSessionPool lifecycle, pending-acquire rejection, bounded timeout, and idempotent destroy (F01 #8)', async () => {
    const fakeConn = Object.assign(new EventEmitter(), {
      async query() {
        return { rows: [] };
      },
    });
    const pool = createPinnedSessionPool(fakeConn, { acquireTimeoutMs: 60 });
    assert.equal(pool.getState(), 'idle');
    assert.equal(pool.numFree(), 1);
    assert.equal(pool.numUsed(), 0);
    assert.equal(pool.getStats().createCount, 1);

    // Reject foreign pool passed to createGovernedMigratorKnex
    assert.throws(
      () =>
        createGovernedMigratorKnex({
          service: 'core',
          pinnedPool: { acquire() {}, release() {}, destroy() {} },
        }),
      (e) => e.code === 'GOV2_INVALID_OPTION',
    );

    const conn1 = await pool.acquire().promise;
    assert.equal(conn1, fakeConn);
    assert.equal(pool.getState(), 'checked_out');
    assert.equal(pool.numFree(), 0);
    assert.equal(pool.numUsed(), 1);

    // Foreign release is rejected
    assert.equal(pool.release({}), false);

    // Bounded dual-acquire rejection
    const busyWait = pool.acquire();
    assert.equal(pool.numPendingAcquires(), 1);
    await assertRejectsCode(() => busyWait.promise, 'GOV2_SINGLE_SESSION_BUSY');
    assert.equal(pool.numPendingAcquires(), 0);

    // Pending acquire aborted cleanly
    const aborted = pool.acquire();
    aborted.abort();
    await assertRejectsCode(() => aborted.promise, 'GOV2_ACQUIRE_ABORTED');

    // markBroken rejects pending waiter immediately and prevents reuse
    const waiterOnBreak = pool.acquire();
    pool.markBroken('socket dropped');
    assert.equal(pool.getState(), 'broken');
    assert.equal(pool.isBroken(), true);
    await assertRejectsCode(() => waiterOnBreak.promise, 'GOV2_LOCK_SESSION_LOST');
    await assertRejectsCode(() => pool.acquire().promise, 'GOV2_LOCK_SESSION_LOST');
    assert.equal(pool.release(fakeConn), false);

    // Idempotent concurrent destroy
    await Promise.all([pool.destroy(), pool.destroy()]);
    assert.equal(pool.getState(), 'destroyed');
    await assertRejectsCode(() => pool.acquire().promise, 'GOV2_POOL_DESTROYED');

    // Fresh pool: destroy rejects queued waiter immediately
    const fakeConn2 = { async query() {} };
    const pool2 = createPinnedSessionPool(fakeConn2, { acquireTimeoutMs: 5000 });
    await pool2.acquire().promise;
    const queued = pool2.acquire();
    await pool2.destroy();
    await assertRejectsCode(() => queued.promise, 'GOV2_POOL_DESTROYED');
  });

  it('keeps the event loop alive while awaiting bounded acquire timeout and clears timer on abort/destroy', async () => {
    const runnerModuleUrl = new URL('./migration-runner.js', import.meta.url).href;
    const runIsolatedScript = (source) => {
      const started = Date.now();
      const res = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        encoding: 'utf8',
        timeout: 10000,
      });
      return {
        status: res.status,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
        elapsedMs: Date.now() - started,
      };
    };

    const timeoutRes = runIsolatedScript(`
      import { EventEmitter } from 'node:events';
      import { createPinnedSessionPool } from ${JSON.stringify(runnerModuleUrl)};
      const conn = Object.assign(new EventEmitter(), { async query() { return { rows: [] }; } });
      const pool = createPinnedSessionPool(conn, { acquireTimeoutMs: 60 });
      await pool.acquire().promise;
      try {
        await pool.acquire().promise;
        process.exit(2);
      } catch (err) {
        console.log('TIMEOUT_CODE=' + err.code);
      }
    `);
    assert.equal(
      timeoutRes.status,
      0,
      `Expected clean exit on bounded timeout, got status=${timeoutRes.status} stderr=${timeoutRes.stderr}`,
    );
    assert.match(timeoutRes.stdout, /TIMEOUT_CODE=GOV2_SINGLE_SESSION_BUSY/);

    const abortAndDestroyRes = runIsolatedScript(`
      import { EventEmitter } from 'node:events';
      import { createPinnedSessionPool } from ${JSON.stringify(runnerModuleUrl)};
      const conn = Object.assign(new EventEmitter(), { async query() { return { rows: [] }; } });
      const pool = createPinnedSessionPool(conn, { acquireTimeoutMs: 30000 });
      await pool.acquire().promise;
      const aborted = pool.acquire();
      setImmediate(() => aborted.abort());
      try {
        await aborted.promise;
        process.exit(2);
      } catch (err) {
        console.log('ABORT_CODE=' + err.code);
      }
      const destroyedWaiter = pool.acquire();
      setImmediate(() => { void pool.destroy(); });
      try {
        await destroyedWaiter.promise;
        process.exit(3);
      } catch (err) {
        console.log('DESTROY_CODE=' + err.code);
      }
    `);
    assert.equal(
      abortAndDestroyRes.status,
      0,
      `Expected fast clean exit after abort/destroy, got status=${abortAndDestroyRes.status} stderr=${abortAndDestroyRes.stderr}`,
    );
    assert.match(abortAndDestroyRes.stdout, /ABORT_CODE=GOV2_ACQUIRE_ABORTED/);
    assert.match(abortAndDestroyRes.stdout, /DESTROY_CODE=GOV2_POOL_DESTROYED/);
    assert.ok(
      abortAndDestroyRes.elapsedMs < 5000,
      `Expected cleared timers not to block exit, elapsed=${abortAndDestroyRes.elapsedMs}ms`,
    );
  });

  it('F03: strips raw cause/stack/url/arbitrary props, sanitizes nested recovery & circular objects, and preserves A1/A2 metadata', () => {
    const s1 = 'F03_Sentinel_Pass_1!';
    const s2 = 'F03_Sentinel_Bearer_2';
    const s3 = 'F03_Sentinel_Pg_3!';

    const circular = { note: `nested password=${s1}`, safeCount: 2 };
    circular.self = circular;
    circular.nested = {
      step: 'verify',
      password: s1,
      connectionString: `postgresql://dba:${s3}@127.0.0.1:5432/core_db`,
      cause: new Error(`cause secret ${s1}`),
      endpoint: `https://internal.local/reset?token=${s2}`,
    };

    const duck = {
      name: 'GovernanceError',
      code: 'GOV2_COMMIT_OUTCOME_UNKNOWN',
      message: `failed Bearer ${s2} connection_string=postgresql://u:${s3}@127.0.0.1:5432/db?ssl=1`,
      cause: new Error(`raw cause ${s1}`),
      original: { message: `knex original ${s3}` },
      connectionString: `postgresql://u:${s3}@127.0.0.1:5432/db`,
      databaseUrl: `postgresql://u:${s1}@127.0.0.1:5432/db`,
      arbitraryExtraProp: `do-not-copy-${s1}`,
      causeCode: 'PG_08006',
      txOutcome: 'COMMIT_OUTCOME_UNKNOWN',
      rollbackCode: 'PG_25P02',
      dbLocalRolledBack: false,
      dbLocalCommitted: false,
      commitOutcomeUnknown: true,
      connectionTainted: true,
      rollbackFailed: false,
      sessionLost: true,
      partialEffectsPossible: true,
      persistentLockMayBeHeld: true,
      committedTxCount: 1,
      autocommitWriteCount: 2,
      cleanupErrors: ['GOV2_CLEANUP_TIMEOUT', 'invalid code with secret=' + s1],
      recovery: circular,
    };

    const sanitized = sanitizeCredentialError('f03_audit', duck);
    assert.ok(sanitized instanceof GovernanceError);
    assert.equal(sanitized.code, 'GOV2_COMMIT_OUTCOME_UNKNOWN');
    assert.equal(sanitized.cause, undefined);
    assert.equal(sanitized.original, undefined);
    assert.equal(sanitized.connectionString, undefined);
    assert.equal(sanitized.databaseUrl, undefined);
    assert.equal(sanitized.arbitraryExtraProp, undefined);

    // Safe A1/A2 metadata preserved
    assert.equal(sanitized.causeCode, 'PG_08006');
    assert.equal(sanitized.txOutcome, 'COMMIT_OUTCOME_UNKNOWN');
    assert.equal(sanitized.rollbackCode, 'PG_25P02');
    assert.equal(sanitized.dbLocalRolledBack, false);
    assert.equal(sanitized.dbLocalCommitted, false);
    assert.equal(sanitized.commitOutcomeUnknown, true);
    assert.equal(sanitized.connectionTainted, true);
    assert.equal(sanitized.rollbackFailed, false);
    assert.equal(sanitized.sessionLost, true);
    assert.equal(sanitized.partialEffectsPossible, true);
    assert.equal(sanitized.persistentLockMayBeHeld, true);
    assert.equal(sanitized.committedTxCount, 1);
    assert.equal(sanitized.autocommitWriteCount, 2);
    assert.deepEqual(sanitized.cleanupErrors, ['GOV2_CLEANUP_TIMEOUT']);

    // Nested forbidden keys stripped & nested strings scrubbed
    assert.equal(sanitized.recovery.nested.password, undefined);
    assert.equal(sanitized.recovery.nested.connectionString, undefined);
    assert.equal(sanitized.recovery.nested.cause, undefined);
    assert.equal(sanitized.recovery.nested.step, 'verify');
    assert.equal(sanitized.recovery.safeCount, 2);

    const serialized = JSON.stringify({
      message: sanitized.message,
      recovery: sanitized.recovery,
      cleanupErrors: sanitized.cleanupErrors,
    });
    for (const secret of [s1, s2, s3]) {
      assert.ok(!serialized.includes(secret), 'Must not leak nested/message secret');
    }

    // Non-GovernanceError nested error (pg/knex) also scrubs completely to SQLSTATE only
    const rawNested = Object.assign(new Error(`raw postgres://pg:${s3}@127.0.0.1:5432/db`), {
      code: '28P01',
      cause: new Error(`inner password=${s1}`),
      original: new Error(`token=${s2}`),
    });
    const pgSafe = sanitizeCredentialError(`pg_ctx password=${s1}`, rawNested);
    assert.equal(pgSafe.code, 'PG_28P01');
    assert.equal(pgSafe.cause, undefined);
    for (const secret of [s1, s2, s3]) {
      assert.ok(!pgSafe.message.includes(secret));
    }
  });

  it('F04: migrate-cli never echoes unknown flags, positional args, malformed --database, or secrets on stdout/stderr', () => {
    const cliPath = path.resolve('infra/postgres/governance/migrate-cli.js');
    const sentinels = [
      'F04_UNKNOWN_FLAG_SECRET_1',
      'F04_APIKEY_SECRET_2',
      'F04_POSITIONAL_SECRET_3',
      'F04_FORBIDDEN_URL_SECRET_4',
      'F04_BAD_DB_SECRET_5',
      'F04_MISSING_VAL_SECRET_6',
    ];

    const argCases = [
      [['--service', 'core', `--pgpassword=${sentinels[0]}`], 'GOV2_CLI_UNKNOWN_FLAG'],
      [['--service', 'core', `--x-api-key=${sentinels[1]}`], 'GOV2_CLI_UNKNOWN_FLAG'],
      [
        ['--service', 'core', `postgresql://cb_core_migrator:${sentinels[2]}@127.0.0.1:5432/db`],
        'GOV2_CLI_UNKNOWN_FLAG',
      ],
      [
        [
          '--service',
          'core',
          `--url=postgresql://cb_core_migrator:${sentinels[3]}@127.0.0.1:5432/db`,
        ],
        'GOV2_CLI_CREDENTIALS_FORBIDDEN',
      ],
      [
        ['--service', 'core', '--database', `postgresql://u:${sentinels[4]}@127.0.0.1:5432/db`],
        'GOV2_CLI_INVALID_OPTION',
      ],
      [['--service', '--action', sentinels[5]], 'GOV2_CLI_INVALID_OPTION'],
    ];

    for (const [argv, expectedCode] of argCases) {
      let caught;
      try {
        parseMigrateCliArgs(argv);
      } catch (err) {
        caught = err;
      }
      assert.equal(caught?.code, expectedCode);
      for (const secret of sentinels) {
        assert.ok(!caught.message.includes(secret), `parseMigrateCliArgs leaked ${secret}`);
      }

      const proc = spawnSync(process.execPath, [cliPath, ...argv], {
        encoding: 'utf8',
        env: { ...process.env },
      });
      assert.equal(proc.status, 1);
      const combined = `${proc.stdout || ''}\n${proc.stderr || ''}`;
      for (const secret of sentinels) {
        assert.ok(!combined.includes(secret), `migrate-cli output leaked ${secret}`);
      }
      const parsedOut = JSON.parse((proc.stderr || '').trim());
      assert.equal(parsedOut.error, expectedCode);
    }
  });

  it('A3: service env loaders produce safe diagnostics across all 3 services without leaking malformed URLs or credentials', () => {
    const s = 'ENV_Sentinel_Secret_99!';
    const cases = [
      ['Core', 'CORE_DATABASE_URL', 'CORE_PORT', loadCoreConfig],
      ['Payment', 'PAYMENT_DATABASE_URL', 'PAYMENT_PORT', loadPaymentConfig],
      ['Notification', 'NOTIFICATION_DATABASE_URL', 'NOTIFICATION_PORT', loadNotificationConfig],
    ];

    for (const [label, urlKey, portKey, loader] of cases) {
      // Malformed credential URL
      assert.throws(
        () => loader({ [urlKey]: `postgresql://user:${s}@invalid host/db` }),
        (err) =>
          err.message.startsWith(`${label} environment invalid:`) &&
          err.message.includes(urlKey) &&
          !err.message.includes(s),
      );
      // Wrong scheme containing secret
      assert.throws(
        () => loader({ [urlKey]: `https://user:${s}@example.com/db?token=${s}` }),
        (err) =>
          err.message.startsWith(`${label} environment invalid:`) &&
          err.message.includes(urlKey) &&
          !err.message.includes(s),
      );
      // Invalid port while URL is valid
      assert.throws(
        () =>
          loader({
            [urlKey]: `postgresql://cb_${label.toLowerCase()}_app:${s}@127.0.0.1:5432/db`,
            [portKey]: 'not-a-port',
          }),
        (err) =>
          err.message.startsWith(`${label} environment invalid:`) &&
          err.message.includes(portKey) &&
          !err.message.includes(s),
      );
    }

    // Direct helper test verifies unsafe path/code tokens are sanitized
    const syntheticZodErr = {
      issues: [{ path: [`bad?password=${s}`], code: `code=${s}` }],
    };
    const msg = formatSafeEnvValidationError('Core', syntheticZodErr);
    assert.ok(msg.startsWith('Core environment invalid:'));
    assert.ok(!msg.includes(s));
  });

  it('A4/F05: governed runtime rejects migration URLs from any service while preserving legacy mode', () => {
    const allServices = ['core', 'payment', 'notification'];
    const allLoaders = {
      core: loadCoreConfig,
      payment: loadPaymentConfig,
      notification: loadNotificationConfig,
    };

    for (const targetService of allServices) {
      const targetVars = SERVICE_ENV_VARS[targetService];
      const runtimeUrl = `postgresql://cb_${targetService}_app:app_pass@127.0.0.1:5432/cinebook_${targetService}_test`;

      for (const otherService of allServices) {
        const otherMigKey = SERVICE_ENV_VARS[otherService].migrationEnv;
        const otherMigUrl = `postgresql://cb_${otherService}_migrator:mig_pass@127.0.0.1:5432/cinebook_${otherService}_test`;

        assert.throws(
          () =>
            loadGovernedRuntimeConfig({
              service: targetService,
              env: { [targetVars.runtimeEnv]: runtimeUrl, [otherMigKey]: otherMigUrl },
              governanceMode: 'governed',
            }),
          (err) =>
            err.code === 'GOV2_MIGRATION_URL_EXPOSED_TO_RUNTIME' &&
            err.message.includes(otherMigKey),
        );

        assert.throws(
          () =>
            allLoaders[targetService]({
              NODE_ENV: 'production',
              [targetVars.runtimeEnv]: runtimeUrl,
              [otherMigKey]: otherMigUrl,
            }),
          (err) =>
            err.code === 'GOV2_MIGRATION_URL_EXPOSED_TO_RUNTIME' &&
            err.message.includes(otherMigKey),
        );

        // Legacy mode contract preserved when not governed/production.
        const legacyCfg = loadGovernedRuntimeConfig({
          service: targetService,
          env: {
            NODE_ENV: 'development',
            [targetVars.runtimeEnv]: runtimeUrl,
            [otherMigKey]: otherMigUrl,
          },
        });
        assert.equal(legacyCfg.governanceMode, 'legacy');
        assert.equal(legacyCfg.databaseUrl, runtimeUrl);
      }
    }
  });

  it('A4/F05: configureGovernedSessionSettings uses parameterized set_config and verifyGovernedSearchPath rejects drift', async () => {
    const calls = [];
    const mockConn = {
      async query(sql, params) {
        calls.push({ sql, params });
        return { rows: [] };
      },
    };
    await configureGovernedSessionSettings(mockConn, {
      lockTimeoutMs: 5000,
      statementTimeoutMs: 30000,
      applicationName: 'cinebook_probe',
      searchPath: 'public, pg_temp',
      isLocal: false,
    });
    assert.equal(calls.length, 1);
    assert.ok(!/\bSET\s+(?:SESSION|LOCAL)\b/i.test(calls[0].sql));
    assert.ok(calls[0].sql.includes("pg_catalog.set_config('lock_timeout'"));
    assert.ok(calls[0].sql.includes("pg_catalog.set_config('search_path'"));
    assert.deepEqual(calls[0].params, [
      '5000ms',
      false,
      '30000ms',
      false,
      'cinebook_probe',
      false,
      'public, pg_temp',
      false,
    ]);

    assert.deepEqual(parseConfiguredSearchPath('"public", pg_temp'), ['public', 'pg_temp']);

    const badSearchPathCases = [
      {
        configured_search_path: 'public',
        explicit_schemas: ['public'],
        effective_schemas: ['pg_catalog', 'public'],
        temp_schema_oid: '0',
        temp_schema_name: '',
      },
      {
        configured_search_path: 'pg_temp, public',
        explicit_schemas: ['public'],
        effective_schemas: ['pg_catalog', 'public'],
        temp_schema_oid: '0',
        temp_schema_name: '',
      },
      {
        configured_search_path: 'pg_temp, public',
        explicit_schemas: ['pg_temp_1', 'public'],
        effective_schemas: ['pg_catalog', 'pg_temp_1', 'public'],
        temp_schema_oid: '16384',
        temp_schema_name: 'pg_temp_1',
      },
      {
        configured_search_path: 'pg_catalog, public, pg_temp',
        explicit_schemas: ['pg_catalog', 'public'],
        effective_schemas: ['pg_catalog', 'public'],
        temp_schema_oid: '0',
        temp_schema_name: '',
      },
      {
        configured_search_path: 'public, evil_schema, pg_temp',
        explicit_schemas: ['public', 'evil_schema'],
        effective_schemas: ['pg_catalog', 'public', 'evil_schema'],
        temp_schema_oid: '0',
        temp_schema_name: '',
      },
      {
        configured_search_path: 'public, pg_temp',
        explicit_schemas: ['public', 'pg_temp_1', 'extra'],
        effective_schemas: ['pg_catalog', 'public', 'pg_temp_1', 'extra'],
        temp_schema_oid: '16384',
        temp_schema_name: 'pg_temp_1',
      },
    ];

    for (const row of badSearchPathCases) {
      await assertRejectsCode(
        () =>
          verifyGovernedSearchPath({
            async query() {
              return { rows: [row] };
            },
          }),
        'GOV2_UNSAFE_SEARCH_PATH',
      );
    }
  });
});

describe('GOV.2 credential separation — PostgreSQL 17 security acceptance', () => {
  let cluster = null;
  let coreDb;
  let paymentDb;
  let notificationDb;
  let creds;

  before(async () => {
    cluster = await openDisposableCluster();
    if (!cluster) {
      if (REQUIRE_PG_TESTS) {
        throw new Error(
          'GOV_REQUIRE_PG_TESTS=1 requires GOV_EPHEMERAL_PG_PACKAGE_JSON pointing to exact embedded-postgres@17.12.0-beta.19',
        );
      }
      return;
    }

    coreDb = fixtureDbName('core');
    paymentDb = fixtureDbName('payment');
    notificationDb = fixtureDbName('notification');

    await cluster.createDatabase(coreDb);
    await cluster.createDatabase(paymentDb);
    await cluster.createDatabase(notificationDb);

    const btreeSql = await fs.readFile(
      new URL('../core/010_btree_gist.sql', import.meta.url),
      'utf8',
    );
    await cluster.withAdmin(coreDb, async (c) => {
      await c.query(btreeSql);
    });

    const capability = cluster.issueCapability([coreDb, paymentDb, notificationDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const targets = [
        { service: 'core', expectedDatabase: coreDb },
        { service: 'payment', expectedDatabase: paymentDb },
        { service: 'notification', expectedDatabase: notificationDb },
      ];
      const openTargets = [];
      const dbClients = [];
      try {
        for (const t of targets) {
          const client = new Client({ connectionString: cluster.urlFor(t.expectedDatabase) });
          await client.connect();
          dbClients.push(client);
          openTargets.push({ ...t, client });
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

    creds = {};
    for (const service of ['core', 'payment', 'notification']) {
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
      creds[service] = {
        migrator: { user: profile.migratorRole, password: migPass },
        app: { user: profile.appRole, password: appPass },
      };
    }
  });

  after(async () => {
    if (cluster) {
      await cluster.close();
    }
  });

  function requireCluster(t) {
    if (!cluster) {
      if (REQUIRE_PG_TESTS) {
        assert.fail('Disposable PostgreSQL 17 cluster unavailable under GOV_REQUIRE_PG_TESTS=1');
      }
      t.skip('GOV_EPHEMERAL_PG_PACKAGE_JSON not set (unit-only mode)');
      return false;
    }
    return true;
  }

  it('migrates, rolls back, reapplies, and checks ownership for Core C01-C17 + EXT-02 M1-M4 + DB-PERF-01 + refund outbox, Payment P01-P07, and Notification N01-N06', async (t) => {
    if (!requireCluster(t)) return;

    const dbPerf01Indexes = [
      'idx_movies_status_release_id',
      'idx_movie_genres_genre_movie',
      'idx_showtimes_movie_start_id',
      'idx_showtimes_cinema_start_id',
      'idx_showtimes_status_start_id',
      'idx_showtimes_active_lifecycle_end',
    ];
    const readDbPerf01Indexes = async () =>
      cluster.withAdmin(coreDb, async (c) => {
        const { rows } = await c.query(
          `SELECT indexname FROM pg_catalog.pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[]) ORDER BY indexname`,
          [dbPerf01Indexes],
        );
        return rows.map((row) => row.indexname);
      });

    const specs = [
      ['core', coreDb, 35, 9, 25],
      ['payment', paymentDb, 5, 0, 7],
      ['notification', notificationDb, 3, 0, 6],
    ];

    for (const [service, dbName, expectedTables, expectedEnums, expectedMigrations] of specs) {
      const migUrl = cluster.urlFor(dbName, creds[service].migrator);
      const up1 = await runGovernedMigrations({
        service,
        databaseUrl: migUrl,
        expectedDatabase: dbName,
        action: 'latest',
      });
      assert.equal(up1.result.applied.length, expectedMigrations);
      assert.equal(up1.ownership.businessTables, expectedTables);
      assert.equal(up1.ownership.businessEnums, expectedEnums);
      assert.equal(up1.ownership.ledgerObjects, 4);
      if (service === 'core') {
        assert.deepEqual(await readDbPerf01Indexes(), [...dbPerf01Indexes].sort());
      }

      // Idempotent second latest run applies 0 migrations.
      const upAgain = await runGovernedMigrations({
        service,
        databaseUrl: migUrl,
        expectedDatabase: dbName,
        action: 'latest',
      });
      assert.equal(upAgain.result.applied.length, 0);

      // Full rollback -> reapply preserves owner and Core btree_gist extension.
      const rb = await runGovernedMigrations({
        service,
        databaseUrl: migUrl,
        expectedDatabase: dbName,
        action: 'rollback',
        all: true,
      });
      assert.equal(rb.result.rolledBack.length, expectedMigrations);
      assert.equal(rb.ownership.businessTables, 0);
      if (service === 'core') {
        assert.deepEqual(await readDbPerf01Indexes(), []);
      }

      const up2 = await runGovernedMigrations({
        service,
        databaseUrl: migUrl,
        expectedDatabase: dbName,
        action: 'latest',
      });
      assert.equal(up2.result.applied.length, expectedMigrations);
      assert.equal(up2.ownership.businessTables, expectedTables);
      assert.equal(up2.ownership.businessEnums, expectedEnums);
      if (service === 'core') {
        const appliedNames = up2.result.applied;
        for (const extMig of [
          '202612140017_tv4_add_vnpay_checkout_ip.js',
          '202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js',
          '202612270002_tv1_ext02_m2_oidc_foundation_tables.js',
          '202612270003_tv1_ext02_cr09_deferred_auth_invariants.js',
          '202612270004_tv1_ext02_m4_nullable_password_hash.js',
          '202612280001_tv1_db_perf_01_catalog_showtime_indexes.js',
          '202612280002_add_movie_backdrops.js',
          '202612290001_tv4_refund_email_outbox.js',
        ]) {
          assert.ok(appliedNames.includes(extMig), `Missing Core migration ${extMig}`);
        }
        assert.deepEqual(await readDbPerf01Indexes(), [...dbPerf01Indexes].sort());
      }
      if (service === 'payment') {
        assert.ok(
          up2.result.applied.includes('202612270001_add_payment_provider.js'),
          'Missing Payment P05 migration 202612270001_add_payment_provider.js',
        );
        assert.ok(
          up2.result.applied.includes('202612290002_add_vnpay_refund_tracking.js'),
          'Missing Payment P06 migration 202612290002_add_vnpay_refund_tracking.js',
        );
      }
    }

    // Core btree_gist remains owned by DBA superuser after full rollback/reapply.
    await cluster.withAdmin(coreDb, async (c) => {
      const { rows } = await c.query(`
        SELECT r.rolsuper, n.nspname
        FROM pg_catalog.pg_extension e
        JOIN pg_catalog.pg_roles r ON r.oid = e.extowner
        JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'btree_gist'
      `);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].rolsuper, true);
      assert.equal(rows[0].nspname, 'public');
    });
  });

  it('runs isolated Notification template seed idempotently and forbids seed in production', async (t) => {
    if (!requireCluster(t)) return;

    const migUrl = cluster.urlFor(notificationDb, creds.notification.migrator);
    await assertRejectsCode(
      () =>
        runGovernedMigrations({
          service: 'notification',
          env: { NODE_ENV: 'production' },
          databaseUrl: migUrl,
          expectedDatabase: notificationDb,
          action: 'seed',
        }),
      'GOV2_SEED_FORBIDDEN_IN_PRODUCTION',
    );

    await runGovernedMigrations({
      service: 'notification',
      env: { NODE_ENV: 'test' },
      databaseUrl: migUrl,
      expectedDatabase: notificationDb,
      action: 'seed',
      seedSpecific: '01_tv5_notification_templates.js',
    });
    await runGovernedMigrations({
      service: 'notification',
      env: { NODE_ENV: 'test' },
      databaseUrl: migUrl,
      expectedDatabase: notificationDb,
      action: 'seed',
      seedSpecific: '01_tv5_notification_templates.js',
    });

    await cluster.withAdmin(notificationDb, async (c) => {
      const { rows } = await c.query(
        'SELECT COUNT(*)::int AS cnt FROM public.notification_templates',
      );
      assert.equal(rows[0].cnt, 5);
    });
  });

  it('enforces NOINHERIT migrator pre-SET ROLE restrictions and blocks cross-service SET ROLE', async (t) => {
    if (!requireCluster(t)) return;

    await withPgClient(cluster.urlFor(coreDb, creds.core.migrator), async (c) => {
      await assert.rejects(
        () => c.query('CREATE TABLE public.should_fail (id int)'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => c.query('SELECT * FROM migration_meta.knex_migrations'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => c.query('SET ROLE cb_payment_owner'),
        (err) => err.code === '42501',
      );
      await c.query('SET ROLE cb_core_owner');
      const { rows } = await c.query('SELECT current_user AS u, session_user AS s');
      assert.equal(rows[0].u, 'cb_core_owner');
      assert.equal(rows[0].s, 'cb_core_migrator');
    });
  });

  it('enforces runtime least privilege, default-deny DML, metadata isolation, and cross-DB CONNECT denial', async (t) => {
    if (!requireCluster(t)) return;

    const appKnex = createGovernedRuntimeKnex({
      service: 'core',
      databaseUrl: cluster.urlFor(coreDb, creds.core.app),
      expectedDatabase: coreDb,
      pool: { min: 0, max: 2 },
    });
    try {
      const res = await appKnex.raw('SELECT 1 AS ok');
      assert.equal(res.rows[0].ok, 1);

      await assert.rejects(
        () => appKnex.raw('SELECT * FROM public.users'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => appKnex.raw('SELECT * FROM migration_meta.knex_migrations'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => appKnex.raw('CREATE TABLE public.app_illegal (id int)'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => appKnex.raw('SET ROLE cb_core_owner'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => appKnex.raw('SET ROLE cb_core_migrator'),
        (err) => err.code === '42501',
      );
    } finally {
      await appKnex.destroy();
    }

    // Passing migrator URL to governed runtime factory fails closed before connect.
    assert.throws(
      () =>
        createGovernedRuntimeKnex({
          service: 'core',
          databaseUrl: cluster.urlFor(coreDb, creds.core.migrator),
          expectedDatabase: coreDb,
        }),
      (err) => err.code === 'GOV2_UNEXPECTED_DB_USER',
    );

    // Cross-database CONNECT denial.
    await assert.rejects(
      () => withPgClient(cluster.urlFor(paymentDb, creds.core.app), async () => {}),
      (err) => err.code === '42501',
    );
    await assert.rejects(
      () => withPgClient(cluster.urlFor(notificationDb, creds.core.migrator), async () => {}),
      (err) => err.code === '42501',
    );
  });

  it('rejects partial/locked/inconsistent legacy ledgers and performs explicit lossless DBA transfer', async (t) => {
    if (!requireCluster(t)) return;

    const legacyDb = fixtureDbName('payment');
    await cluster.createDatabase(legacyDb);
    const legacyCap = cluster.issueCapability([legacyDb]);

    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(legacyDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: legacyDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: legacyCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(legacyDb, creds.payment.migrator);

    // Seed partial legacy ledger (only knex_migrations) -> both runner & transfer reject.
    await cluster.withAdmin(legacyDb, async (c) => {
      await c.query(`
        CREATE TABLE public.knex_migrations (
          id serial PRIMARY KEY,
          name varchar(255),
          batch integer,
          migration_time timestamptz
        )
      `);
    });
    await assertRejectsCode(
      () =>
        runGovernedMigrations({
          service: 'payment',
          databaseUrl: migUrl,
          expectedDatabase: legacyDb,
          action: 'latest',
        }),
      'GOV2_LEGACY_LEDGER_DETECTED',
    );
    await cluster.withAdmin(legacyDb, async (c) => {
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: legacyCap,
            confirmExplicitTransfer: false,
          }),
        'GOV2_EXPLICIT_TRANSFER_REQUIRED',
      );
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: legacyCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_PARTIAL_LEGACY_LEDGER',
      );
      await c.query('DROP TABLE public.knex_migrations');
    });

    // Forged capability rejected before mutation.
    await cluster.withAdmin(legacyDb, async (c) => {
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: Object.freeze({
              clusterId: cluster.clusterId,
              clusterKind: 'ephemeral-harness',
              verified: true,
            }),
            confirmExplicitTransfer: true,
          }),
        'GOV_UNVERIFIED_CLUSTER',
      );
    });

    // Build realistic legacy public ledger by running Payment migrations as DBA in public schema.
    const legacyKnex = knex({
      client: 'pg',
      connection: cluster.urlFor(legacyDb),
      migrations: {
        directory: path.resolve('services/payment-service/src/db/migrations'),
        extension: 'js',
      },
    });
    try {
      await legacyKnex.migrate.latest();
    } finally {
      await legacyKnex.destroy();
    }

    // Transfer must reject while locked (is_locked = 1).
    await cluster.withAdmin(legacyDb, async (c) => {
      await c.query('UPDATE public.knex_migrations_lock SET is_locked = 1');
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: legacyCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_LEGACY_LEDGER_LOCKED',
      );
      // Inconsistent lock rows (2 rows) must reject.
      await c.query('UPDATE public.knex_migrations_lock SET is_locked = 0');
      await c.query('INSERT INTO public.knex_migrations_lock (is_locked) VALUES (0)');
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: legacyCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_INCONSISTENT_LEGACY_LEDGER',
      );
      await c.query(
        'DELETE FROM public.knex_migrations_lock WHERE index <> (SELECT MIN(index) FROM public.knex_migrations_lock)',
      );
    });

    // Transfer must reject when another active client backend exists (maintenance isolation).
    await withPgClient(cluster.urlFor(legacyDb, creds.payment.app), async () => {
      await cluster.withAdmin(legacyDb, async (c) => {
        await assertRejectsCode(
          () =>
            transferLegacyMigrationLedger({
              client: c,
              service: 'payment',
              databaseName: legacyDb,
              capability: legacyCap,
              confirmExplicitTransfer: true,
            }),
          'GOV2_MAINTENANCE_ISOLATION_REQUIRED',
        );
      });
    });

    // Valid isolated explicit DBA transfer preserves exact rows & sequences; subsequent governed latest is 0-op.
    await cluster.withAdmin(legacyDb, async (c) => {
      // Transfer business table ownership for this simulated legacy DB so post-transfer ownership audit matches.
      for (const tbl of [
        'payment_transactions',
        'payment_events',
        'payment_refunds',
        'refund_review_audit',
        'webhook_deliveries',
      ]) {
        await c.query(`ALTER TABLE public.${tbl} OWNER TO cb_payment_owner`);
      }
      const xfer = await transferLegacyMigrationLedger({
        client: c,
        service: 'payment',
        databaseName: legacyDb,
        capability: legacyCap,
        confirmExplicitTransfer: true,
      });
      assert.equal(xfer.preservedMigrationCount, 7);
      assert.equal(xfer.ownerRole, 'cb_payment_owner');

      // Dual/re-transfer rejected.
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: legacyDb,
            capability: legacyCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_TARGET_LEDGER_EXISTS',
      );
    });

    const afterXfer = await runGovernedMigrations({
      service: 'payment',
      databaseUrl: migUrl,
      expectedDatabase: legacyDb,
      action: 'latest',
    });
    assert.equal(afterXfer.result.applied.length, 0);
    assert.equal(afterXfer.ownership.businessTables, 4);
    assert.equal(afterXfer.ownership.ledgerObjects, 4);
  });

  it('serializes concurrent cold-start migrations, times out on held advisory lock, and recovers cleanly from failed migration', async (t) => {
    if (!requireCluster(t)) return;

    const concDb = fixtureDbName('notification');
    await cluster.createDatabase(concDb);
    const concCap = cluster.issueCapability([concDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(concDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: concDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: concCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(concDb, creds.notification.migrator);

    // 1. Two concurrent cold-start latest calls serialize cleanly with zero deadlock/duplicate lock row.
    const [r1, r2] = await Promise.all([
      runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: concDb,
        action: 'latest',
      }),
      runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: concDb,
        action: 'latest',
      }),
    ]);
    assert.equal(r1.result.applied.length + r2.result.applied.length, 6);

    // 2. Contended advisory lock times out cleanly without touching ledger.
    const lockKey = `notification:${concDb}`;
    await withPgClient(migUrl, async (blocker) => {
      await blocker.query('SET ROLE cb_notification_owner');
      await blocker.query(
        'SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext($1), pg_catalog.hashtext($2))',
        [MIGRATION_LOCK_NAMESPACE, lockKey],
      );
      try {
        await assertRejectsCode(
          () =>
            runGovernedMigrations({
              service: 'notification',
              databaseUrl: migUrl,
              expectedDatabase: concDb,
              action: 'status',
              lockAcquireTimeoutMs: 250,
            }),
          'GOV2_ADVISORY_LOCK_TIMEOUT',
        );
      } finally {
        await blocker.query(
          'SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext($1), pg_catalog.hashtext($2))',
          [MIGRATION_LOCK_NAMESPACE, lockKey],
        );
      }
    });

    // 3. Mid-migration failure on a fresh hardened DB rolls back DDL transaction, clears knex_migrations_lock, releases advisory lock.
    const failDb = fixtureDbName('notification');
    await cluster.createDatabase(failDb);
    const failCap = cluster.issueCapability([failDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(failDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: failDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: failCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });
    const failMigUrl = cluster.urlFor(failDb, creds.notification.migrator);
    const tmpMigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-failmig-'));
    try {
      await fs.writeFile(
        path.join(tmpMigDir, '202612150001_should_rollback.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_fail_probe', (t) => t.uuid('id').primary());
            throw new Error('synthetic failure password=leaked_mig_secret');
          }
          export async function down(knex) {
            await knex.schema.dropTableIfExists('gov2_fail_probe');
          }
        `,
        'utf8',
      );
      let caught;
      try {
        await runGovernedMigrations({
          service: 'notification',
          databaseUrl: failMigUrl,
          expectedDatabase: failDb,
          action: 'latest',
          migrationsDirectory: tmpMigDir,
        });
      } catch (e) {
        caught = e;
      }
      assert.ok(caught instanceof GovernanceError, 'Expected sanitized GovernanceError');
      assert.ok(
        !caught.message.includes('leaked_mig_secret'),
        'Failed migration error must sanitize secrets',
      );
    } finally {
      await fs.rm(tmpMigDir, { recursive: true, force: true });
    }

    await cluster.withAdmin(failDb, async (c) => {
      const state = await inspectMigrationLedgerState(c, SERVICE_PROFILES.notification);
      assert.equal(state.state, 'ready');
      assert.equal(state.lockRowCount, 1);
      const { rows: migRows } = await c.query(
        'SELECT COUNT(*)::int AS cnt FROM migration_meta.knex_migrations',
      );
      assert.equal(migRows[0].cnt, 0);
      const { rows } = await c.query(
        "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'gov2_fail_probe') AS exists",
      );
      assert.equal(rows[0].exists, false);
      const { rows: locks } = await c.query(
        "SELECT COUNT(*)::int AS cnt FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND pid <> pg_catalog.pg_backend_pid()",
      );
      assert.equal(locks[0].cnt, 0);
    });
  });

  it('F01 #1: pins advisory lock, latest, status, seed, and rollback to one identical backend PID', async (t) => {
    if (!requireCluster(t)) return;

    const pidDb = fixtureDbName('notification');
    await cluster.createDatabase(pidDb);
    const pidCap = cluster.issueCapability([pidDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(pidDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: pidDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: pidCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(pidDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-pid-'));
    const migDir = path.join(tmpDir, 'migrations');
    const seedDir = path.join(tmpDir, 'seeds');
    await fs.mkdir(migDir, { recursive: true });
    await fs.mkdir(seedDir, { recursive: true });

    const observed = { up: null, down: null, seed: null };
    globalThis.__gov2F01PidProbe = observed;

    try {
      await fs.writeFile(
        path.join(migDir, '202612210001_pid_probe.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_pid_probe', (t) => t.integer('pid').primary());
            const r = await knex.raw(\`
              SELECT pg_catalog.pg_backend_pid() AS backend_pid,
                     (SELECT COUNT(*)::int FROM pg_catalog.pg_locks
                      WHERE pid = pg_catalog.pg_backend_pid()
                        AND locktype = 'advisory'
                        AND granted = true) AS held_locks
            \`);
            globalThis.__gov2F01PidProbe.up = {
              backendPid: Number(r.rows[0].backend_pid),
              heldLocks: Number(r.rows[0].held_locks),
            };
          }
          export async function down(knex) {
            const r = await knex.raw(\`
              SELECT pg_catalog.pg_backend_pid() AS backend_pid,
                     (SELECT COUNT(*)::int FROM pg_catalog.pg_locks
                      WHERE pid = pg_catalog.pg_backend_pid()
                        AND locktype = 'advisory'
                        AND granted = true) AS held_locks
            \`);
            globalThis.__gov2F01PidProbe.down = {
              backendPid: Number(r.rows[0].backend_pid),
              heldLocks: Number(r.rows[0].held_locks),
            };
            await knex.schema.dropTableIfExists('gov2_pid_probe');
          }
        `,
        'utf8',
      );
      await fs.writeFile(
        path.join(seedDir, '01_pid_seed.js'),
        `
          export async function seed(knex) {
            const r = await knex.raw(\`
              SELECT pg_catalog.pg_backend_pid() AS backend_pid,
                     (SELECT COUNT(*)::int FROM pg_catalog.pg_locks
                      WHERE pid = pg_catalog.pg_backend_pid()
                        AND locktype = 'advisory'
                        AND granted = true) AS held_locks
            \`);
            const pid = Number(r.rows[0].backend_pid);
            globalThis.__gov2F01PidProbe.seed = {
              backendPid: pid,
              heldLocks: Number(r.rows[0].held_locks),
            };
            await knex('gov2_pid_probe').insert({ pid }).onConflict('pid').ignore();
          }
        `,
        'utf8',
      );

      let creates = 0;
      const clientFactory = (opts) => {
        creates += 1;
        return new Client(opts);
      };

      const upRes = await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: pidDb,
        action: 'latest',
        migrationsDirectory: migDir,
        clientFactory,
      });
      assert.equal(creates, 1);
      assert.equal(observed.up.backendPid, upRes.backendPid);
      assert.equal(observed.up.heldLocks, 1);

      const statusRes = await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: pidDb,
        action: 'status',
        migrationsDirectory: migDir,
        clientFactory,
      });
      assert.equal(creates, 2);
      assert.ok(Number.isInteger(statusRes.backendPid) && statusRes.backendPid > 0);

      const seedRes = await runGovernedMigrations({
        service: 'notification',
        env: { NODE_ENV: 'test' },
        databaseUrl: migUrl,
        expectedDatabase: pidDb,
        action: 'seed',
        migrationsDirectory: migDir,
        seedsDirectory: seedDir,
        clientFactory,
      });
      assert.equal(creates, 3);
      assert.equal(observed.seed.backendPid, seedRes.backendPid);
      assert.equal(observed.seed.heldLocks, 1);

      const rbRes = await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: pidDb,
        action: 'rollback',
        all: true,
        migrationsDirectory: migDir,
        clientFactory,
      });
      assert.equal(creates, 4);
      assert.equal(observed.down.backendPid, rbRes.backendPid);
      assert.equal(observed.down.heldLocks, 1);
    } finally {
      delete globalThis.__gov2F01PidProbe;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F01 #2: terminates pinned session mid-migration without reconnect while competing runner succeeds cleanly', async (t) => {
    if (!requireCluster(t)) return;

    const dropDb = fixtureDbName('notification');
    await cluster.createDatabase(dropDb);
    const dropCap = cluster.issueCapability([dropDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(dropDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: dropDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: dropCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(dropDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-drop-'));
    let releasePause;
    let enteredResolve;
    const entered = new Promise((resolve) => {
      enteredResolve = resolve;
    });
    const pause = new Promise((resolve) => {
      releasePause = resolve;
    });

    try {
      // Pre-initialize ledger so ensureTable does not run autocommit writes during the drop test.
      await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: dropDb,
        action: 'status',
        migrationsDirectory: tmpDir,
      });

      globalThis.__gov2F01DropBarrier = {
        active: true,
        pid: null,
        enteredResolve,
        pause,
      };

      await fs.writeFile(
        path.join(tmpDir, '202612210001_drop_probe.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_drop_probe', (t) => t.integer('id').primary());
            const b = globalThis.__gov2F01DropBarrier;
            if (b && b.active) {
              b.active = false;
              const r = await knex.raw('SELECT pg_catalog.pg_backend_pid() AS pid');
              b.pid = Number(r.rows[0].pid);
              b.enteredResolve(b.pid);
              await b.pause;
              await knex.raw('SELECT 1');
            }
          }
          export async function down(knex) {
            await knex.schema.dropTableIfExists('gov2_drop_probe');
          }
        `,
        'utf8',
      );

      let runner1Creates = 0;
      const runner1Promise = runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: dropDb,
        action: 'latest',
        migrationsDirectory: tmpDir,
        clientFactory: (opts) => {
          runner1Creates += 1;
          return new Client(opts);
        },
      });

      const sessionPid = await entered;

      // Start competing runner while runner1 holds the single-session advisory lock.
      const runner2Promise = runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: dropDb,
        action: 'latest',
        migrationsDirectory: tmpDir,
        lockAcquireTimeoutMs: 5000,
      });

      // Confirm runner2 cannot proceed while sessionPid holds the lock, then terminate sessionPid.
      await cluster.withAdmin(dropDb, async (c) => {
        await c.query('SELECT pg_catalog.pg_terminate_backend($1)', [sessionPid]);
      });
      releasePause();

      const runner1Err = await assertRejectsCode(() => runner1Promise, 'GOV2_LOCK_SESSION_LOST');
      assert.equal(runner1Creates, 1);
      assert.equal(runner1Err.sessionLost, true);
      assert.equal(runner1Err.dbLocalRolledBack, false);
      assert.equal(runner1Err.txOutcome, 'SESSION_LOST_BEFORE_COMMIT');
      assert.equal(runner1Err.partialEffectsPossible, false);

      // Competing runner acquires lock once PG releases runner1's dead session and completes cleanly.
      const runner2Res = await runner2Promise;
      assert.equal(runner2Res.result.applied.length, 1);
      assert.notEqual(runner2Res.backendPid, sessionPid);

      await cluster.withAdmin(dropDb, async (c) => {
        const { rows } = await c.query(
          "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'gov2_drop_probe') AS exists",
        );
        assert.equal(rows[0].exists, true);
      });
    } finally {
      releasePause?.();
      delete globalThis.__gov2F01DropBarrier;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F01 #3 & #6: reports partial effects, avoids reconnect, and preserves persistent ledger lock after multi-step rollback loss', async (t) => {
    if (!requireCluster(t)) return;

    const rbDb = fixtureDbName('notification');
    await cluster.createDatabase(rbDb);
    const rbCap = cluster.issueCapability([rbDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(rbDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: rbDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: rbCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(rbDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-rb-'));
    let releasePause;
    let enteredResolve;
    const entered = new Promise((resolve) => {
      enteredResolve = resolve;
    });
    const pause = new Promise((resolve) => {
      releasePause = resolve;
    });

    try {
      await fs.writeFile(
        path.join(tmpDir, '202612210001_rb_first.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_rb_one', (t) => t.integer('id').primary());
          }
          export async function down(knex) {
            const b = globalThis.__gov2F01RbBarrier;
            if (b && b.active) {
              b.active = false;
              const r = await knex.raw('SELECT pg_catalog.pg_backend_pid() AS pid');
              b.enteredResolve(Number(r.rows[0].pid));
              await b.pause;
              await knex.raw('SELECT 1');
            }
            await knex.schema.dropTableIfExists('gov2_rb_one');
          }
        `,
        'utf8',
      );
      await fs.writeFile(
        path.join(tmpDir, '202612210002_rb_second.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_rb_two', (t) => t.integer('id').primary());
          }
          export async function down(knex) {
            await knex.schema.dropTableIfExists('gov2_rb_two');
          }
        `,
        'utf8',
      );

      await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: rbDb,
        action: 'latest',
        migrationsDirectory: tmpDir,
      });

      globalThis.__gov2F01RbBarrier = { active: true, enteredResolve, pause };
      let creates = 0;
      const rbPromise = runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: rbDb,
        action: 'rollback',
        all: true,
        migrationsDirectory: tmpDir,
        clientFactory: (opts) => {
          creates += 1;
          return new Client(opts);
        },
      });

      const sessionPid = await entered;
      await cluster.withAdmin(rbDb, async (c) => {
        await c.query('SELECT pg_catalog.pg_terminate_backend($1)', [sessionPid]);
      });
      releasePause();

      const rbErr = await assertRejectsCode(() => rbPromise, 'GOV2_LOCK_SESSION_LOST');
      assert.equal(creates, 1);
      assert.equal(rbErr.sessionLost, true);
      assert.equal(rbErr.dbLocalRolledBack, false);
      assert.equal(rbErr.partialEffectsPossible, true);
      assert.equal(rbErr.persistentLockMayBeHeld, true);
      assert.ok(rbErr.committedTxCount >= 1);
      assert.equal(rbErr.txOutcome, 'SESSION_LOST_WITH_PARTIAL_EFFECTS');

      // Runner MUST NOT auto-force-unlock persistent knex_migrations_lock; migration #2 committed dropped, #1 remains.
      await cluster.withAdmin(rbDb, async (c) => {
        const { rows: lockRows } = await c.query(
          'SELECT is_locked FROM migration_meta.knex_migrations_lock',
        );
        assert.equal(Number(lockRows[0].is_locked), 1);
        const { rows: tblRows } = await c.query(
          `SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
        );
        assert.deepEqual(
          tblRows.map((r) => r.tablename),
          ['gov2_rb_one'],
        );
        const { rows: advRows } = await c.query(
          "SELECT COUNT(*)::int AS cnt FROM pg_catalog.pg_locks WHERE locktype = 'advisory' AND pid <> pg_catalog.pg_backend_pid()",
        );
        assert.equal(advRows[0].cnt, 0);
      });

      // Subsequent runner fails closed until explicit DBA unlock.
      await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'notification',
            databaseUrl: migUrl,
            expectedDatabase: rbDb,
            action: 'rollback',
            all: true,
            migrationsDirectory: tmpDir,
          }),
        'GOV2_MIGRATION_LOCKED',
      );

      await cluster.withAdmin(rbDb, async (c) => {
        await c.query('UPDATE migration_meta.knex_migrations_lock SET is_locked = 0');
      });
      const recovered = await runGovernedMigrations({
        service: 'notification',
        databaseUrl: migUrl,
        expectedDatabase: rbDb,
        action: 'rollback',
        all: true,
        migrationsDirectory: tmpDir,
      });
      assert.equal(recovered.result.rolledBack.length, 1);
      assert.equal(recovered.ownership.businessTables, 0);
    } finally {
      releasePause?.();
      delete globalThis.__gov2F01RbBarrier;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F01 #4: handles lost COMMIT acknowledgement honestly with independent DB verification', async (t) => {
    if (!requireCluster(t)) return;

    const commitDb = fixtureDbName('notification');
    await cluster.createDatabase(commitDb);
    const commitCap = cluster.issueCapability([commitDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(commitDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: commitDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: commitCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(commitDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-commit-'));
    try {
      await fs.writeFile(
        path.join(tmpDir, '202612210001_commit_ack_probe.js'),
        `
          export async function up(knex) {
            await knex.schema.createTable('gov2_commit_probe', (t) => t.integer('id').primary());
          }
          export async function down(knex) {
            await knex.schema.dropTableIfExists('gov2_commit_probe');
          }
        `,
        'utf8',
      );

      let armed = true;
      const clientFactory = (opts) => {
        const client = new Client(opts);
        const origQuery = client.query.bind(client);
        client.query = (...args) => {
          const text = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
          const isCommit = /^\s*COMMIT\b/i.test(text);
          const lastIdx = args.length - 1;
          const cb = lastIdx >= 0 && typeof args[lastIdx] === 'function' ? args[lastIdx] : null;
          if (armed && isCommit && cb) {
            armed = false;
            const nextArgs = [...args];
            nextArgs[lastIdx] = (err) => {
              // Real COMMIT already executed on PG; simulate lost acknowledgement.
              const dropErr = Object.assign(new Error('synthetic lost commit ack'), {
                code: 'ECONNRESET',
              });
              cb(err ?? dropErr);
            };
            return origQuery(...nextArgs);
          }
          return origQuery(...args);
        };
        return client;
      };

      const err = await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'notification',
            databaseUrl: migUrl,
            expectedDatabase: commitDb,
            action: 'latest',
            migrationsDirectory: tmpDir,
            clientFactory,
          }),
        'GOV2_COMMIT_OUTCOME_UNKNOWN',
      );
      assert.equal(err.txOutcome, 'COMMIT_OUTCOME_UNKNOWN');
      assert.equal(err.commitOutcomeUnknown, true);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(err.partialEffectsPossible, true);
      assert.equal(err.persistentLockMayBeHeld, true);

      // Independent DBA check confirms table & migration row actually committed.
      await cluster.withAdmin(commitDb, async (c) => {
        const { rows: tblRows } = await c.query(
          "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'gov2_commit_probe') AS exists",
        );
        assert.equal(tblRows[0].exists, true);
        const { rows: migRows } = await c.query(
          'SELECT COUNT(*)::int AS cnt FROM migration_meta.knex_migrations',
        );
        assert.equal(migRows[0].cnt, 1);
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F01 #5: rejects bounded dual-acquire on the pinned session without opening a second connection', async (t) => {
    if (!requireCluster(t)) return;

    const busyDb = fixtureDbName('notification');
    await cluster.createDatabase(busyDb);
    const busyCap = cluster.issueCapability([busyDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(busyDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: busyDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: busyCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(busyDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-dual-'));
    let outerKnexRef = null;
    try {
      await fs.writeFile(
        path.join(tmpDir, '202612210001_dual_acquire.js'),
        `
          export async function up() {
            await globalThis.__gov2F01OuterKnex.raw('SELECT 1');
          }
          export async function down() {}
        `,
        'utf8',
      );

      let creates = 0;
      const err = await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'notification',
            databaseUrl: migUrl,
            expectedDatabase: busyDb,
            action: 'latest',
            migrationsDirectory: tmpDir,
            acquireTimeoutMs: 120,
            clientFactory: (opts) => {
              creates += 1;
              return new Client(opts);
            },
            knexFactory: (cfg) => {
              const inst = knex(cfg);
              outerKnexRef = inst;
              globalThis.__gov2F01OuterKnex = inst;
              return inst;
            },
          }),
        'GOV2_SINGLE_SESSION_BUSY',
      );
      assert.equal(creates, 1);
      assert.ok(outerKnexRef);
      assert.equal(err.dbLocalRolledBack, true);
      assert.equal(err.txOutcome, 'CONFIRMED_ROLLED_BACK');
    } finally {
      delete globalThis.__gov2F01OuterKnex;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F01 #7: detects autocommit partial effects (both seed with committedTxCount=0 and non-tx migration) without false rollback claims', async (t) => {
    if (!requireCluster(t)) return;

    const acDb = fixtureDbName('notification');
    await cluster.createDatabase(acDb);
    const acCap = cluster.issueCapability([acDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(acDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: acDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: acCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const migUrl = cluster.urlFor(acDb, creds.notification.migrator);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-f01-auto-'));
    const migDir = path.join(tmpDir, 'migrations');
    const seedDir = path.join(tmpDir, 'seeds');
    await fs.mkdir(migDir, { recursive: true });
    await fs.mkdir(seedDir, { recursive: true });
    try {
      // Case A: non-transactional migration (config.transaction = false) creates table in autocommit then throws.
      // Knex runs _getLock() in its own 1-statement tx, so committedTxCount can be >= 1 while business table persists.
      await fs.writeFile(
        path.join(migDir, '202612210001_autocommit_partial.js'),
        `
          export const config = { transaction: false };
          export async function up(knex) {
            await knex.schema.createTable('gov2_autocommit_probe', (t) => t.integer('id').primary());
            throw new Error('synthetic autocommit failure');
          }
          export async function down(knex) {
            await knex.schema.dropTableIfExists('gov2_autocommit_probe');
          }
        `,
        'utf8',
      );

      const migErr = await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'notification',
            databaseUrl: migUrl,
            expectedDatabase: acDb,
            action: 'latest',
            migrationsDirectory: migDir,
          }),
        'GOV_UNEXPECTED_ERROR',
      );
      assert.ok(migErr.autocommitWriteCount >= 1);
      assert.equal(migErr.partialEffectsPossible, true);
      assert.equal(migErr.dbLocalRolledBack, false);
      assert.equal(migErr.txOutcome, 'PARTIAL_EFFECTS_ON_FAILURE');

      // Independent verification confirms autocommit table actually persisted.
      await cluster.withAdmin(acDb, async (c) => {
        const { rows } = await c.query(
          "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename = 'gov2_autocommit_probe') AS exists",
        );
        assert.equal(rows[0].exists, true);
      });

      // Case B: autocommit seed writes a row with committedTxCount === 0 then throws.
      await fs.writeFile(
        path.join(seedDir, '01_autocommit_seed_fail.js'),
        `
          export async function seed(knex) {
            await knex('gov2_autocommit_probe').insert({ id: 777 });
            throw new Error('synthetic seed autocommit failure');
          }
        `,
        'utf8',
      );

      const seedErr = await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'notification',
            env: { NODE_ENV: 'test' },
            databaseUrl: migUrl,
            expectedDatabase: acDb,
            action: 'seed',
            migrationsDirectory: migDir,
            seedsDirectory: seedDir,
          }),
        'GOV_UNEXPECTED_ERROR',
      );
      assert.equal(seedErr.committedTxCount, 0);
      assert.ok(seedErr.autocommitWriteCount >= 1);
      assert.equal(seedErr.partialEffectsPossible, true);
      assert.equal(seedErr.dbLocalRolledBack, false);
      assert.equal(seedErr.txOutcome, 'AUTOCOMMIT_PARTIAL_OR_UNKNOWN');

      // Independent verification confirms autocommit seed row persisted despite committedTxCount === 0.
      await cluster.withAdmin(acDb, async (c) => {
        const { rows } = await c.query('SELECT id FROM public.gov2_autocommit_probe ORDER BY id');
        assert.deepEqual(
          rows.map((r) => r.id),
          [777],
        );
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('F02 #1: enforces bidirectional exclusive connection ownership between GOV.1 and GOV.2', async (t) => {
    if (!requireCluster(t)) return;

    assert.equal('ACTIVE_CLIENT_OWNERS' in provisionModule, false);
    assert.equal('TAINTED_CLIENTS' in provisionModule, false);
    assert.equal('untaintConnection' in provisionModule, false);
    assert.equal(typeof provisionModule.withExclusiveClient, 'function');

    const ownDb = fixtureDbName('payment');
    await cluster.createDatabase(ownDb);
    const ownCap = cluster.issueCapability(['postgres', ownDb], { allowPostgresMaintenance: true });
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(ownDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: ownDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: ownCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    // Direction A: GOV.2 holds client -> concurrent GOV.2 and GOV.1 calls are rejected GOV_CONNECTION_BUSY.
    await cluster.withAdmin(ownDb, async (c) => {
      const origQuery = c.query.bind(c);
      let enteredResolve;
      let releaseGate;
      let armed = true;
      const entered = new Promise((r) => {
        enteredResolve = r;
      });
      const gate = new Promise((r) => {
        releaseGate = r;
      });
      c.query = async (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (armed && /pg_try_advisory_xact_lock/i.test(sql)) {
          armed = false;
          enteredResolve();
          await gate;
        }
        return origQuery(...args);
      };

      const gov2InFlight = transferLegacyMigrationLedger({
        client: c,
        service: 'payment',
        databaseName: ownDb,
        capability: ownCap,
        confirmExplicitTransfer: true,
      });

      await entered;
      assert.equal(isConnectionBusy(c), true);

      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: ownDb,
            capability: ownCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_CONNECTION_BUSY',
      );
      await assertRejectsCode(
        () =>
          provisionClusterGovernance({
            maintenanceClient: c,
            targets: [{ service: 'payment', expectedDatabase: ownDb, client: c }],
            environment: 'ci-isolated',
            capability: ownCap,
          }),
        'GOV_CONNECTION_BUSY',
      );
      await assertRejectsCode(
        () =>
          hardenMaintenanceDatabase(c, {
            expectedDatabase: 'postgres',
            environment: 'ci-isolated',
            capability: ownCap,
            explicitPostgresPolicy: true,
          }),
        'GOV_CONNECTION_BUSY',
      );

      releaseGate();
      await assertRejectsCode(() => gov2InFlight, 'GOV2_LEGACY_LEDGER_NOT_FOUND');
      assert.equal(isConnectionBusy(c), false);
      assert.equal(isConnectionTainted(c), false);
    });

    // Direction B: GOV.1 holds client -> concurrent GOV.2 transferLegacyMigrationLedger is rejected GOV_CONNECTION_BUSY.
    await cluster.withAdmin('postgres', async (maint) => {
      const origQuery = maint.query.bind(maint);
      let enteredResolve;
      let releaseGate;
      let armed = true;
      const entered = new Promise((r) => {
        enteredResolve = r;
      });
      const gate = new Promise((r) => {
        releaseGate = r;
      });
      maint.query = async (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (armed && /pg_try_advisory_lock/i.test(sql)) {
          armed = false;
          enteredResolve();
          await gate;
        }
        return origQuery(...args);
      };

      const gov1InFlight = hardenMaintenanceDatabase(maint, {
        expectedDatabase: 'postgres',
        environment: 'ci-isolated',
        capability: ownCap,
        explicitPostgresPolicy: true,
      });

      await entered;
      assert.equal(isConnectionBusy(maint), true);

      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: maint,
            service: 'payment',
            databaseName: 'postgres',
            capability: ownCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_CONNECTION_BUSY',
      );

      releaseGate();
      await gov1InFlight.catch(() => {});
      assert.equal(isConnectionBusy(maint), false);
    });
  });

  it('F02 #2: protects caller open/aborted (25P02) transactions and propagates taint bidirectionally GOV.1 <-> GOV.2', async (t) => {
    if (!requireCluster(t)) return;

    const taintDb = fixtureDbName('payment');
    await cluster.createDatabase(taintDb);
    const taintCap = cluster.issueCapability(['postgres', taintDb], {
      allowPostgresMaintenance: true,
    });
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(taintDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: taintDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: taintCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    // Open caller transaction -> GOV.2 rejects without COMMIT/ROLLBACK and taints for both GOV.2 and GOV.1.
    await cluster.withAdmin(taintDb, async (c) => {
      await c.query('BEGIN');
      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: taintDb,
            capability: taintCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_CALLER_TRANSACTION_ACTIVE',
      );
      assert.equal(err.txOutcome, 'PRE_BEGIN_REJECTED');
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(err.connectionTainted, true);
      assert.equal(isConnectionBusy(c), false);
      assert.equal(isConnectionTainted(c), true);

      // Caller transaction must still be open and usable.
      const { rows } = await c.query('SELECT 1 AS still_open');
      assert.equal(rows[0].still_open, 1);
      await c.query('ROLLBACK');

      // Reuse rejected by both GOV.2 and GOV.1.
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: taintDb,
            capability: taintCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
      await assertRejectsCode(
        () =>
          provisionClusterGovernance({
            maintenanceClient: c,
            targets: [{ service: 'payment', expectedDatabase: taintDb, client: c }],
            environment: 'ci-isolated',
            capability: taintCap,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
      await assertRejectsCode(
        () =>
          hardenMaintenanceDatabase(c, {
            expectedDatabase: 'postgres',
            environment: 'ci-isolated',
            capability: taintCap,
            explicitPostgresPolicy: true,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
    });

    // Aborted caller transaction (25P02) -> GOV.2 rejects & taints without ROLLBACK; GOV.1 also rejects reuse.
    await cluster.withAdmin(taintDb, async (c) => {
      let rollbackCount = 0;
      const origQuery = c.query.bind(c);
      c.query = (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (/^\s*ROLLBACK\b/i.test(sql)) rollbackCount += 1;
        return origQuery(...args);
      };
      await origQuery('BEGIN');
      await assert.rejects(
        () => origQuery('SELECT 1 / 0'),
        (e) => e.code === '22012',
      );

      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: taintDb,
            capability: taintCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_CALLER_TRANSACTION_ACTIVE',
      );
      assert.equal(err.txOutcome, 'PRE_BEGIN_REJECTED');
      assert.equal(err.connectionTainted, true);
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(rollbackCount, 0);
      assert.equal(isConnectionTainted(c), true);
      assert.equal(isConnectionBusy(c), false);
      await assertRejectsCode(
        () =>
          hardenMaintenanceDatabase(c, {
            expectedDatabase: 'postgres',
            environment: 'ci-isolated',
            capability: taintCap,
            explicitPostgresPolicy: true,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
      await origQuery('ROLLBACK');
    });

    // Reverse propagation: GOV.1 taint -> GOV.2 rejects GOV_UNSAFE_CONNECTION.
    await cluster.withAdmin('postgres', async (maint) => {
      await maint.query('BEGIN');
      await assertRejectsCode(
        () =>
          hardenMaintenanceDatabase(maint, {
            expectedDatabase: 'postgres',
            environment: 'ci-isolated',
            capability: taintCap,
            explicitPostgresPolicy: true,
          }),
        'GOV_CALLER_TRANSACTION_ACTIVE',
      );
      assert.equal(isConnectionTainted(maint), true);
      await maint.query('ROLLBACK');

      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: maint,
            service: 'payment',
            databaseName: 'postgres',
            capability: taintCap,
            confirmExplicitTransfer: true,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
    });
  });

  it('F02 #3: classifies BEGIN failure, confirmed ROLLBACK, and ROLLBACK failure accurately', async (t) => {
    if (!requireCluster(t)) return;

    const faultDb = fixtureDbName('payment');
    await cluster.createDatabase(faultDb);
    const faultCap = cluster.issueCapability([faultDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(faultDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: faultDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: faultCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    // 1. BEGIN failure -> BEGIN_FAILED, dbLocalRolledBack=false, tainted.
    await cluster.withAdmin(faultDb, async (c) => {
      const origQuery = c.query.bind(c);
      c.query = (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (/^\s*BEGIN\b/i.test(sql)) {
          return Promise.reject(
            Object.assign(new Error('synthetic begin fail'), { code: '08006' }),
          );
        }
        return origQuery(...args);
      };
      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: faultDb,
            capability: faultCap,
            confirmExplicitTransfer: true,
          }),
        'PG_08006',
      );
      assert.equal(err.txOutcome, 'BEGIN_FAILED');
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(err.connectionTainted, true);
      assert.equal(isConnectionTainted(c), true);
      assert.equal(isConnectionBusy(c), false);
    });

    // 2. Normal mid-tx failure -> CONFIRMED_ROLLED_BACK, client remains untainted and reusable.
    await cluster.withAdmin(faultDb, async (c) => {
      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: faultDb,
            capability: faultCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_LEGACY_LEDGER_NOT_FOUND',
      );
      assert.equal(err.txOutcome, 'CONFIRMED_ROLLED_BACK');
      assert.equal(err.dbLocalRolledBack, true);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(isConnectionTainted(c), false);
      assert.equal(isConnectionBusy(c), false);
    });

    // 3. Mid-tx failure + ROLLBACK failure -> ROLLBACK_FAILED_UNKNOWN, dbLocalRolledBack=false, tainted.
    await cluster.withAdmin(faultDb, async (c) => {
      const origQuery = c.query.bind(c);
      c.query = (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (/^\s*ROLLBACK\b/i.test(sql)) {
          return Promise.reject(
            Object.assign(new Error('synthetic rollback fail'), { code: '08006' }),
          );
        }
        return origQuery(...args);
      };
      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: faultDb,
            capability: faultCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_LEGACY_LEDGER_NOT_FOUND',
      );
      assert.equal(err.txOutcome, 'ROLLBACK_FAILED_UNKNOWN');
      assert.equal(err.rollbackFailed, true);
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(err.partialEffectsPossible, true);
      assert.equal(err.connectionTainted, true);
      assert.equal(isConnectionTainted(c), true);
      assert.equal(isConnectionBusy(c), false);
    });
  });

  it('F02 #4: handles lost COMMIT ack on transferLegacyMigrationLedger without ROLLBACK, taints for GOV.1/GOV.2, and verifies DB state', async (t) => {
    if (!requireCluster(t)) return;

    const xferDb = fixtureDbName('payment');
    await cluster.createDatabase(xferDb);
    const xferCap = cluster.issueCapability([xferDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(xferDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: xferDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: xferCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const legacyKnex = knex({
      client: 'pg',
      connection: cluster.urlFor(xferDb),
      migrations: {
        directory: path.resolve('services/payment-service/src/db/migrations'),
        extension: 'js',
      },
    });
    try {
      await legacyKnex.migrate.latest();
    } finally {
      await legacyKnex.destroy();
    }

    await cluster.withAdmin(xferDb, async (c) => {
      const origQuery = c.query.bind(c);
      let rollbackAfterCommit = 0;
      let commitSeen = false;
      c.query = async (...args) => {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
        if (commitSeen && /^\s*ROLLBACK\b/i.test(sql)) {
          rollbackAfterCommit += 1;
        }
        if (/^\s*COMMIT\b/i.test(sql)) {
          commitSeen = true;
          // Execute real COMMIT on PostgreSQL, then simulate lost acknowledgement.
          await origQuery(...args);
          throw Object.assign(new Error('synthetic lost commit ack'), { code: 'ECONNRESET' });
        }
        return origQuery(...args);
      };

      const err = await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: xferDb,
            capability: xferCap,
            confirmExplicitTransfer: true,
          }),
        'PG_ECONNRESET',
      );
      assert.equal(commitSeen, true);
      assert.equal(rollbackAfterCommit, 0);
      assert.equal(err.txOutcome, 'COMMIT_OUTCOME_UNKNOWN');
      assert.equal(err.commitOutcomeUnknown, true);
      assert.equal(err.dbLocalCommitted, false);
      assert.equal(err.dbLocalRolledBack, false);
      assert.equal(err.connectionTainted, true);
      assert.equal(err.partialEffectsPossible, true);
      assert.equal(isConnectionTainted(c), true);
      assert.equal(isConnectionBusy(c), false);

      // GOV.1 also refuses reusing the tainted client.
      await assertRejectsCode(
        () =>
          provisionClusterGovernance({
            maintenanceClient: c,
            targets: [{ service: 'payment', expectedDatabase: xferDb, client: c }],
            environment: 'ci-isolated',
            capability: xferCap,
          }),
        'GOV_UNSAFE_CONNECTION',
      );
    });

    // Independent DBA session confirms the ledger actually transferred & committed.
    await cluster.withAdmin(xferDb, async (c) => {
      const state = await inspectMigrationLedgerState(c, SERVICE_PROFILES.payment);
      assert.equal(state.state, 'ready');
      assert.equal(state.objects.length, 4);
      const { rows } = await c.query(
        'SELECT COUNT(*)::int AS cnt FROM migration_meta.knex_migrations',
      );
      assert.equal(rows[0].cnt, 7);
    });
  });

  it('A4/F05: verifies PG17 effective search_path before and after pg_temp initialization and rejects unexpected schemas/order', async (t) => {
    if (!requireCluster(t)) return;

    const spDb = fixtureDbName('core');
    await cluster.createDatabase(spDb);
    const spCap = cluster.issueCapability([spDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(spDb) });
      await dbClient.connect();
      try {
        const btreeSql = await fs.readFile(
          new URL('../core/010_btree_gist.sql', import.meta.url),
          'utf8',
        );
        await dbClient.query(btreeSql);
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'core', expectedDatabase: spDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: spCap,
        });
        await dbClient.query('CREATE SCHEMA evil_shadow');
        await dbClient.query('GRANT USAGE ON SCHEMA evil_shadow TO cb_core_app, cb_core_owner');
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    // 1. Runtime & migrator succeed both before temp table (len=2) and after temp table (len=3), using parameterized set_config only.
    for (const [label, connUrl, verifyFn] of [
      [
        'runtime',
        cluster.urlFor(spDb, creds.core.app),
        (c) =>
          verifyRuntimeConnection(c, { profile: SERVICE_PROFILES.core, expectedDatabase: spDb }),
      ],
      [
        'migrator',
        cluster.urlFor(spDb, creds.core.migrator),
        (c) =>
          verifyAndElevateMigratorConnection(c, {
            profile: SERVICE_PROFILES.core,
            expectedDatabase: spDb,
          }),
      ],
    ]) {
      await withPgClient(connUrl, async (c) => {
        const origQuery = c.query.bind(c);
        const setQueries = [];
        c.query = (...args) => {
          const text = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
          if (/\bSET\s+(?:SESSION|LOCAL)\b/i.test(text) || /pg_catalog\.set_config\(/i.test(text)) {
            setQueries.push(text);
          }
          return origQuery(...args);
        };
        await verifyFn(c);
        assert.ok(setQueries.length >= 2, `${label} must invoke parameterized set_config`);
        for (const q of setQueries) {
          assert.ok(
            !/\bSET\s+(?:SESSION|LOCAL)\b/i.test(q),
            `${label} must not emit SET SESSION/LOCAL`,
          );
        }

        const spBefore = await verifyGovernedSearchPath(c, { contextLabel: label });
        assert.deepEqual(spBefore.effective, ['pg_catalog', 'public']);
        assert.equal(spBefore.tempSchemaActive, false);

        // Runtime and migrator do not hold DB TEMP privilege under least-privilege hardening.
        await assert.rejects(
          () => origQuery('CREATE TEMP TABLE a4_temp_denied (id int)'),
          (err) => err.code === '42501',
        );
      });
    }

    // Verify verifyGovernedSearchPath also accepts active pg_temp_<N> at the end on a TEMP-capable PG17 session,
    // and rejects misordered pg_temp, public on that TEMP-capable PG17 session.
    await cluster.withAdmin(spDb, async (c) => {
      await configureGovernedSessionSettings(c, { searchPath: 'public, pg_temp' });
      await c.query('CREATE TEMP TABLE a4_temp_probe (id int)');
      const spAfter = await verifyGovernedSearchPath(c, { contextLabel: 'temp-session' });
      assert.equal(spAfter.tempSchemaActive, true);
      assert.equal(spAfter.effective.length, 3);
      assert.equal(spAfter.effective[0], 'pg_catalog');
      assert.equal(spAfter.effective[1], 'public');
      assert.match(spAfter.effective[2], /^pg_temp_\d+$/);

      await configureGovernedSessionSettings(c, { searchPath: 'pg_temp, public' });
      await assertRejectsCode(
        () => verifyGovernedSearchPath(c, { contextLabel: 'temp-first' }),
        'GOV2_UNSAFE_SEARCH_PATH',
      );
    });

    // 2. Hostile search_path overrides on real PG17 fail closed for both runtime and migrator.
    const hostilePaths = [
      'public, evil_shadow, pg_temp',
      'public, migration_meta, pg_temp',
      'pg_catalog, public, pg_temp',
      'public',
    ];
    for (const badPath of hostilePaths) {
      for (const [connUrl, verifyFn] of [
        [
          cluster.urlFor(spDb, creds.core.app),
          (c) =>
            verifyRuntimeConnection(c, { profile: SERVICE_PROFILES.core, expectedDatabase: spDb }),
        ],
        [
          cluster.urlFor(spDb, creds.core.migrator),
          (c) =>
            verifyAndElevateMigratorConnection(c, {
              profile: SERVICE_PROFILES.core,
              expectedDatabase: spDb,
            }),
        ],
      ]) {
        await withPgClient(connUrl, async (c) => {
          const origQuery = c.query.bind(c);
          c.query = (sql, params, ...rest) => {
            if (
              typeof sql === 'string' &&
              sql.includes("set_config('search_path'") &&
              Array.isArray(params) &&
              params[0] === 'public, pg_temp'
            ) {
              return origQuery(sql, [badPath, params[1]], ...rest);
            }
            return origQuery(sql, params, ...rest);
          };
          await assertRejectsCode(() => verifyFn(c), 'GOV2_UNSAFE_SEARCH_PATH');
        });
      }
    }

    // 3. Rogue migration changing session search_path mid-execution fails closed at post-check.
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebook-gov2-a4-sp-'));
    try {
      await fs.writeFile(
        path.join(tmpDir, '202612220001_tamper_search_path.js'),
        `
          export async function up(knex) {
            await knex.raw("SELECT pg_catalog.set_config('search_path', 'pg_catalog, public, pg_temp', false)");
          }
          export async function down() {}
        `,
        'utf8',
      );
      await assertRejectsCode(
        () =>
          runGovernedMigrations({
            service: 'core',
            databaseUrl: cluster.urlFor(spDb, creds.core.migrator),
            expectedDatabase: spDb,
            action: 'latest',
            migrationsDirectory: tmpDir,
          }),
        'GOV2_UNSAFE_SEARCH_PATH',
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('A4/F05: inspectMigrationLedgerState and transferLegacyMigrationLedger fail closed on wrong relkind', async (t) => {
    if (!requireCluster(t)) return;

    const kindDb = fixtureDbName('payment');
    await cluster.createDatabase(kindDb);
    const kindCap = cluster.issueCapability([kindDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(kindDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'payment', expectedDatabase: kindDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: kindCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    const resetMetaLedgerSql = async (c, bodySql) => {
      const { rows: existing } = await c.query(`
        SELECT c.relname, c.relkind::text AS relkind
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'migration_meta'
          AND c.relname IN (
            'knex_migrations',
            'knex_migrations_lock',
            'knex_migrations_id_seq',
            'knex_migrations_lock_index_seq'
          )
      `);
      for (const obj of existing) {
        const dropVerb =
          obj.relkind === 'v' ? 'DROP VIEW' : obj.relkind === 'S' ? 'DROP SEQUENCE' : 'DROP TABLE';
        await c.query(`${dropVerb} IF EXISTS migration_meta."${obj.relname}" CASCADE`);
      }
      await c.query(bodySql);
    };

    await cluster.withAdmin(kindDb, async (c) => {
      // Case 1: knex_migrations is a VIEW ('v') instead of table ('r').
      await resetMetaLedgerSql(
        c,
        `
          CREATE VIEW migration_meta.knex_migrations AS SELECT 1::int AS id, 'x'::text AS name, 1::int AS batch, now() AS migration_time;
          CREATE TABLE migration_meta.knex_migrations_lock (index serial PRIMARY KEY, is_locked integer);
          INSERT INTO migration_meta.knex_migrations_lock (is_locked) VALUES (0);
          CREATE SEQUENCE migration_meta.knex_migrations_id_seq;
          ALTER VIEW migration_meta.knex_migrations OWNER TO cb_payment_owner;
          ALTER TABLE migration_meta.knex_migrations_lock OWNER TO cb_payment_owner;
          ALTER SEQUENCE migration_meta.knex_migrations_id_seq OWNER TO cb_payment_owner;
          ALTER SEQUENCE migration_meta.knex_migrations_lock_index_seq OWNER TO cb_payment_owner;
          REVOKE ALL ON migration_meta.knex_migrations, migration_meta.knex_migrations_lock FROM PUBLIC;
        `,
      );
      await assertRejectsCode(
        () => inspectMigrationLedgerState(c, SERVICE_PROFILES.payment),
        'GOV2_INCONSISTENT_LEDGER',
      );

      // Case 2: knex_migrations_lock is a VIEW ('v') -> must reject relkind BEFORE querying is_locked.
      await resetMetaLedgerSql(
        c,
        `
          CREATE TABLE migration_meta.knex_migrations (id serial PRIMARY KEY, name text, batch integer, migration_time timestamptz);
          CREATE VIEW migration_meta.knex_migrations_lock AS SELECT (1 / 0)::int AS is_locked;
          CREATE SEQUENCE migration_meta.knex_migrations_lock_index_seq;
          ALTER TABLE migration_meta.knex_migrations OWNER TO cb_payment_owner;
          ALTER VIEW migration_meta.knex_migrations_lock OWNER TO cb_payment_owner;
          ALTER SEQUENCE migration_meta.knex_migrations_id_seq OWNER TO cb_payment_owner;
          ALTER SEQUENCE migration_meta.knex_migrations_lock_index_seq OWNER TO cb_payment_owner;
          REVOKE ALL ON migration_meta.knex_migrations, migration_meta.knex_migrations_lock FROM PUBLIC;
        `,
      );
      await assertRejectsCode(
        () => inspectMigrationLedgerState(c, SERVICE_PROFILES.payment),
        'GOV2_INCONSISTENT_LEDGER',
      );

      // Case 3: knex_migrations_id_seq is a TABLE ('r') instead of sequence ('S').
      await resetMetaLedgerSql(
        c,
        `
          CREATE TABLE migration_meta.knex_migrations (id integer PRIMARY KEY, name text, batch integer, migration_time timestamptz);
          CREATE TABLE migration_meta.knex_migrations_lock (index serial PRIMARY KEY, is_locked integer);
          INSERT INTO migration_meta.knex_migrations_lock (is_locked) VALUES (0);
          CREATE TABLE migration_meta.knex_migrations_id_seq (fake integer);
          ALTER TABLE migration_meta.knex_migrations OWNER TO cb_payment_owner;
          ALTER TABLE migration_meta.knex_migrations_lock OWNER TO cb_payment_owner;
          ALTER TABLE migration_meta.knex_migrations_id_seq OWNER TO cb_payment_owner;
          ALTER SEQUENCE migration_meta.knex_migrations_lock_index_seq OWNER TO cb_payment_owner;
          REVOKE ALL ON migration_meta.knex_migrations, migration_meta.knex_migrations_lock, migration_meta.knex_migrations_id_seq FROM PUBLIC;
        `,
      );
      await assertRejectsCode(
        () => inspectMigrationLedgerState(c, SERVICE_PROFILES.payment),
        'GOV2_INCONSISTENT_LEDGER',
      );

      await resetMetaLedgerSql(c, 'SELECT 1');

      // Case 4: Legacy public.knex_migrations as VIEW fails closed before LOCK TABLE / SELECT.
      await c.query(`
        CREATE VIEW public.knex_migrations AS SELECT 1::int AS id, 'x'::text AS name, 1::int AS batch, now() AS migration_time;
        CREATE TABLE public.knex_migrations_lock (index serial PRIMARY KEY, is_locked integer);
        INSERT INTO public.knex_migrations_lock (is_locked) VALUES (0);
        CREATE SEQUENCE public.knex_migrations_id_seq;
      `);
      await assertRejectsCode(
        () =>
          transferLegacyMigrationLedger({
            client: c,
            service: 'payment',
            databaseName: kindDb,
            capability: kindCap,
            confirmExplicitTransfer: true,
          }),
        'GOV2_INCONSISTENT_LEGACY_LEDGER',
      );
    });
  });

  it('A4/F05: preserves runtime identity, public USAGE-only, metadata isolation, and GOV.4 DML capability', async (t) => {
    if (!requireCluster(t)) return;

    const dmlDb = fixtureDbName('notification');
    await cluster.createDatabase(dmlDb);
    const dmlCap = cluster.issueCapability([dmlDb]);
    await cluster.withAdmin('postgres', async (maint) => {
      const dbClient = new Client({ connectionString: cluster.urlFor(dmlDb) });
      await dbClient.connect();
      try {
        await provisionClusterGovernance({
          maintenanceClient: maint,
          targets: [{ service: 'notification', expectedDatabase: dmlDb, client: dbClient }],
          environment: 'ci-isolated',
          capability: dmlCap,
        });
      } finally {
        await dbClient.end().catch(() => {});
      }
    });

    await runGovernedMigrations({
      service: 'notification',
      databaseUrl: cluster.urlFor(dmlDb, creds.notification.migrator),
      expectedDatabase: dmlDb,
      action: 'latest',
    });

    // Simulate future GOV.4 table DML grant without expanding schema DDL or metadata access.
    await cluster.withAdmin(dmlDb, async (c) => {
      await c.query(`
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_templates TO cb_notification_app;
      `);
    });

    const runtimeKnex = createGovernedRuntimeKnex({
      service: 'notification',
      databaseUrl: cluster.urlFor(dmlDb, creds.notification.app),
      expectedDatabase: dmlDb,
      pool: { min: 0, max: 2 },
    });
    try {
      const tplId = randomUUID();
      await runtimeKnex('notification_templates').insert({
        id: tplId,
        code: 'VERIFY_EMAIL',
        version: 99,
        subject_template: 'Verify',
        body_template: 'Body',
        active: false,
      });
      const fetched = await runtimeKnex('notification_templates').where({ id: tplId }).first();
      assert.equal(fetched?.code, 'VERIFY_EMAIL');

      await runtimeKnex('notification_templates')
        .where({ id: tplId })
        .update({ subject_template: 'Verify v2' });
      const updated = await runtimeKnex('notification_templates').where({ id: tplId }).first();
      assert.equal(updated?.subject_template, 'Verify v2');

      await runtimeKnex('notification_templates').where({ id: tplId }).del();

      await assert.rejects(
        () => runtimeKnex.raw('TRUNCATE TABLE public.notification_templates'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => runtimeKnex.raw('SELECT * FROM public.notification_messages'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => runtimeKnex.raw('SELECT * FROM migration_meta.knex_migrations'),
        (err) => err.code === '42501',
      );
      await assert.rejects(
        () => runtimeKnex.raw('CREATE TABLE public.dml_escalation (id int)'),
        (err) => err.code === '42501',
      );
    } finally {
      await runtimeKnex.destroy();
    }
  });
});
