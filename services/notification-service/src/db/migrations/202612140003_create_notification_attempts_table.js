export async function up(knex) {
  await knex.schema.createTable('notification_attempts', (table) => {
    table.uuid('id').primary();
    table
      .uuid('notification_id')
      .notNullable()
      .references('id')
      .inTable('notification_messages')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.integer('attempt_number').notNullable();
    table.text('status').notNullable().defaultTo('PENDING');
    table.text('error_code');
    table.timestamp('attempted_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('finished_at');

    table.unique(['notification_id', 'attempt_number']);
    table.check('attempt_number > 0');
    table.check("status IN ('PENDING', 'SENT', 'FAILED')");
    table.check("(finished_at IS NULL) = (status = 'PENDING')");
    table.check("(error_code IS NOT NULL) = (status = 'FAILED')");
  });
}

export async function down(knex) {
  await knex.schema.dropTable('notification_attempts');
}
