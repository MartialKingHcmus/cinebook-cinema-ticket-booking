export async function up(knex) {
  await knex.raw(`
    CREATE TABLE seats (
      id uuid CONSTRAINT pk_seats PRIMARY KEY,
      room_id uuid NOT NULL
        CONSTRAINT fk_seats_room REFERENCES rooms(id)
        ON UPDATE NO ACTION ON DELETE RESTRICT,
      seat_type_id uuid NOT NULL
        CONSTRAINT fk_seats_seat_type REFERENCES seat_types(id)
        ON UPDATE NO ACTION ON DELETE RESTRICT,
      row_label text NOT NULL CONSTRAINT ck_seats_row_label CHECK (btrim(row_label) <> ''),
      seat_number integer NOT NULL CONSTRAINT ck_seats_seat_number CHECK (seat_number > 0),
      seat_code text NOT NULL CONSTRAINT ck_seats_seat_code CHECK (btrim(seat_code) <> ''),
      display_order integer NOT NULL CONSTRAINT ck_seats_display_order CHECK (display_order >= 0),
      position_x integer NOT NULL CONSTRAINT ck_seats_position_x CHECK (position_x >= 0),
      position_y integer NOT NULL CONSTRAINT ck_seats_position_y CHECK (position_y >= 0),
      seat_group_id uuid,
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_seats_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_seats_room_code UNIQUE (room_id, seat_code),
      CONSTRAINT uq_seats_room_row_num UNIQUE (room_id, row_label, seat_number),
      CONSTRAINT uq_seats_room_position UNIQUE (room_id, position_x, position_y)
    );
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('seats');
}
