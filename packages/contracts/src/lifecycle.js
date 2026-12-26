import { toSafeDiagnosticError } from './http-errors.js';

export const DEFAULT_READINESS_TIMEOUT_MS = 2_000;
export const MAX_READINESS_TIMEOUT_MS = 5_000;
export const MIN_READINESS_TIMEOUT_MS = 100;

export const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 5_000;
export const DEFAULT_HEADERS_TIMEOUT_MS = 15_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

function assertPositiveBoundedInt(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export class ReadinessUnavailableError extends Error {
  constructor(message = 'Service is not ready', reason = 'SERVICE_UNAVAILABLE') {
    super(message);
    this.name = 'ReadinessUnavailableError';
    this.code = reason;
    this.isAppError = true;
    this.status = 503;
    this.statusCode = 503;
  }
}

export function createReadinessProbe({
  database,
  timeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
  isShuttingDown = () => false,
  isStarted = () => true,
} = {}) {
  const effectiveTimeoutMs = assertPositiveBoundedInt(
    timeoutMs,
    MIN_READINESS_TIMEOUT_MS,
    MAX_READINESS_TIMEOUT_MS,
    'Readiness probe timeoutMs',
  );

  let inFlightProbe = null;

  async function runSingleProbe() {
    let timer;
    let settled = false;
    try {
      const rawQuery = database.raw('select 1');
      const queryPromise =
        rawQuery && typeof rawQuery.timeout === 'function'
          ? Promise.resolve(rawQuery.timeout(effectiveTimeoutMs, { cancel: true }))
          : Promise.resolve(rawQuery);

      // Attach defensive catch so a timed-out query settling later never triggers unhandledRejection.
      queryPromise.catch(() => {});

      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          if (!settled) {
            reject(
              new ReadinessUnavailableError(
                'Database readiness probe timed out',
                'READINESS_TIMEOUT',
              ),
            );
          }
        }, effectiveTimeoutMs);
        timer.unref?.();
      });

      await Promise.race([queryPromise, timeoutPromise]);
      settled = true;
    } finally {
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  return Object.freeze({
    timeoutMs: effectiveTimeoutMs,
    async check() {
      if (typeof isShuttingDown === 'function' && isShuttingDown()) {
        throw new ReadinessUnavailableError('Service is shutting down', 'SERVICE_DRAINING');
      }
      if (typeof isStarted === 'function' && !isStarted()) {
        throw new ReadinessUnavailableError('Service is initializing', 'SERVICE_STARTING');
      }
      if (!database || typeof database.raw !== 'function') {
        throw new ReadinessUnavailableError(
          'Database client is not initialized',
          'SERVICE_UNAVAILABLE',
        );
      }

      if (!inFlightProbe) {
        inFlightProbe = runSingleProbe().finally(() => {
          inFlightProbe = null;
        });
      }

      await inFlightProbe;

      if (typeof isShuttingDown === 'function' && isShuttingDown()) {
        throw new ReadinessUnavailableError('Service is shutting down', 'SERVICE_DRAINING');
      }
    },
  });
}

export function applyHttpServerTimeouts(
  server,
  {
    keepAliveTimeoutMs = DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
    headersTimeoutMs = DEFAULT_HEADERS_TIMEOUT_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  } = {},
) {
  if (!server || typeof server !== 'object') {
    throw new TypeError('applyHttpServerTimeouts requires a Node HTTP server');
  }
  const keepAlive = assertPositiveBoundedInt(keepAliveTimeoutMs, 1, 120_000, 'keepAliveTimeoutMs');
  const headers = assertPositiveBoundedInt(headersTimeoutMs, 2, 300_000, 'headersTimeoutMs');
  const request = assertPositiveBoundedInt(requestTimeoutMs, 1, 600_000, 'requestTimeoutMs');
  if (headers <= keepAlive) {
    throw new RangeError('headersTimeoutMs must be strictly greater than keepAliveTimeoutMs');
  }

  server.keepAliveTimeout = keepAlive;
  server.headersTimeout = headers;
  server.requestTimeout = request;

  return Object.freeze({
    keepAliveTimeoutMs: keepAlive,
    headersTimeoutMs: headers,
    requestTimeoutMs: request,
  });
}

export function createLifecycleController({
  service,
  database = null,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  logger,
} = {}) {
  const effectiveShutdownMs = assertPositiveBoundedInt(
    shutdownTimeoutMs,
    50,
    120_000,
    'shutdownTimeoutMs',
  );

  let state = 'starting';
  let activeDatabase = database;
  let activeServer = null;
  let destroyPromise = null;
  let shutdownPromise = null;
  const cleanupHooks = [];

  function setDatabase(db) {
    if (db && typeof db !== 'object' && typeof db !== 'function') {
      throw new TypeError('Database client must be an object, function, or null');
    }
    activeDatabase = db ?? null;
  }

  function setServer(server) {
    activeServer = server ?? null;
  }

  function markReady() {
    if (state === 'starting') {
      state = 'ready';
    }
  }

  function registerCleanupHook(name, fn) {
    if (typeof name === 'function' && fn === undefined) {
      cleanupHooks.push({ name: 'cleanup_hook', fn: name });
      return;
    }
    if (typeof fn !== 'function') {
      throw new TypeError('Cleanup hook callback must be a function');
    }
    cleanupHooks.push({
      name: typeof name === 'string' && name.trim() ? name.trim() : 'cleanup_hook',
      fn,
    });
  }

  async function destroyDbOnce() {
    if (destroyPromise) {
      return destroyPromise;
    }
    const db = activeDatabase;
    destroyPromise = (async () => {
      if (db && typeof db.destroy === 'function') {
        await db.destroy();
      }
    })();
    return destroyPromise;
  }

  async function closeServerGracefully() {
    const server = activeServer;
    if (!server || typeof server.close !== 'function' || server.listening === false) {
      return;
    }
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        if (err) reject(err);
        else resolve();
      };
      try {
        server.close((err) => {
          if (err && err.code === 'ERR_SERVER_NOT_RUNNING') {
            return finish(null);
          }
          return finish(err || null);
        });
        server.closeIdleConnections?.();
      } catch (err) {
        finish(err);
      }
    });
  }

  async function executeCleanupSequence() {
    const hookErrors = [];
    for (let i = cleanupHooks.length - 1; i >= 0; i -= 1) {
      const hook = cleanupHooks[i];
      try {
        await hook.fn();
      } catch (error) {
        hookErrors.push({ hook: hook.name, err: toSafeDiagnosticError(error) });
        logger?.error?.(
          {
            service,
            hook: hook.name,
            err: toSafeDiagnosticError(error),
          },
          'lifecycle cleanup hook failed',
        );
      }
    }

    let dbDestroyError = null;
    try {
      await destroyDbOnce();
    } catch (error) {
      dbDestroyError = toSafeDiagnosticError(error);
      logger?.error?.(
        { service, err: dbDestroyError },
        'database pool destroy failed during shutdown',
      );
    }

    let serverCloseError = null;
    try {
      await closeServerGracefully();
    } catch (error) {
      serverCloseError = toSafeDiagnosticError(error);
      logger?.error?.(
        { service, err: serverCloseError },
        'HTTP server close failed during shutdown',
      );
    }

    return { hookErrors, dbDestroyError, serverCloseError };
  }

  async function shutdown(reason = 'shutdown') {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    if (state !== 'stopped') {
      state = 'draining';
    }
    logger?.info?.({ service, reason }, 'service draining initiated');

    shutdownPromise = (async () => {
      let timer;
      let timedOut = false;
      const runPromise = (async () => {
        // Close HTTP server first so in-flight HTTP requests finish cleanly while refusing new sockets,
        // or run hooks + db.destroy even if server was never started.
        let serverCloseError = null;
        try {
          await closeServerGracefully();
        } catch (error) {
          serverCloseError = toSafeDiagnosticError(error);
          logger?.error?.(
            { service, err: serverCloseError },
            'HTTP server close failed during shutdown',
          );
        }

        const hookErrors = [];
        for (let i = cleanupHooks.length - 1; i >= 0; i -= 1) {
          const hook = cleanupHooks[i];
          try {
            await hook.fn();
          } catch (error) {
            hookErrors.push({ hook: hook.name, err: toSafeDiagnosticError(error) });
            logger?.error?.(
              { service, hook: hook.name, err: toSafeDiagnosticError(error) },
              'lifecycle cleanup hook failed',
            );
          }
        }

        let dbDestroyError = null;
        try {
          await destroyDbOnce();
        } catch (error) {
          dbDestroyError = toSafeDiagnosticError(error);
          logger?.error?.(
            { service, err: dbDestroyError },
            'database pool destroy failed during shutdown',
          );
        }

        return { hookErrors, dbDestroyError, serverCloseError };
      })();

      runPromise.catch(() => {});

      const deadlinePromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          activeServer?.closeAllConnections?.();
          resolve({
            hookErrors: [],
            dbDestroyError: null,
            serverCloseError: null,
          });
        }, effectiveShutdownMs);
        timer.unref?.();
      });

      try {
        const result = await Promise.race([runPromise, deadlinePromise]);
        if (timedOut) {
          logger?.error?.(
            { service, shutdownTimeoutMs: effectiveShutdownMs },
            'service shutdown exceeded deadline',
          );
          // Best-effort ensure DB destroy runs even if server.close hung on an active socket.
          destroyDbOnce().catch(() => {});
        }
        state = 'stopped';
        return {
          timedOut,
          ...result,
        };
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    })();

    return shutdownPromise;
  }

  async function abortStartup() {
    if (state !== 'stopped') {
      state = 'draining';
    }
    const result = await executeCleanupSequence();
    state = 'stopped';
    return result;
  }

  return Object.freeze({
    service,
    getState: () => state,
    isStarted: () => state === 'ready',
    isShuttingDown: () => state === 'draining' || state === 'stopped',
    setDatabase,
    setServer,
    markReady,
    registerCleanupHook,
    destroyDbOnce,
    shutdown,
    abortStartup,
  });
}

export async function startServiceServer({
  service,
  loadConfig,
  createDbClient,
  createApp,
  logger,
  timeouts = {},
  attachSignalHandlers = true,
  exit = (code) => process.exit(code),
  afterInit,
} = {}) {
  const config = loadConfig();
  const lifecycle = createLifecycleController({
    service,
    shutdownTimeoutMs: timeouts.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
    logger,
  });

  let database = null;
  let server = null;
  const signalHandlers = new Map();

  function detachSignals() {
    for (const [signal, handler] of signalHandlers.entries()) {
      process.removeListener(signal, handler);
    }
    signalHandlers.clear();
  }

  try {
    database = createDbClient(config);
    lifecycle.setDatabase(database);

    if (typeof afterInit === 'function') {
      await afterInit({ config, database, lifecycle });
    }

    const app = await createApp({
      database,
      settings: config,
      logger,
      lifecycle,
    });

    server = app.listen(config.port);
    lifecycle.setServer(server);
    applyHttpServerTimeouts(server, timeouts);

    await new Promise((resolve, reject) => {
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      server.once('listening', onListening);
      server.once('error', onError);
    });

    if (attachSignalHandlers) {
      for (const signal of ['SIGINT', 'SIGTERM']) {
        const handler = () => {
          lifecycle
            .shutdown(signal)
            .then((result) => {
              detachSignals();
              const hasErrors =
                result.timedOut ||
                result.hookErrors.length > 0 ||
                Boolean(result.dbDestroyError) ||
                Boolean(result.serverCloseError);
              exit(hasErrors ? 1 : 0);
            })
            .catch(() => {
              detachSignals();
              exit(1);
            });
        };
        signalHandlers.set(signal, handler);
        process.on(signal, handler);
      }
    }

    lifecycle.markReady();
    logger?.info?.({ service, port: config.port }, `${service} listening`);

    return Object.freeze({
      config,
      database,
      server,
      lifecycle,
      stop: async (reason = 'stop') => {
        detachSignals();
        return lifecycle.shutdown(reason);
      },
    });
  } catch (error) {
    detachSignals();
    logger?.error?.({ service, err: toSafeDiagnosticError(error) }, `${service} startup failed`);
    await lifecycle.abortStartup().catch(() => {});
    throw error;
  }
}

export function createPollingWorkerLoop({
  name = 'worker',
  tick,
  pollIntervalMs = 5_000,
  maxBurstIterations = 25,
  isBusyResult = (result) => result !== 'IDLE' && result !== 0 && result !== false,
  onIdle = null,
  logger,
  isShuttingDown = () => false,
} = {}) {
  if (typeof tick !== 'function') {
    throw new TypeError('createPollingWorkerLoop requires a tick function');
  }
  const intervalMs = assertPositiveBoundedInt(pollIntervalMs, 100, 3_600_000, 'pollIntervalMs');
  const maxBurst = assertPositiveBoundedInt(maxBurstIterations, 1, 500, 'maxBurstIterations');

  let running = false;
  let stopped = false;
  let timer = null;
  let inFlightPromise = null;
  let stopPromise = null;

  function scheduleNext(delayMs = intervalMs) {
    if (!running || stopped || isShuttingDown()) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void runCycle();
    }, delayMs);
    timer.unref?.();
  }

  async function runCycle() {
    if (!running || stopped || isShuttingDown() || inFlightPromise) {
      return;
    }
    inFlightPromise = (async () => {
      let iterations = 0;
      try {
        while (!stopped && !isShuttingDown() && iterations < maxBurst) {
          iterations += 1;
          const result = await tick();
          if (!isBusyResult(result)) {
            onIdle?.(result);
            break;
          }
        }
      } catch (error) {
        logger?.warn?.(
          { worker: name, err: toSafeDiagnosticError(error) },
          'background worker tick failed',
        );
      } finally {
        inFlightPromise = null;
        if (!stopped && !isShuttingDown()) {
          scheduleNext(iterations >= maxBurst ? 100 : intervalMs);
        }
      }
    })();
    return inFlightPromise;
  }

  return Object.freeze({
    name,
    isRunning: () => running && !stopped,
    start({ immediate = false } = {}) {
      if (stopped || running) {
        return;
      }
      running = true;
      if (immediate) {
        void runCycle();
      } else {
        scheduleNext(intervalMs);
      }
    },
    triggerNow: () => runCycle(),
    async stop() {
      if (stopPromise) {
        return stopPromise;
      }
      stopped = true;
      running = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      stopPromise = inFlightPromise ? inFlightPromise.catch(() => {}) : Promise.resolve();
      return stopPromise;
    },
  });
}
