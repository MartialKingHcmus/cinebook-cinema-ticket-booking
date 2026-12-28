import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ALLOWED_DIAGNOSTIC_ERROR_CODES } from '@cinebook/contracts/request-context';
import { ACL_OBJECT_MANIFESTS } from '../../../infra/postgres/governance/acl-policy.js';
import {
  M4_DEFERRED_INVARIANT_SPEC,
  OIDC_POLICY_ADVISORY_LOCK_KEY,
  OIDC_POLICY_SINGLETON_ID,
  OIDC_SAFE_DIAGNOSTIC_CODES,
  assertNotExpired,
  assertPrivilegedRoleRequiresPassword,
  computeFinishTicketExpiry,
  computePkceChallengeS256,
  computeTransactionExpiry,
  createAeadKeyring,
  decryptOidcPayload,
  encryptOidcPayload,
  evaluatePolicySnapshot,
  generateOidcStartSecrets,
  generateOpaqueSecret,
  generatePkcePair,
  readPolicyWithSharedLock,
  sealVerifierBundle,
  sha256Hex,
  timingSafeHexEqual,
  unsealVerifierBundle,
  validateGoogleSubject,
} from '../src/modules/auth/oidc-security.js';

function makeAad(overrides = {}) {
  return {
    txId: '11111111-1111-4111-8111-111111111111',
    intent: 'LOGIN',
    bindingHash: sha256Hex('browser-binding-seed'),
    expectedEpoch: 0,
    configVersion: 1,
    purpose: 'verifier',
    ...overrides,
  };
}

describe('EXT-02 Phase 1 security primitives (CSPRNG, PKCE S256, digest, constant-time)', () => {
  it('generates independent opaque secrets and rejects short byte lengths', () => {
    const a = generateOpaqueSecret(32);
    const b = generateOpaqueSecret(32);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(() => generateOpaqueSecret(16)).toThrow(RangeError);
    expect(() => generateOpaqueSecret(129)).toThrow(RangeError);
  });

  it('matches RFC 7636 Appendix B S256 PKCE test vector exactly', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expected = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    expect(computePkceChallengeS256(verifier)).toBe(expected);

    const pair = generatePkcePair();
    expect(pair.method).toBe('S256');
    expect(pair.codeChallenge).toBe(computePkceChallengeS256(pair.codeVerifier));
  });

  it('generates independent state/nonce/txCookie values with 64-hex SHA-256 digests', () => {
    const s1 = generateOidcStartSecrets();
    const s2 = generateOidcStartSecrets();
    expect(s1.state).not.toBe(s2.state);
    expect(s1.nonce).not.toBe(s2.nonce);
    expect(s1.txCookie).not.toBe(s2.txCookie);
    expect(s1.pkce.codeVerifier).not.toBe(s2.pkce.codeVerifier);
    expect(s1.stateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(s1.stateHash).toBe(sha256Hex(s1.state));
    expect(s1.nonceHash).toBe(sha256Hex(s1.nonce));
    expect(s1.txCookieHash).toBe(sha256Hex(s1.txCookie));
  });

  it('compares 64-char hex digests in constant time and rejects malformed input', () => {
    const h1 = sha256Hex('alpha');
    const h2 = sha256Hex('beta');
    expect(timingSafeHexEqual(h1, h1)).toBe(true);
    expect(timingSafeHexEqual(h1, h2)).toBe(false);
    expect(timingSafeHexEqual(h1, h1.toUpperCase())).toBe(false);
    expect(timingSafeHexEqual(h1, 'short')).toBe(false);
    expect(timingSafeHexEqual(null, h1)).toBe(false);
  });
});

describe('EXT-02 AEAD encryption, key versioning, and AAD integrity', () => {
  it('encrypts/decrypts payload, supports key rotation v1 -> v2, and fails closed on missing key', () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const ringV1 = createAeadKeyring({ k1 }, 'k1');
    const ringV2 = createAeadKeyring({ k1, k2 }, 'k2');
    const ringV2Only = createAeadKeyring({ k2 }, 'k2');
    const aad = makeAad();
    const payload = { state: 's-1', nonce: 'n-1', codeVerifier: 'v-1' };

    const encV1 = encryptOidcPayload(ringV1, payload, aad);
    expect(encV1.keyVersion).toBe('k1');
    expect(encV1.ciphertext.toString('utf8')).not.toContain('v-1');

    // Old v1 ciphertext decrypts under rotated keyring containing k1 + k2
    expect(decryptOidcPayload(ringV2, encV1, aad)).toEqual(payload);

    // New writes use active key k2
    const encV2 = encryptOidcPayload(ringV2, payload, aad);
    expect(encV2.keyVersion).toBe('k2');
    expect(decryptOidcPayload(ringV2Only, encV2, aad)).toEqual(payload);

    // Missing k1 fails closed without plaintext fallback
    expect(() => decryptOidcPayload(ringV2Only, encV1, aad)).toThrow(/Encryption key unavailable/);
  });

  it('rejects ciphertext tampering and any AAD context mismatch', () => {
    const k1 = randomBytes(32);
    const ring = createAeadKeyring({ k1 }, 'k1');
    const aad = makeAad();
    const enc = encryptOidcPayload(ring, { codeVerifier: 'secret-verifier' }, aad);

    const flipped = Buffer.from(enc.ciphertext);
    flipped[flipped.length - 1] ^= 0xff;
    expect(() =>
      decryptOidcPayload(ring, { keyVersion: enc.keyVersion, ciphertext: flipped }, aad),
    ).toThrow(/integrity verification failed/i);

    for (const mutated of [
      makeAad({ txId: randomUUID() }),
      makeAad({ intent: 'LINK' }),
      makeAad({ bindingHash: sha256Hex('other-browser') }),
      makeAad({ expectedEpoch: 1 }),
      makeAad({ configVersion: 2 }),
      makeAad({ purpose: 'claims' }),
    ]) {
      expect(() => decryptOidcPayload(ring, enc, mutated)).toThrow(
        /integrity verification failed/i,
      );
    }
  });

  it('seals and unseals CR-01 verifier bundles and rejects tampered digests or missing keys', () => {
    const k1 = randomBytes(32);
    const ring = createAeadKeyring({ k1 }, 'k1');
    const secrets = generateOidcStartSecrets();
    const aad = makeAad({ purpose: 'claims' }); // purpose must be forced to 'verifier'
    const sealed = sealVerifierBundle(
      ring,
      {
        state: secrets.state,
        nonce: secrets.nonce,
        codeVerifier: secrets.pkce.codeVerifier,
      },
      aad,
    );
    const unsealed = unsealVerifierBundle(ring, sealed, aad, {
      expectedStateHash: secrets.stateHash,
      expectedNonceHash: secrets.nonceHash,
    });
    expect(unsealed).toEqual({
      state: secrets.state,
      nonce: secrets.nonce,
      codeVerifier: secrets.pkce.codeVerifier,
    });

    // Wrong state digest or nonce digest must fail closed
    expect(() =>
      unsealVerifierBundle(ring, sealed, aad, {
        expectedStateHash: sha256Hex('other-state'),
        expectedNonceHash: secrets.nonceHash,
      }),
    ).toThrow(/Verifier digest verification failed/);
    expect(() =>
      unsealVerifierBundle(ring, sealed, aad, {
        expectedStateHash: secrets.stateHash,
        expectedNonceHash: sha256Hex('other-nonce'),
      }),
    ).toThrow(/Verifier digest verification failed/);

    // Cannot cross-decrypt verifier ciphertext under claims purpose
    expect(() => decryptOidcPayload(ring, sealed, { ...aad, purpose: 'claims' })).toThrow(
      /integrity verification failed/i,
    );
  });

  it('rejects invalid keyring lengths and missing active key version', () => {
    expect(() => createAeadKeyring({ k1: randomBytes(16) }, 'k1')).toThrow(/32 bytes/);
    expect(() => createAeadKeyring({ k1: randomBytes(32) }, 'k2')).toThrow(/missing/);
  });
});

describe('EXT-02 expiry, identity, policy protocol, invariants, and governance', () => {
  it('enforces 300s transaction TTL and caps finish ticket at min(now+90s, txExpiresAt)', () => {
    const now = Date.UTC(2026, 11, 27, 16, 0, 0);
    const txExp = computeTransactionExpiry(now);
    expect(txExp.getTime() - now).toBe(300_000);

    const finishEarly = computeFinishTicketExpiry(now, txExp);
    expect(finishEarly.getTime() - now).toBe(90_000);

    // Near end of tx window, finish expiry must NOT extend beyond txExpiresAt
    const nearEnd = txExp.getTime() - 25_000;
    const finishCapped = computeFinishTicketExpiry(nearEnd, txExp);
    expect(finishCapped.getTime()).toBe(txExp.getTime());

    // Exact boundary (now === expiresAt) must fail
    expect(() => assertNotExpired(txExp, txExp.getTime())).toThrow(/expired/i);
    expect(() => computeFinishTicketExpiry(txExp.getTime(), txExp)).toThrow(/expired/i);
  });

  it('validates Google subject preserving exact case and rejecting empty/control chars', () => {
    expect(validateGoogleSubject('10987654321AbCdE')).toBe('10987654321AbCdE');
    expect(() => validateGoogleSubject('')).toThrow(/Invalid provider identity/);
    expect(() => validateGoogleSubject('   ')).toThrow(/Invalid provider identity/);
    expect(() => validateGoogleSubject('sub\nline')).toThrow(/Invalid provider identity/);
    expect(() => validateGoogleSubject('a'.repeat(256))).toThrow(/Invalid provider identity/);
    expect(() => validateGoogleSubject(123456)).toThrow(/Invalid provider identity/);
  });

  it('enforces CR-06 env upper-bound, version mismatch, and separate lock/SELECT statements', async () => {
    const row = {
      id: OIDC_POLICY_SINGLETON_ID,
      config_version: 3,
      enabled: true,
      signup_enabled: false,
      linking_enabled: true,
    };
    expect(evaluatePolicySnapshot(row, { enabled: true, linkingEnabled: true })).toEqual({
      configVersion: 3,
      enabled: true,
      signupEnabled: false,
      linkingEnabled: true,
    });
    expect(evaluatePolicySnapshot(row, { enabled: false, linkingEnabled: true })).toEqual({
      configVersion: 3,
      enabled: false,
      signupEnabled: false,
      linkingEnabled: false,
    });
    expect(() =>
      evaluatePolicySnapshot(row, { enabled: true }, { expectedConfigVersion: 2 }),
    ).toThrow(/configuration changed/i);
    expect(() => evaluatePolicySnapshot(null, { enabled: true })).toThrow(/unavailable/i);

    const calls = [];
    const trx = {
      raw: vi.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes("set_config('lock_timeout'")) {
          return { rows: [{ lock_timeout: '2s', isolation: 'read committed' }] };
        }
        if (sql.includes('FROM public.oidc_policy_versions')) {
          return { rows: [row] };
        }
        return { rows: [] };
      }),
    };
    const fetched = await readPolicyWithSharedLock(trx, { lockTimeoutMs: 2000 });
    expect(fetched).toEqual(row);
    expect(calls).toHaveLength(3);
    expect(calls[0].sql).toContain("pg_catalog.set_config('lock_timeout'");
    expect(calls[0].sql).toContain("pg_catalog.current_setting('transaction_isolation')");
    expect(calls[1].sql).toContain('pg_catalog.pg_advisory_xact_lock_shared');
    expect(calls[1].params).toEqual([OIDC_POLICY_ADVISORY_LOCK_KEY]);
    expect(calls[2].sql).toContain('FROM public.oidc_policy_versions');
    expect(calls[2].sql).not.toContain('FOR SHARE');

    // Non-READ COMMITTED isolation must fail closed
    const rrTrx = {
      raw: vi.fn(async () => ({ rows: [{ lock_timeout: '2s', isolation: 'repeatable read' }] })),
    };
    await expect(readPolicyWithSharedLock(rrTrx, { lockTimeoutMs: 2000 })).rejects.toThrow(
      /READ COMMITTED/,
    );
  });

  it('keeps CR-09 invariant helper, diagnostic allowlist, and ACL manifest aligned', () => {
    expect(() => assertPrivilegedRoleRequiresPassword(['admin'], null)).toThrow(/local password/);
    expect(() => assertPrivilegedRoleRequiresPassword(['customer', 'staff'], null)).toThrow(
      /local password/,
    );
    expect(() => assertPrivilegedRoleRequiresPassword(['customer'], null)).not.toThrow();
    expect(() => assertPrivilegedRoleRequiresPassword(['admin'], '$2b$10$hash')).not.toThrow();
    expect(M4_DEFERRED_INVARIANT_SPEC.securityMode).toBe('SECURITY INVOKER');

    expect(ALLOWED_DIAGNOSTIC_ERROR_CODES.has(OIDC_SAFE_DIAGNOSTIC_CODES.UNAVAILABLE)).toBe(true);

    const coreTables = ACL_OBJECT_MANIFESTS.core.tables;
    expect(coreTables.oidc_policy_versions.runtime).toEqual(['SELECT']);
    expect(coreTables.user_external_identities.runtime).toEqual([
      'SELECT',
      'INSERT',
      'UPDATE(last_login_at)',
    ]);
    expect(coreTables.oidc_browser_epochs.runtime.some((g) => g.includes('DELETE'))).toBe(false);
    expect(coreTables.oidc_transactions.runtime.some((g) => g.includes('DELETE'))).toBe(false);
    expect(coreTables.oidc_transactions.runtime.join(',')).not.toContain('terminal_at');
    for (const t of [
      'oidc_policy_versions',
      'oidc_browser_epochs',
      'oidc_transactions',
      'user_external_identities',
    ]) {
      expect(coreTables[t].devGroups).toEqual({});
    }
    expect(ACL_OBJECT_MANIFESTS.core.routines).toContain('fn_oidc_tx_enforce_terminal_at');
    expect(ACL_OBJECT_MANIFESTS.core.routines).toContain(
      'fn_uei_enforce_immutable_and_customer_only',
    );
  });
});
