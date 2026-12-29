import { describe, expect, it, vi } from 'vitest';
import { createOidcRepository } from '../src/modules/auth/oidc.repository.js';
import { resolveOidcEnvFlags } from '../src/modules/auth/oidc.service.js';
import { sha256Hex } from '../src/modules/auth/oidc-security.js';

const BINDING_HASH = sha256Hex('browser-cookie-value-for-signup-unit-test');
const TX_COOKIE_HASH = sha256Hex('tx-cookie-value-for-signup-unit-test');
const FINISH_HASH = sha256Hex('finish-cookie-value-for-signup-unit-test');
const CONFIRMATION_ID = '11111111-1111-4111-8111-111111111111';

function createRepositoryTestHarness({
  policyRow = {
    id: 'google_oidc',
    config_version: 1,
    enabled: true,
    signup_enabled: true,
    linking_enabled: true,
  },
  txRow,
  mappedIdentity = null,
  existingEmailUser = null,
  customerRoleId = 'role-customer-1',
  onInsertUsersError = null,
  onInsertIdentityError = null,
} = {}) {
  const inserted = {
    users: [],
    user_roles: [],
    user_external_identities: [],
  };
  const txUpdates = [];
  const txStats = { committed: 0, rolledBack: 0 };
  const baseTx = txRow ?? {
    id: 'tx-signup-1',
    binding_hash: BINDING_HASH,
    tx_cookie_hash: TX_COOKIE_HASH,
    finish_hash: FINISH_HASH,
    confirmation_id: CONFIRMATION_ID,
    link_user_id: null,
    intent: 'LOGIN',
    phase: 'EXCHANGING',
    step: null,
    return_key: 'MOVIES',
    claim_id: 'claim-1',
    claim_expires_at: new Date(Date.now() + 10_000),
    expected_epoch: 0,
    config_version: policyRow.config_version,
    created_at: new Date(Date.now() - 5_000),
    expires_at: new Date(Date.now() + 120_000),
    finish_expires_at: new Date(Date.now() + 60_000),
    claims_ciphertext: 'sealed',
    aead_key_version: 'k1',
  };

  const database = {
    async transaction(fn) {
      const trx = (table) => {
        const filters = {};
        let rawEmailTarget = null;
        const builder = {
          where(cond) {
            if (cond && typeof cond === 'object') Object.assign(filters, cond);
            return builder;
          },
          whereRaw(_sql, params) {
            rawEmailTarget = params?.[0] ?? null;
            return builder;
          },
          forUpdate() {
            return builder;
          },
          async first() {
            if (table === 'oidc_transactions') return { ...baseTx };
            if (table === 'oidc_browser_epochs') {
              return { binding_hash: BINDING_HASH, epoch: 0, current_family_id: null };
            }
            if (table === 'user_external_identities') {
              return mappedIdentity;
            }
            if (table === 'users') {
              if (rawEmailTarget && existingEmailUser) {
                return existingEmailUser.email === rawEmailTarget ? existingEmailUser : null;
              }
              if (filters.id && existingEmailUser && filters.id === existingEmailUser.id) {
                return existingEmailUser;
              }
              return null;
            }
            if (table === 'roles' && filters.code === 'customer') {
              return customerRoleId ? { id: customerRoleId } : null;
            }
            return null;
          },
          async update(patch) {
            if (table === 'oidc_transactions') {
              txUpdates.push(patch);
              Object.assign(baseTx, patch);
            }
            return 1;
          },
          insert(payload) {
            if (table === 'users') {
              if (onInsertUsersError) throw onInsertUsersError;
              inserted.users.push(payload);
              return {
                returning: async () => [payload],
              };
            }
            if (table === 'user_roles') inserted.user_roles.push(payload);
            if (table === 'user_external_identities') {
              if (onInsertIdentityError) throw onInsertIdentityError;
              inserted.user_external_identities.push(payload);
            }
            return Promise.resolve([payload]);
          },
        };
        return builder;
      };
      trx.raw = async (sql) => {
        if (sql.includes('transaction_isolation')) {
          return { rows: [{ lock_timeout: '2000ms', isolation: 'read committed' }] };
        }
        if (sql.includes('FROM public.oidc_policy_versions')) {
          return { rows: [policyRow] };
        }
        return { rows: [] };
      };
      try {
        const res = await fn(trx);
        txStats.committed += 1;
        return res;
      } catch (err) {
        txStats.rolledBack += 1;
        throw err;
      }
    },
  };

  return {
    repo: createOidcRepository(database),
    baseTx,
    inserted,
    txUpdates,
    txStats,
  };
}

describe('EXT-02 opt-in Google customer signup (lightweight unit)', () => {
  it('resolveOidcEnvFlags keeps signupEnabled default-off unless both enabled and signup flag are true', () => {
    expect(resolveOidcEnvFlags({})).toEqual({
      enabled: false,
      signupEnabled: false,
      linkingEnabled: false,
    });
    expect(
      resolveOidcEnvFlags({ GOOGLE_OIDC_ENABLED: 'false', GOOGLE_OIDC_SIGNUP_ENABLED: 'true' }),
    ).toEqual({
      enabled: false,
      signupEnabled: false,
      linkingEnabled: false,
    });
    expect(
      resolveOidcEnvFlags({ GOOGLE_OIDC_ENABLED: 'true', GOOGLE_OIDC_SIGNUP_ENABLED: 'true' }),
    ).toEqual({
      enabled: true,
      signupEnabled: true,
      linkingEnabled: false,
    });
  });

  it('readCapabilities exposes signupEnabled only when env and DB policy both allow signup', async () => {
    const bothEnabled = createRepositoryTestHarness().repo;
    await expect(
      bothEnabled.readCapabilities({ enabled: true, signupEnabled: true, linkingEnabled: true }),
    ).resolves.toEqual({
      enabled: true,
      signupEnabled: true,
      linkingEnabled: true,
    });

    const dbDisabled = createRepositoryTestHarness({
      policyRow: {
        id: 'google_oidc',
        config_version: 1,
        enabled: true,
        signup_enabled: false,
        linking_enabled: true,
      },
    }).repo;
    await expect(
      dbDisabled.readCapabilities({ enabled: true, signupEnabled: true, linkingEnabled: true }),
    ).resolves.toEqual({
      enabled: true,
      signupEnabled: false,
      linkingEnabled: true,
    });
  });

  it('finalizeReady prepares CREATE claims only for new authoritative verified emails and blocks email collisions or non-authoritative domains', async () => {
    // 1) Happy path -> step CREATE
    const okHarness = createRepositoryTestHarness();
    let sealedPayload = null;
    const readyRes = await okHarness.repo.finalizeReady({
      envFlags: { enabled: true, signupEnabled: true, linkingEnabled: false },
      txId: 'tx-signup-1',
      claimId: 'claim-1',
      identity: {
        subject: 'google-sub-1',
        email: 'new.user@gmail.com',
        emailVerified: true,
        emailAuthoritative: true,
      },
      confirmationId: CONFIRMATION_ID,
      finishHash: FINISH_HASH,
      sealClaims: (payload) => {
        sealedPayload = payload;
        return { keyVersion: 'k1', ciphertext: 'cipher' };
      },
    });
    expect(readyRes.outcome).toBe('READY');
    expect(readyRes.step).toBe('CREATE');
    expect(sealedPayload).toEqual({
      v: 1,
      sub: 'google-sub-1',
      email: 'new.user@gmail.com',
      createCustomer: true,
    });

    // 2) Non-authoritative domain -> EMAIL_NOT_AUTHORITATIVE (403)
    const nonAuthHarness = createRepositoryTestHarness();
    const nonAuthRes = await nonAuthHarness.repo.finalizeReady({
      envFlags: { enabled: true, signupEnabled: true, linkingEnabled: false },
      txId: 'tx-signup-1',
      claimId: 'claim-1',
      identity: {
        subject: 'google-sub-2',
        email: 'user@thirdparty.example',
        emailVerified: true,
        emailAuthoritative: false,
      },
      confirmationId: CONFIRMATION_ID,
      finishHash: FINISH_HASH,
      sealClaims: vi.fn(),
    });
    expect(nonAuthRes).toMatchObject({
      outcome: 'TERMINAL',
      status: 403,
      code: 'OIDC_NOT_ALLOWED',
    });
    expect(nonAuthHarness.txUpdates[0].terminal_reason).toBe('EMAIL_NOT_AUTHORITATIVE');

    // 3) Existing local account email -> EMAIL_ALREADY_REGISTERED_UNLINKED (zero auto-link)
    const collisionHarness = createRepositoryTestHarness({
      existingEmailUser: { id: 'existing-user-1', email: 'taken@gmail.com' },
    });
    const collisionRes = await collisionHarness.repo.finalizeReady({
      envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
      txId: 'tx-signup-1',
      claimId: 'claim-1',
      identity: {
        subject: 'google-sub-3',
        email: 'taken@gmail.com',
        emailVerified: true,
        emailAuthoritative: true,
      },
      confirmationId: CONFIRMATION_ID,
      finishHash: FINISH_HASH,
      sealClaims: vi.fn(),
    });
    expect(collisionRes).toMatchObject({
      outcome: 'TERMINAL',
      status: 403,
      code: 'OIDC_NOT_ALLOWED',
    });
    expect(collisionHarness.txUpdates[0].terminal_reason).toBe('EMAIL_ALREADY_REGISTERED_UNLINKED');
  });

  it('completeTransaction inserts passwordless customer, assigns customer role, links Google identity, and starts GOOGLE_OIDC session', async () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    const createHarness = createRepositoryTestHarness({
      txRow: {
        id: 'tx-create-1',
        binding_hash: BINDING_HASH,
        tx_cookie_hash: TX_COOKIE_HASH,
        finish_hash: FINISH_HASH,
        confirmation_id: CONFIRMATION_ID,
        link_user_id: null,
        intent: 'LOGIN',
        phase: 'READY',
        step: 'CREATE',
        return_key: 'HOME',
        expected_epoch: 0,
        config_version: 1,
        expires_at: new Date(now.getTime() + 120_000),
        finish_expires_at: new Date(now.getTime() + 60_000),
        claims_ciphertext: 'sealed',
        aead_key_version: 'k1',
      },
    });
    const callOrder = [];
    const origUpdate = createHarness.txUpdates;
    const authRepository = {
      createRefreshSession: vi.fn(async (args) => {
        callOrder.push({
          fn: 'createRefreshSession',
          txPhaseAtCall: createHarness.baseTx.phase,
          args,
        });
        return { familyId: 'fam-google-1' };
      }),
    };

    const result = await createHarness.repo.completeTransaction({
      envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
      bindingHash: BINDING_HASH,
      txCookieHash: TX_COOKIE_HASH,
      finishHash: FINISH_HASH,
      confirmationId: CONFIRMATION_ID,
      nextRefreshTokenHash: sha256Hex('next-refresh-token'),
      refreshExpiresAt: new Date(now.getTime() + 600_000),
      unsealClaims: () => ({
        v: 1,
        sub: 'google-sub-new',
        email: 'a+promo@gmail.com',
        createCustomer: true,
      }),
      authRepository,
      now,
    });

    expect(createHarness.inserted.users).toHaveLength(1);
    expect(createHarness.inserted.users[0]).toMatchObject({
      email: 'a+promo@gmail.com',
      password_hash: null,
      full_name: 'Cinebook Member',
      phone: null,
      status: 'ACTIVE',
      email_verified_at: now,
      security_version: 0,
    });

    // Multi-word email local part is formatted cleanly as title-cased words
    const namedHarness = createRepositoryTestHarness({
      txRow: {
        id: 'tx-create-named',
        binding_hash: BINDING_HASH,
        tx_cookie_hash: TX_COOKIE_HASH,
        finish_hash: FINISH_HASH,
        confirmation_id: CONFIRMATION_ID,
        link_user_id: null,
        intent: 'LOGIN',
        phase: 'READY',
        step: 'CREATE',
        return_key: 'MOVIES',
        expected_epoch: 0,
        config_version: 1,
        expires_at: new Date(now.getTime() + 120_000),
        finish_expires_at: new Date(now.getTime() + 60_000),
        claims_ciphertext: 'sealed',
        aead_key_version: 'k1',
      },
    });
    const namedRes = await namedHarness.repo.completeTransaction({
      envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
      bindingHash: BINDING_HASH,
      txCookieHash: TX_COOKIE_HASH,
      finishHash: FINISH_HASH,
      confirmationId: CONFIRMATION_ID,
      nextRefreshTokenHash: sha256Hex('next-refresh-token-named'),
      refreshExpiresAt: new Date(now.getTime() + 600_000),
      unsealClaims: () => ({
        v: 1,
        sub: 'google-sub-named',
        email: 'nguyen.van-a@gmail.com',
        createCustomer: true,
      }),
      authRepository: {
        createRefreshSession: vi.fn(async () => ({ familyId: 'fam-google-named' })),
      },
      now,
    });
    expect(namedRes.user.fullName).toBe('Nguyen Van A');
    expect(createHarness.inserted.user_roles).toHaveLength(1);
    expect(createHarness.inserted.user_roles[0].role_id).toBe('role-customer-1');
    expect(createHarness.inserted.user_external_identities).toHaveLength(1);
    expect(createHarness.inserted.user_external_identities[0]).toMatchObject({
      provider: 'google',
      subject: 'google-sub-new',
      linked_at: now,
      last_login_at: now,
    });
    expect(origUpdate.some((u) => u.phase === 'CONSUMED')).toBe(true);
    expect(callOrder[0].txPhaseAtCall).toBe('CONSUMED');
    expect(callOrder[0].args.authMethod).toBe('GOOGLE_OIDC');
    expect(result).toEqual({
      intent: 'LOGIN',
      familyId: 'fam-google-1',
      user: {
        id: createHarness.inserted.users[0].id,
        email: 'a+promo@gmail.com',
        fullName: 'Cinebook Member',
        status: 'ACTIVE',
        roles: ['customer'],
      },
    });
  });

  it('completeTransaction fails closed on policy disable and maps concurrent 23505 collisions safely', async () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    const mkTx = () => ({
      id: 'tx-create-race',
      binding_hash: BINDING_HASH,
      tx_cookie_hash: TX_COOKIE_HASH,
      finish_hash: FINISH_HASH,
      confirmation_id: CONFIRMATION_ID,
      link_user_id: null,
      intent: 'LOGIN',
      phase: 'READY',
      step: 'CREATE',
      return_key: 'HOME',
      expected_epoch: 0,
      config_version: 1,
      expires_at: new Date(now.getTime() + 120_000),
      finish_expires_at: new Date(now.getTime() + 60_000),
      claims_ciphertext: 'sealed',
      aead_key_version: 'k1',
    });

    // Disabled policy between callback & complete -> commits CANCELLED before throwing 409 OIDC_CONFIG_CHANGED
    const disabledHarness = createRepositoryTestHarness({ txRow: mkTx() });
    await expect(
      disabledHarness.repo.completeTransaction({
        envFlags: { enabled: true, signupEnabled: false, linkingEnabled: true },
        bindingHash: BINDING_HASH,
        txCookieHash: TX_COOKIE_HASH,
        finishHash: FINISH_HASH,
        confirmationId: CONFIRMATION_ID,
        nextRefreshTokenHash: sha256Hex('next-refresh-token'),
        refreshExpiresAt: new Date(now.getTime() + 600_000),
        unsealClaims: () => ({
          v: 1,
          sub: 'google-sub-race',
          email: 'race@gmail.com',
          createCustomer: true,
        }),
        authRepository: { createRefreshSession: vi.fn() },
        now,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_CONFIG_CHANGED' });
    expect(disabledHarness.txStats).toEqual({ committed: 1, rolledBack: 0 });
    expect(disabledHarness.baseTx.phase).toBe('CANCELLED');
    expect(disabledHarness.baseTx.terminal_reason).toBe('POLICY_DISABLED_AT_COMPLETE');

    // Concurrent local registration before completeTransaction -> commits FAILED before throwing 403 OIDC_NOT_ALLOWED
    const lateEmailHarness = createRepositoryTestHarness({
      txRow: mkTx(),
      existingEmailUser: { id: 'existing-late-1', email: 'race@gmail.com' },
    });
    await expect(
      lateEmailHarness.repo.completeTransaction({
        envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
        bindingHash: BINDING_HASH,
        txCookieHash: TX_COOKIE_HASH,
        finishHash: FINISH_HASH,
        confirmationId: CONFIRMATION_ID,
        nextRefreshTokenHash: sha256Hex('next-refresh-token'),
        refreshExpiresAt: new Date(now.getTime() + 600_000),
        unsealClaims: () => ({
          v: 1,
          sub: 'google-sub-race',
          email: 'race@gmail.com',
          createCustomer: true,
        }),
        authRepository: { createRefreshSession: vi.fn() },
        now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'OIDC_NOT_ALLOWED' });
    expect(lateEmailHarness.txStats).toEqual({ committed: 1, rolledBack: 0 });
    expect(lateEmailHarness.baseTx.phase).toBe('FAILED');
    expect(lateEmailHarness.baseTx.terminal_reason).toBe('EMAIL_ALREADY_REGISTERED_UNLINKED');

    // PG 23505 uq_users_email_normalized -> 403 OIDC_NOT_ALLOWED (no 500)
    const emailRaceErr = Object.assign(new Error('dup email'), {
      code: '23505',
      constraint: 'uq_users_email_normalized',
    });
    const emailRaceHarness = createRepositoryTestHarness({
      txRow: mkTx(),
      onInsertUsersError: emailRaceErr,
    });
    await expect(
      emailRaceHarness.repo.completeTransaction({
        envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
        bindingHash: BINDING_HASH,
        txCookieHash: TX_COOKIE_HASH,
        finishHash: FINISH_HASH,
        confirmationId: CONFIRMATION_ID,
        nextRefreshTokenHash: sha256Hex('next-refresh-token'),
        refreshExpiresAt: new Date(now.getTime() + 600_000),
        unsealClaims: () => ({
          v: 1,
          sub: 'google-sub-race',
          email: 'race@gmail.com',
          createCustomer: true,
        }),
        authRepository: { createRefreshSession: vi.fn() },
        now,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'OIDC_NOT_ALLOWED' });
    expect(emailRaceHarness.txStats).toEqual({ committed: 0, rolledBack: 1 });

    // PG 23505 uq_uei_provider_subject -> 409 OIDC_RESTART_REQUIRED (no 500)
    const identityRaceErr = Object.assign(new Error('dup google sub'), {
      code: '23505',
      constraint: 'uq_uei_provider_subject',
    });
    const identityRaceHarness = createRepositoryTestHarness({
      txRow: mkTx(),
      onInsertIdentityError: identityRaceErr,
    });
    await expect(
      identityRaceHarness.repo.completeTransaction({
        envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
        bindingHash: BINDING_HASH,
        txCookieHash: TX_COOKIE_HASH,
        finishHash: FINISH_HASH,
        confirmationId: CONFIRMATION_ID,
        nextRefreshTokenHash: sha256Hex('next-refresh-token'),
        refreshExpiresAt: new Date(now.getTime() + 600_000),
        unsealClaims: () => ({
          v: 1,
          sub: 'google-sub-race',
          email: 'unique-race@gmail.com',
          createCustomer: true,
        }),
        authRepository: { createRefreshSession: vi.fn() },
        now,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_RESTART_REQUIRED' });
    expect(identityRaceHarness.txStats).toEqual({ committed: 0, rolledBack: 1 });
  });
});
