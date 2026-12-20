export async function up(knex) {
  await knex.schema.createTable('webhook_deliveries', (table) => {
    table.uuid('id').primary();
    table
      .uuid('event_id')
      .notNullable()
      .references('event_id')
      .inTable('payment_events')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.text('target').notNullable().defaultTo('CORE_PAYMENT_EVENTS');
    table.integer('attempt_count').notNullable().defaultTo(0);
    table.timestamp('next_retry_at').defaultTo(knex.fn.now());
    table.text('status').notNullable().defaultTo('PENDING');
    table.text('last_error_code');
    table.timestamp('delivered_at');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());

    table.unique(['event_id', 'target']);
    table.check("target = 'CORE_PAYMENT_EVENTS'");
    table.check('attempt_count >= 0');
    table.check("status IN ('PENDING', 'DELIVERED', 'FAILED')");
    table.check("(delivered_at IS NOT NULL) = (status = 'DELIVERED')");
    table.check("(next_retry_at IS NOT NULL) = (status = 'PENDING')");
  });
}

export async function down(knex) {
  await knex.schema.dropTable('webhook_deliveries');
}
