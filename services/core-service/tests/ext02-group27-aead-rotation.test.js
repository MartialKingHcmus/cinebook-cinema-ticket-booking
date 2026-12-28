import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createAeadKeyring,
  decryptOidcPayload,
  encryptOidcPayload,
  generateOidcStartSecrets,
  sealVerifierBundle,
  sha256Hex,
  unsealVerifierBundle,
} from '../src/modules/auth/oidc-security.js';

describe('EXT-02 Group 27: AEAD key rotation, TTL transition, missing key, and AAD/tag tampering', () => {
  const keyV1 = Buffer.alloc(32, 0x11);
  const keyV2 = Buffer.alloc(32, 0x22);

  function aad(overrides = {}) {
    return {
      txId: randomUUID(),
      intent: 'LOGIN',
      bindingHash: sha256Hex('browser-binding-fixture'),
      expectedEpoch: 0,
      configVersion: 1,
      purpose: 'verifier',
      ...overrides,
    };
  }

  it('seals with v1, rotates writer to v2 while retaining v1 for in-flight EXCHANGING reads, and fails closed after v1 removal', () => {
    const keyringV1 = createAeadKeyring({ v1: keyV1 }, 'v1');
    const keyringV2WithLegacy = createAeadKeyring({ v1: keyV1, v2: keyV2 }, 'v2');
    const keyringV2Only = createAeadKeyring({ v2: keyV2 }, 'v2');

    const ctx1 = aad();
    const secrets1 = generateOidcStartSecrets();
    const sealedV1 = sealVerifierBundle(
      keyringV1,
      {
        state: secrets1.state,
        nonce: secrets1.nonce,
        codeVerifier: secrets1.pkce.codeVerifier,
      },
      ctx1,
    );
    expect(sealedV1.keyVersion).toBe('v1');

    // New transaction writes with v2 while rotated keyring still reads in-flight v1 proof.
    const ctx2 = aad();
    const secrets2 = generateOidcStartSecrets();
    const sealedV2 = sealVerifierBundle(
      keyringV2WithLegacy,
      {
        state: secrets2.state,
        nonce: secrets2.nonce,
        codeVerifier: secrets2.pkce.codeVerifier,
      },
      ctx2,
    );
    expect(sealedV2.keyVersion).toBe('v2');

    const unsealedV1 = unsealVerifierBundle(keyringV2WithLegacy, sealedV1, ctx1, {
      expectedStateHash: secrets1.stateHash,
      expectedNonceHash: secrets1.nonceHash,
    });
    expect(unsealedV1.state).toBe(secrets1.state);
    expect(unsealedV1.nonce).toBe(secrets1.nonce);
    expect(unsealedV1.codeVerifier).toBe(secrets1.pkce.codeVerifier);

    const unsealedV2 = unsealVerifierBundle(keyringV2WithLegacy, sealedV2, ctx2, {
      expectedStateHash: secrets2.stateHash,
      expectedNonceHash: secrets2.nonceHash,
    });
    expect(unsealedV2.codeVerifier).toBe(secrets2.pkce.codeVerifier);

    // After v1 retirement, old v1 proof fails closed (no plaintext fallback, no key leak).
    expect(() =>
      unsealVerifierBundle(keyringV2Only, sealedV1, ctx1, {
        expectedStateHash: secrets1.stateHash,
        expectedNonceHash: secrets1.nonceHash,
      }),
    ).toThrow(/Encryption key unavailable/);
  });

  it('rejects tampered AAD, tampered auth tag, wrong keyVersion label, and mismatched state/nonce digest', () => {
    const keyring = createAeadKeyring({ v1: keyV1, v2: keyV2 }, 'v1');
    const ctx = aad({ purpose: 'claims' });
    const sealed = encryptOidcPayload(keyring, { v: 1, sub: 'g-1', email: 'u@gmail.com' }, ctx);

    // Cross-epoch AAD tampering
    expect(() => decryptOidcPayload(keyring, sealed, { ...ctx, expectedEpoch: 1 })).toThrow(
      /Proof integrity verification failed/,
    );
    // Cross-purpose AAD tampering
    expect(() => decryptOidcPayload(keyring, sealed, { ...ctx, purpose: 'verifier' })).toThrow(
      /Proof integrity verification failed/,
    );
    // Wrong key label (valid other key v2 cannot decrypt v1 ciphertext)
    expect(() => decryptOidcPayload(keyring, { ...sealed, keyVersion: 'v2' }, ctx)).toThrow(
      /Proof integrity verification failed/,
    );
    // Bit-flipped ciphertext/tag byte
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptOidcPayload(keyring, { ...sealed, ciphertext: tampered }, ctx)).toThrow(
      /Proof integrity verification failed/,
    );

    // Digest swap guard on verifier bundle
    const s = generateOidcStartSecrets();
    const vCtx = aad({ purpose: 'verifier' });
    const vSealed = sealVerifierBundle(
      keyring,
      { state: s.state, nonce: s.nonce, codeVerifier: s.pkce.codeVerifier },
      vCtx,
    );
    expect(() =>
      unsealVerifierBundle(keyring, vSealed, vCtx, {
        expectedStateHash: sha256Hex('wrong-state'),
        expectedNonceHash: s.nonceHash,
      }),
    ).toThrow(/Verifier digest verification failed/);
  });
});
