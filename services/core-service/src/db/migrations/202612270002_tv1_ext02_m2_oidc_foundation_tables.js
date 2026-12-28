// EXT-02 Phase 1 (M2): Additive OIDC policy, browser epoch, transaction, and external identity tables.
// Enforces:
// - CR-06 singleton oidc_policy_versions (default all flags false; runtime SELECT-only via ACL).
// - Immutable provider identity (user_id, provider, subject) with case-sensitive COLLATE "C".
// - DB-controlled terminal_at & single-use terminal phase lock (SECURITY INVOKER trigger).
// - Immediate customer-only link guard (SECURITY INVOKER trigger compatible with NOT NULL password_hash).
//
// Deferred to M4 (after M3 reader deploy + recovery/rollback sign-off):
//   ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
//   + deferred SECURITY INVOKER CONSTRAINT TRIGGER across users, user_external_identities, user_roles
//   enforcing: password_hash IS NOT NULL OR (pure 'customer' role AND has external identity).

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE oidc_policy_versions (
      id text CONSTRAINT pk_oidc_policy_versions PRIMARY KEY
        CONSTRAINT ck_oidc_policy_singleton_id CHECK (id = 'google_oidc'),
      config_version bigint NOT NULL
        CONSTRAINT ck_oidc_policy_config_version_pos CHECK (config_version >= 1),
      enabled boolean NOT NULL DEFAULT false,
      signup_enabled boolean NOT NULL DEFAULT false,
      linking_enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );

    INSERT INTO oidc_policy_versions (id, config_version, enabled, signup_enabled, linking_enabled)
    VALUES ('google_oidc', 1, false, false, false);

    CREATE TABLE oidc_browser_epochs (
      binding_hash varchar(64) CONSTRAINT pk_oidc_browser_epochs PRIMARY KEY
        CONSTRAINT ck_oidc_epoch_binding_hash_hex CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
      epoch bigint NOT NULL DEFAULT 0
        CONSTRAINT ck_oidc_epoch_nonneg CHECK (epoch >= 0),
      current_family_id uuid,
      expires_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX idx_oidc_browser_epochs_expires_at
      ON oidc_browser_epochs (expires_at);

    CREATE TABLE oidc_transactions (
      id uuid CONSTRAINT pk_oidc_transactions PRIMARY KEY,
      binding_hash varchar(64) NOT NULL
        CONSTRAINT fk_oidc_tx_binding_hash
          REFERENCES oidc_browser_epochs (binding_hash) ON DELETE RESTRICT ON UPDATE NO ACTION,
      intent text NOT NULL
        CONSTRAINT ck_oidc_tx_intent CHECK (intent IN ('LOGIN', 'LINK')),
      phase text NOT NULL
        CONSTRAINT ck_oidc_tx_phase CHECK (
          phase IN ('OPEN', 'EXCHANGING', 'READY', 'CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED')
        ),
      step text
        CONSTRAINT ck_oidc_tx_step CHECK (
          step IS NULL OR step IN ('SIGN_IN', 'CREATE', 'CONFIRM_LINK')
        ),
      return_key text NOT NULL
        CONSTRAINT ck_oidc_tx_return_key CHECK (return_key IN ('HOME', 'MOVIES', 'PROFILE')),
      config_version bigint NOT NULL
        CONSTRAINT ck_oidc_tx_config_version_pos CHECK (config_version >= 1),
      expected_epoch bigint NOT NULL
        CONSTRAINT ck_oidc_tx_expected_epoch_nonneg CHECK (expected_epoch >= 0),
      expected_security_version bigint
        CONSTRAINT ck_oidc_tx_expected_sv_nonneg CHECK (
          expected_security_version IS NULL OR expected_security_version >= 0
        ),
      expected_sid uuid,
      link_user_id uuid
        CONSTRAINT fk_oidc_tx_link_user
          REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      reauthenticated_at timestamptz,
      state_hash varchar(64) NOT NULL
        CONSTRAINT uq_oidc_tx_state_hash UNIQUE
        CONSTRAINT ck_oidc_tx_state_hash_hex CHECK (state_hash ~ '^[0-9a-f]{64}$'),
      nonce_hash varchar(64) NOT NULL
        CONSTRAINT ck_oidc_tx_nonce_hash_hex CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
      tx_cookie_hash varchar(64) NOT NULL
        CONSTRAINT ck_oidc_tx_cookie_hash_hex CHECK (tx_cookie_hash ~ '^[0-9a-f]{64}$'),
      finish_hash varchar(64)
        CONSTRAINT uq_oidc_tx_finish_hash UNIQUE
        CONSTRAINT ck_oidc_tx_finish_hash_hex CHECK (
          finish_hash IS NULL OR finish_hash ~ '^[0-9a-f]{64}$'
        ),
      confirmation_id uuid
        CONSTRAINT uq_oidc_tx_confirmation_id UNIQUE,
      claim_id uuid,
      claim_expires_at timestamptz,
      verifier_ciphertext bytea,
      claims_ciphertext bytea,
      aead_key_version text,
      terminal_reason text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at timestamptz NOT NULL,
      finish_expires_at timestamptz,
      consumed_at timestamptz,
      terminal_at timestamptz,
      CONSTRAINT ck_oidc_tx_expires_after_created CHECK (expires_at > created_at),
      CONSTRAINT ck_oidc_tx_finish_within_tx CHECK (
        finish_expires_at IS NULL OR finish_expires_at <= expires_at
      ),
      CONSTRAINT ck_oidc_tx_link_required_fields CHECK (
        intent <> 'LINK' OR (
          link_user_id IS NOT NULL
          AND reauthenticated_at IS NOT NULL
          AND expected_sid IS NOT NULL
          AND expected_security_version IS NOT NULL
        )
      ),
      CONSTRAINT ck_oidc_tx_login_no_link_user CHECK (
        intent <> 'LOGIN' OR (link_user_id IS NULL AND reauthenticated_at IS NULL)
      ),
      CONSTRAINT ck_oidc_tx_claim_pair CHECK (
        (claim_id IS NULL) = (claim_expires_at IS NULL)
      ),
      CONSTRAINT ck_oidc_tx_consumed_timestamp CHECK (
        phase <> 'CONSUMED' OR consumed_at IS NOT NULL
      )
    );

    CREATE UNIQUE INDEX uq_oidc_tx_active_per_binding
      ON oidc_transactions (binding_hash)
      WHERE phase IN ('OPEN', 'EXCHANGING', 'READY');
    CREATE INDEX idx_oidc_tx_expires_at ON oidc_transactions (expires_at);
    CREATE INDEX idx_oidc_tx_binding_hash ON oidc_transactions (binding_hash);
    CREATE INDEX idx_oidc_tx_terminal_at
      ON oidc_transactions (terminal_at)
      WHERE terminal_at IS NOT NULL;

    CREATE TABLE user_external_identities (
      id uuid CONSTRAINT pk_user_external_identities PRIMARY KEY,
      user_id uuid NOT NULL
        CONSTRAINT fk_user_external_identities_user
          REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      provider text NOT NULL
        CONSTRAINT ck_uei_provider CHECK (provider = 'google'),
      subject varchar(255) COLLATE "C" NOT NULL
        CONSTRAINT ck_uei_subject_valid CHECK (
          btrim(subject) <> '' AND char_length(subject) BETWEEN 1 AND 255
        ),
      linked_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_login_at timestamptz,
      CONSTRAINT uq_uei_provider_subject UNIQUE (provider, subject),
      CONSTRAINT uq_uei_user_provider UNIQUE (user_id, provider)
    );
    CREATE INDEX idx_uei_user_id ON user_external_identities (user_id);

    -- CR-06: DB-controlled terminal_at, single-use terminal state lock, and secret wipe (SECURITY INVOKER).
    -- Resolve current_schema() at DDL time so governed DBs bind strictly to "public" with pinned search_path,
    -- while isolated schema-per-test harnesses bind cleanly to their own schema.
    DO $do$
    DECLARE
      v_schema text := pg_catalog.current_schema();
    BEGIN
      EXECUTE pg_catalog.format($fn$
        CREATE FUNCTION %1$I.fn_oidc_tx_enforce_terminal_at()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY INVOKER
        SET search_path = pg_catalog, pg_temp
        AS $body$
        DECLARE
          old_terminal boolean;
          new_terminal boolean;
        BEGIN
          new_terminal := NEW.phase IN ('CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED');
          IF TG_OP = 'INSERT' THEN
            IF new_terminal THEN
              NEW.terminal_at := pg_catalog.clock_timestamp();
              NEW.verifier_ciphertext := NULL;
              NEW.claims_ciphertext := NULL;
              NEW.aead_key_version := NULL;
              NEW.claim_id := NULL;
              NEW.claim_expires_at := NULL;
            ELSE
              NEW.terminal_at := NULL;
            END IF;
            RETURN NEW;
          END IF;

          old_terminal := OLD.phase IN ('CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED');
          IF old_terminal THEN
            IF NEW.phase <> OLD.phase THEN
              RAISE EXCEPTION 'OIDC transaction is already terminal (%%) and cannot transition to %%', OLD.phase, NEW.phase
                USING ERRCODE = '23514';
            END IF;
            IF NEW.terminal_at IS DISTINCT FROM OLD.terminal_at THEN
              RAISE EXCEPTION 'OIDC transaction terminal_at is immutable'
                USING ERRCODE = '23514';
            END IF;
            IF NEW.verifier_ciphertext IS NOT NULL
              OR NEW.claims_ciphertext IS NOT NULL
              OR NEW.aead_key_version IS NOT NULL
              OR NEW.claim_id IS NOT NULL
              OR NEW.claim_expires_at IS NOT NULL THEN
              RAISE EXCEPTION 'Terminal OIDC transaction cannot retain or attach secret proof material'
                USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
          END IF;

          IF new_terminal THEN
            NEW.terminal_at := pg_catalog.clock_timestamp();
            NEW.verifier_ciphertext := NULL;
            NEW.claims_ciphertext := NULL;
            NEW.aead_key_version := NULL;
            NEW.claim_id := NULL;
            NEW.claim_expires_at := NULL;
          ELSE
            NEW.terminal_at := NULL;
          END IF;
          RETURN NEW;
        END;
        $body$;
      $fn$, v_schema);

      EXECUTE pg_catalog.format($trg$
        CREATE TRIGGER trg_oidc_tx_enforce_terminal_at
          BEFORE INSERT OR UPDATE ON %1$I.oidc_transactions
          FOR EACH ROW
          EXECUTE FUNCTION %1$I.fn_oidc_tx_enforce_terminal_at();
      $trg$, v_schema);

      -- Immutability + customer-only linking invariant (SECURITY INVOKER, compatible with M1/M2).
      EXECUTE pg_catalog.format($fn$
        CREATE FUNCTION %1$I.fn_uei_enforce_immutable_and_customer_only()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY INVOKER
        SET search_path = pg_catalog, pg_temp
        AS $body$
        DECLARE
          has_privileged_role boolean;
        BEGIN
          IF TG_OP = 'UPDATE' THEN
            IF NEW.id IS DISTINCT FROM OLD.id
              OR NEW.user_id IS DISTINCT FROM OLD.user_id
              OR NEW.provider IS DISTINCT FROM OLD.provider
              OR NEW.subject IS DISTINCT FROM OLD.subject
              OR NEW.linked_at IS DISTINCT FROM OLD.linked_at THEN
              RAISE EXCEPTION 'External identity (id, user_id, provider, subject, linked_at) is immutable'
                USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
          END IF;

          SELECT EXISTS (
            SELECT 1
            FROM %1$I.user_roles ur
            JOIN %1$I.roles r ON r.id = ur.role_id
            WHERE ur.user_id = NEW.user_id
              AND r.code <> 'customer'
          ) INTO has_privileged_role;

          IF has_privileged_role THEN
            RAISE EXCEPTION 'Privileged accounts cannot link an external OIDC identity'
              USING ERRCODE = '23514';
          END IF;

          RETURN NEW;
        END;
        $body$;
      $fn$, v_schema);

      EXECUTE pg_catalog.format($trg$
        CREATE TRIGGER trg_uei_enforce_immutable_and_customer_only
          BEFORE INSERT OR UPDATE ON %1$I.user_external_identities
          FOR EACH ROW
          EXECUTE FUNCTION %1$I.fn_uei_enforce_immutable_and_customer_only();
      $trg$, v_schema);
    END;
    $do$;
  `);
}

export async function down(knex) {
  await knex.raw(`
    DO $do$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = pg_catalog.current_schema()
          AND p.proname IN (
            'operator_update_oidc_policy',
            'maintenance_expire_stale_oidc_transactions',
            'maintenance_purge_expired_oidc_records'
          )
      ) THEN
        RAISE EXCEPTION 'M2_ROLLBACK_BLOCKED: CR-06 governance routines must be torn down via DBA/bootstrap lifecycle before rolling back M2'
          USING ERRCODE = '2BP01';
      END IF;
    END;
    $do$;

    DROP TRIGGER IF EXISTS trg_uei_enforce_immutable_and_customer_only ON user_external_identities;
    DROP FUNCTION IF EXISTS fn_uei_enforce_immutable_and_customer_only();

    DROP TRIGGER IF EXISTS trg_oidc_tx_enforce_terminal_at ON oidc_transactions;
    DROP FUNCTION IF EXISTS fn_oidc_tx_enforce_terminal_at();

    DROP TABLE IF EXISTS user_external_identities;
    DROP TABLE IF EXISTS oidc_transactions;
    DROP TABLE IF EXISTS oidc_browser_epochs;
    DROP TABLE IF EXISTS oidc_policy_versions;
  `);
}
