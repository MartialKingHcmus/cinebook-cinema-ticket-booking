import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLifecycleController } from '@cinebook/contracts/lifecycle';
import { describe, expect, it, vi } from 'vitest';
import { buildLocalDemoSecretsEnv } from '../../../scripts/generate-local-env.mjs';
import { startServer } from '../src/server.js';
import {
  attachShowtimeLifecycleWorker,
  loadCoreRuntimeEntrypointOptions,
} from '../src/shared/runtime-assembly.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function createDbStub() {
  const db = () => {
    const chain = {
      where: () => chain,
      whereIn: () => chain,
      andWhere: () => chain,
      update: async () => 0,
    };
    return chain;
  };
  db.raw = async () => ({ rows: [{ '?column?': 1, now: new Date().toISOString() }] });
  db.transaction = async (fn) => fn(Object.assign(db, { fn: { now: () => new Date() } }));
  db.destroy = vi.fn(async () => {});
  return db;
}

describe('B47 Group A — Showtime lifecycle worker wiring and config', () => {
  it('defaults disabled when unset or false, and enables with 15000ms default independently of TV4/Auth', async () => {
    const unsetOpts = await loadCoreRuntimeEntrypointOptions({ NODE_ENV: 'test' });
    expect(unsetOpts.showtimeLifecycleWorkerConfig).toBeUndefined();

    const falseOpts = await loadCoreRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'false',
    });
    expect(falseOpts.showtimeLifecycleWorkerConfig).toBeUndefined();

    const enabledOpts = await loadCoreRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
    });
    expect(enabledOpts.authConfig).toBeUndefined();
    expect(enabledOpts.workerConfig).toBeUndefined();
    expect(enabledOpts.showtimeLifecycleWorkerConfig).toEqual({
      enableShowtimeLifecycleWorker: true,
      pollIntervalMs: 15_000,
    });

    const customOpts = await loadCoreRuntimeEntrypointOptions({
      NODE_ENV: 'test',
      ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
      CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '100',
    });
    expect(customOpts.showtimeLifecycleWorkerConfig.pollIntervalMs).toBe(100);
  });

  it('rejects invalid CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS values', async () => {
    for (const bad of ['', '   ', 'abc', '99', '3600001', '1500.5', '-100']) {
      await expect(
        loadCoreRuntimeEntrypointOptions({
          NODE_ENV: 'test',
          ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
          CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: bad,
        }),
      ).rejects.toThrow(/CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS/);
    }
  });

  it('validates required dependencies on attachShowtimeLifecycleWorker', () => {
    const lifecycle = createLifecycleController({ service: 'core', logger: {} });
    expect(() => attachShowtimeLifecycleWorker()).toThrow(TypeError);
    expect(() => attachShowtimeLifecycleWorker({ lifecycle })).toThrow(TypeError);
    expect(() => attachShowtimeLifecycleWorker({ syncLifecycle: async () => ({}) })).toThrow(
      TypeError,
    );
  });

  it('executes immediately, polls at interval, never bursts when busy, prevents same-process overlap, and recovers from transient failures', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const info = vi.fn();
      const lifecycle = createLifecycleController({ service: 'core', logger: { warn, info } });

      let callCount = 0;
      let activeCalls = 0;
      let maxConcurrent = 0;
      let releaseFirst;

      const syncLifecycle = vi.fn(async () => {
        callCount += 1;
        activeCalls += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCalls);
        try {
          if (callCount === 1) {
            await new Promise((resolve) => {
              releaseFirst = resolve;
            });
            return { startedCount: 2, completedCount: 1, at: '2026-12-27T09:00:00.000Z' };
          }
          if (callCount === 2) {
            throw new Error('temporary db connection reset password=super-secret');
          }
          return { startedCount: 0, completedCount: 0, at: '2026-12-27T09:00:01.000Z' };
        } finally {
          activeCalls -= 1;
        }
      });

      const loop = attachShowtimeLifecycleWorker({
        lifecycle,
        syncLifecycle,
        pollIntervalMs: 250,
        logger: { warn, info },
      });

      loop.start({ immediate: true });
      await Promise.resolve();
      expect(callCount).toBe(1);

      // Concurrent trigger while tick 1 is still in flight must NOT overlap.
      await loop.triggerNow();
      expect(callCount).toBe(1);
      expect(maxConcurrent).toBe(1);

      // Release tick 1 — returns positive counts, but isBusyResult: () => false prevents bursting.
      releaseFirst();
      await vi.advanceTimersByTimeAsync(10);
      expect(callCount).toBe(1);
      expect(info).toHaveBeenCalledTimes(1);
      expect(info.mock.calls[0][0]).toEqual({
        worker: 'core-showtime-lifecycle-worker',
        startedCount: 2,
        completedCount: 1,
        at: '2026-12-27T09:00:00.000Z',
      });

      // Tick 2 throws temporary error; worker must survive and log without sensitive fields.
      await vi.advanceTimersByTimeAsync(250);
      expect(callCount).toBe(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0].worker).toBe('core-showtime-lifecycle-worker');
      expect(JSON.stringify(warn.mock.calls[0])).not.toContain('super-secret');

      // Tick 3 runs normally after transient failure (worker did not die).
      await vi.advanceTimersByTimeAsync(250);
      expect(callCount).toBe(3);

      // Shutdown registers cleanup hook, stops loop, and prevents any further polling.
      await lifecycle.shutdown('test-complete');
      await vi.advanceTimersByTimeAsync(2000);
      expect(callCount).toBe(3);
      expect(loop.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks startup when enabled without database client, and wires auto-polling + clean shutdown via startServer', async () => {
    await expect(
      startServer({
        env: {
          NODE_ENV: 'test',
          CORE_PORT: '0',
          DB_GOVERNANCE_MODE: 'fixture',
          DB_SSL_MODE: 'disable',
          CORE_DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5433/core_db',
          WEB_ORIGIN: 'http://localhost:5173',
          ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
          CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '150',
        },
        loadConfigFn: () => ({
          service: 'core',
          nodeEnv: 'test',
          port: 0,
          databaseUrl: 'postgresql://user:pass@127.0.0.1:5433/core_db',
          webOrigin: 'http://localhost:5173',
        }),
        createDbClientFn: () => null,
        attachSignalHandlers: false,
      }),
    ).rejects.toThrow(/requires database client/);

    const dbStub = createDbStub();
    let transactionCount = 0;
    dbStub.transaction = async (fn) => {
      transactionCount += 1;
      return fn(Object.assign(dbStub, { fn: { now: () => new Date() } }));
    };

    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        CORE_PORT: '0',
        DB_GOVERNANCE_MODE: 'fixture',
        DB_SSL_MODE: 'disable',
        CORE_DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5433/core_db',
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '120',
      },
      loadConfigFn: () => ({
        service: 'core',
        nodeEnv: 'test',
        port: 0,
        databaseUrl: 'postgresql://user:pass@127.0.0.1:5433/core_db',
        webOrigin: 'http://localhost:5173',
      }),
      createDbClientFn: () => dbStub,
      attachSignalHandlers: false,
    });

    try {
      // immediate: true must trigger automatically before polling interval elapses.
      await vi.waitFor(() => {
        expect(transactionCount).toBeGreaterThanOrEqual(1);
      });
    } finally {
      await started.stop('unit-test');
    }

    const countAfterStop = transactionCount;
    await new Promise((r) => setTimeout(r, 350));
    expect(transactionCount).toBe(countAfterStop);
    expect(dbStub.destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps .env.example disabled by default, compose.yaml enabled with override, and generate-local-env enabled', async () => {
    const envExample = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
    expect(envExample).toMatch(/^ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER=false$/m);
    expect(envExample).toMatch(/^CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS=15000$/m);

    const composeYaml = fs.readFileSync(path.join(REPO_ROOT, 'compose.yaml'), 'utf8');
    expect(composeYaml).toContain(
      'ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: ${ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER:-true}',
    );
    expect(composeYaml).toContain(
      'CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: ${CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS:-15000}',
    );

    const generated = await buildLocalDemoSecretsEnv();
    expect(generated).toMatch(/^ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER=true$/m);
    expect(generated).toMatch(/^CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS=15000$/m);
  });
});
