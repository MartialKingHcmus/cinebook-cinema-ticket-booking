import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { SignJWT } from 'jose';
import { AppError } from '@cinebook/contracts/http-errors';
import {
  OIDC_SAFE_DIAGNOSTIC_CODES,
  decryptOidcPayload,
  encryptOidcPayload,
  evaluatePolicySnapshot,
  generateOidcStartSecrets,
  generateOpaqueSecret,
  readPolicyWithSharedLock,
  sealVerifierBundle,
  sha256Hex,
  unsealVerifierBundle,
} from './oidc-security.js';
import { maskEmailForPreview } from './oidc.schemas.js';

/**
 * Shared CR-06 policy reader for Option 1 password-login browser binding.
 * Reads oidc_policy_versions under the canonical shared transaction advisory lock
 * inside the caller's transaction (first lock in UNIFIED_AUTH_LOCK_ORDER).
 */
export function createOidcBrowserBindingPolicy({ envFlags = resolveOidcEnvFlags() } = {}) {
  if (!envFlags?.enabled) return null;
  return Object.freeze({
    readEnabledInTrx: async (trx) => {
      const policyRow = await readPolicyWithSharedLock(trx);
      return evaluatePolicySnapshot(policyRow, envFlags).enabled;
    },
  });
}

export function resolveOidcEnvFlags(env = {}) {
  const enabled = env.GOOGLE_OIDC_ENABLED === 'true' || env.enabled === true;
  const linkingEnabled =
    enabled && (env.GOOGLE_OIDC_LINK_ENABLED === 'true' || env.linkingEnabled === true);
  const signupEnabled =
    enabled && (env.GOOGLE_OIDC_SIGNUP_ENABLED === 'true' || env.signupEnabled === true);
  return Object.freeze({
    enabled,
    signupEnabled,
    linkingEnabled,
  });
}

export function createOidcService({
  oidcRepository,
  authRepository,
  provider,
  keyring,
  envFlags = resolveOidcEnvFlags(),
  privateKey,
  keyId = 'auth-k1',
  issuer = 'cinebook-core',
  audience = 'cinebook-web',
  webOrigin,
  accessTtlSeconds = 900,
  refreshTtlSeconds = 7 * 24 * 60 * 60,
  clock = () => new Date(),
} = {}) {
  if (!oidcRepository || !authRepository) {
    throw new TypeError('createOidcService requires oidcRepository and authRepository');
  }
  if (!provider || !keyring) {
    throw new TypeError('createOidcService requires provider and keyring');
  }
  if (!privateKey || privateKey.type !== 'private' || privateKey.algorithm?.name !== 'Ed25519') {
    throw new TypeError('createOidcService requires an Ed25519 private CryptoKey');
  }
  if (typeof webOrigin !== 'string' || !webOrigin.trim()) {
    throw new TypeError('createOidcService requires canonical webOrigin');
  }

  async function mintAccessJwt({ user, familyId, now }) {
    const iat = Math.floor(now.getTime() / 1000);
    return new SignJWT({
      iss: issuer,
      aud: audience,
      sub: user.id,
      sid: familyId,
      jti: randomUUID(),
      roles: user.roles,
      iat,
      nbf: iat,
      exp: iat + accessTtlSeconds,
    })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: keyId })
      .sign(privateKey);
  }

  return Object.freeze({
    webOrigin,

    assertTrustedOrigin(originHeader) {
      if (typeof originHeader !== 'string' || originHeader.trim() !== webOrigin) {
        throw new AppError(403, 'OIDC_ORIGIN_REJECTED', 'Request origin is not permitted');
      }
    },

    async getCapabilities() {
      try {
        return await oidcRepository.readCapabilities(envFlags);
      } catch {
        // Fail closed: report all flags false if policy cannot be determined.
        return Object.freeze({ enabled: false, signupEnabled: false, linkingEnabled: false });
      }
    },

    async bindBrowser({ rawBrowserCookie = null, principal = null }) {
      const now = clock();
      const browserCookie =
        typeof rawBrowserCookie === 'string' && rawBrowserCookie.length >= 32
          ? rawBrowserCookie
          : generateOpaqueSecret(32);
      const bindingHash = sha256Hex(browserCookie);
      await oidcRepository.bindBrowser({
        envFlags,
        bindingHash,
        currentFamilyId: principal?.sessionId ?? null,
        userId: principal?.id ?? null,
        now,
      });
      return { bound: true, browserCookie };
    },

    async start({ intent, returnKey, currentPassword, rawBrowserCookie, principal = null }) {
      if (!envFlags.enabled) {
        throw new AppError(404, OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED, 'Google sign-in is disabled');
      }
      if (typeof rawBrowserCookie !== 'string' || rawBrowserCookie.length < 32) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Browser binding is required before starting Google sign-in',
        );
      }
      const bindingHash = sha256Hex(rawBrowserCookie);
      const now = clock();

      if (intent === 'LOGIN' && principal?.id) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Already signed in; sign out or switch account explicitly',
        );
      }

      let verifiedPasswordHashDigest = null;
      if (intent === 'LINK') {
        if (!envFlags.linkingEnabled) {
          throw new AppError(
            403,
            OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            'Google account linking is not enabled',
          );
        }
        if (!principal?.id || !principal?.sessionId) {
          throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
        }
        const pwRow = await authRepository.findPasswordHashById(principal.id);
        if (!pwRow || pwRow.status !== 'ACTIVE') {
          throw new AppError(401, 'AUTH_REQUIRED', 'Authentication required');
        }
        if (pwRow.password_hash === null) {
          throw new AppError(
            403,
            OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
            'Local password is required before linking',
          );
        }
        const passwordOk = await bcrypt.compare(currentPassword, pwRow.password_hash);
        if (!passwordOk) {
          throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
        }
        verifiedPasswordHashDigest = sha256Hex(pwRow.password_hash);
      }

      const secrets = generateOidcStartSecrets();
      await oidcRepository.openTransaction({
        envFlags,
        intent,
        returnKey: intent === 'LINK' ? 'PROFILE' : returnKey,
        bindingHash,
        userId: intent === 'LINK' ? principal.id : null,
        sessionId: intent === 'LINK' ? principal.sessionId : null,
        verifiedPasswordHashDigest,
        stateHash: secrets.stateHash,
        nonceHash: secrets.nonceHash,
        txCookieHash: secrets.txCookieHash,
        sealVerifier: (aadContext) =>
          sealVerifierBundle(
            keyring,
            {
              state: secrets.state,
              nonce: secrets.nonce,
              codeVerifier: secrets.pkce.codeVerifier,
            },
            aadContext,
          ),
        now,
      });

      const authorizationUrl = await provider.buildAuthorizationUrl({
        state: secrets.state,
        nonce: secrets.nonce,
        codeChallenge: secrets.pkce.codeChallenge,
      });

      return {
        authorizationUrl: authorizationUrl.toString(),
        txCookie: secrets.txCookie,
      };
    },

    async handleCallback({ parsedQuery, rawBrowserCookie, rawTxCookie }) {
      if (!envFlags.enabled) {
        throw new AppError(404, OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED, 'Google sign-in is disabled');
      }
      if (
        typeof rawBrowserCookie !== 'string' ||
        rawBrowserCookie.length < 32 ||
        typeof rawTxCookie !== 'string' ||
        rawTxCookie.length < 32
      ) {
        throw new AppError(400, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid callback');
      }

      const bindingHash = sha256Hex(rawBrowserCookie);
      const txCookieHash = sha256Hex(rawTxCookie);
      const stateHash = sha256Hex(parsedQuery.state);
      const finishTicket = generateOpaqueSecret(32);
      const finishHash = sha256Hex(finishTicket);
      const now = clock();

      if (parsedQuery.error !== null) {
        const isCancel = parsedQuery.error === 'access_denied';
        const outcome = await oidcRepository.recordBoundProviderOutcome({
          envFlags,
          stateHash,
          bindingHash,
          txCookieHash,
          outcomePhase: isCancel ? 'CANCELLED' : 'FAILED',
          terminalReason: isCancel ? 'PROVIDER_ACCESS_DENIED' : 'PROVIDER_ERROR',
          finishHash,
          now,
        });
        const maxAgeSeconds = Math.max(
          1,
          Math.floor((new Date(outcome.finishExpiresAt).getTime() - now.getTime()) / 1000),
        );
        return {
          redirectUrl: `${webOrigin}/auth/google/complete`,
          finishTicket,
          finishMaxAgeSeconds: Math.min(90, maxAgeSeconds),
        };
      }

      // Phase 1: short atomic claim transaction (commits BEFORE external provider I/O!).
      const claimed = await oidcRepository.claimForExchange({
        envFlags,
        stateHash,
        bindingHash,
        txCookieHash,
        now,
      });

      const unsealed = unsealVerifierBundle(
        keyring,
        {
          keyVersion: claimed.aeadKeyVersion,
          ciphertext: claimed.verifierCiphertext,
        },
        {
          txId: claimed.txId,
          intent: claimed.intent,
          bindingHash: claimed.bindingHash,
          expectedEpoch: claimed.expectedEpoch,
          configVersion: claimed.configVersion,
          purpose: 'verifier',
        },
        {
          expectedStateHash: claimed.stateHash,
          expectedNonceHash: claimed.nonceHash,
        },
      );

      // Phase 2: external provider exchange strictly OUTSIDE any PostgreSQL transaction.
      let identity;
      try {
        identity = await provider.exchangeAuthorizationCode({
          currentUrl: parsedQuery.callbackUrl,
          expectedState: unsealed.state,
          expectedNonce: unsealed.nonce,
          pkceCodeVerifier: unsealed.codeVerifier,
        });
      } catch (err) {
        const reason =
          err?.code === OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE
            ? 'PROVIDER_UNAVAILABLE'
            : 'PROVIDER_VERIFICATION_FAILED';
        await oidcRepository
          .recordExchangeFailure({
            txId: claimed.txId,
            claimId: claimed.claimId,
            terminalReason: reason,
          })
          .catch(() => null);
        throw err;
      }

      // Phase 3: locked revalidation + finalization transaction.
      const afterIoNow = clock();
      const finalized = await oidcRepository.finalizeReady({
        envFlags,
        txId: claimed.txId,
        claimId: claimed.claimId,
        identity,
        confirmationId: randomUUID(),
        finishHash,
        sealClaims: (payload, aadContext) =>
          encryptOidcPayload(keyring, payload, { ...aadContext, purpose: 'claims' }),
        now: afterIoNow,
      });

      if (
        finalized.outcome === 'READY' ||
        (finalized.outcome === 'TERMINAL' && finalized.finishExpiresAt)
      ) {
        const maxAgeSeconds = Math.max(
          1,
          Math.floor((new Date(finalized.finishExpiresAt).getTime() - afterIoNow.getTime()) / 1000),
        );
        return {
          redirectUrl: `${webOrigin}/auth/google/complete`,
          finishTicket,
          finishMaxAgeSeconds: Math.min(90, maxAgeSeconds),
        };
      }
      throw new AppError(
        finalized.status ?? 409,
        finalized.code ?? OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
        'Authentication could not be finalized',
      );
    },

    async preview({ rawBrowserCookie, rawTxCookie, rawFinishCookie, principal = null }) {
      if (!envFlags.enabled) {
        throw new AppError(404, OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED, 'Google sign-in is disabled');
      }
      if (
        typeof rawBrowserCookie !== 'string' ||
        rawBrowserCookie.length < 32 ||
        typeof rawTxCookie !== 'string' ||
        rawTxCookie.length < 32 ||
        typeof rawFinishCookie !== 'string' ||
        rawFinishCookie.length < 32
      ) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Missing preview cookies',
        );
      }

      const result = await oidcRepository.previewTransaction({
        envFlags,
        bindingHash: sha256Hex(rawBrowserCookie),
        txCookieHash: sha256Hex(rawTxCookie),
        finishHash: sha256Hex(rawFinishCookie),
        sessionUserId: principal?.id ?? null,
        sessionId: principal?.sessionId ?? null,
        unsealClaims: (sealed, aadContext) =>
          decryptOidcPayload(keyring, sealed, { ...aadContext, purpose: 'claims' }),
        now: clock(),
      });

      if (result.step === 'CANCELLED') {
        return { step: 'CANCELLED' };
      }
      return {
        step: result.step,
        confirmationId: result.confirmationId,
        maskedAccount: maskEmailForPreview(result.email),
        returnKey: result.returnKey,
        expiresIn: result.expiresIn,
      };
    },

    async complete({
      confirmationId,
      rawBrowserCookie,
      rawTxCookie,
      rawFinishCookie,
      principal = null,
    }) {
      if (!envFlags.enabled) {
        throw new AppError(404, OIDC_SAFE_DIAGNOSTIC_CODES.DISABLED, 'Google sign-in is disabled');
      }
      if (
        typeof rawBrowserCookie !== 'string' ||
        rawBrowserCookie.length < 32 ||
        typeof rawTxCookie !== 'string' ||
        rawTxCookie.length < 32 ||
        typeof rawFinishCookie !== 'string' ||
        rawFinishCookie.length < 32
      ) {
        throw new AppError(
          409,
          OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
          'Missing completion cookies',
        );
      }

      const now = clock();
      const rawRefreshToken = generateOpaqueSecret(32);
      const refreshExpiresAt = new Date(now.getTime() + refreshTtlSeconds * 1000);

      const completed = await oidcRepository.completeTransaction({
        envFlags,
        bindingHash: sha256Hex(rawBrowserCookie),
        txCookieHash: sha256Hex(rawTxCookie),
        finishHash: sha256Hex(rawFinishCookie),
        confirmationId,
        sessionUserId: principal?.id ?? null,
        sessionId: principal?.sessionId ?? null,
        nextRefreshTokenHash: sha256Hex(rawRefreshToken),
        refreshExpiresAt,
        unsealClaims: (sealed, aadContext) =>
          decryptOidcPayload(keyring, sealed, { ...aadContext, purpose: 'claims' }),
        authRepository,
        now,
      });

      if (completed.intent === 'LINK') {
        return {
          intent: 'LINK',
          body: { linked: true, reauthenticate: true },
        };
      }

      const accessToken = await mintAccessJwt({
        user: completed.user,
        familyId: completed.familyId,
        now,
      });
      return {
        intent: 'LOGIN',
        refreshToken: rawRefreshToken,
        body: {
          accessToken,
          tokenType: 'Bearer',
          expiresIn: accessTtlSeconds,
          user: completed.user,
        },
      };
    },

    async cancel({
      confirmationId = null,
      rawBrowserCookie,
      rawTxCookie,
      rawFinishCookie = null,
      principal = null,
    }) {
      if (
        typeof rawBrowserCookie !== 'string' ||
        rawBrowserCookie.length < 32 ||
        typeof rawTxCookie !== 'string' ||
        rawTxCookie.length < 32
      ) {
        return { cancelled: false };
      }
      return oidcRepository.cancelTransaction({
        bindingHash: sha256Hex(rawBrowserCookie),
        txCookieHash: sha256Hex(rawTxCookie),
        finishHash:
          typeof rawFinishCookie === 'string' && rawFinishCookie.length >= 32
            ? sha256Hex(rawFinishCookie)
            : null,
        confirmationId,
        sessionUserId: principal?.id ?? null,
        sessionId: principal?.sessionId ?? null,
        now: clock(),
      });
    },
  });
}
