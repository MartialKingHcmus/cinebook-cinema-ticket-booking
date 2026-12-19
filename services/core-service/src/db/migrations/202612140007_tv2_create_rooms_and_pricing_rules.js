export async function up(knex) {
  await knex.raw(`
    CREATE TABLE rooms (
      id uuid CONSTRAINT pk_rooms PRIMARY KEY,
      cinema_id uuid NOT NULL
        CONSTRAINT fk_rooms_cinema REFERENCES cinemas(id)
        ON UPDATE NO ACTION ON DELETE RESTRICT,
      name text NOT NULL CONSTRAINT ck_rooms_name CHECK (btrim(name) <> ''),
      screen_type text NOT NULL
        CONSTRAINT ck_rooms_screen_type CHECK (screen_type IN ('2D', '3D', 'IMAX')),
      supported_formats text[] NOT NULL
        CONSTRAINT ck_rooms_supported_formats CHECK (
          supported_formats <@ ARRAY['2D', '3D', 'IMAX']::text[]
          AND cardinality(supported_formats) >= 1
          AND screen_type = ANY(supported_formats)
        ),
      total_rows integer NOT NULL DEFAULT 0
        CONSTRAINT ck_rooms_total_rows CHECK (total_rows >= 0 AND total_rows <= 50),
      total_cols integer NOT NULL DEFAULT 0
        CONSTRAINT ck_rooms_total_cols CHECK (total_cols >= 0 AND total_cols <= 50),
      layout_version integer NOT NULL DEFAULT 1
        CONSTRAINT ck_rooms_layout_version CHECK (layout_version >= 1),
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_rooms_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_rooms_id_cinema UNIQUE (id, cinema_id)
    );
    CREATE UNIQUE INDEX uq_rooms_cinema_name
      ON rooms (cinema_id, lower(btrim(name)));

    CREATE TABLE pricing_rules (
      id uuid CONSTRAINT pk_pricing_rules PRIMARY KEY,
      name text NOT NULL CONSTRAINT ck_pricing_rules_name CHECK (btrim(name) <> ''),
      scope_type text NOT NULL
        CONSTRAINT ck_pricing_rules_scope_type CHECK (scope_type IN ('GLOBAL', 'CLUSTER', 'CINEMA')),
      scope_id uuid,
      seat_type_id uuid NOT NULL
        CONSTRAINT fk_pricing_rules_seat_type REFERENCES seat_types(id)
        ON UPDATE NO ACTION ON DELETE RESTRICT,
      format text
        CONSTRAINT ck_pricing_rules_format CHECK (format IS NULL OR format IN ('2D', '3D', 'IMAX')),
      price_vnd integer NOT NULL
        CONSTRAINT ck_pricing_rules_price_vnd CHECK (price_vnd >= 0),
      valid_from timestamptz,
      valid_to timestamptz,
      priority integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_pricing_rules_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT ck_pricing_rules_scope_pair CHECK (
        (scope_type = 'GLOBAL' AND scope_id IS NULL)
        OR (scope_type <> 'GLOBAL' AND scope_id IS NOT NULL)
      ),
      CONSTRAINT ck_pricing_rules_validity CHECK (
        valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from
      )
    );
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('pricing_rules').dropTable('rooms');
}
