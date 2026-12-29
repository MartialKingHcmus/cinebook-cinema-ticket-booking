import { pathToFileURL } from 'node:url';
import {
  ALLOWED_PROVISION_ENVIRONMENTS,
  MAINTENANCE_DATABASES,
  assertSafeEnvVarName,
  assertSafeIdentifier,
  getServiceProfile,
} from './profiles.js';
import { verifyDisposableCapability } from './disposable-cluster.js';
import {
  GovernanceError,
  hardenMaintenanceDatabase,
  provisionClusterGovernance,
} from './provision.js';

const BOOLEAN_FLAGS = new Set(['harden-maintenance-db']);
const VALUE_FLAGS = new Set([
  'service',
  'expected-db',
  'confirm-target',
  'environment',
  'url-env',
  'cluster-id',
  'cluster-kind',
]);

export function parseCliArgs(argv) {
  const args = {};
  const seen = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== 'string' || !token.startsWith('--')) {
      throw new GovernanceError('GOV_CLI_INVALID_ARG', 'Unexpected positional CLI argument');
    }
    const key = token.slice(2);
    if (key === 'skip-extension-check') {
      throw new GovernanceError(
        'GOV_EXTENSION_POLICY_LOCKED',
        '--skip-extension-check is disallowed; mandatory service extensions (Core btree_gist) cannot be bypassed',
      );
    }
    if (seen.has(key)) {
      throw new GovernanceError('GOV_CLI_DUPLICATE_FLAG', `Duplicate CLI flag --${key}`);
    }

    if (BOOLEAN_FLAGS.has(key)) {
      seen.add(key);
      args[key] = true;
      continue;
    }

    if (VALUE_FLAGS.has(key)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new GovernanceError('GOV_CLI_MISSING_VALUE', `Missing value for CLI flag --${key}`);
      }
      seen.add(key);
      args[key] = argv[i + 1];
      i += 1;
      continue;
    }

    throw new GovernanceError('GOV_CLI_UNKNOWN_FLAG', 'Unsupported CLI flag');
  }

  if (args['harden-maintenance-db'] && args.service) {
    throw new GovernanceError(
      'GOV_CLI_CONFLICT',
      'Cannot combine --harden-maintenance-db with --service',
    );
  }
  return args;
}

export async function runProvisionCli(argv = process.argv.slice(2), runtimeContext = {}) {
  const args = parseCliArgs(argv);
  assertSafeEnvVarName(args['url-env'] ?? 'GOV_DBA_DATABASE_URL');
  const expectedDatabase = assertSafeIdentifier(args['expected-db'], '--expected-db');
  const environment = args.environment ?? 'local-isolated';

  if (!ALLOWED_PROVISION_ENVIRONMENTS.includes(environment)) {
    throw new GovernanceError(
      'GOV_UNSUPPORTED_ENV',
      `--environment must be one of: ${ALLOWED_PROVISION_ENVIRONMENTS.join(', ')}`,
    );
  }
  if (args['confirm-target'] !== expectedDatabase) {
    throw new GovernanceError(
      'GOV_CONFIRMATION_REQUIRED',
      '--confirm-target must exactly match --expected-db',
    );
  }

  // CLI arguments/URLs cannot mint a trusted capability; an unforgeable in-process
  // harness capability and bound clients are strictly required before any mutation.
  const capability = runtimeContext.capability;
  await verifyDisposableCapability(capability, {
    expectedDatabase,
    mode: args['harden-maintenance-db'] ? 'maintenance' : 'service-target',
  });

  if (args['harden-maintenance-db']) {
    if (!MAINTENANCE_DATABASES.includes(expectedDatabase)) {
      throw new GovernanceError(
        'GOV_UNAUTHORIZED_DB',
        `--harden-maintenance-db only supports ${MAINTENANCE_DATABASES.join(', ')}`,
      );
    }
    if (!runtimeContext.maintenanceClient) {
      throw new GovernanceError(
        'GOV_UNVERIFIED_CLUSTER',
        'Harness-bound maintenanceClient is required for CLI execution',
      );
    }
    const res = await hardenMaintenanceDatabase(runtimeContext.maintenanceClient, {
      expectedDatabase,
      environment,
      capability,
      explicitPostgresPolicy: true,
    });
    return { mode: 'maintenance-hardening', ...res };
  }

  const profile = getServiceProfile(args.service);
  if (!runtimeContext.maintenanceClient || !runtimeContext.targetClient) {
    throw new GovernanceError(
      'GOV_UNVERIFIED_CLUSTER',
      'Harness-bound maintenanceClient and targetClient are required for CLI execution',
    );
  }

  const [result] = await provisionClusterGovernance({
    maintenanceClient: runtimeContext.maintenanceClient,
    targets: [
      {
        client: runtimeContext.targetClient,
        service: profile.service,
        expectedDatabase,
        requireExtensions: profile.requiredExtensions.length > 0,
      },
    ],
    environment,
    capability,
    hardenPostgresMaintenance: false,
  });
  return result;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  runProvisionCli(process.argv.slice(2))
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((err) => {
      const code = err?.code ?? 'GOV_CLI_ERROR';
      console.error(`[${code}] ${err?.message ?? 'CLI execution failed'}`);
      process.exitCode = 1;
    });
}
