import { setTimeout as sleep } from 'node:timers/promises';

export async function pollJobs({ run, logger, signal, idleMs, once = false }) {
  while (!signal.aborted) {
    const outcome = await run();
    if (outcome !== 'IDLE' || once) logger.info({ outcome }, 'worker tick');
    if (once || signal.aborted) return;
    if (outcome === 'IDLE') {
      try {
        await sleep(idleMs, undefined, { signal });
      } catch (error) {
        if (!signal.aborted || error.name !== 'AbortError') throw error;
      }
    }
  }
}

// Run one job at a time. Stop claiming work before closing the service's own pool.
export async function runProcess({ create, connect, logger }) {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  let db, worker;
  try {
    const args = process.argv.slice(2);
    if (args.length && !(args.length === 1 && args[0] === '--once'))
      throw new Error('Invalid arguments');
    db = await connect();
    worker = await create(db, process.env);
    logger.info('worker ready');
    await pollJobs({ ...worker, logger, signal: stop.signal, once: args.length === 1 });
  } catch {
    // Do not serialize driver/SMTP errors, secrets or untrusted payloads.
    logger.error('Worker stopped. Check configuration and service dependencies.');
    process.exitCode = 1;
  } finally {
    try {
      await worker?.close?.();
    } finally {
      await db?.destroy();
      process.off('SIGTERM', shutdown);
      process.off('SIGINT', shutdown);
    }
  }
}
