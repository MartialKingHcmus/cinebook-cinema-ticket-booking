import { randomUUID } from 'node:crypto';
import { AppError } from '@cinebook/contracts/http-errors';
import { revokeAllUserSessionsInTrx } from './auth.repository.js';
import {
  OIDC_SAFE_DIAGNOSTIC_CODES,
  computeFinishTicketExpiry,
  computeTransactionExpiry,
  evaluatePolicySnapshot,
  readPolicyWithSharedLock,
  sha256Hex,
  timingSafeHexEqual,
} from './oidc-security.js';

const BROWSER_EPOCH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CLAIM_TTL_MS = 15_000;
const LINK_REAUTH_MAX_AGE_MS = 300_000;

async function readUserRoles(trx, userId) {
  const rows = await trx('user_roles')
    .join('roles', 'user_roles.role_id', 'roles.id')
    .where('user_roles.user_id', userId)
    .select('roles.code')
    .orderBy('roles.code', 'asc');
  return rows.map((r) => String(r.code).toLowerCase());
}

function isPureCustomer(roles) {
  return Array.isArray(roles) && roles.length === 1 && roles[0] === 'customer';
}

function toMs(val) {
  return val instanceof Date ? val.getTime() : new Date(val).getTime();
}

function deriveCustomerFullNameFromEmail(email) {
  const localPart = typeof email === 'string' ? email.split('@')[0] : '';
  const plusIndex = localPart.indexOf('+');
  const basePart = plusIndex > 0 ? localPart.slice(0, plusIndex) : localPart;
  const normalized = basePart
    .replace(/[._-]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => {
      const [first, ...rest] = [...word];
      return first ? first.toUpperCase() + rest.join('').toLowerCase() : '';
    })
    .join(' ');
  const truncated = [...normalized].slice(0, 120).join('').trim();
  if (truncated.length >= 2) {
    return truncated;
  }
  return 'Cinebook Member';
}

async function markCompleteTerminal(trx, txId, { phase, reason, status, code, message }) {
  await trx('oidc_transactions').where({ id: txId }).update({ phase, terminal_reason: reason });
  return { outcome: 'TERMINAL_ERROR', status, code, message };
}

export function createOidcRepository(database) {
  if (!database) {
    throw new TypeError('createOidcRepository requires a database handle');
  }

  return Object.freeze({
    async readCapabilities(envFlags, { lockTimeoutMs } = {}) {
      if (!envFlags?.enabled) {
        return Object.freeze({ enabled: false, signupEnabled: false, linkingEnabled: false });
      }
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx, { lockTimeoutMs });
        const evaluated = evaluatePolicySnapshot(policyRow, envFlags);
        return Object.freeze({
          enabled: evaluated.enabled,
          signupEnabled: evaluated.signupEnabled,
          linkingEnabled: evaluated.linkingEnabled,
        });
      });
    },

    async bindBrowser({
      envFlags,
      bindingHash,
      currentFamilyId = null,
      userId = null,
      now = new Date(),
    }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);
        if (!policy.enabled) {
          throw new AppError(
            404,
            OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
            'Google sign-in is disabled',
          );
        }

        const nextExpiry = new Date(now.getTime() + BROWSER_EPOCH_TTL_MS);

        if (currentFamilyId && userId) {
          await trx('users').where({ id: userId }).forUpdate().first('id');
          let epochRow = await trx('oidc_browser_epochs')
            .where({ binding_hash: bindingHash })
            .forUpdate()
            .first('binding_hash', 'epoch', 'current_family_id');
          if (!epochRow) {
            const [inserted] = await trx('oidc_browser_epochs')
              .insert({
                binding_hash: bindingHash,
                epoch: 0,
                current_family_id: null,
                expires_at: nextExpiry,
                updated_at: now,
              })
              .onConflict('binding_hash')
              .ignore()
              .returning(['binding_hash', 'epoch', 'current_family_id']);
            epochRow =
              inserted ??
              (await trx('oidc_browser_epochs')
                .where({ binding_hash: bindingHash })
                .forUpdate()
                .first('binding_hash', 'epoch', 'current_family_id'));
          }

          const familyRow = await trx('refresh_token_families')
            .where({ id: currentFamilyId, user_id: userId })
            .forUpdate()
            .first(
              'id',
              'user_id',
              'revoked_at',
              'reuse_detected_at',
              'browser_binding_hash',
              'issued_epoch',
            );
          if (!familyRow || familyRow.revoked_at !== null || familyRow.reuse_detected_at !== null) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Session cannot be bound; sign in again',
            );
          }
          if (
            familyRow.browser_binding_hash !== null &&
            !timingSafeHexEqual(familyRow.browser_binding_hash, bindingHash)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Session is already bound to another browser',
            );
          }
          if (
            epochRow.current_family_id &&
            String(epochRow.current_family_id) !== String(familyRow.id)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Browser binding already attached to another session',
            );
          }

          const targetEpoch =
            familyRow.issued_epoch !== null
              ? Number(familyRow.issued_epoch)
              : Number(epochRow.epoch);
          await trx('oidc_browser_epochs').where({ binding_hash: bindingHash }).update({
            epoch: targetEpoch,
            current_family_id: familyRow.id,
            expires_at: nextExpiry,
            updated_at: now,
          });
          if (familyRow.browser_binding_hash === null) {
            await trx('refresh_token_families').where({ id: familyRow.id }).update({
              browser_binding_hash: bindingHash,
              issued_epoch: targetEpoch,
            });
          }
          return { bound: true, epoch: targetEpoch };
        }

        // Anonymous BIND: create row if missing, never reset an existing epoch.
        await trx('oidc_browser_epochs')
          .insert({
            binding_hash: bindingHash,
            epoch: 0,
            current_family_id: null,
            expires_at: nextExpiry,
            updated_at: now,
          })
          .onConflict('binding_hash')
          .ignore();
        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: bindingHash })
          .forUpdate()
          .first('epoch');
        await trx('oidc_browser_epochs')
          .where({ binding_hash: bindingHash })
          .update({ expires_at: nextExpiry, updated_at: now });
        return { bound: true, epoch: Number(epochRow.epoch) };
      });
    },

    async openTransaction({
      envFlags,
      intent,
      returnKey,
      bindingHash,
      userId = null,
      sessionId = null,
      verifiedPasswordHashDigest = null,
      stateHash,
      nonceHash,
      txCookieHash,
      sealVerifier,
      now = new Date(),
    }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);
        if (!policy.enabled) {
          throw new AppError(
            404,
            OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
            'Google sign-in is disabled',
          );
        }
        if (intent === 'LINK' && !policy.linkingEnabled) {
          throw new AppError(
            403,
            OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            'Google account linking is not enabled',
          );
        }

        let expectedSecurityVersion = null;
        if (intent === 'LINK') {
          const userRow = await trx('users')
            .where({ id: userId })
            .forUpdate()
            .first('id', 'status', 'email_verified_at', 'password_hash', 'security_version');
          if (!userRow || userRow.status !== 'ACTIVE' || !userRow.email_verified_at) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Account is not eligible',
            );
          }
          if (userRow.password_hash === null) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Local password is required before linking',
            );
          }
          // Close TOCTOU window between pre-lock bcrypt.compare and users FOR UPDATE (covers legacy security_version=NULL).
          if (
            typeof verifiedPasswordHashDigest !== 'string' ||
            !timingSafeHexEqual(sha256Hex(userRow.password_hash), verifiedPasswordHashDigest)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Password changed concurrently; restart linking',
            );
          }
          const roles = await readUserRoles(trx, userId);
          if (!isPureCustomer(roles)) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Only customer accounts can link Google sign-in',
            );
          }
          expectedSecurityVersion = Number(userRow.security_version);
        }

        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: bindingHash })
          .forUpdate()
          .first('binding_hash', 'epoch', 'current_family_id');
        if (!epochRow) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Browser binding is required before starting Google sign-in',
          );
        }

        // Cancel any previous non-terminal tx on this browser binding in deterministic ID order.
        const priorTxs = await trx('oidc_transactions')
          .where({ binding_hash: bindingHash })
          .whereIn('phase', ['OPEN', 'EXCHANGING', 'READY'])
          .orderBy('id', 'asc')
          .forUpdate()
          .select('id');
        if (priorTxs.length > 0) {
          await trx('oidc_transactions')
            .whereIn(
              'id',
              priorTxs.map((r) => r.id),
            )
            .update({ phase: 'CANCELLED', terminal_reason: 'SUPERSEDED' });
        }

        if (intent === 'LINK') {
          const familyRow = await trx('refresh_token_families')
            .where({ id: sessionId, user_id: userId })
            .forUpdate()
            .first(
              'id',
              'revoked_at',
              'reuse_detected_at',
              'security_version',
              'browser_binding_hash',
              'issued_epoch',
            );
          if (!familyRow || familyRow.revoked_at !== null || familyRow.reuse_detected_at !== null) {
            throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
          }
          if (
            familyRow.security_version !== null &&
            Number(familyRow.security_version) !== expectedSecurityVersion
          ) {
            throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
          }
          if (
            familyRow.browser_binding_hash === null ||
            !timingSafeHexEqual(familyRow.browser_binding_hash, bindingHash) ||
            Number(familyRow.issued_epoch) !== Number(epochRow.epoch) ||
            String(epochRow.current_family_id) !== String(familyRow.id)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Session binding mismatch; bind session before linking',
            );
          }
        }

        const txId = randomUUID();
        const expectedEpoch = Number(epochRow.epoch);
        const expiresAt = computeTransactionExpiry(now.getTime());
        const sealed = sealVerifier({
          txId,
          intent,
          bindingHash,
          expectedEpoch,
          configVersion: policy.configVersion,
        });

        await trx('oidc_transactions').insert({
          id: txId,
          binding_hash: bindingHash,
          intent,
          phase: 'OPEN',
          return_key: intent === 'LINK' ? 'PROFILE' : returnKey,
          config_version: policy.configVersion,
          expected_epoch: expectedEpoch,
          expected_security_version: expectedSecurityVersion,
          expected_sid: intent === 'LINK' ? sessionId : null,
          link_user_id: intent === 'LINK' ? userId : null,
          reauthenticated_at: intent === 'LINK' ? now : null,
          state_hash: stateHash,
          nonce_hash: nonceHash,
          tx_cookie_hash: txCookieHash,
          verifier_ciphertext: sealed.ciphertext,
          aead_key_version: sealed.keyVersion,
          created_at: now,
          expires_at: expiresAt,
        });

        return {
          txId,
          expectedEpoch,
          configVersion: policy.configVersion,
          expiresAt,
        };
      });
    },

    async claimForExchange({ envFlags, stateHash, bindingHash, txCookieHash, now = new Date() }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);
        if (!policy.enabled) {
          throw new AppError(
            404,
            OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
            'Google sign-in is disabled',
          );
        }

        // Unlocked lookup to preserve canonical lock order.
        const lookup = await trx('oidc_transactions')
          .where({ state_hash: stateHash })
          .first('id', 'binding_hash', 'link_user_id');
        if (!lookup) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Authentication transaction not found or expired',
          );
        }

        if (lookup.link_user_id) {
          await trx('users').where({ id: lookup.link_user_id }).forUpdate().first('id');
        }
        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: lookup.binding_hash })
          .forUpdate()
          .first('binding_hash', 'epoch');
        const tx = await trx('oidc_transactions').where({ id: lookup.id }).forUpdate().first('*');

        if (
          !tx ||
          !epochRow ||
          !timingSafeHexEqual(tx.binding_hash, bindingHash) ||
          !timingSafeHexEqual(tx.tx_cookie_hash, txCookieHash) ||
          tx.phase !== 'OPEN' ||
          Number(tx.expected_epoch) !== Number(epochRow.epoch) ||
          Number(tx.config_version) !== policy.configVersion ||
          now.getTime() >= toMs(tx.expires_at)
        ) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Authentication transaction is invalid or expired',
          );
        }

        if (tx.intent === 'LINK' && !policy.linkingEnabled) {
          throw new AppError(
            403,
            OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            'Google account linking is not enabled',
          );
        }

        const claimId = randomUUID();
        const claimExpiresAt = new Date(
          Math.min(now.getTime() + CLAIM_TTL_MS, toMs(tx.expires_at)),
        );
        await trx('oidc_transactions').where({ id: tx.id }).update({
          phase: 'EXCHANGING',
          claim_id: claimId,
          claim_expires_at: claimExpiresAt,
        });

        return {
          txId: tx.id,
          claimId,
          intent: tx.intent,
          bindingHash: tx.binding_hash,
          expectedEpoch: Number(tx.expected_epoch),
          configVersion: Number(tx.config_version),
          stateHash: tx.state_hash,
          nonceHash: tx.nonce_hash,
          verifierCiphertext: tx.verifier_ciphertext,
          aeadKeyVersion: tx.aead_key_version,
          expiresAt: tx.expires_at,
        };
      });
    },

    async recordBoundProviderOutcome({
      envFlags,
      stateHash,
      bindingHash,
      txCookieHash,
      outcomePhase,
      terminalReason,
      finishHash,
      now = new Date(),
    }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);
        if (!policy.enabled) {
          throw new AppError(
            404,
            OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
            'Google sign-in is disabled',
          );
        }

        const lookup = await trx('oidc_transactions')
          .where({ state_hash: stateHash })
          .first('id', 'binding_hash', 'link_user_id');
        if (!lookup) {
          throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid callback');
        }
        if (lookup.link_user_id) {
          await trx('users').where({ id: lookup.link_user_id }).forUpdate().first('id');
        }
        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: lookup.binding_hash })
          .forUpdate()
          .first('epoch');
        const tx = await trx('oidc_transactions').where({ id: lookup.id }).forUpdate().first('*');
        if (
          !tx ||
          !epochRow ||
          !timingSafeHexEqual(tx.binding_hash, bindingHash) ||
          !timingSafeHexEqual(tx.tx_cookie_hash, txCookieHash) ||
          tx.phase !== 'OPEN' ||
          Number(tx.expected_epoch) !== Number(epochRow.epoch) ||
          now.getTime() >= toMs(tx.expires_at)
        ) {
          throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid callback');
        }
        if (Number(tx.config_version) !== policy.configVersion) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
            'Authentication configuration changed',
          );
        }

        const finishExpiresAt = computeFinishTicketExpiry(now.getTime(), tx.expires_at);
        await trx('oidc_transactions').where({ id: tx.id }).update({
          phase: outcomePhase,
          terminal_reason: terminalReason,
          finish_hash: finishHash,
          confirmation_id: randomUUID(),
          finish_expires_at: finishExpiresAt,
        });
        return { outcomePhase, finishExpiresAt };
      });
    },

    async recordExchangeFailure({ txId, claimId, terminalReason = 'PROVIDER_EXCHANGE_FAILED' }) {
      return database.transaction(async (trx) => {
        const lookup = await trx('oidc_transactions')
          .where({ id: txId })
          .first('id', 'binding_hash', 'link_user_id');
        if (!lookup) return { updated: false };
        if (lookup.link_user_id) {
          await trx('users').where({ id: lookup.link_user_id }).forUpdate().first('id');
        }
        await trx('oidc_browser_epochs')
          .where({ binding_hash: lookup.binding_hash })
          .forUpdate()
          .first('binding_hash');
        const tx = await trx('oidc_transactions')
          .where({ id: lookup.id })
          .forUpdate()
          .first('phase', 'claim_id');
        if (!tx || tx.phase !== 'EXCHANGING' || String(tx.claim_id) !== String(claimId)) {
          return { updated: false };
        }
        await trx('oidc_transactions')
          .where({ id: tx.id ?? lookup.id })
          .update({ phase: 'FAILED', terminal_reason: terminalReason });
        return { updated: true };
      });
    },

    async finalizeReady({
      envFlags,
      txId,
      claimId,
      identity,
      confirmationId,
      finishHash,
      sealClaims,
      now = new Date(),
    }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);

        const lookup = await trx('oidc_transactions')
          .where({ id: txId })
          .first('id', 'binding_hash', 'link_user_id', 'intent');
        if (!lookup) {
          return {
            outcome: 'NOT_FOUND',
            status: 400,
            code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          };
        }

        let candidateUserId = lookup.link_user_id;
        if (lookup.intent === 'LOGIN') {
          const identityLookup = await trx('user_external_identities')
            .where({ provider: 'google', subject: identity.subject })
            .first('user_id');
          candidateUserId = identityLookup?.user_id ?? null;
          if (!candidateUserId && policy.signupEnabled) {
            const emailUserLookup = await trx('users')
              .whereRaw('lower(btrim(email)) = ?', [identity.email])
              .first('id');
            candidateUserId = emailUserLookup?.id ?? null;
          }
        }

        let userRow = null;
        if (candidateUserId) {
          userRow = await trx('users')
            .where({ id: candidateUserId })
            .forUpdate()
            .first(
              'id',
              'email',
              'status',
              'email_verified_at',
              'password_hash',
              'security_version',
            );
        }
        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: lookup.binding_hash })
          .forUpdate()
          .first('binding_hash', 'epoch', 'current_family_id');
        const tx = await trx('oidc_transactions').where({ id: lookup.id }).forUpdate().first('*');

        if (!tx || !epochRow) {
          return {
            outcome: 'NOT_FOUND',
            status: 400,
            code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          };
        }

        // Never resurrect cancelled/expired/consumed/failed transactions on late provider responses.
        if (tx.phase !== 'EXCHANGING' || String(tx.claim_id) !== String(claimId)) {
          return {
            outcome: 'REJECTED_LATE',
            status: 409,
            code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          };
        }

        const failTerminal = async (phase, reason, status, code) => {
          const canIssueReceipt = now.getTime() < toMs(tx.expires_at);
          const finishExpiresAt = canIssueReceipt
            ? computeFinishTicketExpiry(now.getTime(), tx.expires_at)
            : null;
          await trx('oidc_transactions')
            .where({ id: tx.id })
            .update({
              phase,
              terminal_reason: reason,
              ...(canIssueReceipt
                ? {
                    finish_hash: finishHash,
                    confirmation_id: confirmationId,
                    finish_expires_at: finishExpiresAt,
                  }
                : {}),
            });
          return { outcome: 'TERMINAL', phase, status, code, finishExpiresAt };
        };

        if (now.getTime() >= toMs(tx.expires_at) || now.getTime() >= toMs(tx.claim_expires_at)) {
          return failTerminal(
            'EXPIRED',
            'EXPIRED_DURING_EXCHANGE',
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.EXPIRED,
          );
        }
        if (
          !policy.enabled ||
          (tx.intent === 'LINK' && !policy.linkingEnabled) ||
          policy.configVersion !== Number(tx.config_version)
        ) {
          return failTerminal(
            'FAILED',
            'POLICY_CHANGED_DURING_EXCHANGE',
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
          );
        }
        if (Number(epochRow.epoch) !== Number(tx.expected_epoch)) {
          return failTerminal(
            'CANCELLED',
            'EPOCH_CHANGED_DURING_EXCHANGE',
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          );
        }

        let step;
        let claimsPayload;

        if (tx.intent === 'LOGIN') {
          const mapped = await trx('user_external_identities')
            .where({ provider: 'google', subject: identity.subject })
            .forUpdate()
            .first('id', 'user_id');
          if (!mapped) {
            if (!policy.signupEnabled) {
              return failTerminal(
                'FAILED',
                'IDENTITY_NOT_LINKED',
                403,
                OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              );
            }
            if (!identity.emailVerified || !identity.emailAuthoritative) {
              return failTerminal(
                'FAILED',
                'EMAIL_NOT_AUTHORITATIVE',
                403,
                OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              );
            }
            // No auto-link by email: existing password/registered account must sign in locally and link.
            // Plain read if !userRow avoids acquiring a late `users` row lock after epochs/tx.
            const existingEmailUser =
              userRow ??
              (await trx('users')
                .whereRaw('lower(btrim(email)) = ?', [identity.email])
                .first('id'));
            if (existingEmailUser) {
              return failTerminal(
                'FAILED',
                'EMAIL_ALREADY_REGISTERED_UNLINKED',
                403,
                OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              );
            }
            step = 'CREATE';
            claimsPayload = {
              v: 1,
              sub: identity.subject,
              email: identity.email,
              createCustomer: true,
            };
          } else {
            if (!userRow || String(mapped.user_id) !== String(userRow.id)) {
              return failTerminal(
                'CANCELLED',
                'IDENTITY_CHANGED_DURING_EXCHANGE',
                409,
                OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              );
            }
            const roles = await readUserRoles(trx, userRow.id);
            if (
              userRow.status !== 'ACTIVE' ||
              !userRow.email_verified_at ||
              !isPureCustomer(roles)
            ) {
              return failTerminal(
                'FAILED',
                'ACCOUNT_NOT_ELIGIBLE',
                403,
                OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              );
            }
            step = 'SIGN_IN';
            claimsPayload = {
              v: 1,
              sub: identity.subject,
              email: identity.email,
              mappedUserId: userRow.id,
              sv: Number(userRow.security_version),
            };
          }
        } else {
          // LINK: authoritative verified Google email must match verified local email; pure Customer with password.
          if (!identity.emailVerified || !identity.emailAuthoritative) {
            return failTerminal(
              'FAILED',
              'EMAIL_NOT_AUTHORITATIVE',
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            );
          }
          if (
            !userRow ||
            userRow.status !== 'ACTIVE' ||
            !userRow.email_verified_at ||
            userRow.password_hash === null
          ) {
            return failTerminal(
              'FAILED',
              'ACCOUNT_NOT_ELIGIBLE',
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            );
          }
          if (Number(userRow.security_version) !== Number(tx.expected_security_version)) {
            return failTerminal(
              'CANCELLED',
              'SECURITY_VERSION_CHANGED',
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            );
          }
          const roles = await readUserRoles(trx, userRow.id);
          if (!isPureCustomer(roles)) {
            return failTerminal(
              'FAILED',
              'ACCOUNT_NOT_ELIGIBLE',
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            );
          }
          if (String(userRow.email).trim().toLowerCase() !== identity.email) {
            return failTerminal(
              'FAILED',
              'EMAIL_MISMATCH',
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            );
          }
          const existingConflict = await trx('user_external_identities')
            .where({ provider: 'google', subject: identity.subject })
            .orWhere({ user_id: userRow.id, provider: 'google' })
            .first('id');
          if (existingConflict) {
            return failTerminal(
              'FAILED',
              'IDENTITY_ALREADY_BOUND',
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            );
          }
          step = 'CONFIRM_LINK';
          claimsPayload = {
            v: 1,
            sub: identity.subject,
            email: identity.email,
            mappedUserId: userRow.id,
            sv: Number(userRow.security_version),
          };
        }

        const sealedClaims = sealClaims(claimsPayload, {
          txId: tx.id,
          intent: tx.intent,
          bindingHash: tx.binding_hash,
          expectedEpoch: Number(tx.expected_epoch),
          configVersion: Number(tx.config_version),
        });
        const finishExpiresAt = computeFinishTicketExpiry(now.getTime(), tx.expires_at);

        await trx('oidc_transactions').where({ id: tx.id }).update({
          phase: 'READY',
          step,
          finish_hash: finishHash,
          confirmation_id: confirmationId,
          finish_expires_at: finishExpiresAt,
          verifier_ciphertext: null,
          claim_id: null,
          claim_expires_at: null,
          claims_ciphertext: sealedClaims.ciphertext,
          aead_key_version: sealedClaims.keyVersion,
        });

        return { outcome: 'READY', step, finishExpiresAt };
      });
    },

    async previewTransaction({
      envFlags,
      bindingHash,
      txCookieHash,
      finishHash,
      sessionUserId = null,
      sessionId = null,
      unsealClaims,
      now = new Date(),
    }) {
      return database.transaction(async (trx) => {
        const policyRow = await readPolicyWithSharedLock(trx);
        const policy = evaluatePolicySnapshot(policyRow, envFlags);
        if (!policy.enabled) {
          throw new AppError(
            404,
            OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
            'Google sign-in is disabled',
          );
        }

        const tx = await trx('oidc_transactions').where({ finish_hash: finishHash }).first('*');
        if (
          !tx ||
          !timingSafeHexEqual(tx.binding_hash, bindingHash) ||
          !timingSafeHexEqual(tx.tx_cookie_hash, txCookieHash)
        ) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Invalid preview ticket',
          );
        }

        if (tx.phase === 'CANCELLED') {
          return { step: 'CANCELLED' };
        }
        if (tx.phase === 'FAILED') {
          throw new AppError(
            403,
            OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            'Google authentication could not be completed. Use email and password sign-in.',
          );
        }
        if (
          tx.phase === 'EXPIRED' ||
          !tx.finish_expires_at ||
          now.getTime() >= toMs(tx.finish_expires_at) ||
          now.getTime() >= toMs(tx.expires_at)
        ) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Authentication ticket expired',
          );
        }
        if (tx.phase !== 'READY') {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Authentication ticket is not ready',
          );
        }

        const epochRow = await trx('oidc_browser_epochs')
          .where({ binding_hash: bindingHash })
          .first('epoch');
        if (!epochRow || Number(epochRow.epoch) !== Number(tx.expected_epoch)) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Session changed; restart sign-in',
          );
        }
        if (policy.configVersion !== Number(tx.config_version)) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Authentication policy changed',
          );
        }
        if (tx.step === 'CREATE' && !policy.signupEnabled) {
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
            'Google signup policy changed; restart sign-in',
          );
        }

        if (tx.intent === 'LINK') {
          if (!policy.linkingEnabled) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Google linking is disabled',
            );
          }
          if (!sessionUserId || !sessionId) {
            throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
          }
          if (
            String(sessionUserId) !== String(tx.link_user_id) ||
            String(sessionId) !== String(tx.expected_sid)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Account changed; restart linking',
            );
          }
        }

        const claims = unsealClaims(
          { keyVersion: tx.aead_key_version, ciphertext: tx.claims_ciphertext },
          {
            txId: tx.id,
            intent: tx.intent,
            bindingHash: tx.binding_hash,
            expectedEpoch: Number(tx.expected_epoch),
            configVersion: Number(tx.config_version),
          },
        );
        const remainingSeconds = Math.max(
          1,
          Math.min(90, Math.floor((toMs(tx.finish_expires_at) - now.getTime()) / 1000)),
        );
        return {
          step: tx.step,
          confirmationId: tx.confirmation_id,
          email: claims.email,
          returnKey: tx.return_key,
          expiresIn: remainingSeconds,
        };
      });
    },

    async completeTransaction({
      envFlags,
      bindingHash,
      txCookieHash,
      finishHash,
      confirmationId,
      sessionUserId = null,
      sessionId = null,
      nextRefreshTokenHash,
      refreshExpiresAt,
      unsealClaims,
      authRepository,
      now = new Date(),
    }) {
      let createTxIdForRace = null;
      try {
        const txResult = await database.transaction(async (trx) => {
          const policyRow = await readPolicyWithSharedLock(trx);
          const policy = evaluatePolicySnapshot(policyRow, envFlags);
          if (!policy.enabled) {
            throw new AppError(
              404,
              OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED,
              'Google sign-in is disabled',
            );
          }

          // Unlocked lookup to resolve userId before locking in canonical order.
          const lookup = await trx('oidc_transactions')
            .where({ finish_hash: finishHash })
            .first('*');
          if (!lookup) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Invalid completion ticket',
            );
          }
          if (
            !timingSafeHexEqual(lookup.binding_hash, bindingHash) ||
            !timingSafeHexEqual(lookup.tx_cookie_hash, txCookieHash)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Browser binding mismatch',
            );
          }
          if (lookup.phase !== 'READY') {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Transaction cannot be completed or was already used',
            );
          }

          const claims = unsealClaims(
            { keyVersion: lookup.aead_key_version, ciphertext: lookup.claims_ciphertext },
            {
              txId: lookup.id,
              intent: lookup.intent,
              bindingHash: lookup.binding_hash,
              expectedEpoch: Number(lookup.expected_epoch),
              configVersion: Number(lookup.config_version),
            },
          );
          const isCreateCustomer = lookup.intent === 'LOGIN' && lookup.step === 'CREATE';
          if (isCreateCustomer) {
            createTxIdForRace = lookup.id;
            if (
              claims?.createCustomer !== true ||
              lookup.link_user_id ||
              typeof claims.sub !== 'string' ||
              claims.sub.length === 0 ||
              typeof claims.email !== 'string' ||
              claims.email.length === 0
            ) {
              throw new AppError(
                409,
                OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
                'Invalid proof claims',
              );
            }
          } else if (
            !claims?.mappedUserId ||
            (lookup.link_user_id && String(claims.mappedUserId) !== String(lookup.link_user_id))
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Invalid proof claims',
            );
          }

          // Canonical lock order: users -> oidc_browser_epochs -> oidc_transactions -> identities -> families -> tokens.
          let userIdToLock = isCreateCustomer ? null : claims.mappedUserId;
          if (isCreateCustomer) {
            const existingEmailLookup = await trx('users')
              .whereRaw('lower(btrim(email)) = ?', [claims.email])
              .first('id');
            userIdToLock = existingEmailLookup?.id ?? null;
          }
          const userRow = userIdToLock
            ? await trx('users')
                .where({ id: userIdToLock })
                .forUpdate()
                .first(
                  'id',
                  'email',
                  'full_name',
                  'status',
                  'email_verified_at',
                  'password_hash',
                  'security_version',
                )
            : null;
          const epochRow = await trx('oidc_browser_epochs')
            .where({ binding_hash: lookup.binding_hash })
            .forUpdate()
            .first('binding_hash', 'epoch', 'current_family_id');
          const tx = await trx('oidc_transactions').where({ id: lookup.id }).forUpdate().first('*');

          if (!epochRow || !tx || tx.phase !== 'READY' || (!isCreateCustomer && !userRow)) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Transaction cannot be completed',
            );
          }
          if (
            !timingSafeHexEqual(tx.binding_hash, bindingHash) ||
            !timingSafeHexEqual(tx.tx_cookie_hash, txCookieHash)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Browser binding mismatch',
            );
          }
          if (String(tx.confirmation_id) !== String(confirmationId)) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Confirmation ID mismatch',
            );
          }
          if (
            !tx.finish_expires_at ||
            now.getTime() >= toMs(tx.finish_expires_at) ||
            now.getTime() >= toMs(tx.expires_at)
          ) {
            return markCompleteTerminal(trx, tx.id, {
              phase: 'EXPIRED',
              reason: 'EXPIRED_AT_COMPLETE',
              status: 409,
              code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              message: 'Transaction expired',
            });
          }
          if (
            Number(epochRow.epoch) !== Number(tx.expected_epoch) ||
            policy.configVersion !== Number(tx.config_version)
          ) {
            return markCompleteTerminal(trx, tx.id, {
              phase: 'CANCELLED',
              reason: 'STATE_CHANGED_AT_COMPLETE',
              status: 409,
              code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              message: 'Session or policy changed',
            });
          }

          if (tx.step === 'CREATE') {
            if (!policy.signupEnabled) {
              return markCompleteTerminal(trx, tx.id, {
                phase: 'CANCELLED',
                reason: 'POLICY_DISABLED_AT_COMPLETE',
                status: 409,
                code: OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
                message: 'Google signup is disabled; restart sign-in',
              });
            }

            // Plain read if !userRow avoids taking a `users` lock after epochs/tx; concurrent inserts hit uq_users_email_normalized (23505).
            const conflictingEmailUser =
              userRow ??
              (await trx('users').whereRaw('lower(btrim(email)) = ?', [claims.email]).first('id'));
            if (conflictingEmailUser) {
              return markCompleteTerminal(trx, tx.id, {
                phase: 'FAILED',
                reason: 'EMAIL_ALREADY_REGISTERED_UNLINKED',
                status: 403,
                code: OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
                message:
                  'Email is already registered; sign in with email and password to link Google',
              });
            }

            const existingIdentity = await trx('user_external_identities')
              .where({ provider: 'google', subject: claims.sub })
              .forUpdate()
              .first('id');
            if (existingIdentity) {
              return markCompleteTerminal(trx, tx.id, {
                phase: 'CANCELLED',
                reason: 'IDENTITY_ALREADY_EXISTS_AT_COMPLETE',
                status: 409,
                code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
                message: 'Google account state changed; retry sign-in',
              });
            }

            const customerRole = await trx('roles').where({ code: 'customer' }).first('id');
            if (!customerRole) {
              throw new AppError(500, 'INTERNAL_ERROR', 'Customer role seed is missing');
            }

            const createdUserId = randomUUID();
            const fullName = deriveCustomerFullNameFromEmail(claims.email);
            const [createdUser] = await trx('users')
              .insert({
                id: createdUserId,
                email: claims.email,
                password_hash: null,
                full_name: fullName,
                phone: null,
                status: 'ACTIVE',
                email_verified_at: now,
                security_version: 0,
                created_at: now,
                updated_at: now,
              })
              .returning(['id', 'email', 'full_name', 'status', 'security_version']);

            await trx('user_roles').insert({
              user_id: createdUser.id,
              role_id: customerRole.id,
            });

            await trx('user_external_identities').insert({
              id: randomUUID(),
              user_id: createdUser.id,
              provider: 'google',
              subject: claims.sub,
              linked_at: now,
              last_login_at: now,
            });

            // Mark CONSUMED BEFORE createRefreshSession so cancelPendingOidcTransactionsInTrx skips this tx.
            await trx('oidc_transactions')
              .where({ id: tx.id })
              .update({ phase: 'CONSUMED', consumed_at: now });

            const session = await authRepository.createRefreshSession({
              userId: createdUser.id,
              tokenHash: nextRefreshTokenHash,
              expiresAt: refreshExpiresAt,
              now,
              authMethod: 'GOOGLE_OIDC',
              browserBindingHash: bindingHash,
              trx,
            });

            return {
              intent: 'LOGIN',
              familyId: session.familyId,
              user: {
                id: createdUser.id,
                email: createdUser.email,
                fullName: createdUser.full_name,
                status: createdUser.status,
                roles: ['customer'],
              },
            };
          }

          const roles = await readUserRoles(trx, userRow.id);
          if (
            userRow.status !== 'ACTIVE' ||
            !userRow.email_verified_at ||
            !isPureCustomer(roles) ||
            Number(userRow.security_version) !== Number(claims.sv)
          ) {
            return markCompleteTerminal(trx, tx.id, {
              phase: 'CANCELLED',
              reason: 'SECURITY_STATE_CHANGED',
              status: 409,
              code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              message: 'Account state changed',
            });
          }

          if (tx.intent === 'LOGIN') {
            const identityRow = await trx('user_external_identities')
              .where({ provider: 'google', subject: claims.sub, user_id: userRow.id })
              .forUpdate()
              .first('id');
            if (!identityRow) {
              return markCompleteTerminal(trx, tx.id, {
                phase: 'FAILED',
                reason: 'IDENTITY_MISSING_AT_COMPLETE',
                status: 403,
                code: OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
                message: 'Google account not linked',
              });
            }

            // Mark CONSUMED BEFORE createRefreshSession so cancelPendingOidcTransactionsInTrx skips this tx.
            await trx('user_external_identities')
              .where({ id: identityRow.id })
              .update({ last_login_at: now });
            await trx('oidc_transactions')
              .where({ id: tx.id })
              .update({ phase: 'CONSUMED', consumed_at: now });

            const session = await authRepository.createRefreshSession({
              userId: userRow.id,
              tokenHash: nextRefreshTokenHash,
              expiresAt: refreshExpiresAt,
              now,
              authMethod: 'GOOGLE_OIDC',
              browserBindingHash: bindingHash,
              trx,
            });

            return {
              intent: 'LOGIN',
              familyId: session.familyId,
              user: {
                id: userRow.id,
                email: userRow.email,
                fullName: userRow.full_name,
                status: userRow.status,
                roles,
              },
            };
          }

          // LINK completion
          if (!policy.linkingEnabled) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Google linking is disabled',
            );
          }
          if (!sessionUserId || !sessionId) {
            throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
          }
          if (
            String(sessionUserId) !== String(tx.link_user_id) ||
            String(sessionId) !== String(tx.expected_sid) ||
            Number(userRow.security_version) !== Number(tx.expected_security_version) ||
            userRow.password_hash === null
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Linking session changed',
            );
          }
          if (now.getTime() - toMs(tx.reauthenticated_at) > LINK_REAUTH_MAX_AGE_MS) {
            return markCompleteTerminal(trx, tx.id, {
              phase: 'EXPIRED',
              reason: 'REAUTH_WINDOW_EXPIRED',
              status: 409,
              code: OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              message: 'Reauthentication expired',
            });
          }

          const activeFamily = await trx('refresh_token_families')
            .where({ id: sessionId, user_id: userRow.id })
            .forUpdate()
            .first('id', 'revoked_at', 'reuse_detected_at', 'browser_binding_hash', 'issued_epoch');
          if (
            !activeFamily ||
            activeFamily.revoked_at !== null ||
            activeFamily.reuse_detected_at !== null ||
            !activeFamily.browser_binding_hash ||
            !timingSafeHexEqual(activeFamily.browser_binding_hash, bindingHash) ||
            Number(activeFamily.issued_epoch) !== Number(epochRow.epoch)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Linking session expired',
            );
          }

          try {
            await trx('user_external_identities').insert({
              id: randomUUID(),
              user_id: userRow.id,
              provider: 'google',
              subject: claims.sub,
              linked_at: now,
            });
          } catch (err) {
            if (err?.code === '23505') {
              throw new AppError(
                403,
                OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
                'Google identity is already linked',
              );
            }
            throw err;
          }

          await trx('oidc_transactions')
            .where({ id: tx.id })
            .update({ phase: 'CONSUMED', consumed_at: now });

          // Approved contract: successful LINK revokes all sessions, bumps security_version & epochs, requires reauthentication.
          await revokeAllUserSessionsInTrx(trx, userRow.id, now, {
            bumpSecurityVersion: true,
            invalidateBrowserBindings: true,
          });

          return { intent: 'LINK', linked: true, reauthenticate: true };
        });

        if (txResult?.outcome === 'TERMINAL_ERROR') {
          throw new AppError(txResult.status, txResult.code, txResult.message);
        }
        return txResult;
      } catch (err) {
        if (err?.code === '23505') {
          const constraint = String(err?.constraint ?? '').toLowerCase();
          const isEmailRace = constraint.includes('uq_users_email');
          if (createTxIdForRace && typeof database === 'function') {
            await Promise.resolve()
              .then(() =>
                database('oidc_transactions')
                  .where({ id: createTxIdForRace, phase: 'READY' })
                  .update({
                    phase: isEmailRace ? 'FAILED' : 'CANCELLED',
                    terminal_reason: isEmailRace
                      ? 'EMAIL_ALREADY_REGISTERED_UNLINKED'
                      : 'IDENTITY_ALREADY_EXISTS_AT_COMPLETE',
                  }),
              )
              .catch(() => {});
          }
          if (isEmailRace) {
            throw new AppError(
              403,
              OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
              'Email is already registered; sign in with email and password to link Google',
            );
          }
          throw new AppError(
            409,
            OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
            'Google account state changed; retry sign-in',
          );
        }
        throw err;
      }
    },

    async cancelTransaction({
      bindingHash,
      txCookieHash,
      finishHash = null,
      confirmationId = null,
      sessionUserId = null,
      sessionId = null,
    }) {
      return database.transaction(async (trx) => {
        // Prioritize the single active tx per binding (partial unique index uq_oidc_tx_active_per_binding)
        // so same-tick terminal rows never mask a live OPEN/EXCHANGING/READY transaction.
        let lookup = await trx('oidc_transactions')
          .where({ binding_hash: bindingHash })
          .whereIn('phase', ['OPEN', 'EXCHANGING', 'READY'])
          .first('id', 'link_user_id', 'phase');
        if (!lookup && confirmationId) {
          lookup = await trx('oidc_transactions')
            .where({ binding_hash: bindingHash, confirmation_id: confirmationId })
            .first('id', 'link_user_id', 'phase');
        }
        if (!lookup && finishHash) {
          lookup = await trx('oidc_transactions')
            .where({ binding_hash: bindingHash, finish_hash: finishHash })
            .first('id', 'link_user_id', 'phase');
        }
        if (!lookup) return { cancelled: false };

        if (lookup.link_user_id) {
          await trx('users').where({ id: lookup.link_user_id }).forUpdate().first('id');
        }
        await trx('oidc_browser_epochs')
          .where({ binding_hash: bindingHash })
          .forUpdate()
          .first('binding_hash');
        const tx = await trx('oidc_transactions').where({ id: lookup.id }).forUpdate().first('*');
        if (!tx || !timingSafeHexEqual(tx.tx_cookie_hash, txCookieHash)) {
          return { cancelled: false };
        }
        if (tx.phase === 'CONSUMED') {
          if (confirmationId && String(tx.confirmation_id) !== String(confirmationId)) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Confirmation ID mismatch',
            );
          }
          return { cancelled: false };
        }
        if (tx.phase === 'READY') {
          if (
            !confirmationId ||
            !finishHash ||
            String(tx.confirmation_id) !== String(confirmationId) ||
            !timingSafeHexEqual(tx.finish_hash, finishHash)
          ) {
            throw new AppError(
              409,
              OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
              'Confirmation proof required to cancel ready transaction',
            );
          }
          if (
            tx.intent === 'LINK' &&
            (!sessionUserId ||
              !sessionId ||
              String(sessionUserId) !== String(tx.link_user_id) ||
              String(sessionId) !== String(tx.expected_sid))
          ) {
            throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
          }
        }
        if (['OPEN', 'EXCHANGING', 'READY'].includes(tx.phase)) {
          await trx('oidc_transactions')
            .where({ id: tx.id })
            .update({ phase: 'CANCELLED', terminal_reason: 'USER_CANCELLED' });
          return { cancelled: true };
        }
        return { cancelled: false };
      });
    },
  });
}
