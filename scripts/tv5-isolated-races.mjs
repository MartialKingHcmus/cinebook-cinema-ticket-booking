// Test-only. Use the same isolated PostgreSQL fixture as scripts/validate-test-databases.mjs.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect } from 'vitest';
import { openIsolatedTestDatabase } from '../services/core-service/tests/support/postgres-test-database.js';

export function describeRaces(service, migrations, cases) {
  if (!['payment', 'notification'].includes(service)) throw new Error('Unexpected test service');
  const envName = service.toUpperCase() + '_TEST_DATABASE_URL';
  describe.skipIf(!process.env[envName] && !process.env.CI)(
    service + ' concurrent transactions',
    () => {
      let context, schema;
      beforeAll(async () => {
        context = await openIsolatedTestDatabase({
          envName,
          expectedDatabase: 'cinebook_' + service + '_test',
          schemaPrefix: 'tv5_' + service + '_race_',
        });
      });
      beforeEach(async () => {
        schema = await context.createSchema();
        await schema.db.transaction(async (tx) => {
          for (const migration of migrations) await migration.up(tx);
        });
      });
      afterEach(async () => {
        await schema?.close();
        schema = undefined;
      });
      afterAll(async () => {
        await context?.close();
      });
      cases(() => schema.db);
    },
  );
}

// Both outer transactions must be live before either operation starts.
// A transaction returns (and commits) independently so its peer can acquire the same lock.
export async function race(db, first, second = first) {
  const start = Promise.withResolvers();
  const pids = new Set();
  const work = [first, second].map((task) =>
    db
      .transaction(async (tx) => {
        const {
          rows: [{ pid }],
        } = await tx.raw('select pg_backend_pid() as pid');
        await tx.raw("set local lock_timeout = '3s'");
        pids.add(pid);
        if (pids.size === 2) start.resolve();
        await start.promise;
        return task(tx);
      })
      .catch((error) => {
        start.resolve();
        throw error;
      }),
  );
  const results = await Promise.allSettled(work);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  expect(pids.size).toBe(2);
  return results.map((result) => result.value);
}

// Run the contender while the holder still owns the row. Observe an actual PostgreSQL
// wait rather than relying on timing or assuming two Promise callbacks overlapped.
export async function whileLocked(db, hold, contend, afterBlocked = async () => {}) {
  let contender;
  try {
    await db.transaction(async (owner) => {
      await owner.raw("set local lock_timeout = '3s'");
      await hold(owner);
      const ready = Promise.withResolvers();
      contender = db.transaction(async (peer) => {
        await peer.raw("set local lock_timeout = '3s'");
        const {
          rows: [{ pid }],
        } = await peer.raw('select pg_backend_pid() as pid');
        ready.resolve(pid);
        return contend(peer);
      });
      contender.catch(ready.reject);
      const pid = await ready.promise;
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        const {
          rows: [{ blocked }],
        } = await owner.raw('select pg_backend_pid() = any(pg_blocking_pids(?)) as blocked', [pid]);
        if (blocked) {
          await afterBlocked(owner);
          return;
        }
        await owner.raw('select pg_sleep(0.01)');
      }
      throw new Error('Expected the second session to wait for the holder');
    });
    return await contender;
  } finally {
    await contender?.catch(() => {});
  }
}
