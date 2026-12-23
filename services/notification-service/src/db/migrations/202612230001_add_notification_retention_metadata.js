export async function up(knex) {
  // Knex runs this migration in a transaction. Exclude writers until the new checks are active.
  await knex.raw('LOCK TABLE notification_messages IN ACCESS EXCLUSIVE MODE');
  if (await knex('notification_messages').first(knex.raw('1'))) {
    throw new Error(
      'N04 requires verified fingerprint versions and terminal history. Stop for TV1 review.',
    );
  }

  await knex.raw(`
    ALTER TABLE notification_messages
      ADD COLUMN terminal_at timestamptz,
      ADD COLUMN pii_anonymized_at timestamptz,
      ADD COLUMN fingerprint_key_version integer NOT NULL CHECK (fingerprint_key_version > 0),
      ADD COLUMN fingerprint_format_version integer NOT NULL CHECK (fingerprint_format_version > 0),
      ADD CONSTRAINT notification_terminal_time CHECK (
        (terminal_at IS NOT NULL) = (status IN ('SENT', 'FAILED'))
        AND (terminal_at IS NULL OR isfinite(terminal_at))
      ),
      ADD CONSTRAINT notification_anonymization_time CHECK (
        pii_anonymized_at IS NULL OR (
          terminal_at IS NOT NULL AND isfinite(pii_anonymized_at)
          AND pii_anonymized_at >= terminal_at + interval '168 hours'
        )
      );

    CREATE FUNCTION guard_notification_retention() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF (OLD.terminal_at IS NOT NULL AND
          (NEW.terminal_at IS DISTINCT FROM OLD.terminal_at OR NEW.status IS DISTINCT FROM OLD.status))
        OR (OLD.pii_anonymized_at IS NOT NULL AND NEW.pii_anonymized_at IS DISTINCT FROM OLD.pii_anonymized_at)
        OR NEW.payload_fingerprint IS DISTINCT FROM OLD.payload_fingerprint
        OR NEW.fingerprint_key_version IS DISTINCT FROM OLD.fingerprint_key_version
        OR NEW.fingerprint_format_version IS DISTINCT FROM OLD.fingerprint_format_version
      THEN
        RAISE EXCEPTION 'Immutable notification retention metadata' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    REVOKE EXECUTE ON FUNCTION guard_notification_retention() FROM PUBLIC;
    CREATE TRIGGER notification_retention_guard BEFORE UPDATE ON notification_messages
      FOR EACH ROW EXECUTE FUNCTION guard_notification_retention();
  `);
}

export async function down(knex) {
  await knex.raw('LOCK TABLE notification_messages IN ACCESS EXCLUSIVE MODE');
  if (await knex('notification_messages').first(knex.raw('1'))) {
    throw new Error('N04 rollback requires a TV1-approved plan to preserve existing fingerprints.');
  }
  await knex.raw(`
    DROP TRIGGER notification_retention_guard ON notification_messages;
    DROP FUNCTION guard_notification_retention();
    ALTER TABLE notification_messages
      DROP COLUMN pii_anonymized_at,
      DROP COLUMN terminal_at,
      DROP COLUMN fingerprint_format_version,
      DROP COLUMN fingerprint_key_version;
  `);
}
