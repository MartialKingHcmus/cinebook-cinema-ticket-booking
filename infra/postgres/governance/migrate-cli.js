import { pathToFileURL } from 'node:url';
import { sanitizeCredentialError } from './credential-config.js';
import { runGovernedMigrations } from './migration-runner.js';
import { SERVICE_PROFILES, assertSafeIdentifier } from './profiles.js';
import { GovernanceError } from './provision.js';

const ALLOWED_ACTIONS = new Set(['latest', 'rollback', 'status']);
const FORBIDDEN_CREDENTIAL_FLAGS = new Set(['--url', '--password', '--database-url', '--token']);

export function parseMigrateCliArgs(argv) {
  if (!Array.isArray(argv)) {
    throw new GovernanceError('GOV2_CLI_INVALID_OPTION', 'CLI arguments must be an array');
  }
  let service;
  let action = 'latest';
  let all = false;
  let expectedDatabase;

  const readFlagValue = (flag, index) => {
    const next = argv[index + 1];
    if (typeof next !== 'string' || next === '' || next.startsWith('-')) {
      throw new GovernanceError(
        'GOV2_CLI_INVALID_OPTION',
        `Option ${flag} requires a non-flag argument`,
      );
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new GovernanceError(
        'GOV2_CLI_UNKNOWN_FLAG',
        'Unsupported CLI flag or positional argument; allowed flags: --service, --action, --database, --all',
      );
    }
    const flagName = arg.split('=')[0];
    if (FORBIDDEN_CREDENTIAL_FLAGS.has(flagName)) {
      throw new GovernanceError(
        'GOV2_CLI_CREDENTIALS_FORBIDDEN',
        'Credential CLI flags are forbidden; provide credentials via <SERVICE>_MIGRATION_DATABASE_URL',
      );
    }
    if (arg === '--service') {
      service = readFlagValue('--service', i);
      i += 1;
    } else if (arg === '--action') {
      action = readFlagValue('--action', i);
      i += 1;
    } else if (arg === '--database') {
      expectedDatabase = readFlagValue('--database', i);
      i += 1;
    } else if (arg === '--all') {
      all = true;
    } else {
      throw new GovernanceError(
        'GOV2_CLI_UNKNOWN_FLAG',
        'Unsupported CLI flag or positional argument; allowed flags: --service, --action, --database, --all',
      );
    }
  }

  if (typeof service !== 'string' || !Object.hasOwn(SERVICE_PROFILES, service)) {
    throw new GovernanceError(
      'GOV2_CLI_INVALID_SERVICE',
      `--service must be one of: ${Object.keys(SERVICE_PROFILES).join(', ')}`,
    );
  }
  if (!ALLOWED_ACTIONS.has(action)) {
    throw new GovernanceError(
      'GOV2_CLI_INVALID_ACTION',
      `--action must be one of: ${[...ALLOWED_ACTIONS].join(', ')}`,
    );
  }
  if (all && action !== 'rollback') {
    throw new GovernanceError(
      'GOV2_CLI_INVALID_OPTION',
      '--all is only valid with --action rollback',
    );
  }
  if (expectedDatabase !== undefined) {
    try {
      assertSafeIdentifier(expectedDatabase, '--database');
    } catch {
      throw new GovernanceError(
        'GOV2_CLI_INVALID_OPTION',
        '--database must be a valid PostgreSQL identifier',
      );
    }
  }

  return Object.freeze({ service, action, all, expectedDatabase });
}

export async function runMigrateCli(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseMigrateCliArgs(argv);
  return runGovernedMigrations({
    service: parsed.service,
    env,
    expectedDatabase: parsed.expectedDatabase,
    action: parsed.action,
    all: parsed.all,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMigrateCli()
    .then((summary) => {
      console.log(JSON.stringify(summary));
    })
    .catch((error) => {
      const safe = sanitizeCredentialError('migrate_cli', error);
      console.error(JSON.stringify({ error: safe.code, message: safe.message }));
      process.exitCode = 1;
    });
}
