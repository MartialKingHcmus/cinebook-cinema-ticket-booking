// DB-PERF-01 (TV1 candidate migration — coordinate sequence with TV3/Nam and TV5/An VN92 C17
// before applying to any shared database). Do NOT modify merged C01-C16 migrations.
// Implements ONLY the 6 empirically verified indexes from docs/reports/tv3-performance-benchmark.md
// (CI run #51901415939, PostgreSQL 17.12, 2,000 movies / 12,000 showtimes, +2.41 MiB total):
//   1. idx_movies_status_release_id       — Q1a/Q1b movies list & count (11.49x list, -68.1%/-91.7% buffers)
//   2. idx_movie_genres_genre_movie       — Q1b genre filter & Q7d unused genre guard (Index Only Scan)
//   3. idx_showtimes_movie_start_id       — Q4 showtimes_by_movie (9.94x list / 15.78x count, -84.7% buffers)
//   4. idx_showtimes_cinema_start_id      — Q5/Q6 cinema & manager cluster scope (3.38x-4.04x, -85.2% buffers)
//   5. idx_showtimes_status_start_id      — Q3 showtimes_list & Q5 public date/status (6.09x-10.48x)
//   6. idx_showtimes_active_lifecycle_end — Q7a lifecycle completed sweep partial index (40 KiB, -98.1% scan buffers)
// Note: Honest Q7b planner correlation trade-off (2.052 -> 2.488 ms on 12k rows) is documented in
// tv3-performance-benchmark.md §5.2; no speculative statistics or extra indexes are added here.
// For large existing production tables, consider CREATE INDEX CONCURRENTLY in an operator rollout.

export const DB_PERF_01_INDEX_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'idx_movies_status_release_id',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_movies_status_release_id ON movies (status, release_date DESC NULLS LAST, id DESC)',
  }),
  Object.freeze({
    name: 'idx_movie_genres_genre_movie',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_movie_genres_genre_movie ON movie_genres (genre_id, movie_id)',
  }),
  Object.freeze({
    name: 'idx_showtimes_movie_start_id',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_showtimes_movie_start_id ON showtimes (movie_id, start_at, id)',
  }),
  Object.freeze({
    name: 'idx_showtimes_cinema_start_id',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_showtimes_cinema_start_id ON showtimes (cinema_id, start_at, id)',
  }),
  Object.freeze({
    name: 'idx_showtimes_status_start_id',
    ddl: 'CREATE INDEX IF NOT EXISTS idx_showtimes_status_start_id ON showtimes (status, start_at, id)',
  }),
  Object.freeze({
    name: 'idx_showtimes_active_lifecycle_end',
    ddl: "CREATE INDEX IF NOT EXISTS idx_showtimes_active_lifecycle_end ON showtimes (end_at) WHERE status IN ('on_sale', 'started')",
  }),
]);

export async function up(knex) {
  for (const index of DB_PERF_01_INDEX_DEFINITIONS) {
    await knex.raw(index.ddl);
  }
}

export async function down(knex) {
  for (const index of [...DB_PERF_01_INDEX_DEFINITIONS].reverse()) {
    await knex.raw(`DROP INDEX IF EXISTS ${index.name}`);
  }
}
