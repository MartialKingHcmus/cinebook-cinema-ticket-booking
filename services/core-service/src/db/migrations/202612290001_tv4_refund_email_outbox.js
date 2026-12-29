export async function up(knex) {
  await knex.schema.createTable('refund_email_outbox', (table) => {
    table.uuid('refund_id').primary();
    table
      .uuid('booking_id')
      .notNullable()
      .references('id')
      .inTable('bookings')
      .onDelete('RESTRICT');
    table.jsonb('message');
    table.text('status').notNullable().defaultTo('PENDING');
    table.uuid('notification_id');
    table.integer('attempts').notNullable().defaultTo(0);
    table.timestamp('created_at').notNullable();
    table.timestamp('next_attempt_at');
    table.check("status IN ('PENDING','QUEUED','FAILED')");
    table.check('attempts BETWEEN 0 AND 6');
    table.check(
      "(status='PENDING') = (message IS NOT NULL) AND (status='PENDING') = (next_attempt_at IS NOT NULL)",
    );
    table.check("(status='QUEUED') = (notification_id IS NOT NULL)");
    table.index(['next_attempt_at'], 'refund_email_due_idx', {
      predicate: knex.whereRaw("status='PENDING'"),
    });
  });
}

export async function down(knex) {
  if (await knex('refund_email_outbox').where({ status: 'PENDING' }).first())
    throw new Error('Drain refund emails before rollback');
  await knex.schema.dropTable('refund_email_outbox');
}
