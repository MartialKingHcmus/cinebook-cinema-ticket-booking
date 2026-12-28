import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { AppError } from '@cinebook/contracts/http-errors';

export const OIDC_POLICY_ADVISORY_LOCK_KEY = 'cinebook:auth:google_oidc_policy:v1';
export const OIDC_POLICY_SINGLETON_ID = 'google_oidc';
export const OIDC_TRANSACTION_TTL_SECONDS = 300;
export const OIDC_FINISH_TICKET_MAX_TTL_SECONDS = 90;
export const OIDC_DEFAULT_POLICY_LOCK_TIMEOUT_MS = 2_000;
export const OIDC_AEAD_ALGORITHM = 'aes-256-gcm';
export const OIDC_AEAD_IV_BYTES = 12;
export const OIDC_AEAD_TAG_BYTES = 16;
export const OIDC_AEAD_ENVELOPE_VERSION = 1;

export const OIDC_SAFE_DIAGNOSTIC_CODES = Object.freeze({
  UNAVAILABLE: 'OIDC_UNAVAILABLE',
  DISABLED: 'OIDC_DISABLED',
  RESTART_REQUIRED: 'OIDC_RESTART_REQUIRED',
  NOT_ALLOWED: 'OIDC_NOT_ALLOWED',
  CONFIG_CHANGED: 'OIDC_CONFIG_CHANGED',
  REAUTH_REQUIRED: 'OIDC_REAUTH_REQUIRED',
  EXPIRED: 'OIDC_EXPIRED',
  INVALID_PROOF: 'OIDC_INVALID_PROOF',
});

const HEX64_REGEX = /^[0-9a-f]{64}$/;
const VALID_INTENTS = new Set(['LOGIN', 'LINK']);
const VALID_PURPOSES = new Set(['verifier', 'claims']);

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function generateOpaqueSecret(byteLength = 32) {
  if (!Number.isInteger(byteLength) || byteLength < 32 || byteLength > 128) {
    throw new RangeError('byteLength must be an integer between 32 and 128');
  }
  return randomBytes(byteLength).toString('base64url');
}

export function sha256Hex(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('sha256Hex requires a non-empty string');
  }
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computePkceChallengeS256(codeVerifier) {
  if (typeof codeVerifier !== 'string' || codeVerifier.length < 43 || codeVerifier.length > 128) {
    throw new TypeError('PKCE codeVerifier must be between 43 and 128 characters');
  }
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function generatePkcePair() {
  const codeVerifier = generateOpaqueSecret(32); // 43 chars base64url
  const codeChallenge = computePkceChallengeS256(codeVerifier);
  return Object.freeze({
    codeVerifier,
    codeChallenge,
    method: 'S256',
  });
}

export function generateOidcStartSecrets() {
  const state = generateOpaqueSecret(32);
  const nonce = generateOpaqueSecret(32);
  const txCookie = generateOpaqueSecret(32);
  const pkce = generatePkcePair();
  return Object.freeze({
    state,
    stateHash: sha256Hex(state),
    nonce,
    nonceHash: sha256Hex(nonce),
    txCookie,
    txCookieHash: sha256Hex(txCookie),
    pkce,
  });
}

export function timingSafeHexEqual(leftHex, rightHex) {
  if (typeof leftHex !== 'string' || typeof rightHex !== 'string') {
    return false;
  }
  if (!HEX64_REGEX.test(leftHex) || !HEX64_REGEX.test(rightHex)) {
    return false;
  }
  const a = Buffer.from(leftHex, 'hex');
  const b = Buffer.from(rightHex, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function validateGoogleSubject(subject) {
  if (typeof subject !== 'string') {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Invalid provider identity');
  }
  if (subject.length === 0 || subject.length > 255 || subject.trim().length === 0) {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Invalid provider identity');
  }
  if (hasControlChars(subject)) {
    throw new AppError(403, OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED, 'Invalid provider identity');
  }
  // Preserve exact case-sensitive string per Google OIDC & COLLATE "C" storage rule.
  return subject;
}

export function computeTransactionExpiry(nowMs = Date.now()) {
  if (!Number.isFinite(nowMs)) {
    throw new TypeError('nowMs must be a finite timestamp');
  }
  return new Date(nowMs + OIDC_TRANSACTION_TTL_SECONDS * 1_000);
}

export function computeFinishTicketExpiry(nowMs, txExpiresAt) {
  if (!Number.isFinite(nowMs)) {
    throw new TypeError('nowMs must be a finite timestamp');
  }
  const txExpiresMs = txExpiresAt instanceof Date ? txExpiresAt.getTime() : Number(txExpiresAt);
  if (!Number.isFinite(txExpiresMs)) {
    throw new TypeError('txExpiresAt must be a valid Date or timestamp');
  }
  if (nowMs >= txExpiresMs) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.EXPIRED,
      'Authentication transaction expired',
    );
  }
  const cappedMs = Math.min(nowMs + OIDC_FINISH_TICKET_MAX_TTL_SECONDS * 1_000, txExpiresMs);
  return new Date(cappedMs);
}

export function assertNotExpired(expiresAt, nowMs = Date.now()) {
  const expMs = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs) || nowMs >= expMs) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.EXPIRED,
      'Authentication transaction expired',
    );
  }
}

export function createAeadKeyring(keysByVersion, activeVersion) {
  if (!keysByVersion || typeof keysByVersion !== 'object') {
    throw new TypeError('keysByVersion must be an object mapping version IDs to 32-byte keys');
  }
  if (typeof activeVersion !== 'string' || activeVersion.trim().length === 0) {
    throw new TypeError('activeVersion must be a non-empty string');
  }
  const normalized = new Map();
  for (const [version, rawKey] of Object.entries(keysByVersion)) {
    if (typeof version !== 'string' || version.trim().length === 0) {
      throw new TypeError('AEAD key version must be a non-empty string');
    }
    const keyBuf = Buffer.isBuffer(rawKey)
      ? Buffer.from(rawKey)
      : typeof rawKey === 'string'
        ? Buffer.from(rawKey, 'base64')
        : null;
    if (!keyBuf || keyBuf.length !== 32) {
      throw new TypeError(`AEAD key "${version}" must be exactly 32 bytes`);
    }
    normalized.set(version, keyBuf);
  }
  if (!normalized.has(activeVersion)) {
    throw new TypeError(`Active AEAD key version "${activeVersion}" is missing from keyring`);
  }
  return Object.freeze({
    activeVersion,
    has(version) {
      return normalized.has(version);
    },
    get(version) {
      const k = normalized.get(version);
      return k ? Buffer.from(k) : null;
    },
  });
}

function buildCanonicalAad(aadContext) {
  if (!aadContext || typeof aadContext !== 'object') {
    throw new TypeError('aadContext is required');
  }
  const { txId, intent, bindingHash, expectedEpoch, configVersion, purpose } = aadContext;
  if (typeof txId !== 'string' || txId.length === 0) {
    throw new TypeError('aadContext.txId is required');
  }
  if (!VALID_INTENTS.has(intent)) {
    throw new TypeError('aadContext.intent must be LOGIN or LINK');
  }
  if (typeof bindingHash !== 'string' || !HEX64_REGEX.test(bindingHash)) {
    throw new TypeError('aadContext.bindingHash must be a 64-char lowercase hex string');
  }
  if (!Number.isInteger(expectedEpoch) || expectedEpoch < 0) {
    throw new TypeError('aadContext.expectedEpoch must be a non-negative integer');
  }
  if (!Number.isInteger(configVersion) || configVersion < 1) {
    throw new TypeError('aadContext.configVersion must be a positive integer');
  }
  if (!VALID_PURPOSES.has(purpose)) {
    throw new TypeError('aadContext.purpose must be verifier or claims');
  }
  const canonical = JSON.stringify([
    'cinebook:oidc:v1',
    purpose,
    txId,
    intent,
    bindingHash,
    expectedEpoch,
    configVersion,
  ]);
  return Buffer.from(canonical, 'utf8');
}

export function encryptOidcPayload(keyring, payload, aadContext) {
  if (!keyring || typeof keyring.get !== 'function') {
    throw new TypeError('Valid AEAD keyring is required');
  }
  const keyVersion = keyring.activeVersion;
  const key = keyring.get(keyVersion);
  if (!key) {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication encryption unavailable',
    );
  }
  const iv = randomBytes(OIDC_AEAD_IV_BYTES);
  const aad = buildCanonicalAad(aadContext);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const cipher = createCipheriv(OIDC_AEAD_ALGORITHM, key, iv, {
    authTagLength: OIDC_AEAD_TAG_BYTES,
  });
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const envelope = Buffer.concat([
    Buffer.from([OIDC_AEAD_ENVELOPE_VERSION]),
    iv,
    authTag,
    encrypted,
  ]);
  return Object.freeze({
    keyVersion,
    ciphertext: envelope,
  });
}

export function decryptOidcPayload(keyring, { keyVersion, ciphertext }, aadContext) {
  if (!keyring || typeof keyring.get !== 'function') {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication encryption unavailable',
    );
  }
  if (typeof keyVersion !== 'string' || !Buffer.isBuffer(ciphertext)) {
    throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid proof payload');
  }
  const minLength = 1 + OIDC_AEAD_IV_BYTES + OIDC_AEAD_TAG_BYTES + 1;
  if (ciphertext.length < minLength || ciphertext[0] !== OIDC_AEAD_ENVELOPE_VERSION) {
    throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid proof payload');
  }
  const key = keyring.get(keyVersion);
  if (!key) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
      'Encryption key unavailable',
    );
  }
  const ivStart = 1;
  const tagStart = ivStart + OIDC_AEAD_IV_BYTES;
  const ctStart = tagStart + OIDC_AEAD_TAG_BYTES;
  const iv = ciphertext.subarray(ivStart, tagStart);
  const authTag = ciphertext.subarray(tagStart, ctStart);
  const encrypted = ciphertext.subarray(ctStart);
  const aad = buildCanonicalAad(aadContext);
  try {
    const decipher = createDecipheriv(OIDC_AEAD_ALGORITHM, key, iv, {
      authTagLength: OIDC_AEAD_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
      'Proof integrity verification failed',
    );
  }
}

/**
 * CR-01 versioned verifier bundle: seals state, nonce, and PKCE codeVerifier together
 * inside verifier_ciphertext with canonical AAD bound to (txId, intent, bindingHash, expectedEpoch, configVersion, 'verifier').
 */
export function sealVerifierBundle(keyring, { state, nonce, codeVerifier }, aadContext) {
  if (
    typeof state !== 'string' ||
    state.length === 0 ||
    typeof nonce !== 'string' ||
    nonce.length === 0 ||
    typeof codeVerifier !== 'string' ||
    codeVerifier.length < 43 ||
    codeVerifier.length > 128
  ) {
    throw new TypeError('sealVerifierBundle requires valid state, nonce, and PKCE codeVerifier');
  }
  return encryptOidcPayload(
    keyring,
    { v: OIDC_AEAD_ENVELOPE_VERSION, state, nonce, codeVerifier },
    { ...aadContext, purpose: 'verifier' },
  );
}

/**
 * CR-01 fail-closed verifier unseal: decrypts under AAD and verifies exact SHA-256 digest match
 * against stored state_hash and nonce_hash before returning values to openid-client.
 */
export function unsealVerifierBundle(
  keyring,
  sealed,
  aadContext,
  { expectedStateHash, expectedNonceHash },
) {
  const bundle = decryptOidcPayload(keyring, sealed, { ...aadContext, purpose: 'verifier' });
  if (
    !bundle ||
    typeof bundle !== 'object' ||
    bundle.v !== OIDC_AEAD_ENVELOPE_VERSION ||
    typeof bundle.state !== 'string' ||
    bundle.state.length === 0 ||
    typeof bundle.nonce !== 'string' ||
    bundle.nonce.length === 0 ||
    typeof bundle.codeVerifier !== 'string' ||
    bundle.codeVerifier.length < 43 ||
    bundle.codeVerifier.length > 128
  ) {
    throw new AppError(409, OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED, 'Invalid verifier bundle');
  }
  const stateMatches = timingSafeHexEqual(sha256Hex(bundle.state), expectedStateHash);
  const nonceMatches = timingSafeHexEqual(sha256Hex(bundle.nonce), expectedNonceHash);
  if (!stateMatches || !nonceMatches) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.RESTART_REQUIRED,
      'Verifier digest verification failed',
    );
  }
  return Object.freeze({
    state: bundle.state,
    nonce: bundle.nonce,
    codeVerifier: bundle.codeVerifier,
  });
}

export function evaluatePolicySnapshot(
  policyRow,
  envFlags = {},
  { expectedConfigVersion = null } = {},
) {
  if (!policyRow || policyRow.id !== OIDC_POLICY_SINGLETON_ID) {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication policy unavailable',
    );
  }
  const configVersion = Number(policyRow.config_version);
  if (!Number.isInteger(configVersion) || configVersion < 1) {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication policy unavailable',
    );
  }
  if (expectedConfigVersion !== null && configVersion !== Number(expectedConfigVersion)) {
    throw new AppError(
      409,
      OIDC_SAFE_DIAGNOSTIC_CODES.CONFIG_CHANGED,
      'Authentication configuration changed',
    );
  }
  const enabled = Boolean(envFlags.enabled) && Boolean(policyRow.enabled);
  return Object.freeze({
    configVersion,
    enabled,
    signupEnabled: enabled && Boolean(envFlags.signupEnabled) && Boolean(policyRow.signup_enabled),
    linkingEnabled:
      enabled && Boolean(envFlags.linkingEnabled) && Boolean(policyRow.linking_enabled),
  });
}

/**
 * CR-06 canonical runtime policy lock protocol:
 * 1) SET LOCAL lock_timeout to finite duration
 * 2) Acquire shared transaction-level advisory lock on canonical key K
 * 3) Run a SEPARATE SELECT statement on oidc_policy_versions so READ COMMITTED gets a fresh snapshot
 */
export async function readPolicyWithSharedLock(
  trx,
  { lockTimeoutMs = OIDC_DEFAULT_POLICY_LOCK_TIMEOUT_MS } = {},
) {
  if (!trx || typeof trx.raw !== 'function') {
    throw new TypeError('readPolicyWithSharedLock requires a Knex transaction handle');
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
      'Authentication policy requires READ COMMITTED isolation',
    );
  }
  await trx.raw(
    `SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(?, 0))`,
    [OIDC_POLICY_ADVISORY_LOCK_KEY],
  );
  const res = await trx.raw(
    `SELECT id, config_version, enabled, signup_enabled, linking_enabled, updated_at
     FROM public.oidc_policy_versions
     WHERE id = ?`,
    [OIDC_POLICY_SINGLETON_ID],
  );
  const row = res?.rows?.[0] ?? null;
  if (!row) {
    throw new AppError(
      503,
      OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE,
      'Authentication policy unavailable',
    );
  }
  return row;
}

/**
 * CR-09 / M3 preparation helper: ensures privileged accounts always require a local password hash.
 */
export function assertPrivilegedRoleRequiresPassword(roles, passwordHash) {
  const hasPrivileged = Array.isArray(roles) && roles.some((role) => role !== 'customer');
  if (hasPrivileged && (typeof passwordHash !== 'string' || passwordHash.length === 0)) {
    throw new AppError(
      403,
      OIDC_SAFE_DIAGNOSTIC_CODES.NOT_ALLOWED,
      'Privileged accounts must have a local password configured',
    );
  }
}

/**
 * Reference-only M4 deferred invariant DDL (NOT applied in M1/M2).
 * Applied only after M3 reader rollout and recovery/rollback sign-off.
 */
export const M4_DEFERRED_INVARIANT_SPEC = Object.freeze({
  status: 'DEFERRED_UNTIL_M3_AND_RECOVERY_SIGNOFF',
  securityMode: 'SECURITY INVOKER',
  tables: Object.freeze(['users', 'user_external_identities', 'user_roles']),
  rule: 'password_hash IS NOT NULL OR (pure customer role AND exists user_external_identities row)',
});
