export async function up(knex) {
  await knex.schema.createTable('booking_events', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table
      .uuid('booking_id')
      .nullable()
      .references('id')
      .inTable('bookings')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .uuid('ticket_id')
      .nullable()
      .references('id')
      .inTable('tickets')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.string('event_type', 64).notNullable();
    table.jsonb('payload').notNullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));
  });

  await knex.raw(`
    ALTER TABLE showtime_seats
    ADD CONSTRAINT fk_showtime_seats_current_hold
    FOREIGN KEY (current_hold_id, showtime_id)
    REFERENCES seat_holds (id, showtime_id)
    MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION
  `);

  await knex.raw(`
    ALTER TABLE showtime_seats
    ADD CONSTRAINT fk_showtime_seats_current_booking
    FOREIGN KEY (current_booking_id, showtime_id)
    REFERENCES bookings (id, showtime_id)
    MATCH SIMPLE ON DELETE RESTRICT ON UPDATE NO ACTION
  `);
}

export async function down(knex) {
  await knex.raw(
    'ALTER TABLE showtime_seats DROP CONSTRAINT IF EXISTS fk_showtime_seats_current_booking',
  );
  await knex.raw(
    'ALTER TABLE showtime_seats DROP CONSTRAINT IF EXISTS fk_showtime_seats_current_hold',
  );
  await knex.schema.dropTableIfExists('booking_events');
}
