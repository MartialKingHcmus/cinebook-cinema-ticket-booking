import * as defaultRepo from './showtimes.repository.js';

export function createShowtimeLifecycleWorker({ database, repository = defaultRepo, logger } = {}) {
  if (!database) {
    throw new TypeError('createShowtimeLifecycleWorker requires a database client');
  }
  if (!repository || typeof repository.syncShowtimeLifecycle !== 'function') {
    throw new TypeError(
      'createShowtimeLifecycleWorker requires a repository with syncShowtimeLifecycle',
    );
  }

  return Object.freeze({
    async runCycle({ now } = {}) {
      const result = await repository.syncShowtimeLifecycle(
        database,
        now !== undefined ? { now } : {},
      );
      if (result.startedCount > 0 || result.completedCount > 0) {
        logger?.info?.(
          {
            worker: 'core-showtime-lifecycle-worker',
            startedCount: result.startedCount,
            completedCount: result.completedCount,
            at: result.at,
          },
          'showtime lifecycle synced',
        );
      }
      return result;
    },
  });
}
