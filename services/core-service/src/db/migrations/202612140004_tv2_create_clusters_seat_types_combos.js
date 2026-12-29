export async function up(knex) {
  await knex.raw(`
    CREATE TABLE cinema_clusters (
      id uuid CONSTRAINT pk_cinema_clusters PRIMARY KEY,
      code text NOT NULL CONSTRAINT ck_cinema_clusters_code CHECK (btrim(code) <> ''),
      name text NOT NULL CONSTRAINT ck_cinema_clusters_name CHECK (btrim(name) <> ''),
      address text,
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_cinema_clusters_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX uq_cinema_clusters_code
      ON cinema_clusters (lower(btrim(code)));

    CREATE TABLE seat_types (
      id uuid CONSTRAINT pk_seat_types PRIMARY KEY,
      code text NOT NULL CONSTRAINT uq_seat_types_code UNIQUE
        CONSTRAINT ck_seat_types_code CHECK (code IN ('NORMAL', 'VIP', 'COUPLE')),
      name text NOT NULL CONSTRAINT ck_seat_types_name CHECK (btrim(name) <> ''),
      description text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE combos (
      id uuid CONSTRAINT pk_combos PRIMARY KEY,
      name text NOT NULL CONSTRAINT ck_combos_name CHECK (btrim(name) <> ''),
      description text,
      price_vnd integer NOT NULL CONSTRAINT ck_combos_price_vnd CHECK (price_vnd >= 0),
      image_url text,
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_combos_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX uq_combos_name
      ON combos (lower(btrim(name)));
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('combos').dropTable('seat_types').dropTable('cinema_clusters');
}
