import { randomBytes } from 'node:crypto';
import { generateKeyPair } from 'jose';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadGoogleOidcConfig } from '../src/config/auth-env.js';
import { createAuthModule } from '../src/modules/auth/index.js';
import { createGoogleOidcProvider } from '../src/modules/auth/oidc-provider.js';
import { loadCoreRuntimeEntrypointOptions } from '../src/shared/runtime-assembly.js';

const validTxKey = randomBytes(32).toString('base64');
const origNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = origNodeEnv;
});

describe('EXT-02 runtime config validation & wiring (default disabled)', () => {
  it('returns disabled config with zero Google secrets required by default (even with leftover partial vars)', () => {
    expect(loadGoogleOidcConfig({})).toEqual({
      enabled: false,
      linkingEnabled: false,
      signupEnabled: false,
      allowLocalhostHttpCallbackForDevOnly: false,
    });
    expect(
      loadGoogleOidcConfig({
        GOOGLE_OIDC_ENABLED: 'false',
        GOOGLE_OIDC_LINK_ENABLED: 'true',
        GOOGLE_OIDC_CLIENT_ID: 'leftover-id',
      }),
    ).toEqual({
      enabled: false,
      linkingEnabled: false,
      signupEnabled: false,
      allowLocalhostHttpCallbackForDevOnly: false,
    });
  });

  it('validates GOOGLE_OIDC_SIGNUP_ENABLED, rejects invalid boolean flags, and rejects dev HTTP flag in production', () => {
    expect(
      loadGoogleOidcConfig({ GOOGLE_OIDC_ENABLED: 'false', GOOGLE_OIDC_SIGNUP_ENABLED: 'true' }),
    ).toEqual({
      enabled: false,
      linkingEnabled: false,
      signupEnabled: false,
      allowLocalhostHttpCallbackForDevOnly: false,
    });
    expect(() => loadGoogleOidcConfig({ GOOGLE_OIDC_SIGNUP_ENABLED: 'yes' })).toThrow(
      /GOOGLE_OIDC_SIGNUP_ENABLED/,
    );
    expect(() => loadGoogleOidcConfig({ GOOGLE_OIDC_ENABLED: 'yes' })).toThrow(
      /GOOGLE_OIDC_ENABLED/,
    );
    expect(() =>
      loadGoogleOidcConfig({
        NODE_ENV: 'production',
        GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK: 'true',
      }),
    ).toThrow(/GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK/);
  });

  it('strictly separates test loopback, approved development localhost HTTP, and production HTTPS modes', () => {
    const common = {
      GOOGLE_OIDC_ENABLED: 'true',
      GOOGLE_OIDC_CLIENT_ID: 'synth-client-id.apps.googleusercontent.com',
      GOOGLE_OIDC_CLIENT_SECRET: 'SUPER_SECRET_NEVER_ECHO_12345',
      GOOGLE_OIDC_TX_KEY: validTxKey,
      GOOGLE_OIDC_TX_KEY_VERSION: 'k1',
    };

    // 1) Synthetic test mode allows loopback HTTP redirect
    const testCfg = loadGoogleOidcConfig(
      {
        ...common,
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://127.0.0.1:5173',
        GOOGLE_OIDC_REDIRECT_URI: 'http://127.0.0.1:3001/api/v1/auth/google/callback',
      },
      { requireAuthEnabled: true },
    );
    expect(testCfg.enabled).toBe(true);
    expect(testCfg.allowLocalhostHttpCallbackForDevOnly).toBe(false);

    // 2) Development mode requires HTTPS by default
    expect(() =>
      loadGoogleOidcConfig(
        {
          ...common,
          NODE_ENV: 'development',
          WEB_ORIGIN: 'http://localhost:5173',
          GOOGLE_OIDC_REDIRECT_URI: 'http://localhost:3001/api/v1/auth/google/callback',
        },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/https:\/\//);

    // Approved dev localhost HTTP works ONLY with explicit flag, exact path, and matching localhost WEB_ORIGIN
    const devLocalCfg = loadGoogleOidcConfig(
      {
        ...common,
        NODE_ENV: 'development',
        WEB_ORIGIN: 'http://localhost:5173',
        GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK: 'true',
        GOOGLE_OIDC_REDIRECT_URI: 'http://localhost:3001/api/v1/auth/google/callback',
      },
      { requireAuthEnabled: true },
    );
    expect(devLocalCfg.enabled).toBe(true);
    expect(devLocalCfg.allowLocalhostHttpCallbackForDevOnly).toBe(true);
    expect(devLocalCfg.issuerUrl).toBe('https://accounts.google.com');

    // Reject mixing 127.0.0.1 and localhost or wrong callback path in dev mode
    expect(() =>
      loadGoogleOidcConfig(
        {
          ...common,
          NODE_ENV: 'development',
          WEB_ORIGIN: 'http://127.0.0.1:5173',
          GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK: 'true',
          GOOGLE_OIDC_REDIRECT_URI: 'http://localhost:3001/api/v1/auth/google/callback',
        },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/https:\/\//);
    expect(() =>
      loadGoogleOidcConfig(
        {
          ...common,
          NODE_ENV: 'development',
          WEB_ORIGIN: 'http://localhost:5173',
          GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK: 'true',
          GOOGLE_OIDC_REDIRECT_URI: 'http://localhost:3001/wrong/callback',
        },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/https:\/\//);

    // 3) Production mode enforces HTTPS on both WEB_ORIGIN and redirect URI
    expect(() =>
      loadGoogleOidcConfig(
        {
          ...common,
          NODE_ENV: 'production',
          WEB_ORIGIN: 'http://cinebook.example.com',
          GOOGLE_OIDC_REDIRECT_URI: 'https://cinebook.example.com/api/v1/auth/google/callback',
        },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/WEB_ORIGIN/);

    // Provider adapter enforces identical dev-only isolation without allowing insecure issuer TLS
    process.env.NODE_ENV = 'production';
    expect(() =>
      createGoogleOidcProvider({
        clientId: common.GOOGLE_OIDC_CLIENT_ID,
        clientSecret: common.GOOGLE_OIDC_CLIENT_SECRET,
        redirectUri: 'http://localhost:3001/api/v1/auth/google/callback',
        allowLocalhostHttpCallbackForDevOnly: true,
      }),
    ).toThrow(/NODE_ENV=development/);

    process.env.NODE_ENV = 'development';
    expect(() =>
      createGoogleOidcProvider({
        issuerUrl: 'http://localhost:9999',
        clientId: common.GOOGLE_OIDC_CLIENT_ID,
        clientSecret: common.GOOGLE_OIDC_CLIENT_SECRET,
        redirectUri: 'http://localhost:3001/api/v1/auth/google/callback',
        allowLocalhostHttpCallbackForDevOnly: true,
      }),
    ).toThrow(/https:\/\/ issuer/);

    const devProvider = createGoogleOidcProvider({
      issuerUrl: 'https://accounts.google.com',
      clientId: common.GOOGLE_OIDC_CLIENT_ID,
      clientSecret: common.GOOGLE_OIDC_CLIENT_SECRET,
      redirectUri: 'http://localhost:3001/api/v1/auth/google/callback',
      allowLocalhostHttpCallbackForDevOnly: true,
    });
    expect(devProvider).toBeDefined();
  });

  it('fails closed when enabled without ENABLE_CORE_AUTH or with invalid/missing fields without leaking secrets', () => {
    expect(() =>
      loadGoogleOidcConfig({ GOOGLE_OIDC_ENABLED: 'true' }, { requireAuthEnabled: false }),
    ).toThrow(/ENABLE_CORE_AUTH=true/);

    const base = {
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://cinebook.example.com',
      GOOGLE_OIDC_ENABLED: 'true',
      GOOGLE_OIDC_CLIENT_ID: 'synth-client-id.apps.googleusercontent.com',
      GOOGLE_OIDC_CLIENT_SECRET: 'SUPER_SECRET_NEVER_ECHO_12345',
      GOOGLE_OIDC_REDIRECT_URI: 'https://cinebook.example.com/api/v1/auth/google/callback',
      GOOGLE_OIDC_TX_KEY: validTxKey,
      GOOGLE_OIDC_TX_KEY_VERSION: 'k1',
    };

    expect(() =>
      loadGoogleOidcConfig(
        { ...base, GOOGLE_OIDC_REDIRECT_URI: 'http://localhost:3001/api/v1/auth/google/callback' },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      loadGoogleOidcConfig(
        {
          ...base,
          GOOGLE_OIDC_REDIRECT_URI:
            'https://cinebook.example.com/api/v1/auth/google/callback?foo=bar',
        },
        { requireAuthEnabled: true },
      ),
    ).toThrow(/query/);

    let keyErr = '';
    try {
      loadGoogleOidcConfig(
        { ...base, GOOGLE_OIDC_TX_KEY: 'not-valid-base64-key-material' },
        { requireAuthEnabled: true },
      );
    } catch (err) {
      keyErr = err.message;
    }
    expect(keyErr).toMatch(/GOOGLE_OIDC_TX_KEY/);
    expect(keyErr).not.toContain('SUPER_SECRET_NEVER_ECHO_12345');
    expect(keyErr).not.toContain('not-valid-base64-key-material');

    const ok = loadGoogleOidcConfig(base, { requireAuthEnabled: true });
    expect(ok.enabled).toBe(true);
    expect(ok.signupEnabled).toBe(false);
    expect(ok.linkingEnabled).toBe(false);
    expect(ok.txKeyVersion).toBe('k1');

    const withSignup = loadGoogleOidcConfig(
      { ...base, GOOGLE_OIDC_SIGNUP_ENABLED: 'true' },
      { requireAuthEnabled: true },
    );
    expect(withSignup.enabled).toBe(true);
    expect(withSignup.signupEnabled).toBe(true);
    expect(withSignup.linkingEnabled).toBe(false);
  });

  it('keeps oidcRouter null when disabled and mounts /api/v1/auth/google when enabled', async () => {
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const mockDb = {
      raw: async () => ({
        rows: [
          {
            id: 'google_oidc',
            config_version: '1',
            enabled: false,
            signup_enabled: false,
            linking_enabled: false,
          },
        ],
      }),
      transaction: async (fn) => fn(mockDb),
    };

    const disabledMod = createAuthModule({
      database: mockDb,
      privateKey: kp.privateKey,
      publicKey: kp.publicKey,
      keyId: 'k1',
      rateLimitMiddleware: false,
    });
    expect(disabledMod.oidcRouter).toBeNull();
    expect(disabledMod.oidcService).toBeNull();
    expect(disabledMod.oidcRepository).toBeNull();

    const enabledMod = createAuthModule({
      database: mockDb,
      privateKey: kp.privateKey,
      publicKey: kp.publicKey,
      keyId: 'k1',
      webOrigin: 'https://cinebook.example.com',
      rateLimitMiddleware: false,
      oidcConfig: {
        enabled: true,
        linkingEnabled: true,
        signupEnabled: false,
        clientId: 'synth-client-id.apps.googleusercontent.com',
        clientSecret: 'synth-client-secret',
        redirectUri: 'https://cinebook.example.com/api/v1/auth/google/callback',
        txKeyBase64: validTxKey,
        txKeyVersion: 'k1',
        issuerUrl: 'https://accounts.google.com',
      },
      oidcProviderFactory: () => ({
        buildAuthorizationUrl: async () => 'https://accounts.google.com/o/oauth2/v2/auth',
        exchangeAndVerifyCallback: async () => {
          throw new Error('not used in capabilities check');
        },
      }),
    });
    expect(enabledMod.oidcRouter).not.toBeNull();

    const app = createApp({
      database: mockDb,
      settings: { webOrigin: 'https://cinebook.example.com' },
      authModule: enabledMod,
      featureConfig: false,
    });
    const res = await request(app).get('/api/v1/auth/google/capabilities').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({
      enabled: false,
      signupEnabled: false,
      linkingEnabled: false,
    });

    const signupMockDb = {
      raw: async () => ({
        rows: [
          {
            id: 'google_oidc',
            config_version: '2',
            enabled: true,
            signup_enabled: true,
            linking_enabled: true,
          },
        ],
      }),
      transaction: async (fn) => fn(signupMockDb),
    };
    const signupMod = createAuthModule({
      database: signupMockDb,
      privateKey: kp.privateKey,
      publicKey: kp.publicKey,
      keyId: 'k1',
      webOrigin: 'https://cinebook.example.com',
      rateLimitMiddleware: false,
      oidcConfig: {
        enabled: true,
        linkingEnabled: true,
        signupEnabled: true,
        clientId: 'synth-client-id.apps.googleusercontent.com',
        clientSecret: 'synth-client-secret',
        redirectUri: 'https://cinebook.example.com/api/v1/auth/google/callback',
        txKeyBase64: validTxKey,
        txKeyVersion: 'k1',
        issuerUrl: 'https://accounts.google.com',
      },
      oidcProviderFactory: () => ({
        buildAuthorizationUrl: async () => 'https://accounts.google.com/o/oauth2/v2/auth',
        exchangeAndVerifyCallback: async () => {
          throw new Error('not used in capabilities check');
        },
      }),
    });
    const signupApp = createApp({
      database: signupMockDb,
      settings: { webOrigin: 'https://cinebook.example.com' },
      authModule: signupMod,
      featureConfig: false,
    });
    const signupRes = await request(signupApp).get('/api/v1/auth/google/capabilities').expect(200);
    expect(signupRes.body.data).toEqual({
      enabled: true,
      signupEnabled: true,
      linkingEnabled: true,
    });
  });

  it('guards loadCoreRuntimeEntrypointOptions when GOOGLE_OIDC_ENABLED=true without ENABLE_CORE_AUTH', async () => {
    await expect(
      loadCoreRuntimeEntrypointOptions({
        GOOGLE_OIDC_ENABLED: 'true',
      }),
    ).rejects.toThrow(/ENABLE_CORE_AUTH=true/);
  });
});
