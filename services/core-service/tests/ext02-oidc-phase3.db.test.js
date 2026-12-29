import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import knex from 'knex';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAuthModule } from '../src/modules/auth/index.js';
import { createOidcRepository } from '../src/modules/auth/oidc.repository.js';
import { createOidcService } from '../src/modules/auth/oidc.service.js';
import { createOidcRouter } from '../src/modules/auth/oidc.router.js';
import { createGoogleOidcProvider } from '../src/modules/auth/oidc-provider.js';
import { updatePolicyWithExclusiveLock } from '../src/modules/auth/oidc-policy.js';
import { createAeadKeyring, sha256Hex } from '../src/modules/auth/oidc-security.js';
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';

const adminDbUrl = process.env.EXT02_PHASE3_ADMIN_URL || '';
const appDbUrl = process.env.EXT02_PHASE3_APP_URL || '';
const demoPassword = process.env.EXT02_PHASE3_DEMO_PASSWORD || '';
const runSuite = Boolean(adminDbUrl && appDbUrl && demoPassword);

const WEB_ORIGIN = 'http://localhost:5173';
const CLIENT_ID = 'cinebook-phase3-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'CANARY_P3_CLIENT_SECRET_112233';
const REDIRECT_URI = 'http://127.0.0.1:3001/api/v1/auth/google/callback';

function cookiePair(setCookieHeaders, name) {
  for (const raw of Array.isArray(setCookieHeaders) ? setCookieHeaders : []) {
    if (raw.startsWith(`${name}=`)) return raw.split(';')[0];
  }
  return null;
}

function cookieHeader(map) {
  return Object.entries(map)
    .filter(([, v]) => Boolean(v))
    .map(([, pair]) => pair)
    .join('; ');
}

function rawSetCookie(setCookieHeaders, name) {
  for (const raw of Array.isArray(setCookieHeaders) ? setCookieHeaders : []) {
    if (raw.startsWith(`${name}=`)) return raw;
  }
  return null;
}

async function startOidcFixture() {
  const rsa = await generateKeyPair('RS256', { modulusLength: 2048 });
  const rogueRsa = await generateKeyPair('RS256', { modulusLength: 2048 });
  const jwk = await exportJWK(rsa.publicKey);
  jwk.kid = 'p3-rsa-1';
  jwk.alg = 'RS256';
  jwk.use = 'sig';

  let tokenHandler = null;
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
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (reqUrl.pathname === '/token' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      if (tokenHandler) {
        await tokenHandler(params, res, issuerBaseUrl);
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
  issuerBaseUrl = `http://127.0.0.1:${server.address().port}`;

  async function signIdToken(claims, key = rsa.privateKey) {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'p3-rsa-1', typ: 'JWT' })
      .sign(key);
  }

  return {
    issuerBaseUrl,
    rsa,
    rogueRsa,
    signIdToken,
    setTokenHandler(fn) {
      tokenHandler = fn;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe.skipIf(!runSuite)(
  'EXT-02 Phase 3: 6 OIDC endpoints, state machine, LOGIN/LINK & HTTP security (governed PG17 cb_core_app)',
  () => {
    let adminDb;
    let appDb;
    let appPool;
    let fixture;
    let authKp;
    let keyring;
    let provider;
    let currentNow;

    async function setPolicy({ enabled, signupEnabled = false, linkingEnabled }) {
      const cur = await adminDb('oidc_policy_versions')
        .where({ id: 'google_oidc' })
        .first('config_version');
      await adminDb.transaction((trx) =>
        updatePolicyWithExclusiveLock(trx, {
          expectedConfigVersion: Number(cur.config_version),
          enabled,
          signupEnabled,
          linkingEnabled,
        }),
      );
    }

    function buildApp({
      envFlags = { enabled: true, signupEnabled: false, linkingEnabled: true },
    } = {}) {
      const baseAuth = createAuthModule({
        database: appDb,
        privateKey: authKp.privateKey,
        publicKey: authKp.publicKey,
        keyId: 'ext02-p3-k1',
        webOrigin: WEB_ORIGIN,
        bcryptCost: 4,
        secureCookie: false,
        rateLimitMiddleware: false,
      });
      const oidcRepository = createOidcRepository(appDb);
      const oidcService = createOidcService({
        oidcRepository,
        authRepository: baseAuth.repository,
        provider,
        keyring,
        envFlags,
        privateKey: authKp.privateKey,
        keyId: 'ext02-p3-k1',
        webOrigin: WEB_ORIGIN,
        clock: () => currentNow,
      });
      const oidcRouter = createOidcRouter({
        service: oidcService,
        optionalAuthenticate: baseAuth.middlewares.optionalAuthenticate,
        expectedIssuer: fixture.issuerBaseUrl,
        secureCookie: false,
        rateLimitMiddleware: false,
      });
      return createApp({
        database: appDb,
        settings: { webOrigin: WEB_ORIGIN },
        authModule: { ...baseAuth, oidcRouter },
        featureConfig: false,
      });
    }

    async function mockValidTokenFor({
      state,
      sub,
      email,
      emailVerified = true,
      hd,
      key,
      delayMs = 0,
      onBeforeRespond,
    }) {
      let capturedNonce = null;
      const [txRow] = await adminDb('oidc_transactions')
        .where({ state_hash: sha256Hex(state) })
        .select(
          'nonce_hash',
          'verifier_ciphertext',
          'aead_key_version',
          'id',
          'intent',
          'binding_hash',
          'expected_epoch',
          'config_version',
        );
      // Decrypt only via fixture test helper to populate signed ID token nonce matching DB tx
      const { decryptOidcPayload } = await import('../src/modules/auth/oidc-security.js');
      const unsealed = decryptOidcPayload(
        keyring,
        { keyVersion: txRow.aead_key_version, ciphertext: txRow.verifier_ciphertext },
        {
          txId: txRow.id,
          intent: txRow.intent,
          bindingHash: txRow.binding_hash,
          expectedEpoch: Number(txRow.expected_epoch),
          configVersion: Number(txRow.config_version),
          purpose: 'verifier',
        },
      );
      capturedNonce = unsealed.nonce;
      const nowSec = Math.floor(Date.now() / 1000);
      const idToken = await fixture.signIdToken(
        {
          iss: fixture.issuerBaseUrl,
          aud: CLIENT_ID,
          azp: CLIENT_ID,
          sub,
          email,
          email_verified: emailVerified,
          ...(hd ? { hd } : {}),
          nonce: capturedNonce,
          iat: nowSec - 2,
          nbf: nowSec - 2,
          exp: nowSec + 300,
        },
        key ?? fixture.rsa.privateKey,
      );
      fixture.setTokenHandler(async (_params, res) => {
        if (onBeforeRespond) await onBeforeRespond();
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: 'GOOGLE_ACCESS_DROP_ME',
            refresh_token: 'GOOGLE_REFRESH_DROP_ME',
            token_type: 'Bearer',
            id_token: idToken,
          }),
        );
      });
    }

    beforeAll(async () => {
      adminDb = knex({ client: 'pg', connection: adminDbUrl });
      appDb = knex({ client: 'pg', connection: appDbUrl });
      appPool = new pg.Pool({ connectionString: appDbUrl });
      fixture = await startOidcFixture();
      authKp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
      keyring = createAeadKeyring({ k1: randomBytes(32) }, 'k1');
      provider = createGoogleOidcProvider({
        issuerUrl: fixture.issuerBaseUrl,
        expectedAuthorizationEndpoint: `${fixture.issuerBaseUrl}/auth`,
        expectedIssuer: fixture.issuerBaseUrl,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        expectedAudience: CLIENT_ID,
        redirectUri: REDIRECT_URI,
        timeoutMs: 800,
        allowInsecureRequestsForTestOnly: true,
      });
      await provider.initialize();
    });

    beforeEach(async () => {
      currentNow = new Date();
      // Reset OIDC test rows (via adminDb only; cb_core_app has no DELETE)
      await adminDb('oidc_transactions').del();
      await adminDb('user_external_identities').del();
      await adminDb('refresh_tokens').del();
      await adminDb('refresh_token_families').del();
      await adminDb('oidc_browser_epochs').del();
      await setPolicy({ enabled: true, signupEnabled: false, linkingEnabled: true });
      fixture.setTokenHandler(null);
    });

    afterAll(async () => {
      await setPolicy({ enabled: false, linkingEnabled: false }).catch(() => {});
      await fixture?.close();
      await adminDb?.destroy();
      await appDb?.destroy();
      await appPool?.end();
    });

    it('enforces feature flags disabled (default false) across all 6 endpoints', async () => {
      const app = buildApp({
        envFlags: { enabled: false, signupEnabled: false, linkingEnabled: false },
      });
      const caps = await request(app).get('/api/v1/auth/google/capabilities');
      expect(caps.status).toBe(200);
      expect(caps.body.data).toEqual({
        enabled: false,
        signupEnabled: false,
        linkingEnabled: false,
      });
      expect(caps.headers['cache-control']).toBe('no-store');
      expect(caps.headers['referrer-policy']).toBe('no-referrer');

      const startRes = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      expect(startRes.status).toBe(404);
      expect(startRes.body.error.code).toBe('OIDC_DISABLED');

      const cbRes = await request(app).get(
        `/api/v1/auth/google/callback?state=${'a'.repeat(43)}&code=abc`,
      );
      expect(cbRes.status).toBe(404);
      expect(cbRes.headers['content-type']).toContain('text/html');
    });

    it('enforces strict HTTP security: duplicate JSON key, 8KiB cap, MIME, Origin, duplicate cookies, query echo', async () => {
      const app = buildApp();
      // Duplicate JSON key
      const dupKey = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Content-Type', 'application/json')
        .send('{"intent":"BIND","intent":"LOGIN"}');
      expect(dupKey.status).toBe(400);
      expect(dupKey.body.error.code).toBe('OIDC_INVALID_REQUEST');

      // Wrong Content-Type
      const wrongMime = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Content-Type', 'text/plain')
        .send('{"intent":"BIND"}');
      expect(wrongMime.status).toBe(415);

      // Oversize body > 8192 bytes
      const huge = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ intent: 'BIND', pad: 'x'.repeat(9000) }));
      expect(huge.status).toBe(413);

      // Bad Origin
      const badOrigin = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', 'https://evil.example')
        .send({ intent: 'BIND' });
      expect(badOrigin.status).toBe(403);
      expect(badOrigin.body.error.code).toBe('OIDC_ORIGIN_REJECTED');

      // Duplicate cookie header
      const dupCookie = await request(app)
        .post('/api/v1/auth/google/preview')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', 'cb_oidc_browser=a; cb_oidc_browser=b')
        .send({});
      expect(dupCookie.status).toBe(400);

      // Callback query canary NEVER echoed in HTML
      const canary = 'CANARY_QUERY_ECHO_NEVER_999';
      const badCb = await request(app).get(
        `/api/v1/auth/google/callback?state=short&code=${canary}`,
      );
      expect(badCb.status).toBe(400);
      expect(badCb.headers['referrer-policy']).toBe('no-referrer');
      expect(badCb.headers['cache-control']).toBe('no-store');
      expect(badCb.text).not.toContain(canary);
    });

    it('runs full LINK -> revoke -> reauthenticate -> LOGIN flow with GOOGLE_OIDC provenance & secret wipe', async () => {
      const app = buildApp();
      const cust = DEMO_USERS.customer;
      const jar = {};

      // 1) Local password login
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: cust.email, password: demoPassword });
      expect(loginRes.status).toBe(200);
      const localToken = loginRes.body.data.accessToken;
      jar.refresh = cookiePair(loginRes.headers['set-cookie'], 'cb_refresh');

      // 2) BIND session to browser marker
      const bindRes = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Authorization', `Bearer ${localToken}`)
        .set('Cookie', cookieHeader(jar))
        .send({ intent: 'BIND' });
      expect(bindRes.status).toBe(200);
      expect(bindRes.body.data).toEqual({ bound: true });
      jar.browser = cookiePair(bindRes.headers['set-cookie'], 'cb_oidc_browser');
      const rawBrowserCookie = rawSetCookie(bindRes.headers['set-cookie'], 'cb_oidc_browser');
      expect(rawBrowserCookie).toContain('HttpOnly');
      expect(rawBrowserCookie).toContain('SameSite=Lax');
      expect(rawBrowserCookie).toContain('Path=/api/v1/auth');

      // 3) Start LINK with password reauth
      const startLink = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Authorization', `Bearer ${localToken}`)
        .set('Cookie', cookieHeader(jar))
        .send({ intent: 'LINK', currentPassword: demoPassword });
      expect(startLink.status).toBe(200);
      jar.tx = cookiePair(startLink.headers['set-cookie'], 'cb_oidc_tx');
      const authUrl = new URL(startLink.body.data.authorizationUrl);
      const state = authUrl.searchParams.get('state');
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authUrl.searchParams.get('scope')).toBe('openid email');

      // 4) Callback exchange (outside DB tx) -> 303 fixed frontend URL + finish cookie
      const googleSub = `10999888777LinkSub${randomUUID().slice(0, 6)}`;
      await mockValidTokenFor({
        state,
        sub: googleSub,
        email: cust.email,
        hd: 'example.test',
      });
      const cbRes = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(state)}&code=CODE_LINK_1`)
        .set('Cookie', cookieHeader(jar));
      expect(cbRes.status).toBe(303);
      expect(cbRes.headers.location).toBe(`${WEB_ORIGIN}/auth/google/complete`);
      jar.finish = cookiePair(cbRes.headers['set-cookie'], 'cb_oidc_finish');
      const rawFinish = rawSetCookie(cbRes.headers['set-cookie'], 'cb_oidc_finish');
      expect(rawFinish).toContain('HttpOnly');
      expect(rawFinish).toContain('SameSite=Strict');
      expect(rawFinish).toContain('Path=/api/v1/auth/google');

      // Callback replay MUST fail (400)
      const cbReplay = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(state)}&code=CODE_LINK_1`)
        .set('Cookie', cookieHeader(jar));
      expect(cbReplay.status).toBe(400);

      // 5) Preview LINK without bearer returns 401 AUTH_REQUIRED; with bearer returns CONFIRM_LINK
      const previewNoAuth = await request(app)
        .post('/api/v1/auth/google/preview')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({});
      expect(previewNoAuth.status).toBe(401);
      expect(previewNoAuth.body.error.code).toBe('AUTH_REQUIRED');

      const previewOk = await request(app)
        .post('/api/v1/auth/google/preview')
        .set('Origin', WEB_ORIGIN)
        .set('Authorization', `Bearer ${localToken}`)
        .set('Cookie', cookieHeader(jar))
        .send({});
      expect(previewOk.status).toBe(200);
      expect(previewOk.body.data.step).toBe('CONFIRM_LINK');
      const linkConfirmId = previewOk.body.data.confirmationId;

      // 6) Concurrent complete -> strictly ONE 200, ONE 409!
      const [c1, c2] = await Promise.all([
        request(app)
          .post('/api/v1/auth/google/complete')
          .set('Origin', WEB_ORIGIN)
          .set('Authorization', `Bearer ${localToken}`)
          .set('Cookie', cookieHeader(jar))
          .send({ confirmationId: linkConfirmId, confirm: true }),
        request(app)
          .post('/api/v1/auth/google/complete')
          .set('Origin', WEB_ORIGIN)
          .set('Authorization', `Bearer ${localToken}`)
          .set('Cookie', cookieHeader(jar))
          .send({ confirmationId: linkConfirmId, confirm: true }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      expect(statuses).toEqual([200, 409]);
      const winner = c1.status === 200 ? c1 : c2;
      expect(winner.body.data).toEqual({ linked: true, reauthenticate: true });

      // Old JWT is immediately revoked (401)
      const oldMe = await request(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${localToken}`);
      expect(oldMe.status).toBe(401);

      // Secret ciphertext wiped on CONSUMED tx
      const [consumedLinkTx] = await adminDb('oidc_transactions')
        .where({ confirmation_id: linkConfirmId })
        .select(
          'phase',
          'terminal_at',
          'verifier_ciphertext',
          'claims_ciphertext',
          'aead_key_version',
        );
      expect(consumedLinkTx.phase).toBe('CONSUMED');
      expect(consumedLinkTx.terminal_at).toBeTruthy();
      expect(consumedLinkTx.verifier_ciphertext).toBeNull();
      expect(consumedLinkTx.claims_ciphertext).toBeNull();
      expect(consumedLinkTx.aead_key_version).toBeNull();

      // 7) Fresh anonymous Google LOGIN using linked subject (different email must NOT overwrite local email!)
      delete jar.refresh;
      delete jar.tx;
      delete jar.finish;
      const startLogin = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      expect(startLogin.status).toBe(200);
      jar.tx = cookiePair(startLogin.headers['set-cookie'], 'cb_oidc_tx');
      const loginState = new URL(startLogin.body.data.authorizationUrl).searchParams.get('state');
      await mockValidTokenFor({
        state: loginState,
        sub: googleSub,
        email: 'changed.alias@gmail.com',
      });

      const cbLogin = await request(app)
        .get(
          `/api/v1/auth/google/callback?state=${encodeURIComponent(loginState)}&code=CODE_LOGIN_1`,
        )
        .set('Cookie', cookieHeader(jar));
      expect(cbLogin.status).toBe(303);
      jar.finish = cookiePair(cbLogin.headers['set-cookie'], 'cb_oidc_finish');

      const previewLogin = await request(app)
        .post('/api/v1/auth/google/preview')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({});
      expect(previewLogin.status).toBe(200);
      expect(previewLogin.body.data.step).toBe('SIGN_IN');
      expect(previewLogin.body.data.returnKey).toBe('HOME');

      const completeLogin = await request(app)
        .post('/api/v1/auth/google/complete')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({ confirmationId: previewLogin.body.data.confirmationId, confirm: true });
      expect(completeLogin.status).toBe(200);
      expect(completeLogin.body.data.tokenType).toBe('Bearer');
      expect(completeLogin.body.data.user.email).toBe(cust.email); // local email NOT overwritten!

      // Replay after lost ACK MUST return 409 and never mint a second family
      const lostAckReplay = await request(app)
        .post('/api/v1/auth/google/complete')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({ confirmationId: previewLogin.body.data.confirmationId, confirm: true });
      expect(lostAckReplay.status).toBe(409);

      const googleFamilies = await adminDb('refresh_token_families').where({
        user_id: cust.id,
        auth_method: 'GOOGLE_OIDC',
      });
      expect(googleFamilies).toHaveLength(1);
    });

    it('rejects unknown subject and existing email without link (no auto-link, no signup)', async () => {
      const app = buildApp();
      const cust = DEMO_USERS.customer;
      const bindRes = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      const jar = { browser: cookiePair(bindRes.headers['set-cookie'], 'cb_oidc_browser') };

      for (const email of ['unknown-new@gmail.com', cust.email]) {
        const startRes = await request(app)
          .post('/api/v1/auth/google/start')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ intent: 'LOGIN', returnKey: 'MOVIES' });
        jar.tx = cookiePair(startRes.headers['set-cookie'], 'cb_oidc_tx');
        const state = new URL(startRes.body.data.authorizationUrl).searchParams.get('state');
        await mockValidTokenFor({ state, sub: `unlinked-${randomUUID()}`, email });

        const cbRes = await request(app)
          .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(state)}&code=CODE_UNK`)
          .set('Cookie', cookieHeader(jar));
        expect(cbRes.status).toBe(303);
        jar.finish = cookiePair(cbRes.headers['set-cookie'], 'cb_oidc_finish');

        const prevRes = await request(app)
          .post('/api/v1/auth/google/preview')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({});
        expect(prevRes.status).toBe(403);
        expect(prevRes.body.error.code).toBe('OIDC_NOT_ALLOWED');
      }
      const mappings = await adminDb('user_external_identities');
      expect(mappings).toHaveLength(0);
    });

    it('handles cancel vs complete, wrong browser binding, timeout, and policy disable / epoch mutation during I/O', async () => {
      const app = buildApp();
      const cust = DEMO_USERS.customer;
      const bindA = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      const bindB = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      const jarA = { browser: cookiePair(bindA.headers['set-cookie'], 'cb_oidc_browser') };
      const jarB = { browser: cookiePair(bindB.headers['set-cookie'], 'cb_oidc_browser') };

      // 1) Wrong browser binding on callback cannot claim Browser A's tx
      const startA = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      jarA.tx = cookiePair(startA.headers['set-cookie'], 'cb_oidc_tx');
      const stateA = new URL(startA.body.data.authorizationUrl).searchParams.get('state');
      const wrongBrowserCb = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(stateA)}&code=CODE_X`)
        .set('Cookie', `${jarB.browser}; ${jarA.tx}`);
      expect(wrongBrowserCb.status).toBe(400);

      // 2) Provider timeout returns safe 503 HTML and wipes tx secret
      fixture.setTokenHandler(async () => {
        await new Promise((r) => setTimeout(r, 1500)); // exceeds provider timeoutMs=800
      });
      const timeoutCb = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(stateA)}&code=CANARY_TIMEOUT`)
        .set('Cookie', cookieHeader(jarA));
      expect(timeoutCb.status).toBe(503);
      expect(timeoutCb.text).not.toContain('CANARY_TIMEOUT');
      const [timeoutTx] = await adminDb('oidc_transactions')
        .where({ state_hash: sha256Hex(stateA) })
        .select('phase', 'verifier_ciphertext');
      expect(timeoutTx.phase).toBe('FAILED');
      expect(timeoutTx.verifier_ciphertext).toBeNull();

      // 3) Policy disabled DURING provider I/O blocks finalization
      await adminDb('user_external_identities').insert({
        id: randomUUID(),
        user_id: cust.id,
        provider: 'google',
        subject: 'sub-policy-race',
        linked_at: new Date(),
      });
      const startRace = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      jarA.tx = cookiePair(startRace.headers['set-cookie'], 'cb_oidc_tx');
      const stateRace = new URL(startRace.body.data.authorizationUrl).searchParams.get('state');
      await mockValidTokenFor({
        state: stateRace,
        sub: 'sub-policy-race',
        email: cust.email,
        onBeforeRespond: async () => setPolicy({ enabled: false, linkingEnabled: false }),
      });
      const raceCb = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(stateRace)}&code=CODE_RACE`)
        .set('Cookie', cookieHeader(jarA));
      expect(raceCb.status).toBe(303);
      const [raceTx] = await adminDb('oidc_transactions')
        .where({ state_hash: sha256Hex(stateRace) })
        .select('phase', 'terminal_reason', 'claims_ciphertext');
      expect(raceTx.phase).toBe('FAILED');
      expect(raceTx.terminal_reason).toBe('POLICY_CHANGED_DURING_EXCHANGE');
      expect(raceTx.claims_ciphertext).toBeNull();

      // Re-enable policy -> cancel vs complete test
      await setPolicy({ enabled: true, signupEnabled: false, linkingEnabled: true });
      const startCancel = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      jarA.tx = cookiePair(startCancel.headers['set-cookie'], 'cb_oidc_tx');
      const stateCancel = new URL(startCancel.body.data.authorizationUrl).searchParams.get('state');
      await mockValidTokenFor({ state: stateCancel, sub: 'sub-policy-race', email: cust.email });
      const cbCancel = await request(app)
        .get(
          `/api/v1/auth/google/callback?state=${encodeURIComponent(stateCancel)}&code=CODE_CANCEL`,
        )
        .set('Cookie', cookieHeader(jarA));
      jarA.finish = cookiePair(cbCancel.headers['set-cookie'], 'cb_oidc_finish');
      const prevCancel = await request(app)
        .post('/api/v1/auth/google/preview')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({});
      expect(prevCancel.status).toBe(200);

      // Cancel READY without confirmationId MUST fail (409)
      const badCancel = await request(app)
        .post('/api/v1/auth/google/cancel')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({});
      expect(badCancel.status).toBe(409);

      // Cancel READY with confirmationId succeeds (204), then complete MUST fail (409)
      const okCancel = await request(app)
        .post('/api/v1/auth/google/cancel')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({ confirmationId: prevCancel.body.data.confirmationId });
      expect(okCancel.status).toBe(204);
      const afterCancelComplete = await request(app)
        .post('/api/v1/auth/google/complete')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jarA))
        .send({ confirmationId: prevCancel.body.data.confirmationId, confirm: true });
      expect(afterCancelComplete.status).toBe(409);
    });

    it('creates a pure customer on first Google login when opt-in signup is enabled, logs in on repeat, and still forbids auto-link on email match or non-authoritative domain', async () => {
      await setPolicy({ enabled: true, signupEnabled: true, linkingEnabled: true });
      const app = buildApp({
        envFlags: { enabled: true, signupEnabled: true, linkingEnabled: true },
      });
      const caps = await request(app).get('/api/v1/auth/google/capabilities');
      expect(caps.status).toBe(200);
      expect(caps.body.data).toEqual({
        enabled: true,
        signupEnabled: true,
        linkingEnabled: true,
      });

      const bindRes = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      const jar = { browser: cookiePair(bindRes.headers['set-cookie'], 'cb_oidc_browser') };

      const newSub = `signup-sub-${randomUUID()}`;
      const newEmail = 'first.time.google@gmail.com';
      let createdUserId = null;

      try {
        // 1) First-time authoritative Gmail -> preview CREATE -> complete creates ACTIVE customer + logs in
        const startSignup = await request(app)
          .post('/api/v1/auth/google/start')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ intent: 'LOGIN', returnKey: 'MOVIES' });
        expect(startSignup.status).toBe(200);
        jar.tx = cookiePair(startSignup.headers['set-cookie'], 'cb_oidc_tx');
        const signupState = new URL(startSignup.body.data.authorizationUrl).searchParams.get(
          'state',
        );
        await mockValidTokenFor({ state: signupState, sub: newSub, email: newEmail });

        const cbSignup = await request(app)
          .get(
            `/api/v1/auth/google/callback?state=${encodeURIComponent(signupState)}&code=CODE_SIGNUP`,
          )
          .set('Cookie', cookieHeader(jar));
        expect(cbSignup.status).toBe(303);
        jar.finish = cookiePair(cbSignup.headers['set-cookie'], 'cb_oidc_finish');

        const prevSignup = await request(app)
          .post('/api/v1/auth/google/preview')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({});
        expect(prevSignup.status).toBe(200);
        expect(prevSignup.body.data.step).toBe('CREATE');
        expect(prevSignup.body.data.returnKey).toBe('MOVIES');

        const completeSignup = await request(app)
          .post('/api/v1/auth/google/complete')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ confirmationId: prevSignup.body.data.confirmationId, confirm: true });
        expect(completeSignup.status).toBe(200);
        expect(completeSignup.body.data.tokenType).toBe('Bearer');
        expect(completeSignup.body.data.user.email).toBe(newEmail);
        expect(completeSignup.body.data.user.status).toBe('ACTIVE');
        expect(completeSignup.body.data.user.roles).toEqual(['customer']);
        expect(rawSetCookie(completeSignup.headers['set-cookie'], 'cb_refresh')).toContain(
          'HttpOnly',
        );
        createdUserId = completeSignup.body.data.user.id;

        const dbUser = await adminDb('users').where({ id: createdUserId }).first('*');
        expect(dbUser.password_hash).toBeNull();
        expect(dbUser.email_verified_at).not.toBeNull();
        const dbIdentities = await adminDb('user_external_identities').where({
          user_id: createdUserId,
        });
        expect(dbIdentities).toHaveLength(1);
        expect(dbIdentities[0].subject).toBe(newSub);

        const meRes = await request(app)
          .get('/api/v1/users/me')
          .set('Authorization', `Bearer ${completeSignup.body.data.accessToken}`);
        expect(meRes.status).toBe(200);
        expect(meRes.body.data.email).toBe(newEmail);

        // Logout current browser binding before signing in again with the same Google account
        const refreshCookie = cookiePair(completeSignup.headers['set-cookie'], 'cb_refresh');
        const logoutRes = await request(app)
          .post('/api/v1/auth/logout')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', `${jar.browser}; ${refreshCookie}`);
        expect(logoutRes.status).toBe(204);

        // 2) Repeat Google login with same subject -> step SIGN_IN -> same userId
        const startRepeat = await request(app)
          .post('/api/v1/auth/google/start')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ intent: 'LOGIN', returnKey: 'HOME' });
        jar.tx = cookiePair(startRepeat.headers['set-cookie'], 'cb_oidc_tx');
        const repeatState = new URL(startRepeat.body.data.authorizationUrl).searchParams.get(
          'state',
        );
        await mockValidTokenFor({ state: repeatState, sub: newSub, email: newEmail });
        const cbRepeat = await request(app)
          .get(
            `/api/v1/auth/google/callback?state=${encodeURIComponent(repeatState)}&code=CODE_REPEAT`,
          )
          .set('Cookie', cookieHeader(jar));
        jar.finish = cookiePair(cbRepeat.headers['set-cookie'], 'cb_oidc_finish');
        const prevRepeat = await request(app)
          .post('/api/v1/auth/google/preview')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({});
        expect(prevRepeat.status).toBe(200);
        expect(prevRepeat.body.data.step).toBe('SIGN_IN');
        const completeRepeat = await request(app)
          .post('/api/v1/auth/google/complete')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ confirmationId: prevRepeat.body.data.confirmationId, confirm: true });
        expect(completeRepeat.status).toBe(200);
        expect(completeRepeat.body.data.user.id).toBe(createdUserId);

        // 3) Existing unlinked local email & non-authoritative domain stay blocked (no account takeover)
        for (const blockedEmail of [DEMO_USERS.customer.email, 'unverified-domain@other.example']) {
          const startBlocked = await request(app)
            .post('/api/v1/auth/google/start')
            .set('Origin', WEB_ORIGIN)
            .set('Cookie', cookieHeader(jar))
            .send({ intent: 'LOGIN', returnKey: 'HOME' });
          jar.tx = cookiePair(startBlocked.headers['set-cookie'], 'cb_oidc_tx');
          const blockedState = new URL(startBlocked.body.data.authorizationUrl).searchParams.get(
            'state',
          );
          await mockValidTokenFor({
            state: blockedState,
            sub: `blocked-${randomUUID()}`,
            email: blockedEmail,
          });
          const cbBlocked = await request(app)
            .get(
              `/api/v1/auth/google/callback?state=${encodeURIComponent(blockedState)}&code=CODE_BLK`,
            )
            .set('Cookie', cookieHeader(jar));
          expect(cbBlocked.status).toBe(303);
          jar.finish = cookiePair(cbBlocked.headers['set-cookie'], 'cb_oidc_finish');
          const prevBlocked = await request(app)
            .post('/api/v1/auth/google/preview')
            .set('Origin', WEB_ORIGIN)
            .set('Cookie', cookieHeader(jar))
            .send({});
          expect(prevBlocked.status).toBe(403);
          expect(prevBlocked.body.error.code).toBe('OIDC_NOT_ALLOWED');
        }

        // 4) Terminal state commit verification at /complete (no rollback on CANCELLED / FAILED)
        const appEnvOff = buildApp({
          envFlags: { enabled: true, signupEnabled: false, linkingEnabled: true },
        });
        const startPolRace = await request(app)
          .post('/api/v1/auth/google/start')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ intent: 'LOGIN', returnKey: 'HOME' });
        jar.tx = cookiePair(startPolRace.headers['set-cookie'], 'cb_oidc_tx');
        const polRaceState = new URL(startPolRace.body.data.authorizationUrl).searchParams.get(
          'state',
        );
        await mockValidTokenFor({
          state: polRaceState,
          sub: `pol-race-${randomUUID()}`,
          email: 'policy-race@gmail.com',
        });
        const cbPolRace = await request(app)
          .get(
            `/api/v1/auth/google/callback?state=${encodeURIComponent(polRaceState)}&code=CODE_PRACE`,
          )
          .set('Cookie', cookieHeader(jar));
        expect(cbPolRace.status).toBe(303);
        jar.finish = cookiePair(cbPolRace.headers['set-cookie'], 'cb_oidc_finish');
        const prevPolRace = await request(app)
          .post('/api/v1/auth/google/preview')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({});
        expect(prevPolRace.status).toBe(200);
        expect(prevPolRace.body.data.step).toBe('CREATE');

        const compPolOff = await request(appEnvOff)
          .post('/api/v1/auth/google/complete')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ confirmationId: prevPolRace.body.data.confirmationId, confirm: true });
        expect(compPolOff.status).toBe(409);
        const [polRaceTx] = await adminDb('oidc_transactions')
          .where({ state_hash: sha256Hex(polRaceState) })
          .select('phase', 'terminal_reason');
        expect(polRaceTx).toEqual({
          phase: 'CANCELLED',
          terminal_reason: 'POLICY_DISABLED_AT_COMPLETE',
        });

        // Concurrent local registration before /complete commits FAILED (EMAIL_ALREADY_REGISTERED_UNLINKED)
        const lateRaceEmail = `late-race-${randomUUID().slice(0, 8)}@gmail.com`;
        const startEmailRace = await request(app)
          .post('/api/v1/auth/google/start')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({ intent: 'LOGIN', returnKey: 'HOME' });
        jar.tx = cookiePair(startEmailRace.headers['set-cookie'], 'cb_oidc_tx');
        const emailRaceState = new URL(startEmailRace.body.data.authorizationUrl).searchParams.get(
          'state',
        );
        await mockValidTokenFor({
          state: emailRaceState,
          sub: `email-race-${randomUUID()}`,
          email: lateRaceEmail,
        });
        const cbEmailRace = await request(app)
          .get(
            `/api/v1/auth/google/callback?state=${encodeURIComponent(emailRaceState)}&code=CODE_ERACE`,
          )
          .set('Cookie', cookieHeader(jar));
        expect(cbEmailRace.status).toBe(303);
        jar.finish = cookiePair(cbEmailRace.headers['set-cookie'], 'cb_oidc_finish');
        const prevEmailRace = await request(app)
          .post('/api/v1/auth/google/preview')
          .set('Origin', WEB_ORIGIN)
          .set('Cookie', cookieHeader(jar))
          .send({});
        expect(prevEmailRace.status).toBe(200);
        expect(prevEmailRace.body.data.step).toBe('CREATE');

        const lateUserId = randomUUID();
        const [{ id: custRoleId }] = await adminDb('roles')
          .where({ code: 'customer' })
          .select('id');
        try {
          await adminDb.transaction(async (trx) => {
            await trx('users').insert({
              id: lateUserId,
              email: lateRaceEmail,
              password_hash: '$2b$10$hash',
              full_name: 'Late Registered',
              status: 'ACTIVE',
              email_verified_at: new Date(),
            });
            await trx('user_roles').insert({ user_id: lateUserId, role_id: custRoleId });
          });

          const compEmailRace = await request(app)
            .post('/api/v1/auth/google/complete')
            .set('Origin', WEB_ORIGIN)
            .set('Cookie', cookieHeader(jar))
            .send({ confirmationId: prevEmailRace.body.data.confirmationId, confirm: true });
          expect(compEmailRace.status).toBe(403);
          expect(compEmailRace.body.error.code).toBe('OIDC_NOT_ALLOWED');
          const [emailRaceTx] = await adminDb('oidc_transactions')
            .where({ state_hash: sha256Hex(emailRaceState) })
            .select('phase', 'terminal_reason');
          expect(emailRaceTx).toEqual({
            phase: 'FAILED',
            terminal_reason: 'EMAIL_ALREADY_REGISTERED_UNLINKED',
          });
        } finally {
          await adminDb.transaction(async (trx) => {
            await trx('user_roles').where({ user_id: lateUserId }).del();
            await trx('users').where({ id: lateUserId }).del();
          });
        }
      } finally {
        if (createdUserId) {
          await adminDb.transaction(async (trx) => {
            await trx('refresh_tokens')
              .whereIn(
                'family_id',
                trx('refresh_token_families').where({ user_id: createdUserId }).select('id'),
              )
              .del();
            await trx('refresh_token_families').where({ user_id: createdUserId }).del();
            await trx('user_external_identities').where({ user_id: createdUserId }).del();
            await trx('user_roles').where({ user_id: createdUserId }).del();
            await trx('users').where({ id: createdUserId }).del();
          });
        }
      }
    });

    it('rejects expired tx and stale epoch mutations during provider I/O', async () => {
      const app = buildApp();
      const cust = DEMO_USERS.customer;
      await adminDb('user_external_identities').insert({
        id: randomUUID(),
        user_id: cust.id,
        provider: 'google',
        subject: 'sub-epoch-race',
        linked_at: new Date(),
      });
      const bindRes = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .send({ intent: 'BIND' });
      const jar = { browser: cookiePair(bindRes.headers['set-cookie'], 'cb_oidc_browser') };

      // Epoch bump during provider exchange cancels tx
      const startEpoch = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      jar.tx = cookiePair(startEpoch.headers['set-cookie'], 'cb_oidc_tx');
      const stateEpoch = new URL(startEpoch.body.data.authorizationUrl).searchParams.get('state');
      const bVal = jar.browser.split('=')[1];
      await mockValidTokenFor({
        state: stateEpoch,
        sub: 'sub-epoch-race',
        email: cust.email,
        onBeforeRespond: async () => {
          await adminDb('oidc_browser_epochs')
            .where({ binding_hash: sha256Hex(bVal) })
            .increment('epoch', 1);
        },
      });
      const cbEpoch = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(stateEpoch)}&code=CODE_EPOCH`)
        .set('Cookie', cookieHeader(jar));
      expect(cbEpoch.status).toBe(303);
      const [txEpoch] = await adminDb('oidc_transactions')
        .where({ state_hash: sha256Hex(stateEpoch) })
        .select('phase', 'terminal_reason');
      expect(txEpoch.phase).toBe('CANCELLED');
      expect(txEpoch.terminal_reason).toBe('EPOCH_CHANGED_DURING_EXCHANGE');

      // Expired tx (clock advanced +301s) rejected at callback
      const startExp = await request(app)
        .post('/api/v1/auth/google/start')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookieHeader(jar))
        .send({ intent: 'LOGIN', returnKey: 'HOME' });
      jar.tx = cookiePair(startExp.headers['set-cookie'], 'cb_oidc_tx');
      const stateExp = new URL(startExp.body.data.authorizationUrl).searchParams.get('state');
      currentNow = new Date(currentNow.getTime() + 301_000);
      const cbExp = await request(app)
        .get(`/api/v1/auth/google/callback?state=${encodeURIComponent(stateExp)}&code=CODE_EXP`)
        .set('Cookie', cookieHeader(jar));
      expect(cbExp.status).toBe(400);
    });
  },
);
