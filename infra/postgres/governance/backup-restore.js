import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  applyGovernedObjectAcls,
  discoverLiveCatalogInventory,
  inspectLiveGovernanceState,
  provisionNotificationRetentionRoleAndRoutines,
} from './acl-policy.js';
import { sanitizeCredentialError } from './credential-config.js';
import {
  BUSINESS_SCHEMA,
  FORBIDDEN_SHARED_DATABASES,
  METADATA_SCHEMA,
  assertSafeIdentifier,
  getServiceProfile,
  quoteIdent,
} from './profiles.js';
import { GovernanceError, sanitizePgError, withExclusiveClient } from './provision.js';

export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_CIPHER = 'aes-256-gcm';

function assertSafeKeyId(keyId) {
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(keyId)) {
    throw new GovernanceError(
      'GOV5_INVALID_BACKUP_KEY_ID',
      'Backup keyId must match ^[A-Za-z0-9_.:-]{1,64}$',
    );
  }
  return keyId;
}

export function parseBackupEncryptionKey(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.trim() === '') {
    throw new GovernanceError(
      'GOV5_MISSING_BACKUP_KEY',
      'GOV_BACKUP_ENCRYPTION_KEY is required (32 bytes base64 or 64-char hex)',
    );
  }
  const trimmed = rawKey.trim();
  let keyBuf;
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    keyBuf = Buffer.from(trimmed, 'hex');
  } else {
    keyBuf = Buffer.from(trimmed, 'base64');
  }
  if (keyBuf.length !== 32) {
    throw new GovernanceError(
      'GOV5_INVALID_BACKUP_KEY',
      'GOV_BACKUP_ENCRYPTION_KEY must decode to exactly 32 bytes for AES-256-GCM',
    );
  }
  return keyBuf;
}

export function buildPgDumpCommandArgs({ databaseName, host, port = 5432, user, outputFile } = {}) {
  assertSafeIdentifier(databaseName, 'databaseName');
  assertSafeIdentifier(user, 'user');
  if (typeof host !== 'string' || !host.trim() || /\s/.test(host)) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid PostgreSQL host is required');
  }
  const portNum = Number(port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid PostgreSQL port is required');
  }
  if (typeof outputFile !== 'string' || !outputFile.trim() || outputFile.includes('\0')) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid dump outputFile path is required');
  }
  return Object.freeze([
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    '--host',
    host.trim(),
    '--port',
    String(portNum),
    '--username',
    user,
    '--dbname',
    databaseName,
    '--file',
    outputFile.trim(),
  ]);
}

export function buildPgRestoreCommandArgs({
  databaseName,
  host,
  port = 5432,
  user,
  inputFile,
  clean = false,
} = {}) {
  assertSafeIdentifier(databaseName, 'databaseName');
  assertSafeIdentifier(user, 'user');
  if (FORBIDDEN_SHARED_DATABASES.includes(databaseName)) {
    throw new GovernanceError(
      'GOV5_FORBIDDEN_RESTORE_TARGET',
      `Direct automated restore to shared database "${databaseName}" is forbidden`,
    );
  }
  if (typeof host !== 'string' || !host.trim() || /\s/.test(host)) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid PostgreSQL host is required');
  }
  const portNum = Number(port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid PostgreSQL port is required');
  }
  if (typeof inputFile !== 'string' || !inputFile.trim() || inputFile.includes('\0')) {
    throw new GovernanceError('GOV5_INVALID_OPTION', 'Valid dump inputFile path is required');
  }
  const args = [
    '--no-owner',
    '--no-privileges',
    '--exit-on-error',
    '--single-transaction',
    '--host',
    host.trim(),
    '--port',
    String(portNum),
    '--username',
    user,
    '--dbname',
    databaseName,
  ];
  if (clean) {
    args.push('--clean', '--if-exists');
  }
  args.push(inputFile.trim());
  return Object.freeze(args);
}

function serializeCellForJson(value, typcategory) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) {
    return { __cbByteaBase64: value.toString('base64') };
  }
  // Distinguish json/jsonb objects from SQL array types during restore binding.
  if (typcategory === 'U' || typeof value === 'object') {
    return value;
  }
  return value;
}

function deserializeCellForPg(value, columnMeta) {
  if (value === null || value === undefined) return null;
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.__cbByteaBase64 === 'string'
  ) {
    return Buffer.from(value.__cbByteaBase64, 'base64');
  }
  if (columnMeta?.typname === 'json' || columnMeta?.typname === 'jsonb') {
    return JSON.stringify(value);
  }
  return value;
}

async function readColumnTypeMap(client, schemaName, tableName) {
  const { rows } = await client.query(
    `
      SELECT a.attname AS column_name,
             t.typname AS typname,
             t.typcategory::text AS typcategory
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
      WHERE n.nspname = $1
        AND c.relname = $2
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum ASC
    `,
    [schemaName, tableName],
  );
  return rows;
}

export async function createEncryptedLogicalBackup(
  client,
  { service, expectedDatabase, encryptionKey, keyId = 'backup-k1', now = new Date() } = {},
) {
  const profile = getServiceProfile(service);
  assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  assertSafeKeyId(keyId);
  const keyBuf = parseBackupEncryptionKey(encryptionKey);

  try {
    return await withExclusiveClient(client, `gov5_backup_${profile.service}`, async () => {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const {
          rows: [dbInfo],
        } = await client.query('SELECT pg_catalog.current_database() AS db');
        if (dbInfo?.db !== expectedDatabase) {
          throw new GovernanceError(
            'GOV2_DATABASE_MISMATCH',
            `Connected database "${dbInfo?.db}" does not match "${expectedDatabase}"`,
          );
        }

        const inventory = await discoverLiveCatalogInventory(client);
        const businessTables = inventory.relations
          .filter(
            (r) => r.schema_name === BUSINESS_SCHEMA && (r.relkind === 'r' || r.relkind === 'p'),
          )
          .map((r) => r.object_name)
          .sort();
        const businessSequences = inventory.relations
          .filter((r) => r.schema_name === BUSINESS_SCHEMA && r.relkind === 'S')
          .map((r) => r.object_name)
          .sort();

        const tablesData = {};
        for (const tableName of businessTables) {
          const colTypes = await readColumnTypeMap(client, BUSINESS_SCHEMA, tableName);
          const typeByCol = new Map(colTypes.map((c) => [c.column_name, c]));
          const qSchema = quoteIdent(BUSINESS_SCHEMA);
          const qTable = quoteIdent(tableName);
          const { rows } = await client.query(`SELECT * FROM ${qSchema}.${qTable}`);
          tablesData[tableName] = {
            columns: colTypes.map((c) => c.column_name),
            rows: rows.map((row) => {
              const cleanRow = {};
              for (const col of colTypes) {
                cleanRow[col.column_name] = serializeCellForJson(
                  row[col.column_name],
                  typeByCol.get(col.column_name)?.typcategory,
                );
              }
              return cleanRow;
            }),
          };
        }

        const sequencesData = {};
        for (const seqName of businessSequences) {
          const {
            rows: [seqRow],
          } = await client.query(
            `SELECT last_value, is_called FROM ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(seqName)}`,
          );
          if (seqRow) {
            sequencesData[seqName] = {
              lastValue: String(seqRow.last_value),
              isCalled: Boolean(seqRow.is_called),
            };
          }
        }

        const { rows: migrationRows } = await client.query(
          `SELECT id, name, batch, migration_time FROM ${quoteIdent(METADATA_SCHEMA)}."knex_migrations" ORDER BY id ASC`,
        );
        const { rows: lockRows } = await client.query(
          `SELECT "index", is_locked FROM ${quoteIdent(METADATA_SCHEMA)}."knex_migrations_lock" ORDER BY "index" ASC`,
        );

        await client.query('COMMIT');

        const createdAt = (now instanceof Date ? now : new Date(now)).toISOString();
        const payloadObject = {
          service: profile.service,
          databaseName: expectedDatabase,
          createdAt,
          migrations: migrationRows.map((m) => ({
            id: m.id,
            name: m.name,
            batch: m.batch,
            migration_time:
              m.migration_time instanceof Date
                ? m.migration_time.toISOString()
                : new Date(m.migration_time).toISOString(),
          })),
          migrationLocks: lockRows.map((l) => ({ index: l.index, is_locked: l.is_locked })),
          sequences: sequencesData,
          tables: tablesData,
        };

        const plaintext = Buffer.from(JSON.stringify(payloadObject), 'utf8');
        const payloadSha256 = createHash('sha256').update(plaintext).digest('hex');

        const header = {
          formatVersion: BACKUP_FORMAT_VERSION,
          cipher: BACKUP_CIPHER,
          keyId,
          service: profile.service,
          databaseName: expectedDatabase,
          createdAt,
          payloadSha256,
          tableCount: businessTables.length,
          migrationCount: migrationRows.length,
        };
        const aad = Buffer.from(JSON.stringify(header), 'utf8');
        const iv = randomBytes(12);
        const cipher = createCipheriv(BACKUP_CIPHER, keyBuf, iv);
        cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const authTag = cipher.getAuthTag();

        const envelope = Object.freeze({
          header: Object.freeze(header),
          ivBase64: iv.toString('base64'),
          authTagBase64: authTag.toString('base64'),
          ciphertextBase64: ciphertext.toString('base64'),
        });

        const manifest = Object.freeze({
          ...header,
          envelopeSha256: createHash('sha256')
            .update(JSON.stringify(envelope), 'utf8')
            .digest('hex'),
        });

        return Object.freeze({ envelope, manifest });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw sanitizePgError('createEncryptedLogicalBackup', error);
      }
    });
  } finally {
    keyBuf.fill(0);
  }
}

export function decryptAndVerifyBackupEnvelope(envelope, { encryptionKey, expectedService } = {}) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || !envelope.header) {
    throw new GovernanceError('GOV5_INVALID_BACKUP_ENVELOPE', 'Backup envelope is malformed');
  }
  const { header, ivBase64, authTagBase64, ciphertextBase64 } = envelope;
  if (
    typeof header !== 'object' ||
    Array.isArray(header) ||
    typeof ivBase64 !== 'string' ||
    typeof authTagBase64 !== 'string' ||
    typeof ciphertextBase64 !== 'string' ||
    typeof header.payloadSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(header.payloadSha256)
  ) {
    throw new GovernanceError('GOV5_INVALID_BACKUP_ENVELOPE', 'Backup envelope fields are invalid');
  }
  if (header.formatVersion !== BACKUP_FORMAT_VERSION || header.cipher !== BACKUP_CIPHER) {
    throw new GovernanceError(
      'GOV5_UNSUPPORTED_BACKUP_FORMAT',
      'Backup format or cipher is unsupported',
    );
  }
  if (expectedService && header.service !== getServiceProfile(expectedService).service) {
    throw new GovernanceError(
      'GOV5_BACKUP_SERVICE_MISMATCH',
      `Backup service "${header.service}" does not match target "${expectedService}"`,
    );
  }

  const iv = Buffer.from(ivBase64, 'base64');
  const authTag = Buffer.from(authTagBase64, 'base64');
  const ciphertext = Buffer.from(ciphertextBase64, 'base64');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new GovernanceError(
      'GOV5_INVALID_BACKUP_ENVELOPE',
      'Backup envelope IV or authTag length is invalid',
    );
  }

  const keyBuf = parseBackupEncryptionKey(encryptionKey);
  try {
    const aad = Buffer.from(JSON.stringify(header), 'utf8');

    const decipher = createDecipheriv(BACKUP_CIPHER, keyBuf, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const actualSha = createHash('sha256').update(plaintext).digest('hex');
    if (actualSha !== header.payloadSha256) {
      throw new GovernanceError(
        'GOV5_BACKUP_TAMPERED',
        'Backup SHA-256 verification failed after decryption',
      );
    }
    const parsedPayload = JSON.parse(plaintext.toString('utf8'));
    if (
      !parsedPayload ||
      typeof parsedPayload !== 'object' ||
      Array.isArray(parsedPayload) ||
      !parsedPayload.tables ||
      typeof parsedPayload.tables !== 'object' ||
      Array.isArray(parsedPayload.tables) ||
      !Array.isArray(parsedPayload.migrations) ||
      parsedPayload.service !== header.service ||
      parsedPayload.databaseName !== header.databaseName ||
      Object.keys(parsedPayload.tables).length !== header.tableCount ||
      parsedPayload.migrations.length !== header.migrationCount
    ) {
      throw new GovernanceError(
        'GOV5_BACKUP_TAMPERED',
        'Decrypted backup payload structure does not match signed header',
      );
    }
    return parsedPayload;
  } catch (error) {
    if (error instanceof GovernanceError) {
      throw error;
    }
    throw new GovernanceError('GOV5_BACKUP_TAMPERED', 'Backup authentication or decryption failed');
  } finally {
    keyBuf.fill(0);
  }
}

export async function executeIsolatedRestoreDrill({
  adminClient,
  retentionClient = null,
  service,
  targetDatabase,
  envelope,
  encryptionKey,
  workersOffline = false,
  syntheticDevPairs = [],
  now = new Date(),
} = {}) {
  const profile = getServiceProfile(service);
  assertSafeIdentifier(targetDatabase, 'targetDatabase');

  if (workersOffline !== true) {
    throw new GovernanceError(
      'GOV5_WORKERS_MUST_BE_OFFLINE',
      'Restore drill requires background SMTP/payment/retention workers to be confirmed offline before restore',
    );
  }
  if (FORBIDDEN_SHARED_DATABASES.includes(targetDatabase)) {
    throw new GovernanceError(
      'GOV5_FORBIDDEN_RESTORE_TARGET',
      `Isolated restore drill refuses shared/production target "${targetDatabase}"`,
    );
  }

  const payload = decryptAndVerifyBackupEnvelope(envelope, {
    encryptionKey,
    expectedService: profile.service,
  });

  const restoreStats = await withExclusiveClient(
    adminClient,
    `gov5_restore_${profile.service}`,
    async () => {
      const {
        rows: [dbInfo],
      } = await adminClient.query('SELECT pg_catalog.current_database() AS db');
      if (dbInfo?.db !== targetDatabase) {
        throw new GovernanceError(
          'GOV2_DATABASE_MISMATCH',
          `Admin connection targets "${dbInfo?.db}", expected isolated "${targetDatabase}"`,
        );
      }

      const tableEntries = Object.entries(payload.tables);
      const sequenceEntries =
        payload.sequences &&
        typeof payload.sequences === 'object' &&
        !Array.isArray(payload.sequences)
          ? Object.entries(payload.sequences)
          : [];
      let restoredRowCount = 0;
      let expectedRowCount = 0;

      await adminClient.query('BEGIN');
      try {
        const validatedTableColumns = new Map();
        for (const [tableName, tablePayload] of tableEntries) {
          assertSafeIdentifier(tableName, 'tableName');
          if (
            !tablePayload ||
            !Array.isArray(tablePayload.columns) ||
            !Array.isArray(tablePayload.rows)
          ) {
            throw new GovernanceError(
              'GOV5_INVALID_BACKUP_ENVELOPE',
              `Backup table entry "${tableName}" is malformed`,
            );
          }
          const colTypes = await readColumnTypeMap(adminClient, BUSINESS_SCHEMA, tableName);
          if (colTypes.length === 0) {
            throw new GovernanceError(
              'GOV5_RESTORE_SCHEMA_MISMATCH',
              `Target table "${BUSINESS_SCHEMA}.${tableName}" does not exist`,
            );
          }
          const colMetaMap = new Map(colTypes.map((c) => [c.column_name, c]));
          for (const col of tablePayload.columns) {
            assertSafeIdentifier(col, 'columnName');
            if (!colMetaMap.has(col)) {
              throw new GovernanceError(
                'GOV5_RESTORE_SCHEMA_MISMATCH',
                `Target column "${tableName}.${col}" does not exist`,
              );
            }
          }
          validatedTableColumns.set(tableName, colMetaMap);
          expectedRowCount += tablePayload.rows.length;
        }

        for (const [seqName, seqState] of sequenceEntries) {
          assertSafeIdentifier(seqName, 'sequenceName');
          if (
            !seqState ||
            typeof seqState !== 'object' ||
            !/^-?\d+$/.test(String(seqState.lastValue))
          ) {
            throw new GovernanceError(
              'GOV5_INVALID_BACKUP_ENVELOPE',
              `Backup sequence entry "${seqName}" is malformed`,
            );
          }
          const {
            rows: [seqExists],
          } = await adminClient.query(`SELECT pg_catalog.to_regclass($1) IS NOT NULL AS exists`, [
            `${BUSINESS_SCHEMA}.${seqName}`,
          ]);
          if (!seqExists?.exists) {
            throw new GovernanceError(
              'GOV5_RESTORE_SCHEMA_MISMATCH',
              `Target sequence "${BUSINESS_SCHEMA}.${seqName}" does not exist`,
            );
          }
        }

        // Isolate FK ordering & retention immutability triggers solely within this transaction on isolated DBA session.
        await adminClient.query(
          "SELECT pg_catalog.set_config('session_replication_role', 'replica', true)",
        );

        const businessTables = tableEntries.map(([name]) => quoteIdent(name));
        if (businessTables.length > 0) {
          const qualifiedList = businessTables
            .map((t) => `${quoteIdent(BUSINESS_SCHEMA)}.${t}`)
            .join(', ');
          await adminClient.query(`TRUNCATE TABLE ${qualifiedList} CASCADE`);
        }

        for (const [tableName, tablePayload] of tableEntries) {
          const colMetaMap = validatedTableColumns.get(tableName);
          const columns = tablePayload.columns;
          if (columns.length === 0 || tablePayload.rows.length === 0) {
            continue;
          }
          const colListSql = columns.map((c) => quoteIdent(c)).join(', ');
          const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(', ');
          const insertSql = `INSERT INTO ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(tableName)} (${colListSql}) VALUES (${placeholders})`;

          for (const row of tablePayload.rows) {
            const values = columns.map((col) =>
              deserializeCellForPg(row[col], colMetaMap.get(col)),
            );
            await adminClient.query(insertSql, values);
            restoredRowCount += 1;
          }
        }

        if (restoredRowCount !== expectedRowCount) {
          throw new GovernanceError(
            'GOV5_RESTORE_COUNT_MISMATCH',
            `Restored ${restoredRowCount} rows, expected ${expectedRowCount}`,
          );
        }

        for (const [seqName, seqState] of sequenceEntries) {
          await adminClient.query(
            `SELECT pg_catalog.setval(pg_catalog.to_regclass($1), $2::bigint, $3::boolean)`,
            [
              `${BUSINESS_SCHEMA}.${seqName}`,
              String(seqState.lastValue),
              Boolean(seqState.isCalled),
            ],
          );
        }

        const metaIdent = quoteIdent(METADATA_SCHEMA);
        await adminClient.query(`TRUNCATE TABLE ${metaIdent}."knex_migrations" RESTART IDENTITY`);
        for (const mig of payload.migrations) {
          await adminClient.query(
            `INSERT INTO ${metaIdent}."knex_migrations" (id, name, batch, migration_time) VALUES ($1, $2, $3, $4)`,
            [mig.id, mig.name, mig.batch, mig.migration_time],
          );
        }
        await adminClient.query(
          `SELECT pg_catalog.setval(pg_catalog.pg_get_serial_sequence('${METADATA_SCHEMA}.knex_migrations', 'id'), COALESCE((SELECT MAX(id) FROM ${metaIdent}."knex_migrations"), 1), (SELECT COUNT(*) > 0 FROM ${metaIdent}."knex_migrations"))`,
        );

        await adminClient.query('COMMIT');
      } catch (error) {
        await adminClient.query('ROLLBACK').catch(() => {});
        throw sanitizeCredentialError('executeIsolatedRestoreDrill_restore', error);
      }

      let expiredVerificationTokens = 0;
      let expiredPasswordResetTokens = 0;
      if (profile.service === 'core') {
        const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
        const {
          rows: [vRow],
        } = await adminClient.query(
          `SELECT COUNT(*)::integer AS cnt FROM ${quoteIdent(BUSINESS_SCHEMA)}.email_verification_tokens WHERE used_at IS NULL AND expires_at <= $1::timestamptz`,
          [nowIso],
        );
        const {
          rows: [rRow],
        } = await adminClient.query(
          `SELECT COUNT(*)::integer AS cnt FROM ${quoteIdent(BUSINESS_SCHEMA)}.password_reset_tokens WHERE used_at IS NULL AND expires_at <= $1::timestamptz`,
          [nowIso],
        );
        expiredVerificationTokens = vRow?.cnt ?? 0;
        expiredPasswordResetTokens = rRow?.cnt ?? 0;
      }

      return {
        restoredTables: tableEntries.length,
        restoredRowCount,
        preservedMigrations: payload.migrations.length,
        expiredVerificationTokens,
        expiredPasswordResetTokens,
      };
    },
  );

  await applyGovernedObjectAcls(adminClient, {
    service: profile.service,
    expectedDatabase: targetDatabase,
    syntheticDevPairs,
  });

  const governanceInspection = await inspectLiveGovernanceState(adminClient, {
    service: profile.service,
    expectedDatabase: targetDatabase,
    syntheticDevPairs,
    checkRetention: profile.service === 'notification',
  });

  const finalRestoreStats = {
    ...restoreStats,
    classifiedRelationCount: governanceInspection.classifiedRelationCount,
  };

  // Execute overdue Day-7/Day-30 retention catch-up using routine-only cb_notification_retention while workers remain offline.
  let retentionAnonymizedCount = 0;
  let retentionPurgedCount = 0;
  if (profile.service === 'notification') {
    if (!retentionClient) {
      throw new GovernanceError(
        'GOV5_MISSING_RETENTION_CLIENT',
        'Notification restore drill requires a dedicated retentionClient authenticated as cb_notification_retention',
      );
    }
    const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
    const {
      rows: [anonRes],
    } = await retentionClient.query(
      'SELECT public.retention_anonymize_notification_pii($1::timestamptz, 100) AS cnt',
      [nowIso],
    );
    const {
      rows: [purgeRes],
    } = await retentionClient.query(
      'SELECT public.retention_purge_expired_notifications($1::timestamptz, 100) AS cnt',
      [nowIso],
    );
    retentionAnonymizedCount = anonRes?.cnt ?? 0;
    retentionPurgedCount = purgeRes?.cnt ?? 0;
  }

  return Object.freeze({
    service: profile.service,
    targetDatabase,
    keyId: envelope.header.keyId,
    payloadSha256: envelope.header.payloadSha256,
    workersOffline: true,
    aclVerified: true,
    ...finalRestoreStats,
    retentionAnonymizedCount,
    retentionPurgedCount,
  });
}

export async function verifyRestoredNotificationRetentionCoverage({
  dbaClient,
  retentionPassword,
  targetDatabase,
  syntheticDevPairs = [],
} = {}) {
  await provisionNotificationRetentionRoleAndRoutines(dbaClient, {
    retentionPassword,
    expectedDatabase: targetDatabase,
  });
  return inspectLiveGovernanceState(dbaClient, {
    service: 'notification',
    expectedDatabase: targetDatabase,
    syntheticDevPairs,
    checkRetention: true,
  });
}
