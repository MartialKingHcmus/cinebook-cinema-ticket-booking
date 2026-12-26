import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServiceServer } from '@cinebook/contracts/lifecycle';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbClient } from './db/client.js';
import { logger } from './shared/logger.js';
import {
  assertNotificationEntrypointSecurity,
  attachNotificationEmailWorker,
  createNotificationInternalRouter,
  loadNotificationRuntimeEntrypointOptions,
} from './shared/runtime-assembly.js';

export { assertNotificationEntrypointSecurity };

export async function startServer({
  loadConfigFn = loadConfig,
  createDbClientFn = createDbClient,
  createAppFn = createApp,
  resolveRuntimeOptionsFn = loadNotificationRuntimeEntrypointOptions,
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
    service: 'notification',
    loadConfig: () => {
      assertNotificationEntrypointSecurity(env);
      return loadConfigFn();
    },
    createDbClient: createDbClientFn,
    createApp: async ({ database, settings, logger: appLog, lifecycle }) => {
      if (runtimeOptions.workerConfig) {
        workerLoop = await attachNotificationEmailWorker({
          database,
          settings,
          lifecycle,
          workerConfig: runtimeOptions.workerConfig,
          logger: appLog,
        });
      }
      const internalRouter = runtimeOptions.internalConfig
        ? createNotificationInternalRouter({
            database,
            settings,
            internalConfig: runtimeOptions.internalConfig,
          })
        : undefined;
      return createAppFn({
        database,
        settings,
        logger: appLog,
        lifecycle,
        ...(internalRouter ? { internalRouter } : {}),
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
