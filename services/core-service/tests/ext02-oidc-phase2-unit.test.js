import http from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '@cinebook/contracts/http-errors';
import {
  CR06_OPERATOR_AND_CLEANUP_ROUTINE_PROPOSAL,
  OIDC_POLICY_ADVISORY_LOCK_KEY,
  OIDC_POLICY_SINGLETON_ID,
  updatePolicyWithExclusiveLock,
} from '../src/modules/auth/oidc-policy.js';
import {
  classifyVerifiedGoogleEmail,
  createGoogleOidcProvider,
} from '../src/modules/auth/oidc-provider.js';
import { generateOidcStartSecrets, sha256Hex } from '../src/modules/auth/oidc-security.js';
import { parseOidcCallbackQuery } from '../src/modules/auth/oidc.schemas.js';
import { UNIFIED_AUTH_LOCK_ORDER } from '../src/modules/auth/auth.repository.js';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { createAuthRouter } from '../src/modules/auth/auth.router.js';

const CLIENT_ID = 'cinebook-test-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'CANARY_CLIENT_SECRET_NEVER_LEAK_9988';
const REDIRECT_URI = 'http://127.0.0.1:3001/api/v1/auth/google/callback';

async function startLoopbackOidcFixture() {
  const validRsa = await generateKeyPair('RS256', { modulusLength: 2048 });
  const rogueRsa = await generateKeyPair('RS256', { modulusLength: 2048 });
  const validEc = await generateKeyPair('ES256');
  const validJwk = await exportJWK(validRsa.publicKey);
  validJwk.kid = 'fixture-rsa-1';
  validJwk.alg = 'RS256';
  validJwk.use = 'sig';

  let nextTokenHandler = null;
  let issuerBaseUrl = '';

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', issuerBaseUrl);
    if (reqUrl.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer: issuerBaseUrl,
          authorization_endpoint: `${issuerBaseUrl}/auth`,
          token_endpoint: `${issuerBaseUrl}/token`,
          jwks_uri: `${issuerBaseUrl}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256', 'ES256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ keys: [validJwk] }));
      return;
    }
    if (reqUrl.pathname === '/token' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const params = new URLSearchParams(bodyStr);
      if (nextTokenHandler) {
        await nextTokenHandler(params, res, issuerBaseUrl);
        return;
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  issuerBaseUrl = `http://127.0.0.1:${addr.port}`;

  async function signToken(
    claims,
    { key = validRsa.privateKey, alg = 'RS256', kid = 'fixture-rsa-1' } = {},
  ) {
    return new SignJWT(claims).setProtectedHeader({ alg, kid, typ: 'JWT' }).sign(key);
  }

  return {
    issuerBaseUrl,
    validRsa,
    rogueRsa,
    validEc,
    signToken,
    setTokenHandler(fn) {
      nextTokenHandler = fn;
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function buildValidClaims(issuerUrl, nonce, overrides = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    iss: issuerUrl,
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: '10876543210CaseSub',
    email: 'User.Test@Gmail.com',
    email_verified: true,
    nonce,
    iat: nowSec - 5,
    nbf: nowSec - 5,
    exp: nowSec + 300,
    ...overrides,
  };
}

describe('EXT-02 Phase 2D openid-client@6.9.1 provider adapter (CR-01)', () => {
  let fixture;
  let provider;

  beforeAll(async () => {
    fixture = await startLoopbackOidcFixture();
    provider = createGoogleOidcProvider({
      issuerUrl: fixture.issuerBaseUrl,
      expectedAuthorizationEndpoint: `${fixture.issuerBaseUrl}/auth`,
      expectedIssuer: fixture.issuerBaseUrl,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      expectedAudience: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      timeoutMs: 1_500,
      allowInsecureRequestsForTestOnly: true,
    });
    await provider.initialize();
  });

  afterAll(async () => {
    await fixture?.close();
  });

  it('refuses allowInsecureRequestsForTestOnly on non-loopback or non-test environments', () => {
    expect(() =>
      createGoogleOidcProvider({
        issuerUrl: 'http://accounts.example.com',
        expectedAuthorizationEndpoint: 'http://accounts.example.com/auth',
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        redirectUri: REDIRECT_URI,
        allowInsecureRequestsForTestOnly: true,
      }),
    ).toThrow(/forbidden/i);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        createGoogleOidcProvider({
          issuerUrl: fixture.issuerBaseUrl,
          expectedAuthorizationEndpoint: `${fixture.issuerBaseUrl}/auth`,
          clientId: CLIENT_ID,
          clientSecret: CLIENT_SECRET,
          redirectUri: REDIRECT_URI,
          allowInsecureRequestsForTestOnly: true,
        }),
      ).toThrow(/forbidden/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('builds strict S256 openid+email authorization URLs', async () => {
    const secrets = generateOidcStartSecrets();
    const url = await provider.buildAuthorizationUrl({
      state: secrets.state,
      nonce: secrets.nonce,
      codeChallenge: secrets.pkce.codeChallenge,
    });
    expect(url.origin + url.pathname).toBe(`${fixture.issuerBaseUrl}/auth`);
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(secrets.pkce.codeChallenge);
    expect(url.searchParams.get('state')).toBe(secrets.state);
    expect(url.searchParams.get('nonce')).toBe(secrets.nonce);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
  });

  it('accepts valid RS256 ID token and discards Google access/refresh/id tokens', async () => {
    const secrets = generateOidcStartSecrets();
    const idToken = await fixture.signToken(buildValidClaims(fixture.issuerBaseUrl, secrets.nonce));
    fixture.setTokenHandler((params, res) => {
      expect(params.get('code_verifier')).toBe(secrets.pkce.codeVerifier);
      expect(params.get('redirect_uri')).toBe(REDIRECT_URI);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'GOOGLE_ACCESS_TOKEN_MUST_BE_DROPPED',
          refresh_token: 'GOOGLE_REFRESH_TOKEN_MUST_BE_DROPPED',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
        }),
      );
    });

    const callbackUrl = new URL(
      `${REDIRECT_URI}?code=AUTH_CODE_1&state=${encodeURIComponent(secrets.state)}`,
    );
    const identity = await provider.exchangeAuthorizationCode({
      currentUrl: callbackUrl,
      expectedState: secrets.state,
      expectedNonce: secrets.nonce,
      pkceCodeVerifier: secrets.pkce.codeVerifier,
    });

    expect(identity).toEqual({
      subject: '10876543210CaseSub',
      email: 'user.test@gmail.com',
      emailVerified: true,
      emailAuthoritative: true,
      hostedDomain: null,
    });
    expect('access_token' in identity).toBe(false);
    expect('refresh_token' in identity).toBe(false);
    expect('id_token' in identity).toBe(false);
  });

  it('sends configured redirect_uri when callbackUrl comes from parseOidcCallbackQuery placeholder origin', async () => {
    const secrets = generateOidcStartSecrets();
    const idToken = await fixture.signToken(buildValidClaims(fixture.issuerBaseUrl, secrets.nonce));
    let observedRedirectUri = null;
    fixture.setTokenHandler((params, res) => {
      observedRedirectUri = params.get('redirect_uri');
      if (observedRedirectUri !== REDIRECT_URI) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'redirect_uri_mismatch' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'DROP_ME',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
        }),
      );
    });

    const parsed = parseOidcCallbackQuery(
      `/api/v1/auth/google/callback?code=REAL_CODE&state=${encodeURIComponent(secrets.state)}`,
      fixture.issuerBaseUrl,
    );
    expect(parsed.callbackUrl.origin).toBe('http://localhost');

    const identity = await provider.exchangeAuthorizationCode({
      currentUrl: parsed.callbackUrl,
      expectedState: secrets.state,
      expectedNonce: secrets.nonce,
      pkceCodeVerifier: secrets.pkce.codeVerifier,
    });

    expect(observedRedirectUri).toBe(REDIRECT_URI);
    expect(identity.subject).toBe('10876543210CaseSub');
  });

  it('classifies Workspace hd as authoritative and third-party mailbox without hd as non-authoritative', () => {
    expect(
      classifyVerifiedGoogleEmail({
        email: 'alice@corp.example',
        email_verified: true,
        hd: 'corp.example',
      }),
    ).toEqual({
      email: 'alice@corp.example',
      emailVerified: true,
      emailAuthoritative: true,
      hostedDomain: 'corp.example',
    });

    expect(
      classifyVerifiedGoogleEmail({
        email: 'bob@other-mail.example',
        email_verified: true,
      }),
    ).toEqual({
      email: 'bob@other-mail.example',
      emailVerified: true,
      emailAuthoritative: false,
      hostedDomain: null,
    });

    expect(() =>
      classifyVerifiedGoogleEmail({ email: 'a@gmail.com', email_verified: 'true' }),
    ).toThrow(/not verified/i);
    expect(() =>
      classifyVerifiedGoogleEmail({ email: 'a@gmail.com', email_verified: false }),
    ).toThrow(/not verified/i);
  });

  it('rejects negative signature (same kid signed by rogue RSA key) via enableNonRepudiationChecks', async () => {
    const secrets = generateOidcStartSecrets();
    const forgedIdToken = await fixture.signToken(
      buildValidClaims(fixture.issuerBaseUrl, secrets.nonce),
      { key: fixture.rogueRsa.privateKey, alg: 'RS256', kid: 'fixture-rsa-1' },
    );
    fixture.setTokenHandler((_params, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'unused',
          token_type: 'Bearer',
          id_token: forgedIdToken,
        }),
      );
    });

    const callbackUrl = new URL(
      `${REDIRECT_URI}?code=AUTH_CODE_FORGED&state=${encodeURIComponent(secrets.state)}`,
    );
    await expect(
      provider.exchangeAuthorizationCode({
        currentUrl: callbackUrl,
        expectedState: secrets.state,
        expectedNonce: secrets.nonce,
        pkceCodeVerifier: secrets.pkce.codeVerifier,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_RESTART_REQUIRED' });
  });

  it('rejects wrong state, nonce, alg, iss, aud, multi-aud azp, exp, nbf, iat, and email_verified', async () => {
    const cases = [
      {
        name: 'state mismatch',
        claims: (n) => buildValidClaims(fixture.issuerBaseUrl, n),
        overrideState: 'WRONG_STATE_VALUE',
      },
      {
        name: 'nonce mismatch',
        claims: () => buildValidClaims(fixture.issuerBaseUrl, 'WRONG_NONCE'),
      },
      {
        name: 'wrong issuer',
        claims: (n) => buildValidClaims('https://evil-issuer.example', n),
      },
      {
        name: 'wrong audience',
        claims: (n) => buildValidClaims(fixture.issuerBaseUrl, n, { aud: 'other-client' }),
      },
      {
        name: 'multi-aud wrong azp',
        claims: (n) =>
          buildValidClaims(fixture.issuerBaseUrl, n, {
            aud: [CLIENT_ID, 'second-client'],
            azp: 'second-client',
          }),
      },
      {
        name: 'missing sub',
        claims: (n) => {
          const c = buildValidClaims(fixture.issuerBaseUrl, n);
          delete c.sub;
          return c;
        },
      },
      {
        name: 'expired exp',
        claims: (n) =>
          buildValidClaims(fixture.issuerBaseUrl, n, { exp: Math.floor(Date.now() / 1000) - 120 }),
      },
      {
        name: 'future nbf',
        claims: (n) =>
          buildValidClaims(fixture.issuerBaseUrl, n, { nbf: Math.floor(Date.now() / 1000) + 600 }),
      },
      {
        name: 'stale iat',
        claims: (n) =>
          buildValidClaims(fixture.issuerBaseUrl, n, { iat: Math.floor(Date.now() / 1000) - 3600 }),
      },
      {
        name: 'unverified email',
        claims: (n) => buildValidClaims(fixture.issuerBaseUrl, n, { email_verified: false }),
      },
      {
        name: 'disallowed alg ES256',
        claims: (n) => buildValidClaims(fixture.issuerBaseUrl, n),
        key: fixture.validEc.privateKey,
        alg: 'ES256',
      },
    ];

    for (const tc of cases) {
      const secrets = generateOidcStartSecrets();
      const idToken = await fixture.signToken(tc.claims(secrets.nonce), {
        key: tc.key ?? fixture.validRsa.privateKey,
        alg: tc.alg ?? 'RS256',
      });
      fixture.setTokenHandler((_params, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ access_token: 'unused', token_type: 'Bearer', id_token: idToken }),
        );
      });
      const cbState = tc.overrideState ?? secrets.state;
      const callbackUrl = new URL(
        `${REDIRECT_URI}?code=CODE_CASE&state=${encodeURIComponent(cbState)}`,
      );
      await expect(
        provider.exchangeAuthorizationCode({
          currentUrl: callbackUrl,
          expectedState: secrets.state,
          expectedNonce: secrets.nonce,
          pkceCodeVerifier: secrets.pkce.codeVerifier,
        }),
        tc.name,
      ).rejects.toBeInstanceOf(AppError);
    }
  });

  it('rejects token endpoint 302 redirects and sanitizes provider errors without canary leakage', async () => {
    const secrets = generateOidcStartSecrets();
    const codeCanary = 'CANARY_AUTH_CODE_7766';
    fixture.setTokenHandler((_params, res) => {
      res.writeHead(302, { location: 'http://127.0.0.1:9/evil' });
      res.end();
    });
    const callbackUrl = new URL(
      `${REDIRECT_URI}?code=${codeCanary}&state=${encodeURIComponent(secrets.state)}`,
    );
    let caught;
    try {
      await provider.exchangeAuthorizationCode({
        currentUrl: callbackUrl,
        expectedState: secrets.state,
        expectedNonce: secrets.nonce,
        pkceCodeVerifier: secrets.pkce.codeVerifier,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect(caught.code).toBe('OIDC_UNAVAILABLE');
    const serialized = `${caught.message} ${caught.stack ?? ''}`;
    expect(serialized).not.toContain(codeCanary);
    expect(serialized).not.toContain(secrets.state);
    expect(serialized).not.toContain(secrets.nonce);
    expect(serialized).not.toContain(CLIENT_SECRET);
  });
});

describe('EXT-02 Phase 2A/2B/2C CR-06 policy writer, null-safe service, and CR-03/CR-04 cookies', () => {
  it('enforces CR-06 exclusive lock, READ COMMITTED, version bump, and proposal invariants', async () => {
    expect(UNIFIED_AUTH_LOCK_ORDER[0]).toBe('policy_advisory_shared_or_exclusive');
    expect(CR06_OPERATOR_AND_CLEANUP_ROUTINE_PROPOSAL.runtimePolicyPrivileges).toEqual(['SELECT']);
    expect(CR06_OPERATOR_AND_CLEANUP_ROUTINE_PROPOSAL.ttlCleanupRoutine.maxBatchSize).toBe(500);
    expect(CR06_OPERATOR_AND_CLEANUP_ROUTINE_PROPOSAL.ttlCleanupRoutine.acceptsCallerCutoff).toBe(
      false,
    );

    const calls = [];
    const trx = {
      raw: vi.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes("set_config('lock_timeout'")) {
          return { rows: [{ lock_timeout: '2s', isolation: 'read committed' }] };
        }
        if (sql.includes('SELECT id, config_version')) {
          return {
            rows: [
              {
                id: OIDC_POLICY_SINGLETON_ID,
                config_version: 1,
                enabled: false,
                signup_enabled: false,
                linking_enabled: false,
              },
            ],
          };
        }
        if (sql.includes('UPDATE public.oidc_policy_versions')) {
          return {
            rows: [
              {
                id: OIDC_POLICY_SINGLETON_ID,
                config_version: 2,
                enabled: true,
                signup_enabled: false,
                linking_enabled: true,
              },
            ],
          };
        }
        return { rows: [] };
      }),
    };

    const updated = await updatePolicyWithExclusiveLock(trx, {
      expectedConfigVersion: 1,
      enabled: true,
      signupEnabled: false,
      linkingEnabled: true,
    });
    expect(updated.config_version).toBe(2);
    expect(calls).toHaveLength(4);
    expect(calls[1].sql).toContain('pg_catalog.pg_advisory_xact_lock(');
    expect(calls[1].sql).not.toContain('lock_shared');
    expect(calls[1].params).toEqual([OIDC_POLICY_ADVISORY_LOCK_KEY]);

    await expect(
      updatePolicyWithExclusiveLock(trx, {
        expectedConfigVersion: 99,
        enabled: true,
        signupEnabled: false,
        linkingEnabled: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OIDC_CONFIG_CHANGED' });

    await expect(
      updatePolicyWithExclusiveLock(trx, {
        expectedConfigVersion: 1,
        enabled: false,
        signupEnabled: true,
        linkingEnabled: false,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
  });

  it('keeps login and changePassword null-safe for password_hash = NULL without bcrypt crash', async () => {
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const repo = {
      findUserForLogin: vi.fn(async () => ({
        userRow: {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'google-only@example.test',
          password_hash: null,
          full_name: 'Google Only',
          status: 'ACTIVE',
          email_verified_at: new Date(),
        },
        roles: ['customer'],
      })),
      findPasswordHashById: vi.fn(async () => ({
        id: '11111111-1111-4111-8111-111111111111',
        password_hash: null,
        status: 'ACTIVE',
      })),
    };
    const svc = createAuthService({
      repository: repo,
      privateKey: kp.privateKey,
      webOrigin: 'http://localhost:5173',
    });

    await expect(
      svc.login({ email: 'google-only@example.test', password: 'AnyPassword#123' }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });

    await expect(
      svc.changePassword({
        userId: '11111111-1111-4111-8111-111111111111',
        currentPassword: 'old',
        newPassword: 'NewPassword#123',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('enforces CR-03/CR-04 duplicate cookie rejection and avoids unconditional clearCookie on stale 401 / reset', async () => {
    const service = {
      assertTrustedOrigin: vi.fn(),
      refresh: vi.fn(async ({ browserBindingHash }) => {
        expect(browserBindingHash).toBe(sha256Hex('browser-cookie-value-1234'));
        const err = new AppError(401, 'INVALID_REFRESH_TOKEN', 'stale');
        err.clearRefreshCookie = false;
        throw err;
      }),
      logout: vi.fn(async () => ({ shouldClearCookie: false })),
      resetPassword: vi.fn(async () => ({ passwordChanged: true })),
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api/v1/auth',
      createAuthRouter({
        service,
        authenticate: () => (_req, _res, next) => next(),
        secureCookie: false,
        rateLimitMiddleware: false,
      }),
    );
    app.use((err, _req, res, _next) => {
      res.status(err.status ?? 500).json({ error: { code: err.code } });
    });

    // Duplicate cb_refresh rejected before cookie-parser trusts it
    const dupRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', 'cb_refresh=token-a; cb_refresh=token-b');
    expect(dupRes.status).toBe(400);

    // Stale refresh 401 does NOT emit Set-Cookie clear header
    const staleRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set(
        'Cookie',
        'cb_refresh=valid-length-token-1234; cb_oidc_browser=browser-cookie-value-1234',
      );
    expect(staleRes.status).toBe(401);
    expect(staleRes.headers['set-cookie']).toBeUndefined();

    // Stale logout does NOT clear newer browser cookie
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set(
        'Cookie',
        'cb_refresh=valid-length-token-1234; cb_oidc_browser=browser-cookie-value-1234',
      );
    expect(logoutRes.status).toBe(204);
    expect(logoutRes.headers['set-cookie']).toBeUndefined();

    // Email reset does NOT clear browser cookie unconditionally
    const resetRes = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: 'a'.repeat(32), newPassword: 'NewStrongPassword!123' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.headers['set-cookie']).toBeUndefined();
  });
});
