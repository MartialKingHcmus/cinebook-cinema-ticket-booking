// DB-PERF-01: match the worker's status predicate and earliest retry first.
export async function up(knex) {
  await knex.raw(
    "CREATE INDEX notification_messages_due_idx ON notification_messages (next_retry_at) WHERE status = 'QUEUED'",
  );
}

export async function down(knex) {
  await knex.raw('DROP INDEX notification_messages_due_idx');
}
