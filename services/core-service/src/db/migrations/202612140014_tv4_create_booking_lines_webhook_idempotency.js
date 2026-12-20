export async function up(knex) {
  await knex.schema.createTable('booking_seats', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('booking_id').notNullable();
    table.uuid('showtime_id').notNullable();
    table.uuid('seat_id').notNullable();
    table.string('seat_code_snapshot', 16).notNullable();
    table.string('seat_type_snapshot', 32).notNullable();
    table.integer('price_vnd').notNullable();
    table.uuid('pricing_rule_id').notNullable();

    table.unique(['id', 'booking_id'], { indexName: 'uq_booking_seats_id_booking' });
    table.unique(['booking_id', 'seat_id'], { indexName: 'uq_booking_seats_booking_seat' });
    table
      .foreign(['booking_id', 'showtime_id'])
      .references(['id', 'showtime_id'])
      .inTable('bookings')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .foreign(['showtime_id', 'seat_id'])
      .references(['showtime_id', 'seat_id'])
      .inTable('showtime_seats')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
  });

  await knex.raw(`
    ALTER TABLE booking_seats ADD CONSTRAINT chk_booking_seats_price
    CHECK (price_vnd >= 0 AND seat_type_snapshot IN ('NORMAL', 'VIP', 'COUPLE'))
  `);

  await knex.schema.createTable('booking_combos', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table
      .uuid('booking_id')
      .notNullable()
      .references('id')
      .inTable('bookings')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .uuid('combo_id')
      .notNullable()
      .references('id')
      .inTable('combos')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.string('name_snapshot', 120).notNullable();
    table.integer('quantity').notNullable();
    table.integer('unit_price_vnd').notNullable();

    table.unique(['booking_id', 'combo_id'], { indexName: 'uq_booking_combos_booking_combo' });
  });

  await knex.raw(`
    ALTER TABLE booking_combos ADD CONSTRAINT chk_booking_combos_values
    CHECK (quantity > 0 AND unit_price_vnd >= 0)
  `);

  await knex.schema.createTable('payment_webhook_events', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('event_id').notNullable().unique();
    table
      .uuid('booking_id')
      .nullable()
      .references('id')
      .inTable('bookings')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.uuid('payment_id').notNullable();
    table.string('booking_reference', 16).notNullable();
    table.integer('amount_vnd').notNullable();
    table.string('event_type', 64).notNullable();
    table.jsonb('payload').notNullable();
    table
      .timestamp('processed_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));
  });

  await knex.raw(`
    ALTER TABLE payment_webhook_events ADD CONSTRAINT chk_webhook_amount
    CHECK (amount_vnd > 0 AND event_type IN ('PAYMENT_SUCCEEDED', 'PAYMENT_FAILED'))
  `);

  await knex.schema.createTable('idempotency_keys', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('actor_key', 128).notNullable();
    table.specificType('operation', 'idempotency_operation').notNullable();
    table.string('idempotency_key', 128).notNullable();
    table.string('request_hash', 64).notNullable();
    table.uuid('resource_id').notNullable();
    table.smallint('status_code').notNullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));
    table.timestamp('expires_at', { useTz: true }).notNullable();

    table.unique(['actor_key', 'operation', 'idempotency_key'], {
      indexName: 'uq_idempotency_actor_op_key',
    });
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('idempotency_keys');
  await knex.schema.dropTableIfExists('payment_webhook_events');
  await knex.schema.dropTableIfExists('booking_combos');
  await knex.schema.dropTableIfExists('booking_seats');
}
