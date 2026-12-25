import { setTimeout as delay } from 'node:timers/promises';

export async function backendPid(trx) {
  const {
    rows: [row],
  } = await trx.raw('select pg_backend_pid() as pid');
  return row.pid;
}

// Every gate is released and every eagerly started task is drained on failure.
// Readiness races task failure as well as success, so a failed query cannot strand a waiter.
export async function withShowtimeRace(db, run) {
  const gates = [];
  const tasks = [];
  const race = {
    gate() {
      let resolve;
      const promise = new Promise((done) => {
        resolve = done;
      });
      const gate = { promise, resolve };
      gates.push(gate);
      return gate;
    },
    track(task) {
      const promise = Promise.resolve(task);
      promise.catch(() => {});
      tasks.push(promise);
      return promise;
    },
    ready(gate, task) {
      return Promise.race([
        gate.promise,
        task.then(() => {
          throw new Error('Task ended before readiness');
        }),
      ]);
    },
    async blocked(blocker, waiter) {
      if (!Number.isInteger(blocker) || !Number.isInteger(waiter) || blocker === waiter) {
        throw new Error('Expected distinct blocker and waiter backend PIDs');
      }
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const {
          rows: [row],
        } = await db.raw('select ?::integer = any(pg_blocking_pids(?::integer)) as blocked', [
          blocker,
          waiter,
        ]);
        if (row.blocked) return;
        await delay(10);
      }
      throw new Error('Expected exact blocker/waiter contention was not observed');
    },
  };
  try {
    return await run(race);
  } finally {
    for (const gate of gates) gate.resolve();
    await Promise.allSettled(tasks);
  }
}
