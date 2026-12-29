export async function up(knex) {
  await knex.raw(`
    CREATE TABLE user_roles (
      user_id uuid NOT NULL CONSTRAINT fk_user_roles_user
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      role_id uuid NOT NULL CONSTRAINT fk_user_roles_role
        REFERENCES roles (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT pk_user_roles PRIMARY KEY (user_id, role_id)
    );
    CREATE TABLE refresh_token_families (
      id uuid CONSTRAINT pk_refresh_token_families PRIMARY KEY,
      user_id uuid NOT NULL CONSTRAINT fk_refresh_token_families_user
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      revoked_at timestamptz,
      reuse_detected_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE email_verification_tokens (
      id uuid CONSTRAINT pk_email_verification_tokens PRIMARY KEY,
      user_id uuid NOT NULL CONSTRAINT fk_email_verification_tokens_user
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      token_hash text NOT NULL CONSTRAINT uq_email_verification_tokens_hash UNIQUE,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE password_reset_tokens (
      id uuid CONSTRAINT pk_password_reset_tokens PRIMARY KEY,
      user_id uuid NOT NULL CONSTRAINT fk_password_reset_tokens_user
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      token_hash text NOT NULL CONSTRAINT uq_password_reset_tokens_hash UNIQUE,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

export async function down(knex) {
  await knex.schema
    .dropTable('password_reset_tokens')
    .dropTable('email_verification_tokens')
    .dropTable('refresh_token_families')
    .dropTable('user_roles');
}
