export async function up(knex) {
  await knex.schema.createTable('tickets', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('booking_id').notNullable();
    table.uuid('booking_seat_id').notNullable().unique();
    table
      .uuid('showtime_id')
      .notNullable()
      .references('id')
      .inTable('showtimes')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.string('ticket_code', 16).notNullable().unique();
    table.string('qr_token_hash', 64).notNullable().unique();
    table.smallint('qr_key_version').notNullable().defaultTo(1);
    table.specificType('status', 'ticket_status').notNullable().defaultTo('VALID');
    table.timestamp('checked_in_at', { useTz: true }).nullable();
    table
      .uuid('checked_in_by')
      .nullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));

    table
      .foreign(['booking_id', 'showtime_id'])
      .references(['id', 'showtime_id'])
      .inTable('bookings')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .foreign(['booking_seat_id', 'booking_id'])
      .references(['id', 'booking_id'])
      .inTable('booking_seats')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
  });

  await knex.raw(`
    ALTER TABLE tickets ADD CONSTRAINT chk_tickets_checked_in
    CHECK (
      ((status = 'CHECKED_IN') = (checked_in_at IS NOT NULL))
      AND ((status = 'CHECKED_IN') = (checked_in_by IS NOT NULL))
    )
  `);
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('tickets');
}
