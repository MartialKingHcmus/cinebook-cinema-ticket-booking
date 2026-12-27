import {
  BUSINESS_SCHEMA,
  METADATA_SCHEMA,
  assertSafeIdentifier,
  getServiceProfile,
  isAuthorizedDevForService,
  quoteIdent,
} from './profiles.js';
import {
  GovernanceError,
  inspectDatabaseGovernance,
  sanitizePgError,
  withExclusiveClient,
} from './provision.js';

export const NOTIFICATION_RETENTION_ROLE = 'cb_notification_retention';
export const NOTIFICATION_RETENTION_ROUTINES = Object.freeze([
  'retention_anonymize_notification_pii',
  'retention_purge_expired_notifications',
]);

// Declarative least-privilege object manifests matching docs/database/database-governance-and-security.md §3.
export const ACL_OBJECT_MANIFESTS = Object.freeze({
  core: Object.freeze({
    tables: Object.freeze({
      users: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      roles: Object.freeze({
        runtime: ['SELECT'],
        devGroups: Object.freeze({
          tv2: ['id', 'code', 'name'],
          tv3: ['id', 'code', 'name'],
          tv4: ['id', 'code', 'name'],
          tv5: ['id', 'code', 'name'],
        }),
      }),
      user_roles: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'DELETE'],
        devGroups: Object.freeze({}),
      }),
      user_cluster_assignments: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      refresh_token_families: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      refresh_tokens: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      email_verification_tokens: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      password_reset_tokens: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      cinema_clusters: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv2: ['SELECT', 'INSERT(id,code,name,address)', 'UPDATE(name,address)'],
          tv3: ['id', 'code', 'name', 'address', 'status', 'created_at', 'updated_at'],
          tv4: ['id', 'code', 'name', 'address', 'status', 'created_at', 'updated_at'],
        }),
      }),
      cinemas: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv2: ['SELECT', 'INSERT(id,cluster_id,name,address,phone)', 'UPDATE(name,address,phone)'],
          tv3: [
            'id',
            'cluster_id',
            'name',
            'address',
            'phone',
            'status',
            'created_at',
            'updated_at',
          ],
          tv4: [
            'id',
            'cluster_id',
            'name',
            'address',
            'phone',
            'status',
            'created_at',
            'updated_at',
          ],
        }),
      }),
      rooms: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv2: ['SELECT', 'UPDATE(name)'],
          tv3: [
            'id',
            'cinema_id',
            'name',
            'screen_type',
            'supported_formats',
            'total_rows',
            'total_cols',
            'layout_version',
            'status',
          ],
          tv4: [
            'id',
            'cinema_id',
            'name',
            'screen_type',
            'supported_formats',
            'total_rows',
            'total_cols',
            'layout_version',
            'status',
          ],
        }),
      }),
      seat_types: Object.freeze({
        runtime: ['SELECT'],
        devGroups: Object.freeze({
          tv2: ['id', 'code', 'name', 'description'],
          tv4: ['id', 'code', 'name', 'description'],
        }),
      }),
      seats: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        devGroups: Object.freeze({
          tv2: [
            'id',
            'room_id',
            'seat_type_id',
            'row_label',
            'seat_number',
            'seat_code',
            'couple_group_id',
            'display_order',
            'status',
          ],
          tv4: [
            'id',
            'room_id',
            'seat_type_id',
            'row_label',
            'seat_number',
            'seat_code',
            'couple_group_id',
            'display_order',
            'status',
          ],
        }),
      }),
      pricing_rules: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv2: [
            'id',
            'name',
            'scope_type',
            'scope_id',
            'seat_type_id',
            'format',
            'price_vnd',
            'valid_from',
            'valid_to',
            'priority',
            'status',
          ],
          tv4: [
            'id',
            'name',
            'scope_type',
            'scope_id',
            'seat_type_id',
            'format',
            'price_vnd',
            'valid_from',
            'valid_to',
            'priority',
            'status',
          ],
        }),
      }),
      combos: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv2: ['id', 'name', 'description', 'price_vnd', 'image_url', 'status'],
          tv4: ['id', 'name', 'description', 'price_vnd', 'image_url', 'status'],
        }),
      }),
      combo_items: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        devGroups: Object.freeze({
          tv2: ['id', 'combo_id', 'item_name', 'quantity'],
          tv4: ['id', 'combo_id', 'item_name', 'quantity'],
        }),
      }),
      movies: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        devGroups: Object.freeze({
          tv3: ['id', 'title', 'slug', 'duration_minutes', 'status', 'release_date'],
          tv4: ['id', 'title', 'slug', 'duration_minutes', 'status', 'release_date'],
        }),
      }),
      genres: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        devGroups: Object.freeze({
          tv3: ['SELECT', 'INSERT(id,name,slug)', 'UPDATE(name)'],
          tv4: ['id', 'name', 'slug'],
        }),
      }),
      movie_genres: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'DELETE'],
        devGroups: Object.freeze({
          tv3: ['movie_id', 'genre_id'],
          tv4: ['movie_id', 'genre_id'],
        }),
      }),
      showtimes: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv3: [
            'id',
            'movie_id',
            'cinema_id',
            'room_id',
            'format',
            'start_at',
            'end_at',
            'buffer_minutes',
            'occupied_until_at',
            'status',
            'sellable_seat_count',
          ],
          tv4: [
            'id',
            'movie_id',
            'cinema_id',
            'room_id',
            'format',
            'start_at',
            'end_at',
            'buffer_minutes',
            'occupied_until_at',
            'status',
            'sellable_seat_count',
          ],
        }),
      }),
      showtime_seats: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      seat_holds: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({}),
      }),
      seat_hold_items: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({}),
      }),
      bookings: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv4: [
            'showtime_id',
            'status',
            'refund_status',
            'notification_status',
            'total_vnd',
            'created_at',
            'expires_at',
          ],
        }),
      }),
      booking_seats: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({}),
      }),
      booking_combos: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({}),
      }),
      tickets: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv4: ['showtime_id', 'status', 'checked_in_at', 'created_at'],
        }),
      }),
      booking_events: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({
          tv4: ['event_type', 'created_at'],
        }),
      }),
      payment_webhook_events: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({
          tv4: ['event_type', 'processed_at'],
        }),
      }),
      idempotency_keys: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'DELETE'],
        devGroups: Object.freeze({}),
      }),
    }),
    routines: Object.freeze([]),
    sequences: Object.freeze([]),
  }),

  payment: Object.freeze({
    tables: Object.freeze({
      payment_transactions: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv5: [
            'amount_vnd',
            'currency',
            'status',
            'expires_at',
            'captured_at',
            'created_at',
            'updated_at',
          ],
        }),
      }),
      payment_events: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({
          tv5: ['event_type', 'occurred_at'],
        }),
      }),
      webhook_deliveries: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv5: ['attempt_count', 'next_retry_at', 'status', 'delivered_at'],
        }),
      }),
      payment_refunds: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv5: ['amount_vnd', 'status', 'refunded_at', 'created_at'],
        }),
      }),
    }),
    routines: Object.freeze([]),
    sequences: Object.freeze([]),
  }),

  notification: Object.freeze({
    tables: Object.freeze({
      notification_templates: Object.freeze({
        runtime: ['SELECT'],
        devGroups: Object.freeze({
          tv5: ['code', 'version', 'active', 'created_at'],
        }),
      }),
      notification_messages: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv5: ['status', 'attempt_count', 'next_retry_at', 'sent_at', 'created_at'],
        }),
      }),
      notification_attempts: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        devGroups: Object.freeze({
          tv5: ['attempt_number', 'status', 'attempted_at', 'finished_at'],
        }),
      }),
    }),
    routines: Object.freeze(['guard_notification_retention', ...NOTIFICATION_RETENTION_ROUTINES]),
    sequences: Object.freeze([]),
  }),
});

export async function discoverLiveCatalogInventory(client) {
  const { rows: relations } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             c.relname AS object_name,
             c.relkind::text AS relkind,
             pg_catalog.pg_get_userbyid(c.relowner) AS owner_name,
             COALESCE(ARRAY(SELECT x::text FROM pg_catalog.unnest(c.relacl) AS x), ARRAY[]::text[]) AS acl,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_depend d
               WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
                 AND d.objid = c.oid
                 AND d.deptype = 'e'
             ) AS is_extension_owned
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1::text[])
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      ORDER BY n.nspname, c.relname
    `,
    [[BUSINESS_SCHEMA, METADATA_SCHEMA]],
  );

  const { rows: columns } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             c.relname AS table_name,
             a.attname AS column_name,
             pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
             a.attnotnull AS not_null
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY c.relname, a.attnum
    `,
    [BUSINESS_SCHEMA],
  );

  const { rows: routines } = await client.query(
    `
      SELECT n.nspname AS schema_name,
             p.proname AS routine_name,
             pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
             p.prosecdef AS security_definer,
             p.proconfig AS proconfig,
             COALESCE(ARRAY(SELECT x::text FROM pg_catalog.unnest(p.proacl) AS x), ARRAY[]::text[]) AS acl,
             pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_depend d
               WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
                 AND d.objid = p.oid
                 AND d.deptype = 'e'
             ) AS is_extension_owned
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1
      ORDER BY p.proname, p.oid
    `,
    [BUSINESS_SCHEMA],
  );

  return Object.freeze({
    relations: Object.freeze(relations.filter((r) => !r.is_extension_owned)),
    columns: Object.freeze(columns),
    routines: Object.freeze(routines.filter((r) => !r.is_extension_owned)),
  });
}

function parsePrivilegeGrantSpec(entries, fallbackTableName, columnSet) {
  const statements = [];
  const selectCols = [];
  for (const item of entries) {
    if (item === 'SELECT') {
      statements.push(
        `GRANT SELECT ON TABLE ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(fallbackTableName)} TO {ROLE}`,
      );
    } else if (/^(INSERT|UPDATE)\(([^)]+)\)$/.test(item)) {
      const [, verb, rawCols] = item.match(/^(INSERT|UPDATE)\(([^)]+)\)$/);
      const cols = rawCols
        .split(',')
        .map((c) => c.trim())
        .filter((c) => columnSet.has(c));
      if (cols.length > 0) {
        statements.push(
          `GRANT ${verb} (${cols.map((c) => quoteIdent(c)).join(', ')}) ON TABLE ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(fallbackTableName)} TO {ROLE}`,
        );
      }
    } else if (columnSet.has(item)) {
      selectCols.push(item);
    }
  }
  if (selectCols.length > 0) {
    statements.push(
      `GRANT SELECT (${selectCols.map((c) => quoteIdent(c)).join(', ')}) ON TABLE ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(fallbackTableName)} TO {ROLE}`,
    );
  }
  return statements;
}

const EXACT_DEV_LOGIN_REGEX = /^(tv[1-5])_dev(?:_([a-z0-9]{4,32}))?$/;
const EXACT_DEV_GROUP_REGEX =
  /^cb_(core|payment|notification)_(tv[1-5])_dev(?:_([a-z0-9]{4,32}))?$/;

export function validateDevRolePairsForService(service, devPairs = []) {
  const profile = getServiceProfile(service);
  if (!Array.isArray(devPairs)) {
    throw new GovernanceError('GOV4_INVALID_DEV_PAIR', 'devPairs must be an array');
  }
  const validated = [];
  for (const pair of devPairs) {
    const loginMatch =
      typeof pair?.loginRole === 'string' ? pair.loginRole.match(EXACT_DEV_LOGIN_REGEX) : null;
    const groupMatch =
      typeof pair?.groupRole === 'string' ? pair.groupRole.match(EXACT_DEV_GROUP_REGEX) : null;
    if (!loginMatch || !groupMatch) {
      throw new GovernanceError(
        'GOV4_INVALID_DEV_PAIR',
        'Developer role pair must match exact canonical tv[1-5]_dev or isolated synthetic pattern',
      );
    }
    const [, loginTv, loginSuffix = ''] = loginMatch;
    const [, groupService, groupTv, groupSuffix = ''] = groupMatch;
    if (groupService !== profile.service || loginTv !== groupTv || loginSuffix !== groupSuffix) {
      throw new GovernanceError(
        'GOV4_INVALID_DEV_PAIR',
        `Developer pair ${pair.loginRole}/${pair.groupRole} does not match service ${profile.service}`,
      );
    }
    if (!isAuthorizedDevForService(profile.service, loginTv)) {
      throw new GovernanceError(
        'GOV_UNAUTHORIZED_DEV_SERVICE',
        `Developer identity "${loginTv}" is denied access to service "${profile.service}"`,
      );
    }
    validated.push({
      tvId: loginTv,
      isSynthetic: loginSuffix.length > 0,
      loginRole: pair.loginRole,
      groupRole: pair.groupRole,
      password: pair.password,
    });
  }
  return Object.freeze(validated);
}

export async function applyGovernedObjectAcls(
  dbaClient,
  { service, expectedDatabase, syntheticDevPairs = [] } = {},
) {
  const profile = getServiceProfile(service);
  if (expectedDatabase) {
    assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  }
  const manifest = ACL_OBJECT_MANIFESTS[profile.service];

  return withExclusiveClient(dbaClient, `gov4_apply_acls_${profile.service}`, async () => {
    const inventory = await discoverLiveCatalogInventory(dbaClient);
    const pubTables = inventory.relations.filter(
      (r) => r.schema_name === BUSINESS_SCHEMA && r.relkind !== 'S',
    );
    const pubSequences = inventory.relations.filter(
      (r) => r.schema_name === BUSINESS_SCHEMA && r.relkind === 'S',
    );

    const unclassifiedObjects = [];
    for (const rel of pubTables) {
      if (!Object.hasOwn(manifest.tables, rel.object_name)) {
        unclassifiedObjects.push(`relation:${rel.schema_name}.${rel.object_name}`);
      }
    }
    for (const seq of pubSequences) {
      if (!manifest.sequences.includes(seq.object_name)) {
        unclassifiedObjects.push(`sequence:${seq.schema_name}.${seq.object_name}`);
      }
    }
    for (const fn of inventory.routines) {
      if (!manifest.routines.includes(fn.routine_name)) {
        unclassifiedObjects.push(`routine:${fn.schema_name}.${fn.routine_name}`);
      }
    }
    if (unclassifiedObjects.length > 0) {
      throw new GovernanceError(
        'GOV4_UNCLASSIFIED_CATALOG_OBJECT',
        `Unclassified PostgreSQL object(s) detected: ${unclassifiedObjects.join(', ')}`,
      );
    }

    const columnsByTable = new Map();
    for (const col of inventory.columns) {
      if (!columnsByTable.has(col.table_name)) {
        columnsByTable.set(col.table_name, new Set());
      }
      columnsByTable.get(col.table_name).add(col.column_name);
    }

    const validatedPairs = validateDevRolePairsForService(profile.service, syntheticDevPairs);
    const devGroupsByTv = new Map();
    for (const pair of validatedPairs) {
      devGroupsByTv.set(pair.tvId, pair.groupRole);
    }

    await dbaClient.query('BEGIN');
    try {
      const appIdent = quoteIdent(profile.appRole);
      const schemaIdent = quoteIdent(BUSINESS_SCHEMA);

      for (const rel of pubTables) {
        const tblName = rel.object_name;
        const tblIdent = quoteIdent(tblName);
        const rule = manifest.tables[tblName];
        const colSet = columnsByTable.get(tblName) ?? new Set();

        await dbaClient.query(`REVOKE ALL ON TABLE ${schemaIdent}.${tblIdent} FROM PUBLIC`);
        await dbaClient.query(`REVOKE ALL ON TABLE ${schemaIdent}.${tblIdent} FROM ${appIdent}`);
        if (rule.runtime.length > 0) {
          await dbaClient.query(
            `GRANT ${rule.runtime.join(', ')} ON TABLE ${schemaIdent}.${tblIdent} TO ${appIdent}`,
          );
        }

        for (const [tvId, groupRole] of devGroupsByTv.entries()) {
          const groupIdent = quoteIdent(groupRole);
          await dbaClient.query(
            `REVOKE ALL ON TABLE ${schemaIdent}.${tblIdent} FROM ${groupIdent}`,
          );
          const devSpec = rule.devGroups[tvId];
          if (Array.isArray(devSpec) && devSpec.length > 0) {
            const stmts = parsePrivilegeGrantSpec(devSpec, tblName, colSet);
            for (const stmt of stmts) {
              await dbaClient.query(stmt.replace('{ROLE}', groupIdent));
            }
          }
        }
      }

      for (const seq of pubSequences) {
        const seqIdent = quoteIdent(seq.object_name);
        await dbaClient.query(`REVOKE ALL ON SEQUENCE ${schemaIdent}.${seqIdent} FROM PUBLIC`);
        await dbaClient.query(
          `REVOKE UPDATE, DELETE ON SEQUENCE ${schemaIdent}.${seqIdent} FROM ${appIdent}`,
        );
        await dbaClient.query(
          `GRANT USAGE, SELECT ON SEQUENCE ${schemaIdent}.${seqIdent} TO ${appIdent}`,
        );
      }

      for (const fn of inventory.routines) {
        const sig = `${schemaIdent}.${quoteIdent(fn.routine_name)}(${fn.identity_args})`;
        await dbaClient.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC`);
      }

      await dbaClient.query('COMMIT');
      return Object.freeze({
        service: profile.service,
        classifiedTables: pubTables.length,
        classifiedRoutines: inventory.routines.length,
      });
    } catch (error) {
      await dbaClient.query('ROLLBACK').catch(() => {});
      throw sanitizePgError('applyGovernedObjectAcls', error);
    }
  });
}

export async function provisionNotificationRetentionRoleAndRoutines(
  dbaClient,
  { retentionRole = NOTIFICATION_RETENTION_ROLE, retentionPassword, expectedDatabase } = {},
) {
  assertSafeIdentifier(retentionRole, 'retentionRole');
  if (typeof retentionPassword !== 'string' || retentionPassword.length < 16) {
    throw new GovernanceError(
      'GOV4_INVALID_CREDENTIAL',
      'Notification retention role password must be at least 16 characters',
    );
  }
  const profile = getServiceProfile('notification');
  if (expectedDatabase) {
    assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  }

  return withExclusiveClient(dbaClient, 'gov4_provision_notification_retention', async () => {
    await dbaClient.query('BEGIN');
    try {
      const roleIdent = quoteIdent(retentionRole);
      const ownerIdent = quoteIdent(profile.ownerRole);
      const appIdent = quoteIdent(profile.appRole);
      const migratorIdent = quoteIdent(profile.migratorRole);
      const schemaIdent = quoteIdent(BUSINESS_SCHEMA);

      const {
        rows: [existing],
      } = await dbaClient.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [
        retentionRole,
      ]);
      if (!existing) {
        await dbaClient.query(
          `CREATE ROLE ${roleIdent} WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${retentionPassword.replaceAll("'", "''")}'`,
        );
      } else {
        await dbaClient.query(
          `ALTER ROLE ${roleIdent} WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${retentionPassword.replaceAll("'", "''")}'`,
        );
      }

      if (expectedDatabase) {
        const dbIdent = quoteIdent(expectedDatabase);
        await dbaClient.query(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${roleIdent}`);
      }
      await dbaClient.query(`GRANT USAGE ON SCHEMA ${schemaIdent} TO ${roleIdent}`);
      await dbaClient.query(`REVOKE CREATE ON SCHEMA ${schemaIdent} FROM ${roleIdent}`);
      await dbaClient.query(
        `REVOKE ALL ON TABLE ${schemaIdent}.notification_templates, ${schemaIdent}.notification_messages, ${schemaIdent}.notification_attempts FROM ${roleIdent}`,
      );

      // Anonymize PII >= 168h post-terminal while preserving N04 immutable fingerprint & metadata.
      await dbaClient.query(`
        CREATE OR REPLACE FUNCTION ${schemaIdent}.retention_anonymize_notification_pii(
          p_now timestamptz,
          p_batch_limit integer DEFAULT 100
        ) RETURNS integer
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $$
        DECLARE
          v_count integer := 0;
          v_row record;
        BEGIN
          IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 1000 THEN
            RAISE EXCEPTION 'Invalid batch limit' USING ERRCODE = '22023';
          END IF;

          FOR v_row IN
            SELECT id
            FROM public.notification_messages
            WHERE terminal_at IS NOT NULL
              AND pii_anonymized_at IS NULL
              AND terminal_at <= p_now - interval '168 hours'
            ORDER BY terminal_at ASC, id ASC
            LIMIT p_batch_limit
            FOR UPDATE SKIP LOCKED
          LOOP
            PERFORM pg_catalog.pg_advisory_xact_lock(
              pg_catalog.hashtext('notification_retention'),
              pg_catalog.hashtext(v_row.id::text)
            );
            UPDATE public.notification_messages
            SET recipient_email = 'redacted+' || v_row.id::text || '@redacted.invalid',
                recipient_name = '[REDACTED]',
                pii_anonymized_at = p_now,
                updated_at = p_now
            WHERE id = v_row.id
              AND pii_anonymized_at IS NULL;
            IF FOUND THEN
              v_count := v_count + 1;
            END IF;
          END LOOP;

          RETURN v_count;
        END;
        $$;
      `);

      // Purge terminal records >= 30 days (attempts before messages) under aligned advisory lock key.
      await dbaClient.query(`
        CREATE OR REPLACE FUNCTION ${schemaIdent}.retention_purge_expired_notifications(
          p_now timestamptz,
          p_batch_limit integer DEFAULT 100
        ) RETURNS integer
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public, pg_temp
        AS $$
        DECLARE
          v_count integer := 0;
          v_row record;
        BEGIN
          IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 1000 THEN
            RAISE EXCEPTION 'Invalid batch limit' USING ERRCODE = '22023';
          END IF;

          FOR v_row IN
            SELECT id
            FROM public.notification_messages
            WHERE terminal_at IS NOT NULL
              AND terminal_at <= p_now - interval '30 days'
            ORDER BY terminal_at ASC, id ASC
            LIMIT p_batch_limit
            FOR UPDATE SKIP LOCKED
          LOOP
            PERFORM pg_catalog.pg_advisory_xact_lock(
              pg_catalog.hashtext('notification_retention'),
              pg_catalog.hashtext(v_row.id::text)
            );
            DELETE FROM public.notification_attempts WHERE notification_id = v_row.id;
            DELETE FROM public.notification_messages WHERE id = v_row.id;
            IF FOUND THEN
              v_count := v_count + 1;
            END IF;
          END LOOP;

          RETURN v_count;
        END;
        $$;
      `);

      for (const fnName of NOTIFICATION_RETENTION_ROUTINES) {
        const sig = `${schemaIdent}.${quoteIdent(fnName)}(timestamptz, integer)`;
        await dbaClient.query(`ALTER FUNCTION ${sig} OWNER TO ${ownerIdent}`);
        await dbaClient.query(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC`);
        await dbaClient.query(`REVOKE ALL ON FUNCTION ${sig} FROM ${appIdent}, ${migratorIdent}`);
        await dbaClient.query(`GRANT EXECUTE ON FUNCTION ${sig} TO ${roleIdent}`);
      }

      await dbaClient.query('COMMIT');
      return Object.freeze({
        retentionRole,
        routines: NOTIFICATION_RETENTION_ROUTINES,
      });
    } catch (error) {
      await dbaClient.query('ROLLBACK').catch(() => {});
      throw sanitizePgError('provisionNotificationRetentionRoleAndRoutines', error);
    }
  });
}

export async function inspectLiveGovernanceState(
  client,
  {
    service,
    expectedDatabase,
    syntheticDevPairs = [],
    checkRetention = false,
    retentionRole = NOTIFICATION_RETENTION_ROLE,
  } = {},
) {
  const profile = getServiceProfile(service);
  const manifest = ACL_OBJECT_MANIFESTS[profile.service];
  const validatedPairs = validateDevRolePairsForService(profile.service, syntheticDevPairs);
  const syntheticOnlyPairs = validatedPairs
    .filter((p) => p.isSynthetic)
    .map(({ groupRole, loginRole }) => ({ groupRole, loginRole }));
  const baseSnapshot = await inspectDatabaseGovernance(client, {
    service: profile.service,
    expectedDatabase,
    syntheticDevPairs: syntheticOnlyPairs,
  });

  if (
    baseSnapshot.database?.public_db_connect ||
    baseSnapshot.database?.public_db_temp ||
    baseSnapshot.database?.public_db_create
  ) {
    throw new GovernanceError(
      'GOV_DB_ACL_DRIFT',
      `Database "${expectedDatabase}" retains PUBLIC CONNECT/TEMP/CREATE privileges`,
    );
  }
  const pubSchema = (baseSnapshot.schemas ?? []).find((s) => s.schema_name === BUSINESS_SCHEMA);
  const metaSchema = (baseSnapshot.schemas ?? []).find((s) => s.schema_name === METADATA_SCHEMA);
  if (
    !pubSchema ||
    pubSchema.public_usage ||
    pubSchema.public_create ||
    pubSchema.migrator_usage ||
    pubSchema.migrator_create ||
    pubSchema.app_create ||
    !pubSchema.app_usage
  ) {
    throw new GovernanceError(
      'GOV_SCHEMA_ACL_DRIFT',
      `Schema "${BUSINESS_SCHEMA}" ACL drifted from least-privilege governance contract`,
    );
  }
  if (
    !metaSchema ||
    metaSchema.owner_name !== profile.ownerRole ||
    metaSchema.public_usage ||
    metaSchema.public_create ||
    metaSchema.migrator_usage ||
    metaSchema.app_usage
  ) {
    throw new GovernanceError(
      'GOV_SCHEMA_ACL_DRIFT',
      `Schema "${METADATA_SCHEMA}" ACL drifted from owner-only governance contract`,
    );
  }
  const ownerDefTypes = new Set(
    (baseSnapshot.defaultAclEntries ?? [])
      .filter((e) => e.for_role === profile.ownerRole && e.schema_scope === '<global>')
      .map((e) => e.obj_type),
  );
  if (!ownerDefTypes.has('f') || !ownerDefTypes.has('T')) {
    throw new GovernanceError(
      'GOV_DEFAULT_ACL_DRIFT',
      `Owner "${profile.ownerRole}" missing global default privilege PUBLIC revocation`,
    );
  }

  const inventory = await discoverLiveCatalogInventory(client);
  const unclassified = [];
  const publicLeaks = [];

  for (const rel of inventory.relations) {
    if (rel.schema_name !== BUSINESS_SCHEMA) continue;
    if (rel.relkind === 'S') {
      if (!manifest.sequences.includes(rel.object_name)) {
        unclassified.push(`sequence:${rel.object_name}`);
      }
    } else if (!Object.hasOwn(manifest.tables, rel.object_name)) {
      unclassified.push(`relation:${rel.object_name}`);
    }

    for (const aclEntry of rel.acl) {
      if (aclEntry.startsWith('=')) {
        publicLeaks.push(`${rel.object_name}:${aclEntry}`);
      }
    }
  }

  for (const fn of inventory.routines) {
    if (!manifest.routines.includes(fn.routine_name)) {
      unclassified.push(`routine:${fn.routine_name}`);
    }
    for (const aclEntry of fn.acl) {
      if (aclEntry.startsWith('=')) {
        publicLeaks.push(`function:${fn.routine_name}:${aclEntry}`);
      }
    }
  }

  if (unclassified.length > 0) {
    throw new GovernanceError(
      'GOV4_UNCLASSIFIED_CATALOG_OBJECT',
      `Governance drift: unclassified catalog objects (${unclassified.join(', ')})`,
    );
  }
  if (publicLeaks.length > 0) {
    throw new GovernanceError(
      'GOV4_PUBLIC_OBJECT_PRIVILEGE_DRIFT',
      `Governance drift: PUBLIC privileges detected on ${publicLeaks.join(', ')}`,
    );
  }

  if (checkRetention && profile.service === 'notification') {
    const {
      rows: [retPriv],
    } = await client.query(
      `
        SELECT r.rolsuper,
               r.rolinherit,
               pg_catalog.pg_has_role($1, $2, 'MEMBER') AS member_of_owner,
               pg_catalog.pg_has_role($1, $3, 'MEMBER') AS member_of_app,
               pg_catalog.has_table_privilege($1, 'public.notification_messages', 'SELECT') AS can_select_msg,
               pg_catalog.has_table_privilege($1, 'public.notification_messages', 'DELETE') AS can_delete_msg,
               pg_catalog.has_function_privilege($1, 'public.retention_anonymize_notification_pii(timestamptz, integer)', 'EXECUTE') AS can_exec_anon,
               pg_catalog.has_function_privilege($1, 'public.retention_purge_expired_notifications(timestamptz, integer)', 'EXECUTE') AS can_exec_purge
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = $1
      `,
      [retentionRole, profile.ownerRole, profile.appRole],
    );
    if (
      !retPriv ||
      retPriv.rolsuper ||
      retPriv.rolinherit ||
      retPriv.member_of_owner ||
      retPriv.member_of_app ||
      retPriv.can_select_msg ||
      retPriv.can_delete_msg ||
      !retPriv.can_exec_anon ||
      !retPriv.can_exec_purge
    ) {
      throw new GovernanceError(
        'GOV4_RETENTION_PRIVILEGE_DRIFT',
        `Retention role "${retentionRole}" privileges drifted from hardened routine-only contract`,
      );
    }
  }

  return Object.freeze({
    service: profile.service,
    database: expectedDatabase,
    baseSnapshot,
    classifiedRelationCount: inventory.relations.filter((r) => r.schema_name === BUSINESS_SCHEMA)
      .length,
    classifiedRoutineCount: inventory.routines.length,
  });
}
