import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createLifecycleController } from '@cinebook/contracts/lifecycle';
import { createShowtimeLifecycleWorker } from '../src/modules/showtimes/showtimes.lifecycle-worker.js';
import { startServer } from '../src/server.js';
import {
  attachCoreShowtimeLifecycleWorker,
  loadCoreRuntimeEntrypointOptions,
} from '../src/shared/runtime-assembly.js';

function createDbStub({ transactionImpl } = {}) {
  const db = () => {
    const chain = {
      where: () => chain,
      whereIn: () => chain,
      andWhere: () => chain,
      join: () => chain,
      select: () => chain,
      orderBy: async () => [],
      first: async () => null,
      insert: async () => [],
      update: async () => 0,
      del: async () => 0,
    };
    return chain;
  };
  db.fn = { now: () => 'NOW()' };
  db.raw = async (sql) => {
    if (String(sql).includes('clock_timestamp')) {
      return { rows: [{ now: new Date('2026-12-27T12:00:00.000Z') }] };
    }
    return { rows: [{ '?column?': 1 }] };
  };
  db.transaction =
    transactionImpl ??
    vi.fn(async (callback) => {
      const trx = () => {
        const chain = {
          where: () => chain,
          whereIn: () => chain,
          andWhere: () => chain,
          update: async () => 0,
        };
        return chain;
      };
      trx.fn = { now: () => 'NOW()' };
      return callback(trx);
    });
  db.destroy = vi.fn(async () => {});
  return db;
}

describe('Showtime lifecycle runtime worker (TV3)', () => {
  it('validates dependencies and logs only when showtime statuses actually transition', async () => {
    expect(() => createShowtimeLifecycleWorker()).toThrow(/database client/i);
    expect(() => createShowtimeLifecycleWorker({ database: {}, repository: {} })).toThrow(
      /syncShowtimeLifecycle/i,
    );

    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const syncShowtimeLifecycle = vi
      .fn()
      .mockResolvedValueOnce({ startedCount: 0, completedCount: 0, at: '2026-12-27T12:00:00.000Z' })
      .mockResolvedValueOnce({
        startedCount: 2,
        completedCount: 1,
        at: '2026-12-27T12:00:30.000Z',
      });

    const db = {};
    const worker = createShowtimeLifecycleWorker({
      database: db,
      repository: { syncShowtimeLifecycle },
      logger,
    });

    const idleResult = await worker.runCycle();
    expect(idleResult).toEqual({
      startedCount: 0,
      completedCount: 0,
      at: '2026-12-27T12:00:00.000Z',
    });
    expect(syncShowtimeLifecycle).toHaveBeenNthCalledWith(1, db, {});
    expect(logger.info).not.toHaveBeenCalled();

    const activeResult = await worker.runCycle({ now: '2026-12-27T12:00:30.000Z' });
    expect(activeResult.startedCount).toBe(2);
    expect(activeResult.completedCount).toBe(1);
    expect(syncShowtimeLifecycle).toHaveBeenNthCalledWith(2, db, {
      now: '2026-12-27T12:00:30.000Z',
    });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        worker: 'core-showtime-lifecycle-worker',
        startedCount: 2,
        completedCount: 1,
      }),
      'showtime lifecycle synced',
    );
  });

  it('parses ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER independently without requiring TV4 bookings and fails closed on invalid interval', async () => {
    const defaultOptions = await loadCoreRuntimeEntrypointOptions({});
    expect(defaultOptions.workerConfig).toBeUndefined();

    const enabledDefaultInterval = await loadCoreRuntimeEntrypointOptions({
      ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
    });
    expect(enabledDefaultInterval.workerConfig).toEqual({
      enableShowtimeLifecycleWorker: true,
      showtimeLifecyclePollIntervalMs: 30_000,
    });

    const enabledCustomInterval = await loadCoreRuntimeEntrypointOptions({
      ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
      CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '15000',
    });
    expect(enabledCustomInterval.workerConfig).toEqual({
      enableShowtimeLifecycleWorker: true,
      showtimeLifecyclePollIntervalMs: 15_000,
    });

    await expect(
      loadCoreRuntimeEntrypointOptions({
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '50',
      }),
    ).rejects.toThrow(/CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS/);

    await expect(
      loadCoreRuntimeEntrypointOptions({
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: 'not-a-number',
      }),
    ).rejects.toThrow(/CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS/);
  });

  it('runs a single transaction per tick even when rows transition and stops cleanly via lifecycle hook', async () => {
    expect(() => attachCoreShowtimeLifecycleWorker()).toThrow(/showtimeLifecycleWorker/i);

    const lifecycle = createLifecycleController({ service: 'core' });
    const runCycle = vi.fn(async () => ({
      startedCount: 3,
      completedCount: 2,
      at: '2026-12-27T12:00:00.000Z',
    }));
    const loop = attachCoreShowtimeLifecycleWorker({
      lifecycle,
      worker: { runCycle },
      pollIntervalMs: 60_000,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    loop.start({ immediate: true });
    await vi.waitFor(() => {
      expect(runCycle).toHaveBeenCalledTimes(1);
    });

    // Give microtasks a chance to prove no redundant burst re-run occurred
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runCycle).toHaveBeenCalledTimes(1);

    const shutdownResult = await lifecycle.shutdown('SIGTERM');
    expect(shutdownResult.timedOut).toBe(false);
    expect(loop.isRunning()).toBe(false);
  });

  it('wires showtime lifecycle worker into startServer with immediate sync, periodic polling, and clean shutdown before db.destroy', async () => {
    const events = [];
    const db = createDbStub({
      transactionImpl: vi.fn(async (callback) => {
        events.push('sync');
        const trx = () => {
          const chain = {
            where: () => chain,
            whereIn: () => chain,
            andWhere: () => chain,
            update: async () => 0,
          };
          return chain;
        };
        trx.fn = { now: () => 'NOW()' };
        return callback(trx);
      }),
    });
    db.destroy = vi.fn(async () => {
      events.push('destroy');
    });

    const started = await startServer({
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://localhost:5173',
        ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER: 'true',
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: '100',
      },
      loadConfigFn: () => ({ port: 0, webOrigin: 'http://localhost:5173' }),
      createDbClientFn: () => db,
      attachSignalHandlers: false,
    });

    try {
      const healthRes = await request(started.server).get('/health');
      expect(healthRes.status).toBe(200);

      // Immediate startup tick + at least one scheduled poll
      await vi.waitFor(
        () => {
          expect(db.transaction.mock.calls.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 2000 },
      );
    } finally {
      const shutdownResult = await started.stop('SIGTERM');
      expect(shutdownResult.timedOut).toBe(false);
    }

    expect(db.destroy).toHaveBeenCalledTimes(1);
    // All sync ticks completed strictly before db.destroy()
    expect(events.at(-1)).toBe('destroy');
    expect(events.filter((e) => e === 'sync').length).toBeGreaterThanOrEqual(2);
  });
});
