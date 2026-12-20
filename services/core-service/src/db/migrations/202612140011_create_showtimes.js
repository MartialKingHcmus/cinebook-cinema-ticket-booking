export async function up(knex) {
  const { rows } = await knex.raw(`
    SELECT e.extname,
           n.nspname = ANY(current_schemas(true)) AS on_search_path
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'btree_gist'
  `);
  if (rows.length === 0) {
    throw new Error(
      'Missing PostgreSQL extension btree_gist. TV1 must provision btree_gist on Core DB before running C11.',
    );
  }
  if (!rows[0].on_search_path) {
    throw new Error(
      'PostgreSQL extension btree_gist is not available on the connection search_path.',
    );
  }

  await knex.raw(`
    CREATE TABLE showtimes (
      id uuid CONSTRAINT pk_showtimes PRIMARY KEY,
      movie_id uuid NOT NULL,
      cinema_id uuid NOT NULL,
      room_id uuid NOT NULL,
      format text NOT NULL CONSTRAINT ck_showtimes_format CHECK (format IN ('2D', '3D', 'IMAX')),
      start_at timestamptz NOT NULL,
      end_at timestamptz NOT NULL,
      buffer_minutes integer NOT NULL CONSTRAINT ck_showtimes_buffer_mvp CHECK (buffer_minutes = 15),
      occupied_until_at timestamptz NOT NULL,
      sellable_seat_count integer,
      status text NOT NULL CONSTRAINT ck_showtimes_status CHECK (status IN ('draft', 'on_sale', 'started', 'completed')),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_showtimes_movie FOREIGN KEY (movie_id) REFERENCES movies (id)
        ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT fk_showtimes_cinema FOREIGN KEY (cinema_id) REFERENCES cinemas (id)
        ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT fk_showtimes_room_cinema FOREIGN KEY (room_id, cinema_id) REFERENCES rooms (id, cinema_id)
        ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT fk_showtimes_created_by FOREIGN KEY (created_by) REFERENCES users (id)
        ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT ck_showtimes_time_finite CHECK (
        isfinite(start_at) AND isfinite(end_at) AND isfinite(occupied_until_at)
      ),
      CONSTRAINT ck_showtimes_end_after_start CHECK (end_at > start_at),
      CONSTRAINT ck_showtimes_occupied_after_end CHECK (occupied_until_at >= end_at),
      CONSTRAINT ck_showtimes_buffer_consistent CHECK (
        (NOT isfinite(end_at) OR NOT isfinite(occupied_until_at))
        OR (occupied_until_at - end_at = buffer_minutes * INTERVAL '1 minute')
      ),
      CONSTRAINT ck_showtimes_sellable_seat_count CHECK (
        status NOT IN ('draft', 'on_sale', 'started', 'completed')
        OR (status = 'draft' AND sellable_seat_count IS NULL)
        OR (
          status IN ('on_sale', 'started', 'completed')
          AND sellable_seat_count IS NOT NULL
          AND sellable_seat_count > 0
        )
      ),
      CONSTRAINT ex_showtimes_room_occupied EXCLUDE USING gist (
        room_id WITH =,
        tstzrange(start_at, occupied_until_at, '[)') WITH &&
      )
    );
  `);
}

export async function down(knex) {
  // Do not drop btree_gist: extension lifecycle is owned by TV1 Core DB provisioning.
  await knex.schema.dropTable('showtimes');
}
