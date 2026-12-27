import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServiceServer } from '@cinebook/contracts/lifecycle';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createDbClient } from './db/client.js';
import { createShowtimeLifecycleWorker } from './modules/showtimes/showtimes.lifecycle-worker.js';
import { logger } from './shared/logger.js';
import {
  attachCoreBookingSweeper,
  attachCoreShowtimeLifecycleWorker,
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
  let showtimeLifecycleLoop = null;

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
      if (runtimeOptions.workerConfig?.enableShowtimeLifecycleWorker) {
        const showtimeLifecycleWorker = createShowtimeLifecycleWorker({
          database,
          logger: appLog,
        });
        showtimeLifecycleLoop = attachCoreShowtimeLifecycleWorker({
          lifecycle,
          worker: showtimeLifecycleWorker,
          pollIntervalMs: runtimeOptions.workerConfig.showtimeLifecyclePollIntervalMs,
          logger: appLog,
        });
      }
      return app;
    },
    logger: appLogger,
    timeouts,
    attachSignalHandlers,
    exit,
    afterInit,
  });

  sweeperLoop?.start();
  showtimeLifecycleLoop?.start({ immediate: true });
  return started;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch(() => {
    process.exit(1);
  });
}
