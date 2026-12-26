import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sanitizeCredentialError } from './credential-config.js';
import { verifyDeploymentReadinessEnv } from './deployment-readiness.js';
import { SERVICE_PROFILES } from './profiles.js';
import { GovernanceError } from './provision.js';
import { decryptAndVerifyBackupEnvelope } from './backup-restore.js';

const FORBIDDEN_CREDENTIAL_FLAGS = new Set([
  '--url',
  '--password',
  '--database-url',
  '--token',
  '--key',
  '--encryption-key',
]);

export function parseOpsReadinessCliArgs(argv) {
  if (!Array.isArray(argv)) {
    throw new GovernanceError('GOV5_CLI_INVALID_OPTION', 'CLI arguments must be an array');
  }

  let action;
  let service;
  let filePath;
  let requireBackupKey = false;

  const readFlagValue = (flag, index) => {
    const next = argv[index + 1];
    if (typeof next !== 'string' || next === '' || next.startsWith('-')) {
      throw new GovernanceError('GOV5_CLI_INVALID_OPTION', `Option ${flag} requires a value`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new GovernanceError('GOV5_CLI_UNKNOWN_FLAG', 'Unsupported CLI argument');
    }
    const flagName = arg.split('=')[0];
    if (FORBIDDEN_CREDENTIAL_FLAGS.has(flagName)) {
      throw new GovernanceError(
        'GOV2_CLI_CREDENTIALS_FORBIDDEN',
        'Credential or encryption key CLI flags are forbidden; use environment variables',
      );
    }
    if (arg === '--action') {
      action = readFlagValue('--action', i);
      i += 1;
    } else if (arg === '--service') {
      service = readFlagValue('--service', i);
      i += 1;
    } else if (arg === '--file') {
      filePath = readFlagValue('--file', i);
      i += 1;
    } else if (arg === '--require-backup-key') {
      requireBackupKey = true;
    } else {
      throw new GovernanceError(
        'GOV5_CLI_UNKNOWN_FLAG',
        'Unsupported CLI flag; allowed: --action, --service, --file, --require-backup-key',
      );
    }
  }

  if (action !== 'verify-env' && action !== 'verify-backup') {
    throw new GovernanceError(
      'GOV5_CLI_INVALID_ACTION',
      '--action must be verify-env or verify-backup',
    );
  }
  if (typeof service !== 'string' || !Object.hasOwn(SERVICE_PROFILES, service)) {
    throw new GovernanceError(
      'GOV5_CLI_INVALID_SERVICE',
      `--service must be one of: ${Object.keys(SERVICE_PROFILES).join(', ')}`,
    );
  }
  if (action === 'verify-backup' && (!filePath || filePath.includes('\0'))) {
    throw new GovernanceError('GOV5_CLI_INVALID_OPTION', '--file is required for verify-backup');
  }

  return Object.freeze({ action, service, filePath, requireBackupKey });
}

export async function runOpsReadinessCli(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseOpsReadinessCliArgs(argv);
  if (parsed.action === 'verify-env') {
    const summary = verifyDeploymentReadinessEnv({
      service: parsed.service,
      env,
      requireBackupKey: parsed.requireBackupKey,
    });
    if (!summary.ready) {
      throw new GovernanceError('GOV5_DEPLOYMENT_NOT_READY', summary.errors.join('; '));
    }
    return summary;
  }

  const rawJson = await fs.readFile(parsed.filePath, 'utf8');
  const envelope = JSON.parse(rawJson);
  const payload = decryptAndVerifyBackupEnvelope(envelope, {
    encryptionKey: env?.GOV_BACKUP_ENCRYPTION_KEY,
    expectedService: parsed.service,
  });
  return Object.freeze({
    verified: true,
    service: payload.service,
    databaseName: payload.databaseName,
    createdAt: payload.createdAt,
    migrationCount: payload.migrations.length,
    tableCount: Object.keys(payload.tables).length,
    payloadSha256: envelope.header.payloadSha256,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runOpsReadinessCli()
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => {
      const safe = sanitizeCredentialError('ops-readiness-cli', err);
      console.error(JSON.stringify({ code: safe.code, message: safe.message }));
      process.exitCode = 1;
    });
}
