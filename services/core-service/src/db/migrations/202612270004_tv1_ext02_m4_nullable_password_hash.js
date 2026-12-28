// EXT-02 M4: Nullable users.password_hash migration (candidate — NOT installed into official DB).
// Prerequisites:
//   1. M1 (202612270001), M2 (202612270002), and CR-09 V1.1 (202612270003) deployed.
//   2. M3 null-safe password readers deployed across all Core replicas.
//   3. Zero fake/placeholder password hashes permitted anywhere.
//   4. GOOGLE_OIDC_SIGNUP_ENABLED remains false until recovery runbook approval.
// Rollback is strictly fail-closed before altering constraints or dropping objects.

export async function up(knex) {
  await knex.raw(`
    SET LOCAL lock_timeout = '5000ms';
    SET LOCAL statement_timeout = '30000ms';

    DO $do$
    DECLARE
      v_schema text := pg_catalog.current_schema();
      v_blank_count bigint;
      v_missing_cr09 integer;
    BEGIN
      SELECT (
        CASE WHEN EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = v_schema AND p.proname = 'fn_cr09_assert_user_auth_invariants'
        ) THEN 0 ELSE 1 END
        +
        CASE WHEN (
          SELECT pg_catalog.count(*)
          FROM pg_catalog.pg_trigger t
          JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = v_schema
            AND NOT t.tgisinternal
            AND (
              (c.relname = 'users' AND t.tgname = 'trg_cr09_users_auth_invariants')
              OR (c.relname = 'user_external_identities' AND t.tgname = 'trg_cr09_uei_auth_invariants')
              OR (c.relname = 'user_roles' AND t.tgname = 'trg_cr09_user_roles_auth_invariants')
            )
        ) = 3 THEN 0 ELSE 1 END
      ) INTO v_missing_cr09;

      IF v_missing_cr09 > 0 THEN
        RAISE EXCEPTION 'M4_FORWARD_BLOCKED: CR-09 deferred auth invariant function and triggers must be installed before relaxing users.password_hash NOT NULL'
          USING ERRCODE = '23514';
      END IF;

      SELECT pg_catalog.count(*)
        INTO v_blank_count
      FROM users
      WHERE password_hash IS NOT NULL
        AND pg_catalog.btrim(password_hash) = '';

      IF v_blank_count > 0 THEN
        RAISE EXCEPTION 'M4_FORWARD_BLOCKED: % user row(s) have blank password_hash', v_blank_count
          USING ERRCODE = '23514';
      END IF;
    END;
    $do$;

    ALTER TABLE users
      ADD CONSTRAINT ck_users_password_hash_nonblank
      CHECK (password_hash IS NULL OR pg_catalog.btrim(password_hash) <> '');

    ALTER TABLE users
      ALTER COLUMN password_hash DROP NOT NULL;
  `);
}

export async function down(knex) {
  await knex.raw(`
    SET LOCAL lock_timeout = '5000ms';
    SET LOCAL statement_timeout = '30000ms';

    -- Fail-closed guard executed BEFORE altering constraints or dropping any object.
    DO $do$
    DECLARE
      v_null_count bigint;
    BEGIN
      SELECT pg_catalog.count(*)
        INTO v_null_count
      FROM users
      WHERE password_hash IS NULL;

      IF v_null_count > 0 THEN
        RAISE EXCEPTION 'M4_ROLLBACK_BLOCKED: % passwordless account(s) exist; destructive SET NOT NULL refused. Keep M3 readers and disable OIDC via CR-06 kill-switch instead.', v_null_count
          USING ERRCODE = '23514';
      END IF;
    END;
    $do$;

    ALTER TABLE users
      ALTER COLUMN password_hash SET NOT NULL;

    ALTER TABLE users
      DROP CONSTRAINT IF EXISTS ck_users_password_hash_nonblank;
  `);
}
