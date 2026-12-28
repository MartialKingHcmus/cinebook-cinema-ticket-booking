import { describe, expect, it } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcrypt';
import { createApp } from '../src/app.js';
import { createAuthRouter } from '../src/modules/auth/auth.router.js';
import { createOidcRepository } from '../src/modules/auth/oidc.repository.js';
import { createOidcRouter } from '../src/modules/auth/oidc.router.js';
import { createOidcService } from '../src/modules/auth/oidc.service.js';
import {
  createAeadKeyring,
  evaluatePolicySnapshot,
  sha256Hex,
} from '../src/modules/auth/oidc-security.js';
import { seedDemoUser, DEMO_USERS } from '../src/db/fixtures/auth-demo.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_KEYRING = createAeadKeyring({ k1: Buffer.alloc(32, 7) }, 'k1');
const VALID_COOKIE = 'a'.repeat(43);
const VALID_TX = 'b'.repeat(43);
const VALID_FINISH = 'c'.repeat(43);

async function makeEd25519PrivateCryptoKey() {
  const pair = await globalThis.crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return pair.privateKey;
}

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

describe('EXT-02 Phase 5 security fixes & group 28 policy-disable (lightweight unit/HTTP)', () => {
  it('F1: LINK start passes verifiedPasswordHashDigest to openTransaction to close TOCTOU window', async () => {
    const privateKey = await makeEd25519PrivateCryptoKey();
    const realHash = await bcrypt.hash('CurrentPass#1234', 4);
    let capturedOpenArgs = null;
    const oidcRepo = {
      async openTransaction(args) {
        capturedOpenArgs = args;
        return { txId: 't1', expectedEpoch: 0, configVersion: 1, expiresAt: new Date() };
      },
    };
    const authRepo = {
      async findPasswordHashById() {
        return { id: 'u1', status: 'ACTIVE', password_hash: realHash };
      },
    };
    const provider = {
      async buildAuthorizationUrl() {
        return new URL('https://accounts.google.com/o/oauth2/v2/auth?state=s');
      },
    };
    const service = createOidcService({
      oidcRepository: oidcRepo,
      authRepository: authRepo,
      provider,
      keyring: TEST_KEYRING,
      envFlags: { enabled: true, signupEnabled: false, linkingEnabled: true },
      privateKey,
      webOrigin: WEB_ORIGIN,
    });

    await service.start({
      intent: 'LINK',
      returnKey: 'PROFILE',
      currentPassword: 'CurrentPass#1234',
      rawBrowserCookie: VALID_COOKIE,
      principal: { id: 'u1', sessionId: 's1' },
    });

    expect(capturedOpenArgs.verifiedPasswordHashDigest).toBe(sha256Hex(realHash));
  });

  it('F2: strictOidcJsonParser rejects non-exact MIME prefixes (application/json-evil) with 415', async () => {
    const mockService = {
      assertTrustedOrigin() {},
      async bindBrowser() {
        return { bound: true, browserCookie: VALID_COOKIE };
      },
    };
    const app = express();
    app.use(cookieParser());
    app.use(
      '/api/v1/auth/google',
      createOidcRouter({
        service: mockService,
        optionalAuthenticate: () => (_req, _res, next) => next(),
        rateLimitMiddleware: false,
      }),
    );
    app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ code: err.code }));

    const { server, baseUrl } = await startServer(app);
    try {
      const badMime = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json-evil' },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      expect(badMime.status).toBe(415);

      const charsetMime = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      expect(charsetMime.status).toBe(200);

      const dupKey = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json' },
        body: '{"intent":"BIND","\\u0069ntent":"BIND"}',
      });
      expect(dupKey.status).toBe(400);

      const dupCookie = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
          'Content-Type': 'application/json',
          Cookie: `cb_oidc_browser=${VALID_COOKIE}; cb_oidc_browser=${VALID_TX}`,
        },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      expect(dupCookie.status).toBe(400);

      const tooBig = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'BIND', pad: 'x'.repeat(9000) }),
      });
      expect(tooBig.status).toBe(413);
    } finally {
      await stopServer(server);
    }
  });

  it('F3: recordBoundProviderOutcome rejects stale config_version with 409 OIDC_CONFIG_CHANGED', async () => {
    const bindingHash = sha256Hex(VALID_COOKIE);
    const txCookieHash = sha256Hex(VALID_TX);
    const stateHash = sha256Hex('state-val');
    const makeDb = () => ({
      async transaction(fn) {
        const trx = (table) => ({
          where() {
            return this;
          },
          forUpdate() {
            return this;
          },
          async first() {
            if (table === 'oidc_browser_epochs') {
              return { binding_hash: bindingHash, epoch: 0 };
            }
            return {
              id: 'tx-1',
              binding_hash: bindingHash,
              tx_cookie_hash: txCookieHash,
              link_user_id: null,
              phase: 'OPEN',
              expected_epoch: 0,
              config_version: 1,
              expires_at: new Date(Date.now() + 60_000),
            };
          },
          async update() {
            throw new Error('must not update stale config_version row');
          },
        });
        trx.raw = async (sql) => {
          if (sql.includes('transaction_isolation')) {
            return { rows: [{ lock_timeout: '2000ms', isolation: 'read committed' }] };
          }
          if (sql.includes('FROM public.oidc_policy_versions')) {
            return {
              rows: [
                {
                  id: 'google_oidc',
                  config_version: 2,
                  enabled: true,
                  signup_enabled: false,
                  linking_enabled: false,
                },
              ],
            };
          }
          return { rows: [] };
        };
        return fn(trx);
      },
    });

    const repo = createOidcRepository(makeDb());
    await expect(
      repo.recordBoundProviderOutcome({
        envFlags: { enabled: true, signupEnabled: false, linkingEnabled: false },
        stateHash,
        bindingHash,
        txCookieHash,
        outcomePhase: 'CANCELLED',
        terminalReason: 'PROVIDER_ACCESS_DENIED',
        finishHash: sha256Hex(VALID_FINISH),
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_CONFIG_CHANGED' });
  });

  it('F4: completeTransaction re-verifies binding_hash and tx_cookie_hash post-lock', async () => {
    const bindingHash = sha256Hex(VALID_COOKIE);
    const txCookieHash = sha256Hex(VALID_TX);
    const tamperedBindingHash = sha256Hex('z'.repeat(43));
    let txReads = 0;
    const makeDb = () => ({
      async transaction(fn) {
        const trx = (table) => ({
          where() {
            return this;
          },
          forUpdate() {
            return this;
          },
          async first() {
            if (table === 'users') return { id: 'u1', status: 'ACTIVE', security_version: 0 };
            if (table === 'oidc_browser_epochs') return { binding_hash: bindingHash, epoch: 0 };
            txReads += 1;
            return {
              id: 'tx-1',
              intent: 'LOGIN',
              phase: 'READY',
              binding_hash: txReads === 1 ? bindingHash : tamperedBindingHash,
              tx_cookie_hash: txCookieHash,
              expected_epoch: 0,
              config_version: 1,
              confirmation_id: '11111111-1111-4111-8111-111111111111',
              aead_key_version: 'k1',
              claims_ciphertext: Buffer.from('x'),
              expires_at: new Date(Date.now() + 60_000),
              finish_expires_at: new Date(Date.now() + 60_000),
            };
          },
        });
        trx.raw = async (sql) => {
          if (sql.includes('transaction_isolation')) {
            return { rows: [{ lock_timeout: '2000ms', isolation: 'read committed' }] };
          }
          if (sql.includes('FROM public.oidc_policy_versions')) {
            return {
              rows: [
                {
                  id: 'google_oidc',
                  config_version: 1,
                  enabled: true,
                  signup_enabled: false,
                  linking_enabled: false,
                },
              ],
            };
          }
          return { rows: [] };
        };
        return fn(trx);
      },
    });

    const repo = createOidcRepository(makeDb());
    await expect(
      repo.completeTransaction({
        envFlags: { enabled: true, signupEnabled: false, linkingEnabled: false },
        bindingHash,
        txCookieHash,
        finishHash: sha256Hex(VALID_FINISH),
        confirmationId: '11111111-1111-4111-8111-111111111111',
        nextRefreshTokenHash: sha256Hex('r'.repeat(43)),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
        unsealClaims: () => ({ mappedUserId: 'u1', sub: 's1', sv: 0 }),
        authRepository: {},
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_RESTART_REQUIRED' });
  });

  it('F5: auth-demo seedDemoUser fails explicitly instead of bcrypt TypeError when password_hash is NULL', async () => {
    const fakeTrx = (table) => {
      if (table === 'users') {
        return {
          where() {
            return {
              orWhereRaw() {
                return {
                  async forUpdate() {
                    return [
                      {
                        ...DEMO_USERS.customer,
                        status: 'ACTIVE',
                        email_verified_at: new Date(),
                        password_hash: null,
                      },
                    ];
                  },
                };
              },
            };
          },
        };
      }
      return {
        join() {
          return this;
        },
        where() {
          return this;
        },
        select() {
          return this;
        },
        async orderBy() {
          return [{ id: '00000000-0000-4000-8000-000000000001', code: 'customer' }];
        },
      };
    };

    await expect(seedDemoUser(fakeTrx, 'customer', 'SafeDemoPass#123')).rejects.toThrow(
      /TV1 demo user fixture conflict for customer/,
    );
  });

  it('CR-03: stale /refresh 401 and mismatched /logout do not emit Set-Cookie clear for cb_refresh', async () => {
    const mockAuthService = {
      assertTrustedOrigin() {},
      async refresh() {
        const err = new Error('stale');
        err.status = 401;
        err.code = 'INVALID_REFRESH_TOKEN';
        err.clearRefreshCookie = false;
        throw err;
      },
      async logout() {
        return { shouldClearCookie: false };
      },
    };
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        service: mockAuthService,
        authenticate: () => (_req, _res, next) => next(),
        rateLimitMiddleware: false,
      }),
    );
    app.use((err, _req, res, _next) =>
      res.status(err.status ?? 500).json({ error: { code: err.code } }),
    );

    const { server, baseUrl } = await startServer(app);
    try {
      const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
          Cookie: `cb_refresh=${VALID_FINISH}; cb_oidc_browser=${VALID_COOKIE}`,
        },
      });
      expect(refreshRes.status).toBe(401);
      expect(refreshRes.headers.get('set-cookie')).toBeNull();

      const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
          Cookie: `cb_refresh=${VALID_FINISH}; cb_oidc_browser=${VALID_COOKIE}`,
        },
      });
      expect(logoutRes.status).toBe(204);
      expect(logoutRes.headers.get('set-cookie')).toBeNull();
    } finally {
      await stopServer(server);
    }
  });

  it('Unmounted /api/v1/auth/google/* returns 404 without global 1MB JSON parsing', async () => {
    const app = createApp({
      database: {},
      settings: {
        webOrigin: WEB_ORIGIN,
        globalRateLimit: { windowMs: 60_000, max: 100 },
      },
      featureConfig: false,
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json-must-not-be-parsed',
      });
      expect(res.status).toBe(404);
    } finally {
      await stopServer(server);
    }
  });

  it('Group 28 (unit): policy snapshot disables both replicas immediately and rejects stale config_version', () => {
    const envFlags = { enabled: true, signupEnabled: false, linkingEnabled: true };
    const v1 = evaluatePolicySnapshot(
      {
        id: 'google_oidc',
        config_version: 1,
        enabled: true,
        signup_enabled: false,
        linking_enabled: true,
      },
      envFlags,
    );
    expect(v1.enabled).toBe(true);
    expect(v1.linkingEnabled).toBe(true);

    const v2 = evaluatePolicySnapshot(
      {
        id: 'google_oidc',
        config_version: 2,
        enabled: false,
        signup_enabled: false,
        linking_enabled: false,
      },
      envFlags,
    );
    expect(v2.enabled).toBe(false);
    expect(v2.linkingEnabled).toBe(false);
    expect(v2.signupEnabled).toBe(false);

    expect(() =>
      evaluatePolicySnapshot(
        {
          id: 'google_oidc',
          config_version: 2,
          enabled: false,
          signup_enabled: false,
          linking_enabled: false,
        },
        envFlags,
        { expectedConfigVersion: 1 },
      ),
    ).toThrow(/Authentication configuration changed/);
  });
});
