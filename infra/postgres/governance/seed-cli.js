import { pathToFileURL } from 'node:url';
import { sanitizeCredentialError } from './credential-config.js';
import { runGovernedSeedsByTier } from './migration-runner.js';
import { SERVICE_PROFILES, assertSafeIdentifier } from './profiles.js';
import { GovernanceError } from './provision.js';

const ALLOWED_TIERS = new Set(['reference', 'demo', 'all']);
const FORBIDDEN_CREDENTIAL_FLAGS = new Set(['--url', '--password', '--database-url', '--token']);

export function parseSeedCliArgs(argv) {
  if (!Array.isArray(argv)) {
    throw new GovernanceError('GOV3_CLI_INVALID_OPTION', 'CLI arguments must be an array');
  }
  let service;
  let tier = 'reference';
  let expectedDatabase;

  const readFlagValue = (flag, index) => {
    const next = argv[index + 1];
    if (typeof next !== 'string' || next === '' || next.startsWith('-')) {
      throw new GovernanceError('GOV3_CLI_INVALID_OPTION', `Option ${flag} requires a value`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new GovernanceError('GOV3_CLI_UNKNOWN_FLAG', 'Unsupported CLI argument');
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
    } else if (arg === '--tier') {
      tier = readFlagValue('--tier', i);
      i += 1;
    } else if (arg === '--database') {
      expectedDatabase = readFlagValue('--database', i);
      i += 1;
    } else {
      throw new GovernanceError(
        'GOV3_CLI_UNKNOWN_FLAG',
        'Unsupported CLI flag or positional argument; allowed flags: --service, --tier, --database',
      );
    }
  }

  if (typeof service !== 'string' || !Object.hasOwn(SERVICE_PROFILES, service)) {
    throw new GovernanceError(
      'GOV3_CLI_INVALID_SERVICE',
      `--service must be one of: ${Object.keys(SERVICE_PROFILES).join(', ')}`,
    );
  }
  if (!ALLOWED_TIERS.has(tier)) {
    throw new GovernanceError(
      'GOV3_INVALID_SEED_TIER',
      `--tier must be one of: ${[...ALLOWED_TIERS].join(', ')}`,
    );
  }
  if (expectedDatabase !== undefined) {
    try {
      assertSafeIdentifier(expectedDatabase, '--database');
    } catch {
      throw new GovernanceError(
        'GOV3_CLI_INVALID_OPTION',
        '--database must be a valid PostgreSQL identifier',
      );
    }
  }

  return Object.freeze({ service, tier, expectedDatabase });
}

export async function runSeedCli(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseSeedCliArgs(argv);
  return runGovernedSeedsByTier({
    service: parsed.service,
    tier: parsed.tier,
    expectedDatabase: parsed.expectedDatabase,
    env,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSeedCli()
    .then((summary) => {
      console.log(JSON.stringify(summary));
    })
    .catch((err) => {
      const safe = sanitizeCredentialError('seed-cli', err);
      console.error(JSON.stringify({ code: safe.code, message: safe.message }));
      process.exitCode = 1;
    });
}
