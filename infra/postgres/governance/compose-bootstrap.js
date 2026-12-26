import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  applyGovernedObjectAcls,
  inspectLiveGovernanceState,
  provisionNotificationRetentionRoleAndRoutines,
  validateDevRolePairsForService,
} from './acl-policy.js';
import { sanitizeCredentialError } from './credential-config.js';
import { runGovernedMigrations, runGovernedSeedsByTier } from './migration-runner.js';
import { SERVICE_PROFILES, assertSafeIdentifier, quoteIdent } from './profiles.js';
import { applyBaselineDatabasePrivileges } from './provision.js';

const coreReq = createRequire(
  new URL('../../../services/core-service/package.json', import.meta.url),
);
const { Client } = coreReq('pg');

function sqlPasswordLiteral(password) {
  return `'${String(password).replaceAll("'", "''")}'`;
}

async function ensureRole(client, roleName, { canLogin, inherit, password }) {
  const roleIdent = quoteIdent(roleName);
  const { rows } = await client.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [
    roleName,
  ]);
  const attrs = [
    canLogin ? 'LOGIN' : 'NOLOGIN',
    inherit ? 'INHERIT' : 'NOINHERIT',
    'NOSUPERUSER',
    'NOCREATEDB',
    'NOCREATEROLE',
    'NOREPLICATION',
    'NOBYPASSRLS',
    canLogin ? `PASSWORD ${sqlPasswordLiteral(password)}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (rows.length === 0) {
    await client.query(`CREATE ROLE ${roleIdent} WITH ${attrs}`);
  } else {
    await client.query(`ALTER ROLE ${roleIdent} WITH ${attrs}`);
  }
}

export async function bootstrapDatabaseGovernance(
  adminUrl,
  service,
  passwords,
  { targetDatabase = undefined, runnerEnv = undefined, devPairs = [] } = {},
) {
  const profile = SERVICE_PROFILES[service];
  const resolvedDb = targetDatabase ?? profile.sharedDatabase;
  assertSafeIdentifier(resolvedDb, 'targetDatabase');
  const validatedDevPairs = validateDevRolePairsForService(profile.service, devPairs);
  const devGroupRoles = validatedDevPairs.map((pair) => pair.groupRole);
  const effectiveEnv = runnerEnv ?? {
    NODE_ENV: process.env.NODE_ENV ?? 'development',
    DB_GOVERNANCE_MODE: 'governed',
    DB_ALLOW_LOCAL_PLAINTEXT_FIXTURE: '1',
    DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT:
      process.env.DB_ALLOW_COMPOSE_PRIVATE_PLAINTEXT === '1' ? '1' : '0',
    DB_SSL_MODE: 'disable',
  };

  const client = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await ensureRole(client, profile.ownerRole, { canLogin: false, inherit: true });
    await ensureRole(client, profile.migratorRole, {
      canLogin: true,
      inherit: false,
      password: passwords.migrator,
    });
    await ensureRole(client, profile.appRole, {
      canLogin: true,
      inherit: true,
      password: passwords.app,
    });
    for (const pair of validatedDevPairs) {
      await ensureRole(client, pair.groupRole, { canLogin: false, inherit: true });
      if (pair.password) {
        await ensureRole(client, pair.loginRole, {
          canLogin: true,
          inherit: true,
          password: pair.password,
        });
      }
      await client.query(
        `GRANT ${quoteIdent(pair.groupRole)} TO ${quoteIdent(pair.loginRole)} WITH INHERIT TRUE, SET FALSE, ADMIN FALSE`,
      );
    }

    const ownerIdent = quoteIdent(profile.ownerRole);
    const migratorIdent = quoteIdent(profile.migratorRole);

    await client.query(
      `GRANT ${ownerIdent} TO ${migratorIdent} WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`,
    );

    await applyBaselineDatabasePrivileges(client, {
      profile,
      expectedDatabase: resolvedDb,
      devGroupRoles,
    });

    if (profile.service === 'core') {
      await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public');
    }
  } finally {
    await client.end().catch(() => {});
  }

  const parsedAdmin = new URL(adminUrl);
  const host = parsedAdmin.hostname;
  const port = parsedAdmin.port || '5432';
  const migratorUrl = `postgresql://${profile.migratorRole}:${encodeURIComponent(passwords.migrator)}@${host}:${port}/${resolvedDb}`;

  await runGovernedMigrations({
    service: profile.service,
    databaseUrl: migratorUrl,
    expectedDatabase: resolvedDb,
    action: 'latest',
    env: effectiveEnv,
  });

  await runGovernedSeedsByTier({
    service: profile.service,
    tier: 'reference',
    databaseUrl: migratorUrl,
    expectedDatabase: resolvedDb,
    env: effectiveEnv,
  });

  const dbaClient = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await dbaClient.connect();
  try {
    await applyGovernedObjectAcls(dbaClient, {
      service: profile.service,
      expectedDatabase: resolvedDb,
      syntheticDevPairs: validatedDevPairs,
    });
    if (profile.service === 'notification' && passwords.retention) {
      await provisionNotificationRetentionRoleAndRoutines(dbaClient, {
        retentionPassword: passwords.retention,
        expectedDatabase: resolvedDb,
      });
    }
    return await inspectLiveGovernanceState(dbaClient, {
      service: profile.service,
      expectedDatabase: resolvedDb,
      syntheticDevPairs: validatedDevPairs,
      checkRetention: profile.service === 'notification' && Boolean(passwords.retention),
    });
  } finally {
    await dbaClient.end().catch(() => {});
  }
}

export async function runComposeBootstrap(env = process.env) {
  await bootstrapDatabaseGovernance(env.COMPOSE_CORE_ADMIN_URL, 'core', {
    migrator: env.CB_CORE_MIGRATOR_PASSWORD,
    app: env.CB_CORE_APP_PASSWORD,
  });
  await bootstrapDatabaseGovernance(env.COMPOSE_PAYMENT_ADMIN_URL, 'payment', {
    migrator: env.CB_PAYMENT_MIGRATOR_PASSWORD,
    app: env.CB_PAYMENT_APP_PASSWORD,
  });
  await bootstrapDatabaseGovernance(env.COMPOSE_NOTIFICATION_ADMIN_URL, 'notification', {
    migrator: env.CB_NOTIFICATION_MIGRATOR_PASSWORD,
    app: env.CB_NOTIFICATION_APP_PASSWORD,
    retention: env.CB_NOTIFICATION_RETENTION_PASSWORD,
  });
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runComposeBootstrap()
    .then(() => console.log('Compose governed initialization completed'))
    .catch((err) => {
      const safe = sanitizeCredentialError('compose-bootstrap', err);
      console.error(JSON.stringify({ code: safe.code, message: safe.message }));
      process.exitCode = 1;
    });
}
