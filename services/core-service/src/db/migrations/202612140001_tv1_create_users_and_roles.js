export async function up(knex) {
  await knex.raw(`
    CREATE TABLE users (
      id uuid CONSTRAINT pk_users PRIMARY KEY,
      email text NOT NULL,
      password_hash text NOT NULL,
      full_name text NOT NULL,
      phone text,
      status text NOT NULL DEFAULT 'PENDING_VERIFICATION'
        CONSTRAINT ck_users_status CHECK (status IN ('PENDING_VERIFICATION', 'ACTIVE', 'LOCKED')),
      email_verified_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX uq_users_email_normalized ON users (lower(btrim(email)));

    CREATE TABLE roles (
      id uuid CONSTRAINT pk_roles PRIMARY KEY,
      code text NOT NULL CONSTRAINT uq_roles_code UNIQUE
        CONSTRAINT ck_roles_code CHECK (code IN ('customer', 'staff', 'manager', 'admin')),
      name text NOT NULL
    );
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('roles').dropTable('users');
}
