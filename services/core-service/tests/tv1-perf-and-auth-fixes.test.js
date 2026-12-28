import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DB_POOL_MAX,
  DEFAULT_DB_POOL_MIN,
  MAX_DB_POOL_SIZE,
  resolveDbPoolConfig,
} from '../src/config/env.js';
import {
  DB_PERF_01_INDEX_DEFINITIONS,
  down as dbPerfDown,
  up as dbPerfUp,
} from '../src/db/migrations/202612280001_tv1_db_perf_01_catalog_showtime_indexes.js';

describe('resolveDbPoolConfig', () => {
  it('returns conservative defaults when env vars are unset or blank', () => {
    expect(resolveDbPoolConfig({})).toEqual({
      min: DEFAULT_DB_POOL_MIN,
      max: DEFAULT_DB_POOL_MAX,
    });
    expect(resolveDbPoolConfig({ CORE_DB_POOL_MIN: '  ', CORE_DB_POOL_MAX: '' })).toEqual({
      min: DEFAULT_DB_POOL_MIN,
      max: DEFAULT_DB_POOL_MAX,
    });
  });

  it('accepts valid integer pool bounds', () => {
    expect(resolveDbPoolConfig({ CORE_DB_POOL_MIN: '2', CORE_DB_POOL_MAX: '20' })).toEqual({
      min: 2,
      max: 20,
    });
    expect(
      resolveDbPoolConfig({
        CORE_DB_POOL_MIN: String(MAX_DB_POOL_SIZE),
        CORE_DB_POOL_MAX: String(MAX_DB_POOL_SIZE),
      }),
    ).toEqual({ min: MAX_DB_POOL_SIZE, max: MAX_DB_POOL_SIZE });
  });

  it('rejects non-integers, out-of-range values, and min > max', () => {
    expect(() => resolveDbPoolConfig({ CORE_DB_POOL_MIN: '-1' })).toThrow(/CORE_DB_POOL_MIN/);
    expect(() => resolveDbPoolConfig({ CORE_DB_POOL_MAX: '0' })).toThrow(/CORE_DB_POOL_MAX/);
    expect(() => resolveDbPoolConfig({ CORE_DB_POOL_MAX: '51' })).toThrow(/CORE_DB_POOL_MAX/);
    expect(() => resolveDbPoolConfig({ CORE_DB_POOL_MAX: '10.5' })).toThrow(/CORE_DB_POOL_MAX/);
    expect(() => resolveDbPoolConfig({ CORE_DB_POOL_MIN: '12', CORE_DB_POOL_MAX: '10' })).toThrow(
      /less than or equal/,
    );
  });
});

describe('DB-PERF-01 index migration contract', () => {
  it('creates and drops the exact 6 verified indexes in forward and reverse order', async () => {
    const executed = [];
    const mockKnex = {
      raw: vi.fn(async (sql) => {
        executed.push(sql);
      }),
    };
    await dbPerfUp(mockKnex);
    expect(executed).toHaveLength(6);
    expect(executed.map((sql) => sql.match(/idx_[a-z_]+/)[0])).toEqual([
      'idx_movies_status_release_id',
      'idx_movie_genres_genre_movie',
      'idx_showtimes_movie_start_id',
      'idx_showtimes_cinema_start_id',
      'idx_showtimes_status_start_id',
      'idx_showtimes_active_lifecycle_end',
    ]);
    expect(executed[5]).toContain("WHERE status IN ('on_sale', 'started')");

    executed.length = 0;
    await dbPerfDown(mockKnex);
    expect(executed).toEqual(
      [...DB_PERF_01_INDEX_DEFINITIONS]
        .reverse()
        .map((item) => `DROP INDEX IF EXISTS ${item.name}`),
    );
  });
});
