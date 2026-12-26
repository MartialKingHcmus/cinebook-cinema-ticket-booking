import { z } from 'zod';
import {
  formatSafeEnvValidationError,
  loadGovernedMigrationConfig,
  loadGovernedRuntimeConfig,
  resolveGovernanceMode,
} from '../../../../infra/postgres/governance/credential-config.js';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORE_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORE_DATABASE_URL: z
    .url()
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'Must be a PostgreSQL URL',
    ),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
});

export function loadConfig(env = process.env) {
  const governanceMode = resolveGovernanceMode(env);
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(formatSafeEnvValidationError('Core', result.error));
  if (governanceMode === 'governed') {
    const governed = loadGovernedRuntimeConfig({
      service: 'core',
      env,
      governanceMode: 'governed',
    });
    return {
      nodeEnv: result.data.NODE_ENV,
      port: result.data.CORE_PORT,
      databaseUrl: governed.databaseUrl,
      webOrigin: result.data.WEB_ORIGIN,
      governanceMode: 'governed',
      databaseName: governed.databaseName,
      dbSsl: governed.ssl,
    };
  }
  return {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.CORE_PORT,
    databaseUrl: result.data.CORE_DATABASE_URL,
    webOrigin: result.data.WEB_ORIGIN,
    governanceMode: 'legacy',
  };
}

export function loadMigrationConfig(env = process.env, options = {}) {
  return loadGovernedMigrationConfig({
    service: 'core',
    env,
    expectedDatabase: options.expectedDatabase,
  });
}
