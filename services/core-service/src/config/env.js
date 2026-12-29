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
export const DEFAULT_DB_POOL_MIN = 0;
export const DEFAULT_DB_POOL_MAX = 10;
export const MAX_DB_POOL_SIZE = 50;

export function resolveDbPoolConfig(env = process.env) {
  const parseBound = (name, fallback, minAllowed) => {
    const raw = env[name];
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      return fallback;
    }
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) {
      throw new Error(`Invalid ${name} (expected integer ${minAllowed}..${MAX_DB_POOL_SIZE})`);
    }
    const parsed = Number.parseInt(text, 10);
    if (parsed < minAllowed || parsed > MAX_DB_POOL_SIZE) {
      throw new Error(`${name} must be between ${minAllowed} and ${MAX_DB_POOL_SIZE}`);
    }
    return parsed;
  };
  const min = parseBound('CORE_DB_POOL_MIN', DEFAULT_DB_POOL_MIN, 0);
  const max = parseBound('CORE_DB_POOL_MAX', DEFAULT_DB_POOL_MAX, 1);
  if (min > max) {
    throw new Error('CORE_DB_POOL_MIN must be less than or equal to CORE_DB_POOL_MAX');
  }
  return { min, max };
}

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
  const dbPool = resolveDbPoolConfig(env);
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
      dbPool,
      globalRateLimit,
    };
  }
  return {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.CORE_PORT,
    databaseUrl: result.data.CORE_DATABASE_URL,
    webOrigin: result.data.WEB_ORIGIN,
    governanceMode: 'legacy',
    dbPool,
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
