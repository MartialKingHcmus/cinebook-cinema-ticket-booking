import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServiceServer } from '@cinebook/contracts/lifecycle';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbClient } from './db/client.js';
import { logger } from './shared/logger.js';
import {
  assertPaymentEntrypointSecurity,
  attachPaymentWebhookWorker,
  createPaymentInternalRouter,
  loadPaymentRuntimeEntrypointOptions,
} from './shared/runtime-assembly.js';

export { assertPaymentEntrypointSecurity };

export async function startServer({
  loadConfigFn = loadConfig,
  createDbClientFn = createDbClient,
  createAppFn = createApp,
  resolveRuntimeOptionsFn = loadPaymentRuntimeEntrypointOptions,
  env = process.env,
  logger: appLogger = logger,
  timeouts,
  attachSignalHandlers = true,
  exit,
  afterInit,
} = {}) {
  const runtimeOptions = (await resolveRuntimeOptionsFn(env)) ?? {};
  let workerLoop = null;

  const started = await startServiceServer({
    service: 'payment',
    loadConfig: () => {
      assertPaymentEntrypointSecurity(env);
      return loadConfigFn();
    },
    createDbClient: createDbClientFn,
    createApp: ({ database, settings, logger: appLog, lifecycle }) => {
      if (runtimeOptions.workerConfig) {
        workerLoop = attachPaymentWebhookWorker({
          database,
          lifecycle,
          workerConfig: runtimeOptions.workerConfig,
          logger: appLog,
        });
      }
      const internalRouter = runtimeOptions.internalConfig
        ? createPaymentInternalRouter({
            database,
            settings,
            internalConfig: runtimeOptions.internalConfig,
            vnpayConfig: runtimeOptions.vnpayConfig,
          })
        : undefined;
      return createAppFn({
        database,
        settings,
        logger: appLog,
        lifecycle,
        ...(internalRouter ? { internalRouter } : {}),
        ...(runtimeOptions.vnpayConfig && { vnpayConfig: runtimeOptions.vnpayConfig }),
      });
    },
    logger: appLogger,
    timeouts,
    attachSignalHandlers,
    exit,
    afterInit,
  });

  workerLoop?.start();
  return started;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch(() => {
    process.exit(1);
  });
}
