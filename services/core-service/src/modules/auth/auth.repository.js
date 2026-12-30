import { randomUUID } from 'node:crypto';
import { AppError } from '@cinebook/contracts/http-errors';
import { timingSafeHexEqual } from './oidc-security.js';

export const UNIFIED_AUTH_LOCK_ORDER = Object.freeze([
  'policy_advisory_shared_or_exclusive',
  'admin_role_guard_advisory',
  'users_by_uuid_asc',
  'oidc_browser_epochs_by_binding_hash_asc',
  'oidc_transactions_by_id_asc',
  'user_external_identities_by_id_asc',
  'refresh_token_families_by_uuid_asc',
  'refresh_tokens_by_uuid_asc',
  'reset_or_verification_tokens_by_uuid_asc',
]);

const VALID_AUTH_METHODS = new Set(['PASSWORD', 'GOOGLE_OIDC']);
const HEX64_REGEX = /^[0-9a-f]{64}$/;
const DEFAULT_BROWSER_EPOCH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function escapeLikeLiteral(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function formatUserSummary(row, roles) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    status: row.status,
    roles: [...roles],
  };
}

function formatUserProfile(row, roles) {
  return {
    ...formatUserSummary(row, roles),
    phone: row.phone ?? null,
    emailVerifiedAt: toIsoOrNull(row.email_verified_at),
    createdAt: toIsoOrNull(row.created_at),
    updatedAt: toIsoOrNull(row.updated_at),
  };
}

const profileColumns = [
  'id',
  'email',
  'full_name',
  'phone',
  'status',
  'email_verified_at',
  'created_at',
  'updated_at',
];

// Project only booleans for the owner. Never load the hash or provider subject into the DTO.
function selfProfileColumns(db) {
  return [
    ...profileColumns,
    db.raw('users.password_hash IS NOT NULL AS has_password'),
    db.raw(
      'EXISTS (SELECT 1 FROM user_external_identities WHERE user_id = users.id AND provider = ?) AS google_linked',
      ['google'],
    ),
  ];
}

async function formatSelfProfile(db, row) {
  if (!row) return null;
  return {
    ...formatUserProfile(row, await readUserRoles(db, row.id)),
    hasPassword: row.has_password,
    googleLinked: row.google_linked,
  };
}

function normalizeOptionalBindingHash(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !HEX64_REGEX.test(value)) {
    return null;
  }
  return value;
}

async function readUserRoles(trx, userId) {
  const rows = await trx('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .where('user_roles.user_id', userId)
    .select('roles.code')
    .orderBy('roles.code', 'asc');
  return rows.map((r) => r.code);
}

async function lockAdminRoleGuard(trx) {
  // Serialize admin lock/demotion mutations via transaction-scoped advisory lock before locking user rows
  // so concurrent transactions cannot race past the last-active-admin invariant while keeping `roles` SELECT-only for cb_core_app.
  if (typeof trx.raw === 'function') {
    await trx.raw(
      "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cinebook:auth:admin_role_guard', 0))",
    );
    return;
  }
  await trx('roles').where({ code: 'admin' }).forUpdate().first('id');
}

async function assertNotLastActiveAdmin(trx, userId) {
  const activeAdmins = await trx('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .join('users', 'user_roles.user_id', 'users.id')
    .where('roles.code', 'admin')
    .where('users.status', 'ACTIVE')
    .orderBy('users.id', 'asc')
    .forUpdate('users')
    .select('users.id');
  const remaining = activeAdmins.filter((row) => String(row.id) !== String(userId));
  if (remaining.length === 0) {
    throw new AppError(409, 'LAST_ADMIN_REQUIRED', 'At least one active admin account is required');
  }
}

function assertPrivilegedPromotionHasLocalPassword(roles, passwordHash) {
  const hasPrivileged = roles.some((code) => code !== 'customer');
  if (hasPrivileged && (typeof passwordHash !== 'string' || passwordHash.length === 0)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Privileged accounts must have a local password configured',
    );
  }
}

async function cancelPendingOidcTransactionsInTrx(
  trx,
  { bindingHashes = [], linkUserId = null, reason = 'SESSION_REVOKED' },
) {
  if (bindingHashes.length === 0 && !linkUserId) {
    return 0;
  }

  const query = trx('oidc_transactions').whereIn('phase', ['OPEN', 'EXCHANGING', 'READY']);
  query.where((sub) => {
    if (bindingHashes.length > 0 && linkUserId) {
      sub.whereIn('binding_hash', bindingHashes).orWhere('link_user_id', linkUserId);
    } else if (bindingHashes.length > 0) {
      sub.whereIn('binding_hash', bindingHashes);
    } else {
      sub.where('link_user_id', linkUserId);
    }
  });

  const pendingRows = await query.orderBy('id', 'asc').forUpdate().select('id');
  if (pendingRows.length === 0) return 0;

  await trx('oidc_transactions')
    .whereIn(
      'id',
      pendingRows.map((row) => row.id),
    )
    .update({
      phase: 'CANCELLED',
      terminal_reason: reason,
    });
  return pendingRows.length;
}

/**
 * Unified lock order helper (caller MUST already hold `users` FOR UPDATE on `userId`):
 * 1) Plain read of distinct active browser_binding_hash values (safe while user row is locked).
 * 2) Lock oidc_browser_epochs sorted by binding_hash ASC, bump epoch, clear current_family_id.
 * 3) Lock and cancel pending oidc_transactions sorted by id ASC.
 * 4) Lock active refresh_token_families sorted by id ASC, mark revoked_at.
 * 5) Lock active refresh_tokens sorted by id ASC, mark revoked_at.
 * 6) Optionally increment users.security_version (invalidating existing JWTs immediately).
 */
export async function revokeAllUserSessionsInTrx(
  trx,
  userId,
  now,
  { bumpSecurityVersion = true, invalidateBrowserBindings = true } = {},
) {
  const familyPreview = await trx('refresh_token_families')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .select('id', 'browser_binding_hash');

  const bindingHashes = invalidateBrowserBindings
    ? [...new Set(familyPreview.map((f) => f.browser_binding_hash).filter(Boolean))].sort()
    : [];

  if (bindingHashes.length > 0) {
    const epochRows = await trx('oidc_browser_epochs')
      .whereIn('binding_hash', bindingHashes)
      .orderBy('binding_hash', 'asc')
      .forUpdate()
      .select('binding_hash', 'epoch', 'current_family_id');

    const ownedFamilyIds = new Set(familyPreview.map((f) => String(f.id)));
    for (const epochRow of epochRows) {
      const ownsCurrent =
        !epochRow.current_family_id || ownedFamilyIds.has(String(epochRow.current_family_id));
      await trx('oidc_browser_epochs')
        .where({ binding_hash: epochRow.binding_hash })
        .update({
          epoch: Number(epochRow.epoch) + 1,
          ...(ownsCurrent ? { current_family_id: null } : {}),
          updated_at: now,
        });
    }
  }

  await cancelPendingOidcTransactionsInTrx(trx, {
    bindingHashes,
    linkUserId: userId,
    reason: 'SESSION_REVOKED',
  });

  const activeFamilies = await trx('refresh_token_families')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .orderBy('id', 'asc')
    .forUpdate()
    .select('id');

  if (activeFamilies.length > 0) {
    const familyIds = activeFamilies.map((f) => f.id);
    await trx('refresh_token_families').whereIn('id', familyIds).update({ revoked_at: now });

    const activeTokens = await trx('refresh_tokens')
      .whereIn('family_id', familyIds)
      .whereNull('revoked_at')
      .orderBy('id', 'asc')
      .forUpdate()
      .select('id');

    if (activeTokens.length > 0) {
      await trx('refresh_tokens')
        .whereIn(
          'id',
          activeTokens.map((t) => t.id),
        )
        .update({ revoked_at: now });
    }
  }

  if (bumpSecurityVersion) {
    await trx('users')
      .where({ id: userId })
      .update({
        security_version: trx.raw('security_version + 1'),
        updated_at: now,
      });
  }

  return activeFamilies.length;
}

async function lockAndRevokeSingleFamilyInTrx(trx, familyId, now, { markReuse = false } = {}) {
  const familyPatch = markReuse
    ? {
        revoked_at: trx.raw('COALESCE(revoked_at, ?)', [now]),
        reuse_detected_at: trx.raw('COALESCE(reuse_detected_at, ?)', [now]),
      }
    : { revoked_at: now };

  const familyQuery = trx('refresh_token_families').where({ id: familyId });
  if (!markReuse) {
    familyQuery.whereNull('revoked_at');
  }
  await familyQuery.update(familyPatch);

  const activeTokens = await trx('refresh_tokens')
    .where({ family_id: familyId })
    .whereNull('revoked_at')
    .orderBy('id', 'asc')
    .forUpdate()
    .select('id');

  if (activeTokens.length > 0) {
    await trx('refresh_tokens')
      .whereIn(
        'id',
        activeTokens.map((t) => t.id),
      )
      .update({ revoked_at: now });
  }
}

export function createAuthRepository(database) {
  if (!database) {
    throw new TypeError('createAuthRepository requires a database handle');
  }

  return Object.freeze({
    async registerCustomer({
      email,
      passwordHash,
      fullName,
      phone = null,
      verificationTokenHash,
      verificationExpiresAt,
    }) {
      try {
        return await database.transaction(async (trx) => {
          const existing = await trx('users')
            .whereRaw('lower(btrim(email)) = ?', [email])
            .first('id');
          if (existing) {
            throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email already registered');
          }

          const customerRole = await trx('roles').where({ code: 'customer' }).first('id');
          if (!customerRole) {
            throw new AppError(500, 'INTERNAL_ERROR', 'Customer role seed is missing');
          }

          const userId = randomUUID();
          const tokenId = randomUUID();
          const now = new Date();

          const [created] = await trx('users')
            .insert({
              id: userId,
              email,
              password_hash: passwordHash,
              full_name: fullName,
              phone,
              status: 'PENDING_VERIFICATION',
              security_version: 0,
              created_at: now,
              updated_at: now,
            })
            .returning(['id', 'email', 'full_name', 'status']);

          await trx('user_roles').insert({
            user_id: userId,
            role_id: customerRole.id,
          });

          await trx('email_verification_tokens').insert({
            id: tokenId,
            user_id: userId,
            token_hash: verificationTokenHash,
            expires_at: verificationExpiresAt,
            created_at: now,
          });

          return {
            userId: created.id,
            email: created.email,
            fullName: created.full_name,
            status: created.status,
            tokenId,
          };
        });
      } catch (error) {
        if (error?.code === '23505') {
          throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email already registered');
        }
        throw error;
      }
    },

    async verifyEmailByTokenHash({ tokenHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        // Unified lock order: unlocked lookup -> users FOR UPDATE -> email_verification_tokens FOR UPDATE.
        const tokenLookup = await trx('email_verification_tokens')
          .where({ token_hash: tokenHash })
          .first('id', 'user_id');
        if (!tokenLookup) {
          throw new AppError(400, 'INVALID_TOKEN', 'Verification token is invalid');
        }

        const userRow = await trx('users')
          .where({ id: tokenLookup.user_id })
          .forUpdate()
          .first('id', 'status', 'email_verified_at');
        if (!userRow || userRow.status === 'LOCKED') {
          throw new AppError(403, 'ACCOUNT_LOCKED', 'Account is locked');
        }

        const tokenRow = await trx('email_verification_tokens')
          .where({ id: tokenLookup.id, user_id: userRow.id })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          throw new AppError(400, 'INVALID_TOKEN', 'Verification token is invalid');
        }
        if (tokenRow.used_at !== null) {
          throw new AppError(409, 'TOKEN_ALREADY_USED', 'Verification token has already been used');
        }
        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          throw new AppError(410, 'TOKEN_EXPIRED', 'Verification token has expired');
        }

        await trx('email_verification_tokens').where({ id: tokenRow.id }).update({ used_at: now });

        const nextVerifiedAt = userRow.email_verified_at ?? now;
        await trx('users').where({ id: userRow.id }).update({
          status: 'ACTIVE',
          email_verified_at: nextVerifiedAt,
          updated_at: now,
        });

        return {
          userId: userRow.id,
          status: 'ACTIVE',
          verifiedAt: toIsoOrNull(nextVerifiedAt),
        };
      });
    },

    async issueVerificationResendToken({ email, tokenHash, expiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users')
          .whereRaw('lower(btrim(email)) = ?', [email])
          .forUpdate()
          .first('id', 'email', 'full_name', 'status');
        if (!userRow || userRow.status !== 'PENDING_VERIFICATION') {
          return null;
        }

        // Invalidate previous unused verification tokens in deterministic ID order.
        const unusedTokens = await trx('email_verification_tokens')
          .where({ user_id: userRow.id })
          .whereNull('used_at')
          .orderBy('id', 'asc')
          .forUpdate()
          .select('id');
        if (unusedTokens.length > 0) {
          await trx('email_verification_tokens')
            .whereIn(
              'id',
              unusedTokens.map((t) => t.id),
            )
            .update({ used_at: now });
        }

        const tokenId = randomUUID();
        await trx('email_verification_tokens').insert({
          id: tokenId,
          user_id: userRow.id,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });

        return {
          userId: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          tokenId,
        };
      });
    },

    async findUserForLogin(email) {
      const userRow = await database('users')
        .whereRaw('lower(btrim(email)) = ?', [email])
        .first(
          'id',
          'email',
          'password_hash',
          'full_name',
          'status',
          'email_verified_at',
          'security_version',
        );
      if (!userRow) return null;
      const roles = await readUserRoles(database, userRow.id);
      return { userRow, roles };
    },

    async createRefreshSession({
      userId,
      tokenHash,
      expiresAt,
      now = new Date(),
      authMethod = 'PASSWORD',
      browserBindingHash = null,
      candidateBrowserBindingHash = null,
      incomingRefreshTokenHash = null,
      readPolicyEnabledInTrx = null,
      trx: externalTrx = null,
    }) {
      if (!VALID_AUTH_METHODS.has(authMethod)) {
        throw new TypeError(`Unsupported authMethod: ${authMethod}`);
      }
      const normalizedBinding = normalizeOptionalBindingHash(browserBindingHash);
      const normalizedCandidate = normalizeOptionalBindingHash(candidateBrowserBindingHash);
      const normalizedIncomingRefresh = normalizeOptionalBindingHash(incomingRefreshTokenHash);

      const execute = async (trx) => {
        // Unified lock order: policy advisory shared lock -> users -> oidc_browser_epochs -> oidc_transactions -> refresh_token_families (UUID ASC) -> refresh_tokens (UUID ASC).
        let policyBindingEnabled = false;
        if (typeof readPolicyEnabledInTrx === 'function') {
          policyBindingEnabled = Boolean(await readPolicyEnabledInTrx(trx));
        }

        const effectiveBinding = policyBindingEnabled
          ? (normalizedBinding ?? normalizedCandidate)
          : normalizedBinding;
        if (policyBindingEnabled && !effectiveBinding) {
          throw new AppError(
            409,
            'OIDC_RESTART_REQUIRED',
            'Browser binding is required before signing in',
          );
        }

        // P6B-F01 Option 1 + legacy transition safety:
        // When EXT-02 policy is active, inspect any incoming cb_refresh token before acquiring user/family locks.
        // - Cross-account live legacy (NULL-binding) family: fail closed 409 (logout-first, NO cross-user lock or revocation).
        // - Same-account live legacy (NULL-binding) family: scoped revoke of ONLY that single family after locks.
        let sameUserLegacyFamilyId = null;
        if (policyBindingEnabled && normalizedIncomingRefresh) {
          const incomingToken = await trx('refresh_tokens')
            .where({ token_hash: normalizedIncomingRefresh })
            .first('id', 'family_id', 'used_at', 'revoked_at', 'expires_at');
          if (incomingToken) {
            const incomingFamily = await trx('refresh_token_families')
              .where({ id: incomingToken.family_id })
              .first('id', 'user_id', 'browser_binding_hash', 'revoked_at');
            if (
              incomingFamily &&
              incomingFamily.revoked_at === null &&
              incomingFamily.browser_binding_hash === null
            ) {
              const isPotentiallyLive =
                incomingToken.used_at !== null ||
                (incomingToken.revoked_at === null &&
                  new Date(incomingToken.expires_at).getTime() > now.getTime());
              if (isPotentiallyLive) {
                if (String(incomingFamily.user_id) !== String(userId)) {
                  throw new AppError(
                    409,
                    'OIDC_RESTART_REQUIRED',
                    'Sign out of the current session before switching accounts',
                  );
                }
                sameUserLegacyFamilyId = incomingFamily.id;
              }
            }
          }
        }

        const userRow = await trx('users')
          .where({ id: userId })
          .forUpdate()
          .first('id', 'status', 'security_version');
        if (!userRow || userRow.status !== 'ACTIVE') {
          throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
        }

        const familyId = randomUUID();
        const tokenId = randomUUID();
        let issuedEpoch = null;
        let epochRow = null;

        if (effectiveBinding) {
          epochRow = await trx('oidc_browser_epochs')
            .where({ binding_hash: effectiveBinding })
            .forUpdate()
            .first('binding_hash', 'epoch', 'current_family_id', 'expires_at');

          if (!epochRow) {
            const [inserted] = await trx('oidc_browser_epochs')
              .insert({
                binding_hash: effectiveBinding,
                epoch: 0,
                current_family_id: null,
                expires_at: new Date(now.getTime() + DEFAULT_BROWSER_EPOCH_TTL_MS),
                updated_at: now,
              })
              .onConflict('binding_hash')
              .ignore()
              .returning(['binding_hash', 'epoch', 'current_family_id', 'expires_at']);
            epochRow =
              inserted ??
              (await trx('oidc_browser_epochs')
                .where({ binding_hash: effectiveBinding })
                .forUpdate()
                .first('binding_hash', 'epoch', 'current_family_id', 'expires_at'));
          }

          // Cancel pending OIDC flows on this browser binding before issuing the new session.
          await cancelPendingOidcTransactionsInTrx(trx, {
            bindingHashes: [effectiveBinding],
            reason: 'SESSION_REPLACED',
          });
        }

        // Lock referenced families strictly in UUID ASC order to prevent cross-family deadlocks.
        const familyIdsToLock = [
          ...new Set([epochRow?.current_family_id, sameUserLegacyFamilyId].filter(Boolean)),
        ].sort();
        const lockedFamilies =
          familyIdsToLock.length > 0
            ? await trx('refresh_token_families')
                .whereIn('id', familyIdsToLock)
                .orderBy('id', 'asc')
                .forUpdate()
                .select('id', 'user_id', 'browser_binding_hash', 'revoked_at')
            : [];
        const lockedFamilyById = new Map(lockedFamilies.map((f) => [String(f.id), f]));

        if (epochRow?.current_family_id) {
          const priorFamily = lockedFamilyById.get(String(epochRow.current_family_id));
          // Never reverse lock order to lock a different user row if binding changed owner concurrently.
          if (priorFamily && String(priorFamily.user_id) !== String(userId)) {
            throw new AppError(
              409,
              'OIDC_RESTART_REQUIRED',
              'Browser binding changed owner; retry sign-in',
            );
          }
          if (priorFamily && priorFamily.revoked_at === null) {
            await lockAndRevokeSingleFamilyInTrx(trx, priorFamily.id, now, { markReuse: false });
          }
        }

        if (sameUserLegacyFamilyId) {
          const legacyFamily = lockedFamilyById.get(String(sameUserLegacyFamilyId));
          if (
            legacyFamily &&
            String(legacyFamily.user_id) === String(userId) &&
            legacyFamily.browser_binding_hash === null &&
            legacyFamily.revoked_at === null
          ) {
            await lockAndRevokeSingleFamilyInTrx(trx, legacyFamily.id, now, { markReuse: false });
          }
        }

        if (effectiveBinding && epochRow) {
          issuedEpoch = Number(epochRow.epoch) + 1;
          await trx('oidc_browser_epochs')
            .where({ binding_hash: effectiveBinding })
            .update({
              epoch: issuedEpoch,
              current_family_id: familyId,
              expires_at: new Date(now.getTime() + DEFAULT_BROWSER_EPOCH_TTL_MS),
              updated_at: now,
            });
        }

        await trx('refresh_token_families').insert({
          id: familyId,
          user_id: userId,
          auth_method: authMethod,
          browser_binding_hash: effectiveBinding,
          issued_epoch: issuedEpoch,
          security_version: Number(userRow.security_version ?? 0),
          created_at: now,
        });
        await trx('refresh_tokens').insert({
          id: tokenId,
          family_id: familyId,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });
        return {
          familyId,
          tokenId,
          issuedEpoch,
          securityVersion: Number(userRow.security_version ?? 0),
          shouldSetBrowserCookie: Boolean(policyBindingEnabled && effectiveBinding),
        };
      };

      return externalTrx ? execute(externalTrx) : database.transaction(execute);
    },

    async rotateRefreshSession({
      tokenHash,
      nextTokenHash,
      nextExpiresAt,
      browserBindingHash = null,
      now = new Date(),
    }) {
      const normalizedBinding = normalizeOptionalBindingHash(browserBindingHash);

      return database.transaction(async (trx) => {
        // Unified lock order:
        // 1) Unlocked lookup to resolve IDs without acquiring token -> family -> user locks.
        const tokenLookup = await trx('refresh_tokens')
          .where({ token_hash: tokenHash })
          .first('id', 'family_id');
        if (!tokenLookup) {
          return {
            outcome: 'INVALID',
            staleReason: 'TOKEN_NOT_FOUND',
            shouldClearCookie: false,
          };
        }

        const familyLookup = await trx('refresh_token_families')
          .where({ id: tokenLookup.family_id })
          .first('id', 'user_id', 'browser_binding_hash');
        if (!familyLookup) {
          return {
            outcome: 'INVALID',
            staleReason: 'FAMILY_NOT_FOUND',
            shouldClearCookie: false,
          };
        }

        // 2) Acquire locks strictly in canonical order: users -> oidc_browser_epochs -> family -> token.
        const userRow = await trx('users')
          .where({ id: familyLookup.user_id })
          .forUpdate()
          .first('id', 'email', 'full_name', 'status', 'security_version');

        let epochRow = null;
        if (familyLookup.browser_binding_hash) {
          epochRow = await trx('oidc_browser_epochs')
            .where({ binding_hash: familyLookup.browser_binding_hash })
            .forUpdate()
            .first('binding_hash', 'epoch', 'current_family_id', 'expires_at');
        }

        const familyRow = await trx('refresh_token_families')
          .where({ id: tokenLookup.family_id })
          .forUpdate()
          .first('*');
        if (!familyRow || !userRow || String(familyRow.user_id) !== String(userRow.id)) {
          return {
            outcome: 'INVALID',
            staleReason: 'OWNERSHIP_MISMATCH',
            shouldClearCookie: false,
          };
        }

        const tokenRow = await trx('refresh_tokens')
          .where({ id: tokenLookup.id, family_id: familyRow.id })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          return {
            outcome: 'INVALID',
            staleReason: 'TOKEN_NOT_FOUND',
            shouldClearCookie: false,
          };
        }

        // 3) Revalidate mutable user, binding, epoch, and security_version state under lock.
        if (userRow.status !== 'ACTIVE') {
          return {
            outcome: 'INVALID',
            staleReason: 'USER_INACTIVE',
            shouldClearCookie: false,
          };
        }

        if (familyRow.browser_binding_hash !== null) {
          // If binding changed concurrently between unlocked lookup and lock, abort safely (fail closed).
          if (familyRow.browser_binding_hash !== familyLookup.browser_binding_hash) {
            return {
              outcome: 'INVALID',
              staleReason: 'BINDING_CHANGED',
              shouldClearCookie: false,
            };
          }
          if (!normalizedBinding) {
            return {
              outcome: 'INVALID',
              staleReason: 'MISSING_BINDING',
              shouldClearCookie: false,
            };
          }
          if (!timingSafeHexEqual(familyRow.browser_binding_hash, normalizedBinding)) {
            return {
              outcome: 'INVALID',
              staleReason: 'BINDING_MISMATCH',
              shouldClearCookie: false,
            };
          }
          if (
            !epochRow ||
            String(epochRow.epoch) !== String(familyRow.issued_epoch) ||
            String(epochRow.current_family_id) !== String(familyRow.id)
          ) {
            return {
              outcome: 'INVALID',
              staleReason: 'STALE_EPOCH',
              shouldClearCookie: false,
            };
          }
        }

        if (
          familyRow.security_version !== null &&
          String(familyRow.security_version) !== String(userRow.security_version)
        ) {
          return {
            outcome: 'INVALID',
            staleReason: 'SECURITY_VERSION_MISMATCH',
            shouldClearCookie: false,
          };
        }

        // Check revoked family BEFORE tokenRow.used_at so stale pre-logout/pre-migration legacy tokens
        // never emit clearRefreshCookie=true and wipe a newer valid session.
        if (familyRow.revoked_at !== null) {
          return {
            outcome: 'INVALID',
            staleReason: 'REVOKED',
            shouldClearCookie: false,
          };
        }

        if (tokenRow.used_at !== null) {
          // Reuse detected on an active family: revoke the entire family atomically and commit BEFORE service throws 401.
          await lockAndRevokeSingleFamilyInTrx(trx, familyRow.id, now, { markReuse: true });
          if (epochRow && String(epochRow.current_family_id) === String(familyRow.id)) {
            await trx('oidc_browser_epochs')
              .where({ binding_hash: epochRow.binding_hash })
              .update({
                epoch: Number(epochRow.epoch) + 1,
                current_family_id: null,
                updated_at: now,
              });
          }
          return {
            outcome: 'REUSE_DETECTED',
            shouldClearCookie: true,
          };
        }

        if (tokenRow.revoked_at !== null) {
          return {
            outcome: 'INVALID',
            staleReason: 'REVOKED',
            shouldClearCookie: false,
          };
        }

        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          return {
            outcome: 'INVALID',
            staleReason: 'EXPIRED',
            shouldClearCookie: false,
          };
        }

        // Rotate without mutating auth_method, browser_binding_hash, issued_epoch, or security_version.
        const nextTokenId = randomUUID();
        await trx('refresh_tokens').insert({
          id: nextTokenId,
          family_id: familyRow.id,
          token_hash: nextTokenHash,
          expires_at: nextExpiresAt,
          created_at: now,
        });

        await trx('refresh_tokens').where({ id: tokenRow.id }).update({
          used_at: now,
          replaced_by_id: nextTokenId,
        });

        const roles = await readUserRoles(trx, userRow.id);
        return {
          outcome: 'ROTATED',
          familyId: familyRow.id,
          authMethod: familyRow.auth_method,
          user: formatUserSummary(userRow, roles),
        };
      });
    },

    async revokeSessionByTokenHash({ tokenHash, browserBindingHash = null, now = new Date() }) {
      if (!tokenHash) {
        return { revoked: false, shouldClearCookie: false };
      }
      const normalizedBinding = normalizeOptionalBindingHash(browserBindingHash);

      return database.transaction(async (trx) => {
        // Unified lock order: unlocked lookup -> users -> oidc_browser_epochs -> family -> tokens (UUID ASC).
        const tokenLookup = await trx('refresh_tokens')
          .where({ token_hash: tokenHash })
          .first('id', 'family_id');
        if (!tokenLookup) {
          return { revoked: false, shouldClearCookie: false };
        }

        const familyLookup = await trx('refresh_token_families')
          .where({ id: tokenLookup.family_id })
          .first('id', 'user_id', 'browser_binding_hash');
        if (!familyLookup) {
          return { revoked: false, shouldClearCookie: false };
        }

        await trx('users').where({ id: familyLookup.user_id }).forUpdate().first('id');

        let epochRow = null;
        if (familyLookup.browser_binding_hash) {
          epochRow = await trx('oidc_browser_epochs')
            .where({ binding_hash: familyLookup.browser_binding_hash })
            .forUpdate()
            .first('binding_hash', 'epoch', 'current_family_id');
        }

        const familyRow = await trx('refresh_token_families')
          .where({ id: tokenLookup.family_id })
          .forUpdate()
          .first('id', 'user_id', 'browser_binding_hash', 'issued_epoch', 'revoked_at');
        if (!familyRow || String(familyRow.user_id) !== String(familyLookup.user_id)) {
          return { revoked: false, shouldClearCookie: false };
        }

        if (familyRow.browser_binding_hash !== null) {
          if (
            !normalizedBinding ||
            !timingSafeHexEqual(familyRow.browser_binding_hash, normalizedBinding) ||
            !epochRow ||
            String(epochRow.epoch) !== String(familyRow.issued_epoch) ||
            String(epochRow.current_family_id) !== String(familyRow.id)
          ) {
            return { revoked: false, shouldClearCookie: false };
          }
        }

        await lockAndRevokeSingleFamilyInTrx(trx, familyRow.id, now, { markReuse: false });

        if (epochRow && String(epochRow.current_family_id) === String(familyRow.id)) {
          await trx('oidc_browser_epochs')
            .where({ binding_hash: epochRow.binding_hash })
            .update({
              epoch: Number(epochRow.epoch) + 1,
              current_family_id: null,
              updated_at: now,
            });
        }

        return { revoked: true, shouldClearCookie: true };
      });
    },

    async issuePasswordResetToken({ email, tokenHash, expiresAt, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users')
          .whereRaw('lower(btrim(email)) = ?', [email])
          .forUpdate()
          .first('id', 'email', 'full_name', 'status', 'password_hash');
        // Never issue reset tokens to accounts without a local password (preserves anti-enumeration 202).
        if (!userRow || userRow.status !== 'ACTIVE' || userRow.password_hash === null) {
          return null;
        }
        const unusedTokens = await trx('password_reset_tokens')
          .where({ user_id: userRow.id })
          .whereNull('used_at')
          .orderBy('id', 'asc')
          .forUpdate()
          .select('id');
        if (unusedTokens.length > 0) {
          await trx('password_reset_tokens')
            .whereIn(
              'id',
              unusedTokens.map((t) => t.id),
            )
            .update({ used_at: now });
        }
        const tokenId = randomUUID();
        await trx('password_reset_tokens').insert({
          id: tokenId,
          user_id: userRow.id,
          token_hash: tokenHash,
          expires_at: expiresAt,
          created_at: now,
        });
        return {
          userId: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          tokenId,
        };
      });
    },

    async resetPasswordByTokenHash({ tokenHash, passwordHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        // Unified lock order: unlocked lookup -> users -> epochs/oidc_tx/families/tokens -> reset token.
        const tokenLookup = await trx('password_reset_tokens')
          .where({ token_hash: tokenHash })
          .first('id', 'user_id');
        if (!tokenLookup) {
          throw new AppError(400, 'INVALID_TOKEN', 'Password reset token is invalid');
        }

        const userRow = await trx('users')
          .where({ id: tokenLookup.user_id })
          .forUpdate()
          .first('id', 'status', 'password_hash');
        if (!userRow || userRow.status === 'LOCKED') {
          throw new AppError(403, 'ACCOUNT_LOCKED', 'Account is locked');
        }
        // D04/CR-09: reset must never set a first local password on a passwordless account.
        if (userRow.password_hash === null) {
          throw new AppError(400, 'INVALID_TOKEN', 'Password reset token is invalid');
        }

        const tokenRow = await trx('password_reset_tokens')
          .where({ id: tokenLookup.id, user_id: userRow.id })
          .forUpdate()
          .first('*');
        if (!tokenRow) {
          throw new AppError(400, 'INVALID_TOKEN', 'Password reset token is invalid');
        }
        if (tokenRow.used_at !== null) {
          throw new AppError(
            409,
            'TOKEN_ALREADY_USED',
            'Password reset token has already been used',
          );
        }
        if (new Date(tokenRow.expires_at).getTime() <= now.getTime()) {
          throw new AppError(410, 'TOKEN_EXPIRED', 'Password reset token has expired');
        }

        await trx('users')
          .where({ id: userRow.id })
          .update({ password_hash: passwordHash, updated_at: now });
        await revokeAllUserSessionsInTrx(trx, userRow.id, now, {
          bumpSecurityVersion: true,
          invalidateBrowserBindings: true,
        });
        await trx('password_reset_tokens').where({ id: tokenRow.id }).update({ used_at: now });
        return { passwordChanged: true };
      });
    },

    async findPasswordHashById(userId) {
      return database('users').where({ id: userId }).first('id', 'password_hash', 'status');
    },

    async updatePasswordAndRevokeSessions({ userId, passwordHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users')
          .where({ id: userId })
          .forUpdate()
          .first('id', 'status', 'password_hash');
        if (!userRow || userRow.status !== 'ACTIVE') {
          throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
        }
        if (userRow.password_hash === null) {
          throw new AppError(403, 'FORBIDDEN', 'Local password is not configured for this account');
        }
        await trx('users')
          .where({ id: userId })
          .update({ password_hash: passwordHash, updated_at: now });
        await revokeAllUserSessionsInTrx(trx, userId, now, {
          bumpSecurityVersion: true,
          invalidateBrowserBindings: true,
        });
        return { passwordChanged: true };
      });
    },

    async getUserProfile(userId) {
      const row = await database('users')
        .where({ id: userId })
        .first(...selfProfileColumns(database));
      return formatSelfProfile(database, row);
    },

    async updateUserProfile(userId, { fullName, phone, now = new Date() }) {
      return database.transaction(async (trx) => {
        const patch = { updated_at: now };
        if (fullName !== undefined) patch.full_name = fullName;
        if (phone !== undefined) patch.phone = phone;
        const [updated] = await trx('users')
          .where({ id: userId })
          .update(patch)
          .returning(selfProfileColumns(trx));
        return formatSelfProfile(trx, updated);
      });
    },

    async listUsers({ page, pageSize, q, status, sort = 'createdAt', order = 'desc' }) {
      const applyFilters = (qb) => {
        if (status) qb.where('users.status', status);
        if (q) {
          const escaped = escapeLikeLiteral(q.toLowerCase());
          qb.where((sub) => {
            sub
              .whereRaw("lower(users.email) LIKE ? ESCAPE '\\'", [`%${escaped}%`])
              .orWhereRaw("lower(users.full_name) LIKE ? ESCAPE '\\'", [`%${escaped}%`]);
          });
        }
      };

      const [{ total }] = await database('users').where(applyFilters).count({ total: '*' });
      const totalItems = Number(total);

      const sortColumn = sort === 'email' ? 'users.email' : 'users.created_at';
      const sortDirection = order === 'asc' ? 'asc' : 'desc';
      const rows = await database('users')
        .where(applyFilters)
        .select('id', 'email', 'full_name', 'status')
        .orderBy(sortColumn, sortDirection)
        .orderBy('users.id', 'asc')
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const userIds = rows.map((r) => r.id);
      const roleRows = userIds.length
        ? await database('user_roles')
            .join('roles', 'user_roles.role_id', 'roles.id')
            .whereIn('user_roles.user_id', userIds)
            .select('user_roles.user_id', 'roles.code')
            .orderBy('roles.code', 'asc')
        : [];
      const rolesByUser = new Map();
      for (const rr of roleRows) {
        if (!rolesByUser.has(rr.user_id)) rolesByUser.set(rr.user_id, []);
        rolesByUser.get(rr.user_id).push(rr.code);
      }

      return {
        items: rows.map((r) => formatUserSummary(r, rolesByUser.get(r.id) ?? [])),
        page,
        pageSize,
        totalItems,
      };
    },

    async getAdminUserDetail(userId) {
      const row = await database('users')
        .where({ id: userId })
        .first(...profileColumns);
      if (!row) return null;
      const profile = formatUserProfile(row, await readUserRoles(database, userId));
      const assignments = await database('user_cluster_assignments')
        .where({ user_id: userId })
        .select('cluster_id', 'assignment_role', 'active')
        .orderBy('cluster_id', 'asc')
        .orderBy('assignment_role', 'asc');
      return {
        ...profile,
        clusterAssignments: assignments.map((a) => ({
          clusterId: a.cluster_id,
          assignmentRole: a.assignment_role,
          active: a.active,
        })),
      };
    },

    async updateUserStatus({ userId, status, now = new Date() }) {
      return database.transaction(async (trx) => {
        if (status === 'LOCKED') {
          await lockAdminRoleGuard(trx);
        }
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('*');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }
        if (status === 'ACTIVE' && !userRow.email_verified_at) {
          throw new AppError(
            409,
            'EMAIL_NOT_VERIFIED',
            'Cannot activate an account whose email is not verified',
          );
        }
        const currentRoles = await readUserRoles(trx, userId);
        if (status === 'LOCKED' && userRow.status === 'ACTIVE' && currentRoles.includes('admin')) {
          await assertNotLastActiveAdmin(trx, userId);
        }
        const [updated] = await trx('users')
          .where({ id: userId })
          .update({ status, updated_at: now })
          .returning([
            'id',
            'email',
            'full_name',
            'phone',
            'status',
            'email_verified_at',
            'created_at',
            'updated_at',
          ]);
        if (status === 'LOCKED') {
          await revokeAllUserSessionsInTrx(trx, userId, now, {
            bumpSecurityVersion: true,
            invalidateBrowserBindings: true,
          });
        }
        return formatUserProfile(updated, currentRoles);
      });
    },

    async replaceUserRoles({ userId, roles, now = new Date() }) {
      if (!Array.isArray(roles) || roles.length === 0 || new Set(roles).size !== roles.length) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Roles must be a non-empty list of unique roles',
        );
      }
      return database.transaction(async (trx) => {
        await lockAdminRoleGuard(trx);
        const userRow = await trx('users')
          .where({ id: userId })
          .forUpdate()
          .first('id', 'status', 'password_hash');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }

        // CR-09: never promote a passwordless account to staff/manager/admin.
        assertPrivilegedPromotionHasLocalPassword(roles, userRow.password_hash);

        const currentRoles = await readUserRoles(trx, userId);
        const removingAdmin = currentRoles.includes('admin') && !roles.includes('admin');
        if (removingAdmin && userRow.status === 'ACTIVE') {
          await assertNotLastActiveAdmin(trx, userId);
        }

        const roleCatalog = await trx('roles').whereIn('code', roles).select('id', 'code');
        const idByCode = new Map(roleCatalog.map((r) => [r.code, r.id]));
        if (idByCode.size !== roles.length) {
          throw new AppError(422, 'REFERENCE_INVALID', 'One or more role codes do not exist');
        }

        await trx('user_roles').where({ user_id: userId }).del();
        await trx('user_roles').insert(
          roles.map((code) => ({
            user_id: userId,
            role_id: idByCode.get(code),
          })),
        );
        await revokeAllUserSessionsInTrx(trx, userId, now, {
          bumpSecurityVersion: true,
          invalidateBrowserBindings: true,
        });

        const nextRoles = await readUserRoles(trx, userId);
        return { userId, roles: nextRoles };
      });
    },

    async listUserClusterAssignments(userId) {
      const userExists = await database('users').where({ id: userId }).first('id');
      if (!userExists) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
      }
      const rows = await database('user_cluster_assignments')
        .where({ user_id: userId })
        .select('cluster_id', 'assignment_role', 'active')
        .orderBy('cluster_id', 'asc')
        .orderBy('assignment_role', 'asc');
      return {
        items: rows.map((r) => ({
          clusterId: r.cluster_id,
          assignmentRole: r.assignment_role,
          active: r.active,
        })),
      };
    },

    async replaceUserClusterAssignments({ userId, assignments, now = new Date() }) {
      if (!Array.isArray(assignments)) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Assignments must be an array');
      }
      const seenAssignmentKeys = new Set();
      for (const item of assignments) {
        const pairKey = `${item?.clusterId}:${item?.assignmentRole}`;
        if (seenAssignmentKeys.has(pairKey)) {
          throw new AppError(422, 'VALIDATION_ERROR', 'Duplicate cluster and role assignment');
        }
        seenAssignmentKeys.add(pairKey);
      }
      return database.transaction(async (trx) => {
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('id');
        if (!userRow) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'User not found');
        }

        const roles = await readUserRoles(trx, userId);
        for (const item of assignments) {
          if (!roles.includes(item.assignmentRole)) {
            throw new AppError(
              409,
              'ROLE_ASSIGNMENT_MISMATCH',
              'User does not hold the assigned cluster role',
            );
          }
        }

        const clusterIds = [...new Set(assignments.map((a) => a.clusterId))];
        if (clusterIds.length > 0) {
          const foundClusters = await trx('cinema_clusters').whereIn('id', clusterIds).select('id');
          if (foundClusters.length !== clusterIds.length) {
            throw new AppError(422, 'REFERENCE_INVALID', 'One or more clusters do not exist');
          }
        }

        // Deactivate existing assignments rather than hard DELETE so runtime operates within `RIU` (SELECT/INSERT/UPDATE) ACLs.
        await trx('user_cluster_assignments')
          .where({ user_id: userId, active: true })
          .update({ active: false });
        if (assignments.length > 0) {
          await trx('user_cluster_assignments')
            .insert(
              assignments.map((a) => ({
                id: randomUUID(),
                user_id: userId,
                cluster_id: a.clusterId,
                assignment_role: a.assignmentRole,
                active: a.active,
              })),
            )
            .onConflict(['user_id', 'cluster_id', 'assignment_role'])
            .merge(['active']);
        }
        await revokeAllUserSessionsInTrx(trx, userId, now, {
          bumpSecurityVersion: true,
          invalidateBrowserBindings: true,
        });

        const nextRows = await trx('user_cluster_assignments')
          .where({ user_id: userId })
          .select('cluster_id', 'assignment_role', 'active')
          .orderBy('cluster_id', 'asc')
          .orderBy('assignment_role', 'asc');
        return {
          items: nextRows.map((r) => ({
            clusterId: r.cluster_id,
            assignmentRole: r.assignment_role,
            active: r.active,
          })),
        };
      });
    },

    /**
     * Explicit single-family / user revoke-all helper respecting unified lock order.
     */
    async revokeAllUserSessions({ userId, now = new Date() }) {
      return database.transaction(async (trx) => {
        const userRow = await trx('users').where({ id: userId }).forUpdate().first('id');
        if (!userRow) return 0;
        return revokeAllUserSessionsInTrx(trx, userId, now, {
          bumpSecurityVersion: true,
          invalidateBrowserBindings: true,
        });
      });
    },
  });
}
