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
  attachShowtimeLifecycleWorker,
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
  let createdApp = null;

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
      createdApp = app;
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
      if (runtimeOptions.showtimeLifecycleWorkerConfig?.enableShowtimeLifecycleWorker) {
        if (!database) {
          throw new Error(
            'Core startup blocked: ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER requires database client',
          );
        }
        showtimeLifecycleLoop = attachShowtimeLifecycleWorker({
          lifecycle,
          database,
          pollIntervalMs: runtimeOptions.showtimeLifecycleWorkerConfig.pollIntervalMs,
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

  let attachedWsServer = null;
  if (runtimeOptions.wsConfig?.enableSeatAvailabilityWs) {
    if (!started?.server || !createdApp || !started?.lifecycle) {
      await started?.stop?.('ws_attach_failed').catch(() => {});
      throw new Error(
        'Core startup blocked: ENABLE_TV4_SEAT_AVAILABILITY_WS requires initialized app, server, and lifecycle',
      );
    }
    try {
      attachedWsServer = attachCoreSeatAvailabilityWs({
        server: started.server,
        lifecycle: started.lifecycle,
        app: createdApp,
        settings: started.config,
        trustedProxyIps: runtimeOptions.wsConfig.trustedProxyIps ?? [],
        logger: appLogger,
      });
    } catch (error) {
      await started.stop('ws_attach_failed').catch(() => {});
      throw error;
    }
  }

  sweeperLoop?.start();
  showtimeLifecycleLoop?.start({ immediate: true });
  if (!attachedWsServer) {
    return started;
  }
  const originalStop = started.stop;
  return Object.freeze({
    ...started,
    // Drain upgraded WebSocket sockets before lifecycle.shutdown() calls server.close().
    stop: async (reason = 'stop') => {
      await attachedWsServer.close();
      return originalStop(reason);
    },
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch(() => {
    process.exit(1);
  });
}
