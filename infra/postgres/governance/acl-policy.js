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

// EXT-02 CR-06 V2.1 dedicated governance roles & routines (provisioned by DBA/bootstrap post-M2).
export const CORE_OIDC_POLICY_DEFINER_ROLE = 'cb_core_policy_definer';
export const CORE_OIDC_POLICY_OPERATOR_ROLE = 'cb_core_policy_operator';
export const CORE_OIDC_CLEANUP_DEFINER_ROLE = 'cb_core_cleanup_definer';
export const CORE_OIDC_MAINTENANCE_ROLE = 'cb_core_maintenance';
export const CORE_OIDC_GOVERNANCE_ROLES = Object.freeze([
  CORE_OIDC_POLICY_DEFINER_ROLE,
  CORE_OIDC_POLICY_OPERATOR_ROLE,
  CORE_OIDC_CLEANUP_DEFINER_ROLE,
  CORE_OIDC_MAINTENANCE_ROLE,
]);
export const CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS = Object.freeze({
  operator_update_oidc_policy: CORE_OIDC_POLICY_DEFINER_ROLE,
  maintenance_expire_stale_oidc_transactions: CORE_OIDC_CLEANUP_DEFINER_ROLE,
  maintenance_purge_expired_oidc_records: CORE_OIDC_CLEANUP_DEFINER_ROLE,
});
export const CORE_OIDC_GOVERNANCE_SIGNATURES = Object.freeze([
  'operator_update_oidc_policy(bigint, boolean, boolean, boolean)',
  'maintenance_expire_stale_oidc_transactions(integer)',
  'maintenance_purge_expired_oidc_records(integer)',
]);
const CORE_OIDC_REQUIRED_TABLES = Object.freeze([
  'oidc_policy_versions',
  'oidc_browser_epochs',
  'oidc_transactions',
  'user_external_identities',
  'refresh_token_families',
]);
const CORE_OIDC_FORBIDDEN_CLEANUP_SELECT_COLUMNS = Object.freeze({
  oidc_transactions: Object.freeze([
    'verifier_ciphertext',
    'claims_ciphertext',
    'aead_key_version',
    'state_hash',
    'nonce_hash',
    'tx_cookie_hash',
    'finish_hash',
  ]),
});
const CORE_OIDC_FORBIDDEN_CLEANUP_TABLES = Object.freeze([
  'oidc_policy_versions',
  'users',
  'user_external_identities',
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
      refund_email_outbox: Object.freeze({
        runtime: [
          'SELECT',
          'INSERT',
          'UPDATE(message, status, notification_id, attempts, next_attempt_at)',
        ],
        devGroups: Object.freeze({}),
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
      // EXT-02 Phase 1 (M2) least-privilege runtime ACLs (CR-06: oidc_policy_versions SELECT-only; no runtime DELETE).
      oidc_policy_versions: Object.freeze({
        runtime: ['SELECT'],
        devGroups: Object.freeze({}),
      }),
      oidc_browser_epochs: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE(epoch, current_family_id, expires_at, updated_at)'],
        devGroups: Object.freeze({}),
      }),
      oidc_transactions: Object.freeze({
        runtime: [
          'SELECT',
          'INSERT',
          'UPDATE(phase, step, finish_hash, confirmation_id, claim_id, claim_expires_at, verifier_ciphertext, claims_ciphertext, aead_key_version, terminal_reason, finish_expires_at, consumed_at)',
        ],
        devGroups: Object.freeze({}),
      }),
      user_external_identities: Object.freeze({
        runtime: ['SELECT', 'INSERT', 'UPDATE(last_login_at)'],
        devGroups: Object.freeze({}),
      }),
    }),
    routines: Object.freeze([
      'fn_oidc_tx_enforce_terminal_at',
      'fn_uei_enforce_immutable_and_customer_only',
      'fn_cr09_assert_user_auth_invariants',
      'operator_update_oidc_policy',
      'maintenance_expire_stale_oidc_transactions',
      'maintenance_purge_expired_oidc_records',
    ]),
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
      refund_review_audit: Object.freeze({
        runtime: ['SELECT', 'INSERT'],
        devGroups: Object.freeze({}),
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

function parseRuntimeGrantSpec(entries, fallbackTableName, columnSet) {
  const tableIdent = `${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(fallbackTableName)}`;
  const plainVerbs = [];
  const statements = [];
  for (const item of entries) {
    if (item === 'SELECT' || item === 'INSERT' || item === 'UPDATE' || item === 'DELETE') {
      plainVerbs.push(item);
    } else if (/^(INSERT|UPDATE)\(([^)]+)\)$/.test(item)) {
      const [, verb, rawCols] = item.match(/^(INSERT|UPDATE)\(([^)]+)\)$/);
      const requestedCols = rawCols
        .split(',')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      const unknownCols = requestedCols.filter((c) => !columnSet.has(c));
      if (requestedCols.length === 0 || unknownCols.length > 0) {
        throw new GovernanceError(
          'GOV4_INVALID_RUNTIME_GRANT',
          `Table "${fallbackTableName}" runtime ${verb}(...) references invalid/missing column(s): ${unknownCols.join(', ') || '<empty>'}`,
        );
      }
      statements.push(
        `GRANT ${verb} (${requestedCols.map((c) => quoteIdent(c)).join(', ')}) ON TABLE ${tableIdent} TO {ROLE}`,
      );
    } else {
      throw new GovernanceError(
        'GOV4_INVALID_RUNTIME_GRANT',
        `Table "${fallbackTableName}" specifies unsupported runtime grant "${item}"`,
      );
    }
  }
  if (plainVerbs.length > 0) {
    statements.unshift(`GRANT ${plainVerbs.join(', ')} ON TABLE ${tableIdent} TO {ROLE}`);
  }
  return statements;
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
          const runtimeStmts = parseRuntimeGrantSpec(rule.runtime, tblName, colSet);
          for (const stmt of runtimeStmts) {
            await dbaClient.query(stmt.replace('{ROLE}', appIdent));
          }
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

function sqlRolePasswordLiteral(password) {
  return `'${String(password).replaceAll("'", "''")}'`;
}

async function ensureCoreOidcRole(client, roleName, { canLogin, password }) {
  const roleIdent = quoteIdent(roleName);
  const baseAttrs = [
    canLogin ? 'LOGIN' : 'NOLOGIN',
    'NOINHERIT',
    'NOSUPERUSER',
    'NOCREATEDB',
    'NOCREATEROLE',
    'NOREPLICATION',
    'NOBYPASSRLS',
  ];
  const { rows } = await client.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [
    roleName,
  ]);
  if (canLogin && password !== undefined && password !== null && password !== '') {
    if (typeof password !== 'string' || password.length < 16) {
      throw new GovernanceError(
        'GOV4_INVALID_CREDENTIAL',
        `Core OIDC role "${roleName}" password must be at least 16 characters when supplied`,
      );
    }
    baseAttrs.push(`PASSWORD ${sqlRolePasswordLiteral(password)}`);
  }
  // Never overwrite an existing login role password when password is omitted during idempotent re-bootstrap.
  if (rows.length === 0) {
    await client.query(`CREATE ROLE ${roleIdent} WITH ${baseAttrs.join(' ')}`);
  } else {
    await client.query(`ALTER ROLE ${roleIdent} WITH ${baseAttrs.join(' ')}`);
  }
}

async function tableExistsInPublic(client, tableName) {
  const { rows } = await client.query(
    `
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
        AND c.relkind IN ('r', 'p')
    `,
    [BUSINESS_SCHEMA, tableName],
  );
  return rows.length > 0;
}

export async function provisionCoreOidcGovernanceRolesAndRoutines(
  dbaClient,
  { expectedDatabase, policyOperatorPassword, maintenancePassword } = {},
) {
  const profile = getServiceProfile('core');
  if (expectedDatabase) {
    assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  }

  return withExclusiveClient(dbaClient, 'gov4_provision_core_oidc_governance', async () => {
    for (const tableName of CORE_OIDC_REQUIRED_TABLES) {
      if (!(await tableExistsInPublic(dbaClient, tableName))) {
        return Object.freeze({
          installed: false,
          reason: 'M2_TABLES_MISSING',
          missingTable: tableName,
        });
      }
    }

    await dbaClient.query('BEGIN');
    try {
      const schemaIdent = quoteIdent(BUSINESS_SCHEMA);
      const policyDefIdent = quoteIdent(CORE_OIDC_POLICY_DEFINER_ROLE);
      const policyOpIdent = quoteIdent(CORE_OIDC_POLICY_OPERATOR_ROLE);
      const cleanupDefIdent = quoteIdent(CORE_OIDC_CLEANUP_DEFINER_ROLE);
      const maintIdent = quoteIdent(CORE_OIDC_MAINTENANCE_ROLE);
      const appIdent = quoteIdent(profile.appRole);
      const migratorIdent = quoteIdent(profile.migratorRole);
      const allOidcRolesList = `${policyDefIdent}, ${policyOpIdent}, ${cleanupDefIdent}, ${maintIdent}`;

      await ensureCoreOidcRole(dbaClient, CORE_OIDC_POLICY_DEFINER_ROLE, { canLogin: false });
      await ensureCoreOidcRole(dbaClient, CORE_OIDC_POLICY_OPERATOR_ROLE, {
        canLogin: true,
        password: policyOperatorPassword,
      });
      await ensureCoreOidcRole(dbaClient, CORE_OIDC_CLEANUP_DEFINER_ROLE, { canLogin: false });
      await ensureCoreOidcRole(dbaClient, CORE_OIDC_MAINTENANCE_ROLE, {
        canLogin: true,
        password: maintenancePassword,
      });

      // Refuse any pre-existing privilege escalation into core owner/migrator/app.
      const { rows: badMemberships } = await dbaClient.query(
        `
          SELECT r.rolname AS role_name, m.rolname AS member_name
          FROM pg_catalog.pg_auth_members am
          JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
          JOIN pg_catalog.pg_roles m ON m.oid = am.member
          WHERE m.rolname = ANY($1::text[])
            AND r.rolname = ANY($2::text[])
        `,
        [CORE_OIDC_GOVERNANCE_ROLES, [profile.ownerRole, profile.migratorRole, profile.appRole]],
      );
      if (badMemberships.length > 0) {
        throw new GovernanceError(
          'GOV4_OIDC_PRIVILEGE_DRIFT',
          `Core OIDC governance role has forbidden membership: ${badMemberships.map((m) => `${m.member_name}->${m.role_name}`).join(', ')}`,
        );
      }

      if (expectedDatabase) {
        const dbIdent = quoteIdent(expectedDatabase);
        await dbaClient.query(
          `REVOKE ALL PRIVILEGES ON DATABASE ${dbIdent} FROM ${allOidcRolesList}`,
        );
        await dbaClient.query(
          `GRANT CONNECT ON DATABASE ${dbIdent} TO ${policyOpIdent}, ${maintIdent}`,
        );
      }

      await dbaClient.query(`GRANT USAGE ON SCHEMA ${schemaIdent} TO ${allOidcRolesList}`);
      await dbaClient.query(
        `REVOKE CREATE ON SCHEMA ${schemaIdent} FROM PUBLIC, ${allOidcRolesList}`,
      );

      // Minimal table/column grants for policy definer ONLY.
      await dbaClient.query(
        `REVOKE ALL ON TABLE ${schemaIdent}.oidc_policy_versions FROM PUBLIC, ${policyOpIdent}, ${cleanupDefIdent}, ${maintIdent}`,
      );
      await dbaClient.query(
        `REVOKE ALL ON TABLE ${schemaIdent}.oidc_policy_versions FROM ${policyDefIdent}`,
      );
      await dbaClient.query(
        `GRANT SELECT ON TABLE ${schemaIdent}.oidc_policy_versions TO ${policyDefIdent}`,
      );
      await dbaClient.query(
        `GRANT UPDATE (enabled, signup_enabled, linking_enabled, config_version, updated_at) ON TABLE ${schemaIdent}.oidc_policy_versions TO ${policyDefIdent}`,
      );
      await dbaClient.query(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE ${schemaIdent}.oidc_policy_versions FROM ${appIdent}`,
      );
      await dbaClient.query(
        `GRANT SELECT ON TABLE ${schemaIdent}.oidc_policy_versions TO ${appIdent}`,
      );

      // Minimal table/column grants for cleanup definer ONLY (no secret/hash/policy/users/UEI SELECT).
      for (const tbl of [
        'oidc_transactions',
        'oidc_browser_epochs',
        'user_external_identities',
        'refresh_token_families',
      ]) {
        await dbaClient.query(
          `REVOKE ALL ON TABLE ${schemaIdent}.${quoteIdent(tbl)} FROM PUBLIC, ${allOidcRolesList}`,
        );
      }
      await dbaClient.query(
        `GRANT SELECT (id, binding_hash, phase, terminal_at, expires_at, finish_expires_at, claim_id, claim_expires_at) ON TABLE ${schemaIdent}.oidc_transactions TO ${cleanupDefIdent}`,
      );
      await dbaClient.query(
        `GRANT UPDATE (id, phase, terminal_reason), DELETE ON TABLE ${schemaIdent}.oidc_transactions TO ${cleanupDefIdent}`,
      );
      await dbaClient.query(
        `GRANT SELECT (binding_hash, expires_at, current_family_id) ON TABLE ${schemaIdent}.oidc_browser_epochs TO ${cleanupDefIdent}`,
      );
      await dbaClient.query(
        `GRANT UPDATE (binding_hash), DELETE ON TABLE ${schemaIdent}.oidc_browser_epochs TO ${cleanupDefIdent}`,
      );
      await dbaClient.query(
        `GRANT SELECT (id, browser_binding_hash) ON TABLE ${schemaIdent}.refresh_token_families TO ${cleanupDefIdent}`,
      );

      // Exact accepted CR-06 V2.1 routines (fixed search_path, READ COMMITTED, global batch cap, 7-day retention).
      await dbaClient.query(`
        CREATE OR REPLACE FUNCTION ${schemaIdent}.operator_update_oidc_policy(
          p_expected_config_version bigint,
          p_enabled boolean,
          p_signup_enabled boolean,
          p_linking_enabled boolean
        )
        RETURNS TABLE (
          id text,
          config_version bigint,
          enabled boolean,
          signup_enabled boolean,
          linking_enabled boolean,
          updated_at timestamptz
        )
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $$
        DECLARE
          v_current_version bigint;
          v_iso text;
        BEGIN
          IF p_expected_config_version IS NULL OR p_expected_config_version < 1 THEN
            RAISE EXCEPTION 'expected_config_version must be >= 1' USING ERRCODE = '22023';
          END IF;
          IF p_enabled IS NULL OR p_signup_enabled IS NULL OR p_linking_enabled IS NULL THEN
            RAISE EXCEPTION 'policy flags must be explicit booleans' USING ERRCODE = '22023';
          END IF;
          IF NOT p_enabled AND (p_signup_enabled OR p_linking_enabled) THEN
            RAISE EXCEPTION 'sub-flags must be false when master enabled flag is false' USING ERRCODE = '22023';
          END IF;

          v_iso := pg_catalog.current_setting('transaction_isolation');
          IF pg_catalog.lower(v_iso) <> 'read committed' THEN
            RAISE EXCEPTION 'operator_update_oidc_policy requires READ COMMITTED isolation' USING ERRCODE = '0A000';
          END IF;

          PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('cinebook:auth:google_oidc_policy:v1', 0)
          );

          SELECT pv.config_version
            INTO v_current_version
          FROM public.oidc_policy_versions pv
          WHERE pv.id = 'google_oidc';

          IF NOT FOUND THEN
            RAISE EXCEPTION 'oidc_policy_versions singleton row missing' USING ERRCODE = 'P0002';
          END IF;

          IF v_current_version <> p_expected_config_version THEN
            RAISE EXCEPTION 'OIDC policy version conflict' USING ERRCODE = '40001';
          END IF;

          RETURN QUERY
          UPDATE public.oidc_policy_versions pv
          SET enabled = p_enabled,
              signup_enabled = p_signup_enabled,
              linking_enabled = p_linking_enabled,
              config_version = pv.config_version + 1,
              updated_at = pg_catalog.clock_timestamp()
          WHERE pv.id = 'google_oidc'
            AND pv.config_version = p_expected_config_version
          RETURNING pv.id, pv.config_version, pv.enabled, pv.signup_enabled, pv.linking_enabled, pv.updated_at;
        END;
        $$;
      `);

      await dbaClient.query(`
        CREATE OR REPLACE FUNCTION ${schemaIdent}.maintenance_expire_stale_oidc_transactions(
          p_batch_limit integer DEFAULT 100
        )
        RETURNS integer
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $$
        DECLARE
          v_iso text;
          v_now timestamptz;
          v_expired_count integer := 0;
          v_row record;
        BEGIN
          IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 500 THEN
            RAISE EXCEPTION 'p_batch_limit must be between 1 and 500' USING ERRCODE = '22023';
          END IF;

          v_iso := pg_catalog.current_setting('transaction_isolation');
          IF pg_catalog.lower(v_iso) <> 'read committed' THEN
            RAISE EXCEPTION 'maintenance_expire_stale_oidc_transactions requires READ COMMITTED isolation' USING ERRCODE = '0A000';
          END IF;

          PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
          v_now := pg_catalog.clock_timestamp();

          FOR v_row IN
            SELECT t.id
            FROM public.oidc_browser_epochs e
            JOIN public.oidc_transactions t ON t.binding_hash = e.binding_hash
            WHERE t.phase IN ('OPEN', 'EXCHANGING', 'READY')
              AND (
                t.expires_at < v_now
                OR (t.phase = 'EXCHANGING' AND t.claim_expires_at IS NOT NULL AND t.claim_expires_at < v_now)
                OR (t.phase = 'READY' AND t.finish_expires_at IS NOT NULL AND t.finish_expires_at < v_now)
              )
            ORDER BY e.binding_hash ASC, t.id ASC
            LIMIT p_batch_limit
            FOR UPDATE OF e, t SKIP LOCKED
          LOOP
            UPDATE public.oidc_transactions
            SET phase = 'EXPIRED',
                terminal_reason = 'MAINTENANCE_TTL_EXPIRED'
            WHERE id = v_row.id
              AND phase IN ('OPEN', 'EXCHANGING', 'READY');
            IF FOUND THEN
              v_expired_count := v_expired_count + 1;
            END IF;
          END LOOP;

          RETURN v_expired_count;
        END;
        $$;
      `);

      await dbaClient.query(`
        CREATE OR REPLACE FUNCTION ${schemaIdent}.maintenance_purge_expired_oidc_records(
          p_batch_limit integer DEFAULT 100
        )
        RETURNS TABLE (
          purged_transactions integer,
          purged_epochs integer
        )
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $$
        DECLARE
          v_iso text;
          v_now timestamptz;
          v_tx_retention interval := interval '7 days';
          v_epoch_retention interval := interval '7 days';
          v_deleted_tx integer := 0;
          v_deleted_epochs integer := 0;
          v_epoch record;
          v_tx record;
        BEGIN
          IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 500 THEN
            RAISE EXCEPTION 'p_batch_limit must be between 1 and 500' USING ERRCODE = '22023';
          END IF;

          v_iso := pg_catalog.current_setting('transaction_isolation');
          IF pg_catalog.lower(v_iso) <> 'read committed' THEN
            RAISE EXCEPTION 'maintenance_purge_expired_oidc_records requires READ COMMITTED isolation' USING ERRCODE = '0A000';
          END IF;

          PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
          v_now := pg_catalog.clock_timestamp();

          FOR v_epoch IN
            SELECT e.binding_hash
            FROM public.oidc_browser_epochs e
            WHERE e.expires_at < (v_now - v_epoch_retention)
            ORDER BY e.binding_hash ASC
            LIMIT p_batch_limit
            FOR UPDATE SKIP LOCKED
          LOOP
            IF v_deleted_tx < p_batch_limit THEN
              FOR v_tx IN
                SELECT t.id
                FROM public.oidc_transactions t
                WHERE t.binding_hash = v_epoch.binding_hash
                  AND t.phase IN ('CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED')
                  AND t.terminal_at IS NOT NULL
                  AND t.expires_at < v_now
                  AND t.terminal_at <= (v_now - v_tx_retention)
                  AND t.claim_id IS NULL
                  AND (t.finish_expires_at IS NULL OR t.finish_expires_at < v_now)
                ORDER BY t.id ASC
                LIMIT (p_batch_limit - v_deleted_tx)
                FOR UPDATE SKIP LOCKED
              LOOP
                DELETE FROM public.oidc_transactions WHERE id = v_tx.id;
                IF FOUND THEN
                  v_deleted_tx := v_deleted_tx + 1;
                END IF;
              END LOOP;
            END IF;

            IF NOT EXISTS (
              SELECT 1 FROM public.oidc_transactions t WHERE t.binding_hash = v_epoch.binding_hash
            ) AND NOT EXISTS (
              SELECT 1 FROM public.refresh_token_families f WHERE f.browser_binding_hash = v_epoch.binding_hash
            ) AND EXISTS (
              SELECT 1 FROM public.oidc_browser_epochs e
              WHERE e.binding_hash = v_epoch.binding_hash
                AND e.expires_at < (v_now - v_epoch_retention)
            ) THEN
              DELETE FROM public.oidc_browser_epochs WHERE binding_hash = v_epoch.binding_hash;
              IF FOUND THEN
                v_deleted_epochs := v_deleted_epochs + 1;
              END IF;
            END IF;
          END LOOP;

          IF v_deleted_tx < p_batch_limit THEN
            FOR v_tx IN
              SELECT t.id
              FROM public.oidc_browser_epochs e
              JOIN public.oidc_transactions t ON t.binding_hash = e.binding_hash
              WHERE t.phase IN ('CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED')
                AND t.terminal_at IS NOT NULL
                AND t.expires_at < v_now
                AND t.terminal_at <= (v_now - v_tx_retention)
                AND t.claim_id IS NULL
                AND (t.finish_expires_at IS NULL OR t.finish_expires_at < v_now)
              ORDER BY e.binding_hash ASC, t.id ASC
              LIMIT (p_batch_limit - v_deleted_tx)
              FOR UPDATE OF e, t SKIP LOCKED
            LOOP
              DELETE FROM public.oidc_transactions WHERE id = v_tx.id;
              IF FOUND THEN
                v_deleted_tx := v_deleted_tx + 1;
              END IF;
            END LOOP;
          END IF;

          RETURN QUERY SELECT v_deleted_tx, v_deleted_epochs;
        END;
        $$;
      `);

      const opSig = `${schemaIdent}.operator_update_oidc_policy(bigint, boolean, boolean, boolean)`;
      await dbaClient.query(`ALTER FUNCTION ${opSig} OWNER TO ${policyDefIdent}`);
      await dbaClient.query(
        `REVOKE ALL ON FUNCTION ${opSig} FROM PUBLIC, ${appIdent}, ${migratorIdent}, ${maintIdent}, ${cleanupDefIdent}`,
      );
      await dbaClient.query(`GRANT EXECUTE ON FUNCTION ${opSig} TO ${policyOpIdent}`);

      for (const fnSig of [
        `${schemaIdent}.maintenance_expire_stale_oidc_transactions(integer)`,
        `${schemaIdent}.maintenance_purge_expired_oidc_records(integer)`,
      ]) {
        await dbaClient.query(`ALTER FUNCTION ${fnSig} OWNER TO ${cleanupDefIdent}`);
        await dbaClient.query(
          `REVOKE ALL ON FUNCTION ${fnSig} FROM PUBLIC, ${appIdent}, ${migratorIdent}, ${policyOpIdent}, ${policyDefIdent}`,
        );
        await dbaClient.query(`GRANT EXECUTE ON FUNCTION ${fnSig} TO ${maintIdent}`);
      }

      await dbaClient.query('COMMIT');
      return Object.freeze({
        installed: true,
        roles: CORE_OIDC_GOVERNANCE_ROLES,
        routines: Object.keys(CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS),
      });
    } catch (error) {
      await dbaClient.query('ROLLBACK').catch(() => {});
      throw sanitizePgError('provisionCoreOidcGovernanceRolesAndRoutines', error);
    }
  });
}

export async function teardownCoreOidcGovernanceRolesAndRoutines(
  dbaClient,
  { expectedDatabase, dropRoles = true } = {},
) {
  if (expectedDatabase) {
    assertSafeIdentifier(expectedDatabase, 'expectedDatabase');
  }

  return withExclusiveClient(dbaClient, 'gov4_teardown_core_oidc_governance', async () => {
    await dbaClient.query('BEGIN');
    try {
      const schemaIdent = quoteIdent(BUSINESS_SCHEMA);
      const {
        rows: [nullRow],
      } = await dbaClient.query(
        'SELECT pg_catalog.count(*)::bigint AS null_count FROM public.users WHERE password_hash IS NULL',
      );
      if (Number(nullRow?.null_count ?? 0) > 0) {
        throw new GovernanceError(
          'GOV4_OIDC_TEARDOWN_BLOCKED',
          `Cannot tear down CR-06 governance while ${nullRow.null_count} passwordless user(s) exist`,
        );
      }

      if (await tableExistsInPublic(dbaClient, 'oidc_policy_versions')) {
        const {
          rows: [policyRow],
        } = await dbaClient.query(
          "SELECT enabled FROM public.oidc_policy_versions WHERE id = 'google_oidc'",
        );
        if (policyRow?.enabled === true) {
          throw new GovernanceError(
            'GOV4_OIDC_TEARDOWN_BLOCKED',
            'Cannot tear down CR-06 governance while oidc_policy_versions.enabled is true; disable kill-switch first',
          );
        }
      }

      // Refuse teardown if any CR-06 role owns unexpected objects in current database.
      const { rows: ownedUnexpected } = await dbaClient.query(
        `
          SELECT r.rolname AS owner_name,
                 c.relname AS object_name,
                 'relation' AS object_kind
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
          WHERE r.rolname = ANY($1::text[])
          UNION ALL
          SELECT r.rolname AS owner_name,
                 p.proname AS object_name,
                 'routine' AS object_kind
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
          WHERE r.rolname = ANY($1::text[])
            AND p.proname <> ALL($2::text[])
        `,
        [CORE_OIDC_GOVERNANCE_ROLES, Object.keys(CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS)],
      );
      if (ownedUnexpected.length > 0) {
        throw new GovernanceError(
          'GOV4_OIDC_ROLE_HAS_DEPENDENCIES',
          `CR-06 role(s) own unexpected object(s): ${ownedUnexpected.map((o) => `${o.owner_name}:${o.object_kind}:${o.object_name}`).join(', ')}`,
        );
      }

      for (const sig of CORE_OIDC_GOVERNANCE_SIGNATURES) {
        await dbaClient.query(`DROP FUNCTION IF EXISTS ${schemaIdent}.${sig}`);
      }

      const { rows: existingRoles } = await dbaClient.query(
        'SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1::text[])',
        [CORE_OIDC_GOVERNANCE_ROLES],
      );
      const existingRoleSet = new Set(existingRoles.map((r) => r.rolname));
      const existingRoleIdents = CORE_OIDC_GOVERNANCE_ROLES.filter((r) =>
        existingRoleSet.has(r),
      ).map((r) => quoteIdent(r));

      if (existingRoleIdents.length > 0) {
        const rolesList = existingRoleIdents.join(', ');
        for (const tbl of CORE_OIDC_REQUIRED_TABLES) {
          if (await tableExistsInPublic(dbaClient, tbl)) {
            await dbaClient.query(
              `REVOKE ALL ON TABLE ${schemaIdent}.${quoteIdent(tbl)} FROM ${rolesList}`,
            );
          }
        }
        await dbaClient.query(`REVOKE USAGE ON SCHEMA ${schemaIdent} FROM ${rolesList}`);
        if (expectedDatabase) {
          await dbaClient.query(
            `REVOKE ALL PRIVILEGES ON DATABASE ${quoteIdent(expectedDatabase)} FROM ${rolesList}`,
          );
        }
      }

      const droppedRoles = [];
      const retainedRoles = [];
      if (dropRoles) {
        for (const roleName of [
          CORE_OIDC_POLICY_OPERATOR_ROLE,
          CORE_OIDC_POLICY_DEFINER_ROLE,
          CORE_OIDC_MAINTENANCE_ROLE,
          CORE_OIDC_CLEANUP_DEFINER_ROLE,
        ]) {
          if (!existingRoleSet.has(roleName)) continue;
          const { rows: deps } = await dbaClient.query(
            `
              SELECT s.dbid,
                     (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()) AS current_db_oid,
                     s.deptype::text AS deptype
              FROM pg_catalog.pg_shdepend s
              JOIN pg_catalog.pg_roles r ON r.oid = s.refobjid
              WHERE s.refclassid = 'pg_catalog.pg_authid'::pg_catalog.regclass
                AND r.rolname = $1
            `,
            [roleName],
          );
          if (deps.length > 0) {
            retainedRoles.push({ role: roleName, dependencyCount: deps.length });
            continue;
          }
          await dbaClient.query(`DROP ROLE IF EXISTS ${quoteIdent(roleName)}`);
          droppedRoles.push(roleName);
        }
      }

      await dbaClient.query('COMMIT');
      return Object.freeze({
        droppedRoutines: Object.keys(CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS),
        droppedRoles: Object.freeze(droppedRoles),
        retainedRoles: Object.freeze(retainedRoles),
      });
    } catch (error) {
      await dbaClient.query('ROLLBACK').catch(() => {});
      throw sanitizePgError('teardownCoreOidcGovernanceRolesAndRoutines', error);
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
    checkCoreOidc = false,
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

  if (checkCoreOidc && profile.service === 'core') {
    const { rows: oidcRoles } = await client.query(
      `
        SELECT r.rolname,
               r.rolsuper,
               r.rolcreatedb,
               r.rolcreaterole,
               r.rolreplication,
               r.rolbypassrls,
               r.rolcanlogin,
               r.rolinherit,
               pg_catalog.pg_has_role(r.rolname, $2, 'MEMBER') AS member_of_owner,
               pg_catalog.pg_has_role(r.rolname, $3, 'MEMBER') AS member_of_app,
               pg_catalog.pg_has_role(r.rolname, $4, 'MEMBER') AS member_of_migrator
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = ANY($1::text[])
      `,
      [CORE_OIDC_GOVERNANCE_ROLES, profile.ownerRole, profile.appRole, profile.migratorRole],
    );
    const oidcRoleMap = new Map(oidcRoles.map((r) => [r.rolname, r]));
    for (const [roleName, mustLogin] of [
      [CORE_OIDC_POLICY_DEFINER_ROLE, false],
      [CORE_OIDC_CLEANUP_DEFINER_ROLE, false],
      [CORE_OIDC_POLICY_OPERATOR_ROLE, true],
      [CORE_OIDC_MAINTENANCE_ROLE, true],
    ]) {
      const r = oidcRoleMap.get(roleName);
      if (
        !r ||
        r.rolsuper ||
        r.rolcreatedb ||
        r.rolcreaterole ||
        r.rolreplication ||
        r.rolbypassrls ||
        r.rolinherit ||
        r.rolcanlogin !== mustLogin ||
        r.member_of_owner ||
        r.member_of_app ||
        r.member_of_migrator
      ) {
        throw new GovernanceError(
          'GOV4_OIDC_PRIVILEGE_DRIFT',
          `Core OIDC governance role "${roleName}" drifted from least-privilege contract`,
        );
      }
    }

    const { rows: oidcPrivs } = await client.query(
      `
        SELECT
          pg_catalog.has_table_privilege($1, 'public.oidc_policy_versions', 'SELECT') AS app_sel_policy,
          pg_catalog.has_table_privilege($1, 'public.oidc_policy_versions', 'INSERT') AS app_ins_policy,
          pg_catalog.has_table_privilege($1, 'public.oidc_policy_versions', 'UPDATE') AS app_upd_policy,
          pg_catalog.has_table_privilege($1, 'public.oidc_policy_versions', 'DELETE') AS app_del_policy,
          pg_catalog.has_table_privilege($1, 'public.oidc_transactions', 'DELETE') AS app_del_tx,
          pg_catalog.has_table_privilege($1, 'public.oidc_browser_epochs', 'DELETE') AS app_del_epoch,
          pg_catalog.has_function_privilege($1, 'public.operator_update_oidc_policy(bigint, boolean, boolean, boolean)', 'EXECUTE') AS app_exec_op,
          pg_catalog.has_function_privilege($2, 'public.operator_update_oidc_policy(bigint, boolean, boolean, boolean)', 'EXECUTE') AS mig_exec_op,
          pg_catalog.has_function_privilege($3, 'public.operator_update_oidc_policy(bigint, boolean, boolean, boolean)', 'EXECUTE') AS op_exec_op,
          pg_catalog.has_function_privilege($1, 'public.maintenance_expire_stale_oidc_transactions(integer)', 'EXECUTE') AS app_exec_exp,
          pg_catalog.has_function_privilege($2, 'public.maintenance_expire_stale_oidc_transactions(integer)', 'EXECUTE') AS mig_exec_exp,
          pg_catalog.has_function_privilege($4, 'public.maintenance_expire_stale_oidc_transactions(integer)', 'EXECUTE') AS maint_exec_exp,
          pg_catalog.has_function_privilege($1, 'public.maintenance_purge_expired_oidc_records(integer)', 'EXECUTE') AS app_exec_purge,
          pg_catalog.has_function_privilege($2, 'public.maintenance_purge_expired_oidc_records(integer)', 'EXECUTE') AS mig_exec_purge,
          pg_catalog.has_function_privilege($4, 'public.maintenance_purge_expired_oidc_records(integer)', 'EXECUTE') AS maint_exec_purge
      `,
      [
        profile.appRole,
        profile.migratorRole,
        CORE_OIDC_POLICY_OPERATOR_ROLE,
        CORE_OIDC_MAINTENANCE_ROLE,
      ],
    );
    const p = oidcPrivs[0];
    if (
      !p ||
      !p.app_sel_policy ||
      p.app_ins_policy ||
      p.app_upd_policy ||
      p.app_del_policy ||
      p.app_del_tx ||
      p.app_del_epoch ||
      p.app_exec_op ||
      p.mig_exec_op ||
      !p.op_exec_op ||
      p.app_exec_exp ||
      p.mig_exec_exp ||
      !p.maint_exec_exp ||
      p.app_exec_purge ||
      p.mig_exec_purge ||
      !p.maint_exec_purge
    ) {
      throw new GovernanceError(
        'GOV4_OIDC_PRIVILEGE_DRIFT',
        'Core OIDC runtime/operator/maintenance privileges drifted from CR-06 contract',
      );
    }

    for (const [tbl, cols] of Object.entries(CORE_OIDC_FORBIDDEN_CLEANUP_SELECT_COLUMNS)) {
      for (const col of cols) {
        const {
          rows: [colRow],
        } = await client.query(
          `SELECT pg_catalog.has_column_privilege($1, $2, $3, 'SELECT') AS can_sel`,
          [CORE_OIDC_CLEANUP_DEFINER_ROLE, `public.${tbl}`, col],
        );
        if (colRow?.can_sel) {
          throw new GovernanceError(
            'GOV4_OIDC_PRIVILEGE_DRIFT',
            `Cleanup definer must not hold SELECT on public.${tbl}.${col}`,
          );
        }
      }
    }
    for (const tbl of CORE_OIDC_FORBIDDEN_CLEANUP_TABLES) {
      const {
        rows: [tblRow],
      } = await client.query(`SELECT pg_catalog.has_table_privilege($1, $2, 'SELECT') AS can_sel`, [
        CORE_OIDC_CLEANUP_DEFINER_ROLE,
        `public.${tbl}`,
      ]);
      if (tblRow?.can_sel) {
        throw new GovernanceError(
          'GOV4_OIDC_PRIVILEGE_DRIFT',
          `Cleanup definer must not hold SELECT on public.${tbl}`,
        );
      }
    }

    for (const [fnName, expectedOwner] of Object.entries(CORE_OIDC_GOVERNANCE_ROUTINE_OWNERS)) {
      const fn = inventory.routines.find((r) => r.routine_name === fnName);
      const hasPinnedPath =
        Array.isArray(fn?.proconfig) &&
        fn.proconfig.some((entry) => entry === 'search_path=pg_catalog, pg_temp');
      if (!fn || fn.owner_name !== expectedOwner || !fn.security_definer || !hasPinnedPath) {
        throw new GovernanceError(
          'GOV4_OIDC_PRIVILEGE_DRIFT',
          `CR-06 routine "${fnName}" drifted in owner, SECURITY DEFINER, or search_path`,
        );
      }
    }

    const cr09Fn = inventory.routines.find(
      (r) => r.routine_name === 'fn_cr09_assert_user_auth_invariants',
    );
    if (cr09Fn) {
      const cr09PinnedPath =
        Array.isArray(cr09Fn.proconfig) &&
        cr09Fn.proconfig.some((entry) => entry === 'search_path=pg_catalog, pg_temp');
      if (cr09Fn.owner_name !== profile.ownerRole || cr09Fn.security_definer || !cr09PinnedPath) {
        throw new GovernanceError(
          'GOV4_OIDC_PRIVILEGE_DRIFT',
          'CR-09 routine "fn_cr09_assert_user_auth_invariants" must be SECURITY INVOKER owned by cb_core_owner with search_path=pg_catalog, pg_temp',
        );
      }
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
