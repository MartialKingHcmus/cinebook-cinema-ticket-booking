// DB-PERF-01: match the worker's status predicate and earliest retry first.
export async function up(knex) {
  await knex.raw(
    "CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_retry_at) WHERE status = 'PENDING'",
  );
}

export async function down(knex) {
  await knex.raw('DROP INDEX webhook_deliveries_due_idx');
}
