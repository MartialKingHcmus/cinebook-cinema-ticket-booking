import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { inspectLiveGovernanceState } from './acl-policy.js';
import { sanitizeCredentialError } from './credential-config.js';
import { SERVICE_PROFILES, assertSafeIdentifier } from './profiles.js';
import { GovernanceError } from './provision.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

const FORBIDDEN_CREDENTIAL_FLAGS = new Set(['--url', '--password', '--database-url', '--token']);

export function parseInspectCliArgs(argv) {
  if (!Array.isArray(argv)) {
    throw new GovernanceError('GOV4_CLI_INVALID_OPTION', 'CLI arguments must be an array');
  }
  let service;
  let expectedDatabase;
  let checkRetention = false;

  const readFlagValue = (flag, index) => {
    const next = argv[index + 1];
    if (typeof next !== 'string' || next === '' || next.startsWith('-')) {
      throw new GovernanceError('GOV4_CLI_INVALID_OPTION', `Option ${flag} requires a value`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new GovernanceError('GOV4_CLI_UNKNOWN_FLAG', 'Unsupported CLI argument');
    }
    const flagName = arg.split('=')[0];
    if (FORBIDDEN_CREDENTIAL_FLAGS.has(flagName)) {
      throw new GovernanceError(
        'GOV2_CLI_CREDENTIALS_FORBIDDEN',
        'Credential CLI flags are forbidden; provide isolated admin URL via GOV_DBA_DATABASE_URL',
      );
    }
    if (arg === '--service') {
      service = readFlagValue('--service', i);
      i += 1;
    } else if (arg === '--database') {
      expectedDatabase = readFlagValue('--database', i);
      i += 1;
    } else if (arg === '--check-retention') {
      checkRetention = true;
    } else {
      throw new GovernanceError(
        'GOV4_CLI_UNKNOWN_FLAG',
        'Unsupported CLI flag; allowed flags: --service, --database, --check-retention',
      );
    }
  }

  if (typeof service !== 'string' || !Object.hasOwn(SERVICE_PROFILES, service)) {
    throw new GovernanceError(
      'GOV4_CLI_INVALID_SERVICE',
      `--service must be one of: ${Object.keys(SERVICE_PROFILES).join(', ')}`,
    );
  }
  if (!expectedDatabase) {
    throw new GovernanceError('GOV4_CLI_INVALID_OPTION', '--database is required');
  }
  assertSafeIdentifier(expectedDatabase, '--database');

  return Object.freeze({ service, expectedDatabase, checkRetention });
}

export async function runInspectCli(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseInspectCliArgs(argv);
  const adminUrl = env?.GOV_DBA_DATABASE_URL;
  if (typeof adminUrl !== 'string' || adminUrl.trim() === '') {
    throw new GovernanceError(
      'GOV4_MISSING_ADMIN_URL',
      'GOV_DBA_DATABASE_URL is required for standalone governance inspection',
    );
  }
  const client = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    return await inspectLiveGovernanceState(client, parsed);
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runInspectCli()
    .then((summary) => {
      console.log(
        JSON.stringify({
          service: summary.service,
          database: summary.database,
          classifiedRelationCount: summary.classifiedRelationCount,
          classifiedRoutineCount: summary.classifiedRoutineCount,
        }),
      );
    })
    .catch((err) => {
      const safe = sanitizeCredentialError('inspect-cli', err);
      console.error(JSON.stringify({ code: safe.code, message: safe.message }));
      process.exitCode = 1;
    });
}
