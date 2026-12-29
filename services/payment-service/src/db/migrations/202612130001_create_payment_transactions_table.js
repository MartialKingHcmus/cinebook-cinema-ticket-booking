export async function up(knex) {
  await knex.schema.createTable('payment_transactions', (table) => {
    table.uuid('id').primary();
    // Core owns bookings. Both identifiers are logical references only.
    table.uuid('booking_id').notNullable().unique();
    table.string('booking_reference', 16).notNullable().unique();
    table.integer('amount_vnd').notNullable();
    table.specificType('currency', 'char(3)').notNullable().defaultTo('VND');
    table.text('status').notNullable().defaultTo('PENDING');
    table.text('idempotency_key').notNullable().unique();
    table.string('request_hash', 64).notNullable();
    table.text('description');
    table.text('provider_reference');
    table.timestamp('expires_at').notNullable();
    table.timestamp('captured_at');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());

    table.check('amount_vnd > 0');
    table.check("currency = 'VND'");
    table.check("status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED')");
    table.check("(captured_at IS NOT NULL) = (status IN ('SUCCEEDED', 'REFUNDED'))");
    table.check('isfinite(expires_at)');
  });
}

export async function down(knex) {
  await knex.schema.dropTable('payment_transactions');
}
