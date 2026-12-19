export async function up(knex) {
  await knex.raw(`
    CREATE TABLE refresh_tokens (
      id uuid CONSTRAINT pk_refresh_tokens PRIMARY KEY,
      family_id uuid NOT NULL CONSTRAINT fk_refresh_tokens_family
        REFERENCES refresh_token_families (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      token_hash text NOT NULL CONSTRAINT uq_refresh_tokens_hash UNIQUE,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      revoked_at timestamptz,
      replaced_by_id uuid CONSTRAINT fk_refresh_tokens_replaced_by
        REFERENCES refresh_tokens (id) ON DELETE SET NULL ON UPDATE NO ACTION,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('refresh_tokens');
}
