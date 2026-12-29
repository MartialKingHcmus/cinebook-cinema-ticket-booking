export async function up(knex) {
  await knex.schema.createTable('payment_events', (table) => {
    table.uuid('event_id').primary();
    table
      .uuid('transaction_id')
      .notNullable()
      .references('id')
      .inTable('payment_transactions')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.text('event_type').notNullable();
    table.timestamp('occurred_at').notNullable().defaultTo(knex.fn.now());
    table.jsonb('payload').notNullable();

    table.unique(['transaction_id', 'event_type']);
    table.check("event_type IN ('PAYMENT_SUCCEEDED', 'PAYMENT_FAILED')");
    table.check("jsonb_typeof(payload) = 'object'");
  });

  await knex.schema.createTable('payment_refunds', (table) => {
    table.uuid('id').primary();
    table
      .uuid('payment_id')
      .notNullable()
      .references('id')
      .inTable('payment_transactions')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.integer('attempt_no').notNullable();
    table.integer('amount_vnd').notNullable();
    table.text('reason').notNullable();
    table.text('status').notNullable().defaultTo('PENDING');
    table.text('idempotency_key').notNullable().unique();
    table.string('request_hash', 64).notNullable();
    table.text('failure_code');
    table.specificType('failure_http_status', 'smallint');
    table.timestamp('refunded_at');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());

    table.unique(['payment_id', 'attempt_no']);
    table.unique(['payment_id'], {
      indexName: 'payment_refunds_one_pending_or_refunded',
      predicate: knex.whereRaw("status IN ('PENDING', 'REFUNDED')"),
    });
    table.check('amount_vnd > 0');
    table.check('attempt_no > 0');
    table.check("reason IN ('CUSTOMER_CANCELLED_BEFORE_CUTOFF', 'LATE_PAYMENT_AFTER_HOLD_EXPIRY')");
    table.check("status IN ('PENDING', 'REFUNDED', 'FAILED')");
    table.check("(refunded_at IS NOT NULL) = (status = 'REFUNDED')");
    table.check("(failure_code IS NOT NULL) = (status = 'FAILED')");
    table.check("(failure_http_status IS NOT NULL) = (status = 'FAILED')");
    table.check('failure_http_status IN (409, 422)');
  });
}

export async function down(knex) {
  await knex.schema.dropTable('payment_refunds');
  await knex.schema.dropTable('payment_events');
}
