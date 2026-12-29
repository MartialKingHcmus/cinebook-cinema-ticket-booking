const ENUM_DEFINITIONS = [
  ['showtime_seat_status', ['AVAILABLE', 'HELD', 'BOOKED', 'BLOCKED']],
  ['seat_hold_status', ['ACTIVE', 'CONVERTED', 'RELEASED', 'EXPIRED']],
  ['hold_actor_type', ['CUSTOMER', 'GUEST']],
  ['booking_status', ['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']],
  ['refund_status', ['NONE', 'PENDING', 'SUCCEEDED', 'FAILED', 'MANUAL_REVIEW']],
  [
    'refund_reason',
    [
      'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
      'LATE_PAYMENT_AFTER_HOLD_EXPIRY',
      'AMOUNT_MISMATCH',
      'PAYMENT_ID_MISMATCH',
    ],
  ],
  ['notification_status', ['NONE', 'QUEUED', 'SENT', 'FAILED']],
  ['ticket_status', ['VALID', 'CHECKED_IN', 'CANCELLED']],
  ['idempotency_operation', ['CREATE_HOLD', 'CREATE_BOOKING']],
];

export async function up(knex) {
  for (const [name, values] of ENUM_DEFINITIONS) {
    const literals = values.map((value) => `'${value}'`).join(', ');
    await knex.raw(`CREATE TYPE ${name} AS ENUM (${literals})`);
  }

  await knex.schema.createTable('showtime_seats', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table
      .uuid('showtime_id')
      .notNullable()
      .references('id')
      .inTable('showtimes')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table
      .uuid('seat_id')
      .notNullable()
      .references('id')
      .inTable('seats')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.specificType('status', 'showtime_seat_status').notNullable().defaultTo('AVAILABLE');
    table.uuid('current_hold_id').nullable();
    table.timestamp('hold_expires_at', { useTz: true }).nullable();
    table.uuid('current_booking_id').nullable();
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));

    table.unique(['showtime_id', 'seat_id'], { indexName: 'uq_showtime_seats_showtime_seat' });
  });

  await knex.raw(`
    ALTER TABLE showtime_seats ADD CONSTRAINT chk_showtime_seats_cas_state
    CHECK (
      (status = 'HELD' AND current_hold_id IS NOT NULL AND hold_expires_at IS NOT NULL AND current_booking_id IS NULL)
      OR (status = 'BOOKED' AND current_booking_id IS NOT NULL AND current_hold_id IS NULL AND hold_expires_at IS NULL)
      OR (status IN ('AVAILABLE', 'BLOCKED') AND current_hold_id IS NULL AND hold_expires_at IS NULL AND current_booking_id IS NULL)
    )
  `);

  await knex.schema.createTable('seat_holds', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table
      .uuid('showtime_id')
      .notNullable()
      .references('id')
      .inTable('showtimes')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.specificType('actor_type', 'hold_actor_type').notNullable();
    table
      .uuid('user_id')
      .nullable()
      .references('id')
      .inTable('users')
      .onDelete('RESTRICT')
      .onUpdate('NO ACTION');
    table.string('client_ip_hash', 64).nullable();
    table.smallint('hold_key_version').notNullable().defaultTo(1);
    table.specificType('status', 'seat_hold_status').notNullable().defaultTo('ACTIVE');
    table.timestamp('expires_at', { useTz: true }).notNullable();
    table
      .timestamp('created_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));
    table
      .timestamp('updated_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.raw('clock_timestamp()'));

    table.unique(['id', 'showtime_id'], { indexName: 'uq_seat_holds_id_showtime' });
  });

  await knex.raw(`
    ALTER TABLE seat_holds ADD CONSTRAINT chk_seat_holds_actor
    CHECK (
      (actor_type = 'CUSTOMER' AND user_id IS NOT NULL AND client_ip_hash IS NULL)
      OR (actor_type = 'GUEST' AND user_id IS NULL AND client_ip_hash IS NOT NULL)
    )
  `);

  await knex.raw(`
    ALTER TABLE seat_holds ADD CONSTRAINT chk_seat_holds_ttl
    CHECK (isfinite(created_at) AND expires_at = created_at + INTERVAL '7 minutes')
  `);

  await knex.raw(`
    CREATE UNIQUE INDEX uq_seat_holds_user_showtime_active
    ON seat_holds (user_id, showtime_id)
    WHERE status = 'ACTIVE' AND user_id IS NOT NULL
  `);
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('seat_holds');
  await knex.schema.dropTableIfExists('showtime_seats');

  for (const [name] of [...ENUM_DEFINITIONS].reverse()) {
    await knex.raw(`DROP TYPE IF EXISTS ${name}`);
  }
}
