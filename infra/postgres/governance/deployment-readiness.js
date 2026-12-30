import { z } from 'zod';
import { loadGovernedRuntimeConfig, resolvePostgresTlsConfig } from './credential-config.js';
import { NOTIFICATION_RETENTION_ROLE } from './acl-policy.js';
import { BUSINESS_SCHEMA, METADATA_SCHEMA, SERVICE_PROFILES, quoteIdent } from './profiles.js';
import { GovernanceError } from './provision.js';
import { parseBackupEncryptionKey } from './backup-restore.js';

const RUNTIME_ONLY_REQUIRED_PRIVS = Object.freeze({
  core: {
    deniedDeletes: ['users', 'bookings', 'tickets', 'booking_events'],
    allowedSelects: ['roles', 'users', 'bookings', 'user_roles'],
  },
  payment: {
    deniedDeletes: [
      'payment_transactions',
      'payment_events',
      'webhook_deliveries',
      'refund_review_audit',
      'payment_refunds',
    ],
    allowedSelects: ['payment_transactions', 'payment_refunds'],
  },
  notification: {
    deniedDeletes: ['notification_templates', 'notification_messages', 'notification_attempts'],
    allowedSelects: ['notification_templates', 'notification_messages'],
  },
});

export function verifyDeploymentReadinessEnv({
  service,
  env = process.env,
  requireBackupKey = false,
  allowInsecureLocalHttpOrigin = false,
} = {}) {
  const profile = SERVICE_PROFILES[service];
  if (!profile) {
    throw new GovernanceError('GOV5_INVALID_SERVICE', 'Unknown service for readiness check');
  }

  const errors = [];
  const warnings = [];

  if (env?.NODE_ENV !== 'production' && env?.DB_DEPLOYMENT_ENV !== 'shared') {
    errors.push('Deployment readiness requires NODE_ENV=production or DB_DEPLOYMENT_ENV=shared');
  }
  if (env?.DB_GOVERNANCE_MODE === 'legacy') {
    errors.push('DB_GOVERNANCE_MODE=legacy is forbidden for governed deployment');
  }

  let runtimeConfig = null;
  try {
    runtimeConfig = loadGovernedRuntimeConfig({
      service: profile.service,
      env,
      expectedDatabase: env?.DB_DEPLOYMENT_ENV === 'shared' ? profile.sharedDatabase : undefined,
      governanceMode: 'governed',
    });
    const tls = resolvePostgresTlsConfig({
      rawUrl: runtimeConfig.databaseUrl,
      env,
      governanceMode: 'governed',
      requireExplicitTls: true,
    });
    if (tls.mode !== 'verify-full') {
      errors.push(`Expected verify-full TLS mode, got ${tls.mode}`);
    }
  } catch (err) {
    errors.push(
      err instanceof GovernanceError ? `${err.code}: ${err.message}` : 'Runtime DB config invalid',
    );
  }

  const originSchema = z.string().url();
  const rawOrigin = env?.WEB_ORIGIN;
  if (!originSchema.safeParse(rawOrigin).success) {
    errors.push('WEB_ORIGIN must be a valid URL');
  } else {
    const parsedOrigin = new URL(rawOrigin);
    if (parsedOrigin.pathname !== '/' || parsedOrigin.search || parsedOrigin.hash) {
      errors.push('WEB_ORIGIN must be a canonical origin without path, query, or fragment');
    }
    if (
      !allowInsecureLocalHttpOrigin &&
      env?.NODE_ENV === 'production' &&
      parsedOrigin.protocol !== 'https:'
    ) {
      errors.push('Production WEB_ORIGIN must use https://');
    }
  }

  if (profile.service === 'core') {
    const ttl =
      env?.JWT_ACCESS_TTL_SECONDS !== undefined ? Number(env.JWT_ACCESS_TTL_SECONDS) : 900;
    if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > 900) {
      errors.push('JWT_ACCESS_TTL_SECONDS must be between 60 and 900');
    }
    if (env?.NODE_ENV === 'production') {
      const cost = env?.BCRYPT_COST !== undefined ? Number(env.BCRYPT_COST) : 12;
      if (!Number.isSafeInteger(cost) || cost < 12) {
        errors.push('Production BCRYPT_COST must be >= 12');
      }
      if (
        !env?.JWT_ACCESS_PRIVATE_KEY ||
        (!env?.JWT_ACCESS_PUBLIC_KEY && !env?.JWT_ACCESS_PUBLIC_KEYS_JSON)
      ) {
        errors.push(
          'Core production deployment requires Ed25519 JWT_ACCESS_PRIVATE_KEY and public key(s)',
        );
      }
    }
  }

  if (requireBackupKey) {
    try {
      parseBackupEncryptionKey(env?.GOV_BACKUP_ENCRYPTION_KEY);
    } catch (err) {
      errors.push(
        err instanceof GovernanceError ? `${err.code}: ${err.message}` : 'Backup key invalid',
      );
    }
  }

  // Unready S2S deferred blockers must stay fail-closed until TV4/TV5/Tech Lead sign-off.
  if (env?.ENABLE_DEFERRED_NOTIFICATION_DISPATCH === 'true') {
    warnings.push(
      'M065-D09-01 open: Notification 15m deadline & Retry-After guard still pending owner sign-off',
    );
  }

  return Object.freeze({
    ready: errors.length === 0,
    service: profile.service,
    tlsMode: runtimeConfig?.tlsMode ?? null,
    errors: Object.freeze(errors),
    warnings: Object.freeze(warnings),
  });
}

async function probeSqlDenied(client, sql) {
  try {
    await client.query(sql);
    return { denied: false, sqlstate: '00000' };
  } catch (err) {
    return { denied: true, sqlstate: err?.code ?? 'ERR' };
  }
}

export async function runDbSec01VerificationMatrix({
  withPgClient,
  urls,
  retentionUrl,
  devUrls = {},
} = {}) {
  if (typeof withPgClient !== 'function' || !urls) {
    throw new GovernanceError(
      'GOV5_INVALID_OPTION',
      'runDbSec01VerificationMatrix requires withPgClient and urls',
    );
  }
  const results = [];
  const record = (actor, database, action, object, expected, actual, sqlstate, passed) => {
    results.push(
      Object.freeze({ actor, database, action, object, expected, actual, sqlstate, passed }),
    );
  };

  for (const service of ['core', 'payment', 'notification']) {
    const profile = SERVICE_PROFILES[service];
    const svcUrls = urls[service];
    const privSpec = RUNTIME_ONLY_REQUIRED_PRIVS[service];

    await withPgClient(svcUrls.app, async (appClient) => {
      // 1. Positive SELECT on allowed runtime tables
      for (const tbl of privSpec.allowedSelects) {
        const res = await appClient.query(
          `SELECT 1 FROM ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(tbl)} LIMIT 1`,
        );
        record(
          profile.appRole,
          service,
          'SELECT',
          tbl,
          'ALLOW',
          `ROWS_${res.rowCount}`,
          '00000',
          true,
        );
      }

      // 2. Denied DELETE / TRUNCATE / DDL / DCL / SET ROLE / migration_meta access
      for (const tbl of privSpec.deniedDeletes) {
        const p = await probeSqlDenied(
          appClient,
          `DELETE FROM ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(tbl)} WHERE false`,
        );
        record(
          profile.appRole,
          service,
          'DELETE',
          tbl,
          'DENY',
          p.denied ? 'DENIED' : 'ALLOWED',
          p.sqlstate,
          p.denied,
        );
      }
      const truncProbe = await probeSqlDenied(
        appClient,
        `TRUNCATE TABLE ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(privSpec.allowedSelects[0])}`,
      );
      record(
        profile.appRole,
        service,
        'TRUNCATE',
        privSpec.allowedSelects[0],
        'DENY',
        truncProbe.denied ? 'DENIED' : 'ALLOWED',
        truncProbe.sqlstate,
        truncProbe.denied,
      );

      const ddlProbe = await probeSqlDenied(
        appClient,
        `CREATE TABLE ${quoteIdent(BUSINESS_SCHEMA)}.gov5_probe_fail (id int)`,
      );
      record(
        profile.appRole,
        service,
        'CREATE_TABLE',
        'public',
        'DENY',
        ddlProbe.denied ? 'DENIED' : 'ALLOWED',
        ddlProbe.sqlstate,
        ddlProbe.denied,
      );

      const metaProbe = await probeSqlDenied(
        appClient,
        `SELECT * FROM ${quoteIdent(METADATA_SCHEMA)}."knex_migrations"`,
      );
      record(
        profile.appRole,
        service,
        'SELECT',
        'migration_meta.knex_migrations',
        'DENY',
        metaProbe.denied ? 'DENIED' : 'ALLOWED',
        metaProbe.sqlstate,
        metaProbe.denied,
      );

      const setRoleProbe = await probeSqlDenied(
        appClient,
        `SET ROLE ${quoteIdent(profile.ownerRole)}`,
      );
      record(
        profile.appRole,
        service,
        'SET_ROLE',
        profile.ownerRole,
        'DENY',
        setRoleProbe.denied ? 'DENIED' : 'ALLOWED',
        setRoleProbe.sqlstate,
        setRoleProbe.denied,
      );
    });

    // 3. Cross-DB connection denial (every runtime role denied other service databases)
    for (const otherService of ['core', 'payment', 'notification']) {
      if (otherService === service) continue;
      const otherUrl = new URL(urls[otherService].app);
      const parsedOwn = new URL(svcUrls.app);
      otherUrl.username = parsedOwn.username;
      otherUrl.password = parsedOwn.password;
      let crossDenied = false;
      let crossState = '00000';
      try {
        await withPgClient(otherUrl.toString(), async () => {});
      } catch (err) {
        crossDenied = true;
        crossState = err?.code ?? 'AUTH_OR_PRIV_DENIED';
      }
      record(
        profile.appRole,
        otherService,
        'CROSS_DB_CONNECT',
        otherService,
        'DENY',
        crossDenied ? 'DENIED' : 'ALLOWED',
        crossState,
        crossDenied,
      );
    }

    // 4. Migrator pre-SET ROLE has NO direct table DML and CANNOT assume other service owner
    await withPgClient(svcUrls.migrator, async (migClient) => {
      const preSetRoleProbe = await probeSqlDenied(
        migClient,
        `SELECT 1 FROM ${quoteIdent(BUSINESS_SCHEMA)}.${quoteIdent(privSpec.allowedSelects[0])} LIMIT 1`,
      );
      record(
        profile.migratorRole,
        service,
        'SELECT_PRE_SET_ROLE',
        privSpec.allowedSelects[0],
        'DENY',
        preSetRoleProbe.denied ? 'DENIED' : 'ALLOWED',
        preSetRoleProbe.sqlstate,
        preSetRoleProbe.denied,
      );

      const setOwnOwner = await probeSqlDenied(
        migClient,
        `SET ROLE ${quoteIdent(profile.ownerRole)}`,
      );
      record(
        profile.migratorRole,
        service,
        'SET_ROLE_OWNER',
        profile.ownerRole,
        'ALLOW',
        setOwnOwner.denied ? 'DENIED' : 'ALLOWED',
        setOwnOwner.sqlstate,
        !setOwnOwner.denied,
      );
      await migClient.query('RESET ROLE');

      const otherOwner = SERVICE_PROFILES[service === 'core' ? 'payment' : 'core'].ownerRole;
      const setOtherOwner = await probeSqlDenied(migClient, `SET ROLE ${quoteIdent(otherOwner)}`);
      record(
        profile.migratorRole,
        service,
        'SET_ROLE_FOREIGN_OWNER',
        otherOwner,
        'DENY',
        setOtherOwner.denied ? 'DENIED' : 'ALLOWED',
        setOtherOwner.sqlstate,
        setOtherOwner.denied,
      );
    });
  }

  // 5. Notification retention role & SECURITY DEFINER routine audit
  if (retentionUrl) {
    await withPgClient(retentionUrl, async (retClient) => {
      const tblSelect = await probeSqlDenied(
        retClient,
        'SELECT id FROM public.notification_messages LIMIT 1',
      );
      record(
        NOTIFICATION_RETENTION_ROLE,
        'notification',
        'SELECT',
        'notification_messages',
        'DENY',
        tblSelect.denied ? 'DENIED' : 'ALLOWED',
        tblSelect.sqlstate,
        tblSelect.denied,
      );

      const tblDelete = await probeSqlDenied(
        retClient,
        'DELETE FROM public.notification_messages WHERE false',
      );
      record(
        NOTIFICATION_RETENTION_ROLE,
        'notification',
        'DELETE',
        'notification_messages',
        'DENY',
        tblDelete.denied ? 'DENIED' : 'ALLOWED',
        tblDelete.sqlstate,
        tblDelete.denied,
      );

      const tplSelect = await probeSqlDenied(
        retClient,
        'SELECT id FROM public.notification_templates LIMIT 1',
      );
      record(
        NOTIFICATION_RETENTION_ROLE,
        'notification',
        'SELECT',
        'notification_templates',
        'DENY',
        tplSelect.denied ? 'DENIED' : 'ALLOWED',
        tplSelect.sqlstate,
        tplSelect.denied,
      );

      const { rows: fnMeta } = await retClient.query(`
        SELECT p.proname,
               p.prosecdef,
               p.proconfig,
               pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
               COALESCE(ARRAY(SELECT x::text FROM pg_catalog.unnest(p.proacl) AS x), ARRAY[]::text[]) AS acl
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('retention_anonymize_notification_pii', 'retention_purge_expired_notifications')
        ORDER BY p.proname
      `);
      for (const fn of fnMeta) {
        const hasSearchPath =
          Array.isArray(fn.proconfig) &&
          fn.proconfig.some(
            (cfg) => cfg.replace(/\s+/g, '') === 'search_path=pg_catalog,public,pg_temp',
          );
        const noPublicExec = !fn.acl.some((entry) => entry.startsWith('='));
        const ok =
          fn.prosecdef === true &&
          fn.owner_name === 'cb_notification_owner' &&
          hasSearchPath &&
          noPublicExec;
        record(
          NOTIFICATION_RETENTION_ROLE,
          'notification',
          'ROUTINE_HARDENING',
          fn.proname,
          'HARDENED',
          ok ? 'HARDENED' : 'DRIFT',
          '00000',
          ok,
        );
      }
    });
  }

  // 6. Optional developer identity checks (PII / cross-DB / DDL denials)
  if (devUrls.coreTv3) {
    await withPgClient(devUrls.coreTv3, async (c) => {
      const p1 = await probeSqlDenied(c, 'SELECT email, password_hash FROM public.users LIMIT 1');
      record(
        'tv3_dev',
        'core',
        'SELECT_PII',
        'users',
        'DENY',
        p1.denied ? 'DENIED' : 'ALLOWED',
        p1.sqlstate,
        p1.denied,
      );
      const p2 = await probeSqlDenied(c, 'CREATE TABLE public.tv3_illegal (id int)');
      record(
        'tv3_dev',
        'core',
        'CREATE_TABLE',
        'public',
        'DENY',
        p2.denied ? 'DENIED' : 'ALLOWED',
        p2.sqlstate,
        p2.denied,
      );
    });
  }
  if (devUrls.notifTv5) {
    await withPgClient(devUrls.notifTv5, async (c) => {
      const p1 = await probeSqlDenied(
        c,
        'SELECT recipient_email FROM public.notification_messages LIMIT 1',
      );
      record(
        'tv5_dev',
        'notification',
        'SELECT_PII',
        'notification_messages.recipient_email',
        'DENY',
        p1.denied ? 'DENIED' : 'ALLOWED',
        p1.sqlstate,
        p1.denied,
      );
      const allow = await probeSqlDenied(
        c,
        'SELECT status, attempt_count FROM public.notification_messages LIMIT 1',
      );
      record(
        'tv5_dev',
        'notification',
        'SELECT_WHITELIST',
        'notification_messages',
        'ALLOW',
        allow.denied ? 'DENIED' : 'ALLOWED',
        allow.sqlstate,
        !allow.denied,
      );
    });
  }

  const allPassed = results.every((r) => r.passed);
  return Object.freeze({
    allPassed,
    totalChecks: results.length,
    failedChecks: Object.freeze(results.filter((r) => !r.passed)),
    results: Object.freeze(results),
  });
}
