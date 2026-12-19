export async function up(knex) {
  await knex.raw(`
    CREATE TABLE cinemas (
      id uuid CONSTRAINT pk_cinemas PRIMARY KEY,
      cluster_id uuid NOT NULL
        CONSTRAINT fk_cinemas_cluster REFERENCES cinema_clusters(id)
        ON UPDATE NO ACTION ON DELETE RESTRICT,
      name text NOT NULL CONSTRAINT ck_cinemas_name CHECK (btrim(name) <> ''),
      address text NOT NULL CONSTRAINT ck_cinemas_address CHECK (btrim(address) <> ''),
      phone text,
      status text NOT NULL DEFAULT 'ACTIVE'
        CONSTRAINT ck_cinemas_status CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX uq_cinemas_cluster_name
      ON cinemas (cluster_id, lower(btrim(name)));

    CREATE TABLE combo_items (
      id uuid CONSTRAINT pk_combo_items PRIMARY KEY,
      combo_id uuid NOT NULL
        CONSTRAINT fk_combo_items_combo REFERENCES combos(id)
        ON UPDATE NO ACTION ON DELETE CASCADE,
      item_name text NOT NULL CONSTRAINT ck_combo_items_item_name CHECK (btrim(item_name) <> ''),
      quantity integer NOT NULL CONSTRAINT ck_combo_items_quantity CHECK (quantity > 0)
    );
    CREATE UNIQUE INDEX uq_combo_items_combo_name
      ON combo_items (combo_id, lower(btrim(item_name)));
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('combo_items').dropTable('cinemas');
}
