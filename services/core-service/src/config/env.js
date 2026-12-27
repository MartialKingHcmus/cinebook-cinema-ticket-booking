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

export const DEFAULT_GLOBAL_RATE_LIMIT_MAX = 120;
export const DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_MS = 60_000;
export const MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX = 600;

export function resolveGlobalRateLimitConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const rawAllow = env.CORE_ALLOW_E2E_RATE_LIMIT_BUDGET;
  const normalizedAllow = typeof rawAllow === 'string' ? rawAllow.trim().toLowerCase() : '';
  const rawMax = env.CORE_GLOBAL_RATE_LIMIT_MAX;
  const normalizedMax = typeof rawMax === 'string' ? rawMax.trim() : '';

  if (normalizedAllow !== '' && normalizedAllow !== 'false' && normalizedAllow !== 'true') {
    throw new Error('Invalid CORE_ALLOW_E2E_RATE_LIMIT_BUDGET (expected true or false)');
  }

  const allowE2eBudget = normalizedAllow === 'true';
  if (!allowE2eBudget) {
    if (normalizedMax !== '') {
      throw new Error(
        'CORE_GLOBAL_RATE_LIMIT_MAX requires CORE_ALLOW_E2E_RATE_LIMIT_BUDGET=true in non-production environments',
      );
    }
    return {
      windowMs: DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_MS,
      max: DEFAULT_GLOBAL_RATE_LIMIT_MAX,
      isOverride: false,
    };
  }

  if (nodeEnv === 'production') {
    throw new Error('CORE_ALLOW_E2E_RATE_LIMIT_BUDGET is forbidden when NODE_ENV=production');
  }

  if (!/^\d+$/.test(normalizedMax)) {
    throw new Error(
      `CORE_GLOBAL_RATE_LIMIT_MAX must be an integer between ${DEFAULT_GLOBAL_RATE_LIMIT_MAX} and ${MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX} when CORE_ALLOW_E2E_RATE_LIMIT_BUDGET=true`,
    );
  }

  const parsedMax = Number.parseInt(normalizedMax, 10);
  if (
    parsedMax < DEFAULT_GLOBAL_RATE_LIMIT_MAX ||
    parsedMax > MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX
  ) {
    throw new Error(
      `CORE_GLOBAL_RATE_LIMIT_MAX must be between ${DEFAULT_GLOBAL_RATE_LIMIT_MAX} and ${MAX_ISOLATED_E2E_GLOBAL_RATE_LIMIT_MAX}`,
    );
  }

  return {
    windowMs: DEFAULT_GLOBAL_RATE_LIMIT_WINDOW_MS,
    max: parsedMax,
    isOverride: parsedMax !== DEFAULT_GLOBAL_RATE_LIMIT_MAX,
  };
}

export function loadConfig(env = process.env) {
  const governanceMode = resolveGovernanceMode(env);
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(formatSafeEnvValidationError('Core', result.error));
  const globalRateLimit = resolveGlobalRateLimitConfig({
    ...env,
    NODE_ENV: result.data.NODE_ENV,
  });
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
      globalRateLimit,
    };
  }
  return {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.CORE_PORT,
    databaseUrl: result.data.CORE_DATABASE_URL,
    webOrigin: result.data.WEB_ORIGIN,
    governanceMode: 'legacy',
    globalRateLimit,
  };
}

export function loadMigrationConfig(env = process.env, options = {}) {
  return loadGovernedMigrationConfig({
    service: 'core',
    env,
    expectedDatabase: options.expectedDatabase,
  });
}
