const BOOKING_CHECKS = [
  ['chk_bookings_amounts', 'subtotal_vnd >= 0 AND total_vnd > 0'],
  [
    'chk_bookings_contact',
    'user_id IS NOT NULL OR (guest_name IS NOT NULL AND guest_email IS NOT NULL AND guest_phone IS NOT NULL)',
  ],
  ['chk_bookings_showtime_window', 'showtime_end_at > showtime_start_at'],
  ['chk_bookings_refund_reason', "(refund_status = 'NONE') = (refund_reason IS NULL)"],
  [
    'chk_bookings_refund_retry_schedule',
    `(refund_status <> 'PENDING' OR refund_next_retry_at IS NOT NULL)
      AND (refund_status NOT IN ('NONE', 'SUCCEEDED', 'MANUAL_REVIEW') OR refund_next_retry_at IS NULL)
      AND (NOT (status = 'CONFIRMED' AND refund_status = 'FAILED') OR refund_next_retry_at IS NULL)`,
  ],
  ['chk_bookings_refund_amount', 'refund_amount_vnd IS NULL OR refund_amount_vnd > 0'],
  [
    'chk_bookings_notify_retry_schedule',
    `(NOT (status = 'CONFIRMED' AND notification_status = 'NONE') OR notification_next_retry_at IS NOT NULL)
      AND (notification_status NOT IN ('QUEUED', 'SENT') OR notification_next_retry_at IS NULL)`,
  ],
  ['chk_bookings_confirmed_at', "status <> 'CONFIRMED' OR confirmed_at IS NOT NULL"],
  ['chk_bookings_cancelled_at', "status <> 'CANCELLED' OR cancelled_at IS NOT NULL"],
];

export async function up(knex) {
  await knex.schema.createTable('seat_hold_items', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('hold_id').notNullable();
    table.uuid('showtime_id').notNullable();
    table.uuid('seat_id').notNullable();

    table.unique(['hold_id', 'seat_id'], { indexName: 'uq_seat_hold_items_hold_seat' });
    table
      .foreign(['hold_id', 'showtime_id'])
      .references(['id', 'showtime_id'])
      .inTable('seat_holds')
      .onDelete('CASCADE')
      .onUpdate('NO ACTION');
    table
      .foreign(['showtime_id', 'seat_id'])
      .references(['showtime_id', 'seat_id'])
      .inTable('showtime_seats')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
  });

  await knex.schema.createTable('bookings', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('booking_code', 16).notNullable().unique();
    table.uuid('hold_id').notNullable().unique();
    table
      .uuid('user_id')
      .nullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.string('guest_name', 120).nullable();
    table.string('guest_email', 255).nullable();
    table.string('guest_phone', 20).nullable();
    table
      .uuid('showtime_id')
      .notNullable()
      .references('id')
      .inTable('showtimes')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.timestamp('showtime_start_at', { useTz: true }).notNullable();
    table.timestamp('showtime_end_at', { useTz: true }).notNullable();
    table.specificType('status', 'booking_status').notNullable().defaultTo('PENDING_PAYMENT');
    table.specificType('refund_status', 'refund_status').notNullable().defaultTo('NONE');
    table.smallint('refund_attempt').notNullable().defaultTo(0);
    table.timestamp('refund_requested_at', { useTz: true }).nullable();
    table.timestamp('refund_next_retry_at', { useTz: true }).nullable();
    table.specificType('refund_reason', 'refund_reason').nullable();
    table.integer('refund_amount_vnd').nullable();
    table.uuid('refund_id').nullable();
    table.text('last_refund_error').nullable();
    table
      .specificType('notification_status', 'notification_status')
      .notNullable()
      .defaultTo('NONE');
    table.smallint('notification_retry_count').notNullable().defaultTo(0);
    table.smallint('notification_resend_count').notNullable().defaultTo(0);
    table.timestamp('notification_next_retry_at', { useTz: true }).nullable();
    table.uuid('payment_id').nullable();
    table.text('payment_url').nullable();
    table.uuid('notification_id').nullable();
    table.integer('subtotal_vnd').notNullable();
    table.integer('total_vnd').notNullable();
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table.timestamp('confirmed_at', { useTz: true }).nullable();
    table.timestamp('cancelled_at', { useTz: true }).nullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));

    table.unique(['id', 'showtime_id'], { indexName: 'uq_bookings_id_showtime' });
    table
      .foreign(['hold_id', 'showtime_id'])
      .references(['id', 'showtime_id'])
      .inTable('seat_holds')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
  });

  for (const [name, expression] of BOOKING_CHECKS) {
    await knex.raw(`ALTER TABLE bookings ADD CONSTRAINT ${name} CHECK (${expression})`);
  }

  await knex.raw(`
    CREATE UNIQUE INDEX uq_bookings_payment_id
    ON bookings (payment_id)
    WHERE payment_id IS NOT NULL
  `);
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('bookings');
  await knex.schema.dropTableIfExists('seat_hold_items');
}
