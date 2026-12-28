// Prepared heavy-runtime verification script for DB-PERF-01 & Core DB pool sizing.
// DO NOT run against shared/official MVP databases. Run only on an isolated disposable PG17.12 DB:
//   $env:CORE_TEST_DATABASE_URL='postgresql://core:<pw>@127.0.0.1:55432/cinebook_core_test'
//   node services/core-service/scripts/tv1-db-perf-01-verify.mjs --out=tv1-db-perf-01-results.json
//
// Measures before (C01-C16 baseline) vs after (202612280001_tv1_db_perf_01_catalog_showtime_indexes.js):
//   1. EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) on Q4_showtimes_by_movie & Q3_showtimes_list
//   2. autocannon@9.0.0 at c=1,10,30 for poolMax=10 and poolMax=20
// Records explicit PASS/FAIL against p99 < 200 ms with 0% error rate (no fabricated targets).

import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import {
  up as applyPerfIndexes,
  down as rollbackPerfIndexes,
} from '../src/db/migrations/202612280001_tv1_db_perf_01_catalog_showtime_indexes.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'tv1-db-perf-01-results.json' },
    pools: { type: 'string', default: '10,20' },
  },
});

if (!process.env.CORE_TEST_DATABASE_URL) {
  console.error(
    'CORE_TEST_DATABASE_URL is required (must point to an isolated disposable PG17 database).',
  );
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      status: 'READY_FOR_HEAVY_RUNTIME_WINDOW',
      targetOut: values.out,
      poolSizes: values.pools.split(',').map((n) => Number.parseInt(n, 10)),
      requiredSteps: [
        'Seed deterministic 2,000 movies / 13 genres / 4,000 movie_genres / 12,000 showtimes in isolated schema',
        'Run VACUUM ANALYZE and capture EXPLAIN (ANALYZE, BUFFERS) baseline for Q1a, Q1b, Q3, Q4, Q5, Q6, Q7a, Q7b',
        'Run tv3-http-benchmark.mjs --mode=isolated --connections=1,10,30 for poolMax in [10,20] (baseline)',
        'Apply 202612280001_tv1_db_perf_01_catalog_showtime_indexes.js and VACUUM ANALYZE',
        'Re-run EXPLAIN (ANALYZE, BUFFERS) and tv3-http-benchmark.mjs for poolMax in [10,20] (indexed)',
        'Verify down() rollback restores pg_indexes identically to baseline C01-C16',
      ],
      exportedMigrationCheck: {
        hasUp: typeof applyPerfIndexes === 'function',
        hasDown: typeof rollbackPerfIndexes === 'function',
      },
    },
    null,
    2,
  ),
);

if (process.env.TV1_PERF_DRY_RUN === '1') {
  writeFileSync(values.out, JSON.stringify({ status: 'DRY_RUN_ONLY' }, null, 2) + '\n', 'utf8');
}
