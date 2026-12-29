export async function up(knex) {
  await knex.schema.createTable('notification_templates', (table) => {
    table.uuid('id').primary();
    table.text('code').notNullable();
    table.integer('version').notNullable();
    table.text('subject_template').notNullable();
    table.text('body_template').notNullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());

    table.unique(['code', 'version']);
    table.unique(['code'], {
      indexName: 'notification_templates_one_active_per_code',
      predicate: knex.whereRaw('active'),
    });
    table.check('version > 0');
    table.check("code IN ('VERIFY_EMAIL', 'PASSWORD_RESET', 'BOOKING_TICKETS_QR')");
  });
}

export async function down(knex) {
  await knex.schema.dropTable('notification_templates');
}
