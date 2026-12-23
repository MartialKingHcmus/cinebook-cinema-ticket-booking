import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import { reportRepository } from '../src/modules/reports/reports.repository.js';
import { buildReport } from '../src/modules/reports/reports.service.js';

it.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'executes the scoped report joins against the migrated Core schema',
  async () => {
    const migrations = import.meta.glob('../src/db/migrations/2026121400[0-9][0-9]_*.js', {
      eager: true,
    });
    const context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv5_reports_',
      requiredExtension: 'btree_gist',
    });
    try {
      const { db, name } = await context.createSchema();
      await db.migrate.latest({
        schemaName: name,
        migrationSource: {
          getMigrations: () => Object.keys(migrations).sort(),
          getMigrationName: (path) => path.split('/').at(-1),
          getMigration: (path) => migrations[path],
        },
      });
      const readFacts = vi.fn();
      for (const scope of [{ role: 'manager', clusterIds: [randomUUID()] }, { role: 'admin' }]) {
        const result = await buildReport({ repository: reportRepository(db), readFacts }, scope, {
          from: '2026-12-19',
          to: '2026-12-21',
          movieId: randomUUID(),
        });
        expect(result.totals).toEqual({ sold: 0, occupancyPercent: null, revenueVnd: 0 });
        expect(result.byCinema).toEqual([]);
      }
      expect(readFacts).not.toHaveBeenCalled();
    } finally {
      await context.close();
    }
  },
  30000,
);
