// Test-only. Use the same isolated PostgreSQL fixture as scripts/validate-test-databases.mjs.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect } from 'vitest';
import { openIsolatedTestDatabase } from '../../services/core-service/tests/support/postgres-test-database.js';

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
