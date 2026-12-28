// EXT-02 CR-09 V1.1: Deferred SECURITY INVOKER database auth invariant triggers.
// Prerequisite: M1 (202612270001) and M2 (202612270002) deployed.
// Algorithm preserved verbatim from accepted CR09_DEFERRED_INVARIANTS_PROPOSAL_V1_1.sql (P6B-06 fix):
//   - Per-user transaction advisory lock in UUID ASC order (avoids PG17 40P01 row-lock upgrade deadlock).
//   - Plain SELECT after lock (fresh snapshot on READ COMMITTED; SSI SIReadLock tracking on SERIALIZABLE).
//   - Rejects REPEATABLE READ with SQLSTATE 0A000.
//   - Enforces I1 (auth completeness), I2 (no privileged Google-only), I3 (passwordless => pure customer) with 23514.

export async function up(knex) {
  await knex.raw(`
    DO $do$
    DECLARE
      v_schema text := pg_catalog.current_schema();
    BEGIN
      EXECUTE pg_catalog.format($fn$
        CREATE OR REPLACE FUNCTION %1$I.fn_cr09_assert_user_auth_invariants()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY INVOKER
        SET search_path = pg_catalog, pg_temp
        AS $body$
        DECLARE
          v_iso text;
          v_ids uuid[];
          v_uid uuid;
          v_password_hash text;
          v_has_password boolean;
          v_has_google boolean;
          v_has_privileged_role boolean;
          v_has_customer_role boolean;
        BEGIN
          v_iso := pg_catalog.lower(pg_catalog.current_setting('transaction_isolation'));
          IF v_iso = 'repeatable read' THEN
            RAISE EXCEPTION 'CR-09 violation: REPEATABLE READ is disallowed for auth invariant mutations (use READ COMMITTED or SERIALIZABLE)'
              USING ERRCODE = '0A000';
          END IF;

          IF TG_TABLE_NAME = 'users' THEN
            IF TG_OP = 'DELETE' THEN
              RETURN NULL;
            END IF;
            v_ids := ARRAY[NEW.id];
          ELSE
            IF TG_OP = 'INSERT' THEN
              v_ids := ARRAY[NEW.user_id];
            ELSIF TG_OP = 'DELETE' THEN
              v_ids := ARRAY[OLD.user_id];
            ELSIF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
              IF OLD.user_id < NEW.user_id THEN
                v_ids := ARRAY[OLD.user_id, NEW.user_id];
              ELSE
                v_ids := ARRAY[NEW.user_id, OLD.user_id];
              END IF;
            ELSE
              v_ids := ARRAY[NEW.user_id];
            END IF;
          END IF;

          FOREACH v_uid IN ARRAY v_ids LOOP
            PERFORM pg_catalog.pg_advisory_xact_lock(
              pg_catalog.hashtextextended('cinebook:cr09:user:' || v_uid::text, 0)
            );

            SELECT u.password_hash
              INTO v_password_hash
            FROM %1$I.users u
            WHERE u.id = v_uid;

            IF NOT FOUND THEN
              CONTINUE;
            END IF;

            v_has_password := (v_password_hash IS NOT NULL AND pg_catalog.btrim(v_password_hash) <> '');

            IF v_has_password THEN
              CONTINUE;
            END IF;

            SELECT EXISTS (
              SELECT 1
              FROM %1$I.user_external_identities uei
              WHERE uei.user_id = v_uid
                AND uei.provider = 'google'
            ) INTO v_has_google;

            IF NOT v_has_google THEN
              RAISE EXCEPTION 'CR-09 violation: user %% would have no remaining authentication method', v_uid
                USING ERRCODE = '23514';
            END IF;

            SELECT EXISTS (
              SELECT 1
              FROM %1$I.user_roles ur
              JOIN %1$I.roles r ON r.id = ur.role_id
              WHERE ur.user_id = v_uid
                AND r.code <> 'customer'
            ) INTO v_has_privileged_role;

            IF v_has_privileged_role THEN
              RAISE EXCEPTION 'CR-09 violation: privileged user %% cannot rely solely on Google authentication', v_uid
                USING ERRCODE = '23514';
            END IF;

            SELECT EXISTS (
              SELECT 1
              FROM %1$I.user_roles ur
              JOIN %1$I.roles r ON r.id = ur.role_id
              WHERE ur.user_id = v_uid
                AND r.code = 'customer'
            ) INTO v_has_customer_role;

            IF NOT v_has_customer_role THEN
              RAISE EXCEPTION 'CR-09 violation: passwordless user %% must hold pure customer role', v_uid
                USING ERRCODE = '23514';
            END IF;
          END LOOP;

          RETURN NULL;
        END;
        $body$;
      $fn$, v_schema);

      EXECUTE pg_catalog.format('DROP TRIGGER IF EXISTS trg_cr09_users_auth_invariants ON %1$I.users', v_schema);
      EXECUTE pg_catalog.format('DROP TRIGGER IF EXISTS trg_cr09_uei_auth_invariants ON %1$I.user_external_identities', v_schema);
      EXECUTE pg_catalog.format('DROP TRIGGER IF EXISTS trg_cr09_user_roles_auth_invariants ON %1$I.user_roles', v_schema);

      EXECUTE pg_catalog.format($trg$
        CREATE CONSTRAINT TRIGGER trg_cr09_users_auth_invariants
          AFTER INSERT OR UPDATE OF password_hash ON %1$I.users
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW
          EXECUTE FUNCTION %1$I.fn_cr09_assert_user_auth_invariants();
      $trg$, v_schema);

      EXECUTE pg_catalog.format($trg$
        CREATE CONSTRAINT TRIGGER trg_cr09_uei_auth_invariants
          AFTER INSERT OR UPDATE OR DELETE ON %1$I.user_external_identities
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW
          EXECUTE FUNCTION %1$I.fn_cr09_assert_user_auth_invariants();
      $trg$, v_schema);

      EXECUTE pg_catalog.format($trg$
        CREATE CONSTRAINT TRIGGER trg_cr09_user_roles_auth_invariants
          AFTER INSERT OR UPDATE OR DELETE ON %1$I.user_roles
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW
          EXECUTE FUNCTION %1$I.fn_cr09_assert_user_auth_invariants();
      $trg$, v_schema);
    END;
    $do$;
  `);
}

export async function down(knex) {
  await knex.raw(`
    DO $do$
    DECLARE
      v_null_count bigint;
    BEGIN
      SELECT pg_catalog.count(*)
        INTO v_null_count
      FROM users
      WHERE password_hash IS NULL;

      IF v_null_count > 0 THEN
        RAISE EXCEPTION 'CR09_ROLLBACK_BLOCKED: % passwordless account(s) exist; roll back M4 only after resolving passwordless rows', v_null_count
          USING ERRCODE = '23514';
      END IF;
    END;
    $do$;

    DROP TRIGGER IF EXISTS trg_cr09_user_roles_auth_invariants ON user_roles;
    DROP TRIGGER IF EXISTS trg_cr09_uei_auth_invariants ON user_external_identities;
    DROP TRIGGER IF EXISTS trg_cr09_users_auth_invariants ON users;
    DROP FUNCTION IF EXISTS fn_cr09_assert_user_auth_invariants();
  `);
}
