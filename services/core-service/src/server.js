import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServiceServer } from '@cinebook/contracts/lifecycle';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbClient } from './db/client.js';
import { logger } from './shared/logger.js';
import {
  attachCoreBookingSweeper,
  attachCoreSeatAvailabilityWs,
  loadCoreRuntimeEntrypointOptions,
} from './shared/runtime-assembly.js';

export async function startServer({
  loadConfigFn = loadConfig,
  createDbClientFn = createDbClient,
  createAppFn = createApp,
  resolveRuntimeOptionsFn = loadCoreRuntimeEntrypointOptions,
  env = process.env,
  logger: appLogger = logger,
  timeouts,
  attachSignalHandlers = true,
  exit,
  afterInit,
} = {}) {
  const runtimeOptions = (await resolveRuntimeOptionsFn(env)) ?? {};
  let sweeperLoop = null;

  const started = await startServiceServer({
    service: 'core',
    loadConfig: loadConfigFn,
    createDbClient: createDbClientFn,
    createApp: ({ database, settings, logger: appLog, lifecycle }) => {
      const app = createAppFn({
        database,
        settings,
        logger: appLog,
        lifecycle,
        ...(runtimeOptions.authConfig ? { authConfig: runtimeOptions.authConfig } : {}),
        ...(runtimeOptions.notificationClient
          ? { notificationClient: runtimeOptions.notificationClient }
          : {}),
        ...(runtimeOptions.featureConfig ? { featureConfig: runtimeOptions.featureConfig } : {}),
      });
      if (runtimeOptions.workerConfig?.enableBookingSweeper) {
        const mountedBookings = app.locals?.coreFeatureAssembly?.bookingsModule;
        if (!mountedBookings?.sweeper) {
          throw new Error(
            'Core startup blocked: ENABLE_CORE_BOOKING_SWEEPER requires mounted bookings module',
          );
        }
        sweeperLoop = attachCoreBookingSweeper({
          lifecycle,
          sweeper: mountedBookings.sweeper,
          pollIntervalMs: runtimeOptions.workerConfig.pollIntervalMs,
          logger: appLog,
        });
      }
      return app;
    },
    logger: appLogger,
    timeouts,
    attachSignalHandlers,
    exit,
    afterInit: async (ctx) => {
      if (runtimeOptions.wsConfig?.enableSeatAvailabilityWs && ctx?.server && ctx?.app) {
        attachCoreSeatAvailabilityWs({
          server: ctx.server,
          lifecycle: ctx.lifecycle,
          app: ctx.app,
          settings: ctx.config,
          trustedProxyIps: runtimeOptions.wsConfig.trustedProxyIps ?? [],
          logger: appLogger,
        });
      }
      if (typeof afterInit === 'function') {
        await afterInit(ctx);
      }
    },
  });

  sweeperLoop?.start();
  return started;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch(() => {
    process.exit(1);
  });
}
