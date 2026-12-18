export async function up(knex) {
  await knex.schema.createTable('notification_messages', (table) => {
    table.uuid('id').primary();
    table
      .uuid('template_id')
      .notNullable()
      .references('id')
      .inTable('notification_templates')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.text('recipient_email').notNullable();
    table.text('recipient_name').notNullable();
    table.binary('payload_ciphertext');
    table.integer('payload_key_version');
    table.string('payload_fingerprint', 64).notNullable();
    table.text('idempotency_key').notNullable().unique();
    table.string('request_id', 64).notNullable();
    table.text('status').notNullable().defaultTo('QUEUED');
    table.integer('attempt_count').notNullable().defaultTo(0);
    table.timestamp('next_retry_at').defaultTo(knex.fn.now());
    table.timestamp('expires_at');
    table.text('provider_message_id');
    table.timestamp('sent_at');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());

    table.check("status IN ('QUEUED', 'SENT', 'FAILED')");
    table.check('attempt_count >= 0');
    table.check("(sent_at IS NOT NULL) = (status = 'SENT')");
    table.check("(next_retry_at IS NOT NULL) = (status = 'QUEUED')");
    table.check("(payload_ciphertext IS NOT NULL) = (status = 'QUEUED')");
    table.check("(payload_key_version IS NOT NULL) = (status = 'QUEUED')");
    table.check('payload_key_version > 0');
  });
}

export async function down(knex) {
  await knex.schema.dropTable('notification_messages');
}
