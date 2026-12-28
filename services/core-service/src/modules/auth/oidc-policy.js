import { AppError } from '@cinebook/contracts/http-errors';
import {
  OIDC_DEFAULT_POLICY_LOCK_TIMEOUT_MS,
  OIDC_POLICY_ADVISORY_LOCK_KEY,
  OIDC_POLICY_SINGLETON_ID,
  OIDC_SAFE_DIAGNOSTIC_CODES,
  evaluatePolicySnapshot,
  readPolicyWithSharedLock,
} from './oidc-security.js';

export {
  OIDC_DEFAULT_POLICY_LOCK_TIMEOUT_MS,
  OIDC_POLICY_ADVISORY_LOCK_KEY,
  OIDC_POLICY_SINGLETON_ID,
  evaluatePolicySnapshot,
  readPolicyWithSharedLock,
};

/**
 * CR-06 operator/DBA policy writer protocol.
 * - NEVER exposed to cb_core_app or public HTTP routes (cb_core_app holds SELECT only).
 * - Enforces READ COMMITTED + finite lock_timeout + exclusive transaction advisory lock on K
 *   + separate SELECT statement + optimistic config_version check + atomic version increment.
 */
export async function updatePolicyWithExclusiveLock(
  trx,
  {
    expectedConfigVersion,
    enabled,
    signupEnabled,
    linkingEnabled,
    lockTimeoutMs = OIDC_DEFAULT_POLICY_LOCK_TIMEOUT_MS,
  } = {},
) {
  if (!trx || typeof trx.raw !== 'function') {
    throw new TypeError('updatePolicyWithExclusiveLock requires a Knex transaction handle');
  }
  if (!Number.isInteger(expectedConfigVersion) || expectedConfigVersion < 1) {
    throw new RangeError('expectedConfigVersion must be a positive integer');
  }
  if (
    typeof enabled !== 'boolean' ||
    typeof signupEnabled !== 'boolean' ||
    typeof linkingEnabled !== 'boolean'
  ) {
    throw new TypeError('enabled, signupEnabled, and linkingEnabled must be booleans');
  }
  if (!enabled && (signupEnabled || linkingEnabled)) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'signupEnabled and linkingEnabled must be false when enabled is false',
    );
  }
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 100 || lockTimeoutMs > 30_000) {
    throw new RangeError('lockTimeoutMs must be an integer between 100 and 30000');
  }

  const initRes = await trx.raw(
    `SELECT pg_catalog.set_config('lock_timeout', ?, true) AS lock_timeout,
            pg_catalog.current_setting('transaction_isolation') AS isolation`,
    [`${lockTimeoutMs}ms`],
  );
  const isolation = initRes?.rows?.[0]?.isolation;
  if (typeof isolation === 'string' && isolation.toLowerCase() !== 'read committed') {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Policy updates require READ COMMITTED isolation',
    );
  }

  await trx.raw(`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(?, 0))`, [
    OIDC_POLICY_ADVISORY_LOCK_KEY,
  ]);

  const currentRes = await trx.raw(
    `SELECT id, config_version, enabled, signup_enabled, linking_enabled, updated_at
     FROM public.oidc_policy_versions
     WHERE id = ?`,
    [OIDC_POLICY_SINGLETON_ID],
  );
  const currentRow = currentRes?.rows?.[0] ?? null;
  if (!currentRow) {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication policy unavailable',
    );
  }
  if (Number(currentRow.config_version) !== expectedConfigVersion) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
      'Authentication policy version conflict',
    );
  }

  const updatedRes = await trx.raw(
    `UPDATE public.oidc_policy_versions
     SET enabled = ?,
         signup_enabled = ?,
         linking_enabled = ?,
         config_version = config_version + 1,
         updated_at = pg_catalog.clock_timestamp()
     WHERE id = ?
       AND config_version = ?
     RETURNING id, config_version, enabled, signup_enabled, linking_enabled, updated_at`,
    [enabled, signupEnabled, linkingEnabled, OIDC_POLICY_SINGLETON_ID, expectedConfigVersion],
  );
  const updatedRow = updatedRes?.rows?.[0] ?? null;
  if (!updatedRow) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
      'Authentication policy version conflict',
    );
  }
  return updatedRow;
}

/**
 * Governance proposal ONLY — NOT auto-installed in Phase 2 ACLs or migrations.
 * Requires explicit TV1 / database governance approval before adding roles, grants,
 * or SECURITY DEFINER routines to acl-policy.js or core_db migrations.
 */
export const CR06_OPERATOR_AND_CLEANUP_ROUTINE_PROPOSAL = Object.freeze({
  status: 'PROPOSAL_ONLY_PENDING_GOVERNANCE_APPROVAL',
  runtimeRole: 'cb_core_app',
  runtimePolicyPrivileges: Object.freeze(['SELECT']),
  advisoryLockKey: OIDC_POLICY_ADVISORY_LOCK_KEY,
  isolationRequirement: 'READ COMMITTED',
  policyWriterRoutine: Object.freeze({
    name: 'public.operator_update_oidc_policy(bigint, boolean, boolean, boolean)',
    securityMode: 'SECURITY DEFINER',
    ownerRoleRequirements: Object.freeze([
      'NOLOGIN',
      'NOINHERIT',
      'NOSUPERUSER',
      'NOBYPASSRLS',
      'dedicated non-table-owner role granted SELECT, UPDATE(enabled, signup_enabled, linking_enabled, config_version, updated_at) on public.oidc_policy_versions only',
    ]),
    searchPath: 'pg_catalog, pg_temp',
    dynamicSql: false,
    revokeFrom: Object.freeze(['PUBLIC', 'cb_core_app', 'cb_core_maintenance']),
    grantExecuteTo: Object.freeze(['cb_core_policy_operator (approved operator role only)']),
  }),
  ttlCleanupRoutine: Object.freeze({
    name: 'public.maintenance_purge_expired_oidc_records(integer)',
    securityMode: 'SECURITY DEFINER',
    ownerRoleRequirements: Object.freeze([
      'NOLOGIN',
      'NOINHERIT',
      'NOSUPERUSER',
      'NOBYPASSRLS',
      'dedicated non-table-owner role granted minimal SELECT/DELETE on oidc_transactions and oidc_browser_epochs only (no access to users, identities, or refresh_token_families)',
    ]),
    searchPath: 'pg_catalog, pg_temp',
    dynamicSql: false,
    maxBatchSize: 500,
    acceptsCallerCutoff: false,
    lockOrder: 'oidc_browser_epochs (binding_hash ASC) -> oidc_transactions (id ASC)',
    eligibilityRule:
      'terminal phase AND terminal_at IS NOT NULL AND expires_at < clock_timestamp() AND terminal_at <= clock_timestamp() - approved_positive_retention AND claim_id IS NULL AND (finish_expires_at IS NULL OR finish_expires_at < clock_timestamp())',
    epochRule:
      'delete only after expires_at < clock_timestamp() - approved_positive_retention AND no referencing oidc_transactions row AND no referencing refresh_token_families row (FK RESTRICT retained)',
    revokeFrom: Object.freeze(['PUBLIC', 'cb_core_app', 'cb_core_migrator']),
    grantExecuteTo: Object.freeze(['cb_core_maintenance (approved maintenance login only)']),
  }),
});
