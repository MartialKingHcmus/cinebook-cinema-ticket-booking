// EXT-02 Phase 1 (M1): Purely additive session provenance & security version columns.
// Backward-compatible: legacy refresh_token_families rows keep auth_method = NULL (no fake backfill).
// Does NOT modify users.password_hash nullability (deferred to M4 after M3 reader rollout).

export async function up(knex) {
  await knex.raw(`
    ALTER TABLE users
      ADD COLUMN security_version bigint NOT NULL DEFAULT 0
        CONSTRAINT ck_users_security_version_nonneg CHECK (security_version >= 0);

    ALTER TABLE refresh_token_families
      ADD COLUMN auth_method text
        CONSTRAINT ck_rtf_auth_method CHECK (auth_method IN ('PASSWORD', 'GOOGLE_OIDC')),
      ADD COLUMN browser_binding_hash varchar(64)
        CONSTRAINT ck_rtf_binding_hash_hex CHECK (
          browser_binding_hash IS NULL OR browser_binding_hash ~ '^[0-9a-f]{64}$'
        ),
      ADD COLUMN issued_epoch bigint
        CONSTRAINT ck_rtf_issued_epoch_nonneg CHECK (issued_epoch IS NULL OR issued_epoch >= 0),
      ADD COLUMN security_version bigint
        CONSTRAINT ck_rtf_security_version_nonneg CHECK (
          security_version IS NULL OR security_version >= 0
        ),
      ADD CONSTRAINT ck_rtf_binding_epoch_pair CHECK (
        (browser_binding_hash IS NULL) = (issued_epoch IS NULL)
      );

    CREATE INDEX idx_rtf_user_auth_method_active
      ON refresh_token_families (user_id, auth_method, revoked_at);
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP INDEX IF EXISTS idx_rtf_user_auth_method_active;

    ALTER TABLE refresh_token_families
      DROP CONSTRAINT IF EXISTS ck_rtf_binding_epoch_pair,
      DROP CONSTRAINT IF EXISTS ck_rtf_security_version_nonneg,
      DROP CONSTRAINT IF EXISTS ck_rtf_issued_epoch_nonneg,
      DROP CONSTRAINT IF EXISTS ck_rtf_binding_hash_hex,
      DROP CONSTRAINT IF EXISTS ck_rtf_auth_method,
      DROP COLUMN IF EXISTS security_version,
      DROP COLUMN IF EXISTS issued_epoch,
      DROP COLUMN IF EXISTS browser_binding_hash,
      DROP COLUMN IF EXISTS auth_method;

    ALTER TABLE users
      DROP CONSTRAINT IF EXISTS ck_users_security_version_nonneg,
      DROP COLUMN IF EXISTS security_version;
  `);
}
