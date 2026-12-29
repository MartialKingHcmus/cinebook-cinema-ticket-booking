import { z } from 'zod';
import { webOriginSchema } from './web-origin.js';
import {
  formatSafeEnvValidationError,
  loadGovernedMigrationConfig,
  loadGovernedRuntimeConfig,
  resolveGovernanceMode,
} from '../../../../infra/postgres/governance/credential-config.js';

const emptyToUndefined = (value) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  NOTIFICATION_PORT: z.coerce.number().int().min(1).max(65535).default(3003),
  NOTIFICATION_DATABASE_URL: z
    .url()
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'Must be a PostgreSQL URL',
    ),
  WEB_ORIGIN: webOriginSchema.default('http://localhost:5173'),
  EMAIL_QR_ORIGIN: z.preprocess(emptyToUndefined, webOriginSchema.optional()),
});

export function loadConfig(env = process.env) {
  const governanceMode = resolveGovernanceMode(env);
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(formatSafeEnvValidationError('Notification', result.error));
  const emailQrOrigin = result.data.EMAIL_QR_ORIGIN;
  if (governanceMode === 'governed') {
    const governed = loadGovernedRuntimeConfig({
      service: 'notification',
      env,
      governanceMode: 'governed',
    });
    return {
      nodeEnv: result.data.NODE_ENV,
      port: result.data.NOTIFICATION_PORT,
      databaseUrl: governed.databaseUrl,
      webOrigin: result.data.WEB_ORIGIN,
      ...(emailQrOrigin ? { emailQrOrigin } : {}),
      governanceMode: 'governed',
      databaseName: governed.databaseName,
      dbSsl: governed.ssl,
    };
  }
  return {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.NOTIFICATION_PORT,
    databaseUrl: result.data.NOTIFICATION_DATABASE_URL,
    webOrigin: result.data.WEB_ORIGIN,
    ...(emailQrOrigin ? { emailQrOrigin } : {}),
    governanceMode: 'legacy',
  };
}

export function loadMigrationConfig(env = process.env, options = {}) {
  return loadGovernedMigrationConfig({
    service: 'notification',
    env,
    expectedDatabase: options.expectedDatabase,
  });
}
