import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServiceServer } from '@cinebook/contracts/lifecycle';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbClient } from './db/client.js';
import { logger } from './shared/logger.js';

function isEnvFlagEnabled(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function assertPaymentEntrypointSecurity(env = process.env) {
  if (isEnvFlagEnabled(env.ENABLE_DEFERRED_PAYMENT_WEBHOOKS)) {
    throw new Error(
      'Payment startup blocked (M065-PAY-01): deferred payment webhook delivery cannot be enabled before TV5/An review',
    );
  }
}

export async function startServer({
  loadConfigFn = loadConfig,
  createDbClientFn = createDbClient,
  createAppFn = createApp,
  env = process.env,
  logger: appLogger = logger,
  timeouts,
  attachSignalHandlers = true,
  exit,
  afterInit,
} = {}) {
  return startServiceServer({
    service: 'payment',
    loadConfig: () => {
      assertPaymentEntrypointSecurity(env);
      return loadConfigFn();
    },
    createDbClient: createDbClientFn,
    createApp: createAppFn,
    logger: appLogger,
    timeouts,
    attachSignalHandlers,
    exit,
    afterInit,
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch(() => {
    process.exit(1);
  });
}
