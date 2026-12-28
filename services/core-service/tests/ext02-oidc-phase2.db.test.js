import { randomUUID } from 'node:crypto';
import { generateKeyPair } from 'jose';
import knex from 'knex';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAuthRepository } from '../src/modules/auth/auth.repository.js';
import { updatePolicyWithExclusiveLock } from '../src/modules/auth/oidc-policy.js';
import { readPolicyWithSharedLock, sha256Hex } from '../src/modules/auth/oidc-security.js';
import { DEMO_USERS } from '../src/db/fixtures/auth-demo.js';

const adminDbUrl = process.env.EXT02_PHASE2_ADMIN_URL || '';
const appDbUrl = process.env.EXT02_PHASE2_APP_URL || '';
const demoPassword = process.env.EXT02_PHASE2_DEMO_PASSWORD || '';
const runSuite = Boolean(adminDbUrl && appDbUrl && demoPassword);

function parseSetCookie(headers, name) {
  for (const raw of Array.isArray(headers) ? headers : []) {
    if (raw.startsWith(`${name}=`)) return raw.split(';')[0];
  }
  return null;
}

describe.skipIf(!runSuite)(
  'EXT-02 Phase 2 governed PG17: CR-06 linearization, M3 unified lock order & session security',
  () => {
    let adminDb;
    let appDb;
    let adminPool;
    let appPool;
    let app;
    let authKp;
    let appRepo;

    beforeAll(async () => {
      adminDb = knex({ client: 'pg', connection: adminDbUrl });
      appDb = knex({ client: 'pg', connection: appDbUrl });
      adminPool = new pg.Pool({ connectionString: adminDbUrl });
      appPool = new pg.Pool({ connectionString: appDbUrl });
      appRepo = createAuthRepository(appDb);
      authKp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
      app = createApp({
        database: appDb,
        settings: { webOrigin: 'http://localhost:5173' },
        authConfig: {
          privateKey: authKp.privateKey,
          publicKey: authKp.publicKey,
          keyId: 'ext02-p2-k1',
          webOrigin: 'http://localhost:5173',
          bcryptCost: 4,
          secureCookie: false,
          rateLimitMiddleware: false,
        },
      });
    });

    afterAll(async () => {
      await adminDb?.destroy();
      await appDb?.destroy();
      await adminPool?.end();
      await appPool?.end();
    });

    it('linearizes CR-06 policy writer (exclusive) against cb_core_app reader (shared) and denies direct DML', async () => {
      const writerTrx = await adminDb.transaction();
      try {
        const updated = await updatePolicyWithExclusiveLock(writerTrx, {
          expectedConfigVersion: 1,
          enabled: true,
          signupEnabled: false,
          linkingEnabled: true,
        });
        expect(Number(updated.config_version)).toBe(2);

        // Runtime reader on cb_core_app MUST block and fail closed on lock timeout while writer holds exclusive lock
        await expect(
          appDb.transaction(async (trx) => readPolicyWithSharedLock(trx, { lockTimeoutMs: 250 })),
        ).rejects.toThrow(/lock timeout/i);

        // Commit disable=false (version 3 after re-read inside a fresh tx)
        await writerTrx.commit();
      } catch (err) {
        await writerTrx.rollback().catch(() => {});
        throw err;
      }

      // Stale expectedConfigVersion fails closed with 409 OIDC_CONFIG_CHANGED
      await expect(
        adminDb.transaction(async (trx) =>
          updatePolicyWithExclusiveLock(trx, {
            expectedConfigVersion: 1,
            enabled: false,
            signupEnabled: false,
            linkingEnabled: false,
          }),
        ),
      ).rejects.toMatchObject({ status: 409, code: 'OIDC_CONFIG_CHANGED' });

      // Read committed snapshot sees version 2
      const row = await appDb.transaction(async (trx) =>
        readPolicyWithSharedLock(trx, { lockTimeoutMs: 1_000 }),
      );
      expect(Number(row.config_version)).toBe(2);
      expect(row.enabled).toBe(true);

      // Reset policy back to disabled (version 3) so OAuth stays OFF
      const resetRow = await adminDb.transaction(async (trx) =>
        updatePolicyWithExclusiveLock(trx, {
          expectedConfigVersion: 2,
          enabled: false,
          signupEnabled: false,
          linkingEnabled: false,
        }),
      );
      expect(Number(resetRow.config_version)).toBe(3);
      expect(resetRow.enabled).toBe(false);

      // cb_core_app still has zero UPDATE / DELETE / FOR SHARE privileges
      const client = await appPool.connect();
      try {
        await expect(
          client.query(
            "UPDATE public.oidc_policy_versions SET enabled = true WHERE id = 'google_oidc'",
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(
          client.query(
            "SELECT id FROM public.oidc_policy_versions WHERE id = 'google_oidc' FOR SHARE",
          ),
        ).rejects.toMatchObject({ code: '42501' });
      } finally {
        client.release();
      }
    });

    it('stamps PASSWORD provenance on new logins, keeps legacy NULL rows working, and preserves provenance across rotation', async () => {
      const cust = DEMO_USERS.customer;
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: cust.email, password: demoPassword });
      expect(loginRes.status).toBe(200);
      const refreshCookie = parseSetCookie(loginRes.headers['set-cookie'], 'cb_refresh');
      expect(refreshCookie).toBeTruthy();

      const newFam = await adminDb('refresh_token_families')
        .where({ user_id: cust.id })
        .orderBy('created_at', 'desc')
        .first('id', 'auth_method', 'security_version', 'browser_binding_hash', 'issued_epoch');
      expect(newFam.auth_method).toBe('PASSWORD');
      expect(newFam.browser_binding_hash).toBeNull();
      expect(newFam.issued_epoch).toBeNull();
      expect(Number(newFam.security_version)).toBeGreaterThanOrEqual(0);

      // Rotate and confirm auth_method & security_version stay identical
      const refRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', refreshCookie);
      expect(refRes.status).toBe(200);
      const afterFam = await adminDb('refresh_token_families')
        .where({ id: newFam.id })
        .first('auth_method', 'security_version');
      expect(afterFam.auth_method).toBe('PASSWORD');
      expect(afterFam.security_version).toBe(newFam.security_version);

      // Insert a genuine legacy unbound family (auth_method=NULL, security_version=NULL) and prove it rotates cleanly
      const legacyFamilyId = randomUUID();
      const legacyRawToken = `legacy-tok-${randomUUID()}-${randomUUID()}`;
      const now = new Date();
      await adminDb('refresh_token_families').insert({
        id: legacyFamilyId,
        user_id: cust.id,
        created_at: now,
      });
      await adminDb('refresh_tokens').insert({
        id: randomUUID(),
        family_id: legacyFamilyId,
        token_hash: sha256Hex(legacyRawToken),
        expires_at: new Date(now.getTime() + 600_000),
        created_at: now,
      });
      const legacyRotated = await appRepo.rotateRefreshSession({
        tokenHash: sha256Hex(legacyRawToken),
        nextTokenHash: sha256Hex(`legacy-next-${randomUUID()}`),
        nextExpiresAt: new Date(now.getTime() + 600_000),
        now,
      });
      expect(legacyRotated.outcome).toBe('ROTATED');
      expect(legacyRotated.authMethod).toBeNull();
      const [legacyAfter] = await adminDb('refresh_token_families')
        .where({ id: legacyFamilyId })
        .select('auth_method');
      expect(legacyAfter.auth_method).toBeNull();
    });

    it('protects bound browser sessions from missing/wrong/stale cookies and blocks cross-owner transfer', async () => {
      const cust = DEMO_USERS.customer;
      const mgr = DEMO_USERS.manager;
      const browserRaw = `browser-marker-${randomUUID()}`;
      const bindingHash = sha256Hex(browserRaw);
      const otherBindingHash = sha256Hex(`other-browser-${randomUUID()}`);

      const tok1Raw = `tok-1-${randomUUID()}`;
      const s1 = await appRepo.createRefreshSession({
        userId: cust.id,
        tokenHash: sha256Hex(tok1Raw),
        expiresAt: new Date(Date.now() + 600_000),
        authMethod: 'PASSWORD',
        browserBindingHash: bindingHash,
      });
      expect(s1.issuedEpoch).toBe(1);

      // Missing binding -> INVALID, shouldClearCookie=false (never clears active session)
      const missRes = await appRepo.rotateRefreshSession({
        tokenHash: sha256Hex(tok1Raw),
        nextTokenHash: sha256Hex(`miss-${randomUUID()}`),
        nextExpiresAt: new Date(Date.now() + 600_000),
        browserBindingHash: null,
      });
      expect(missRes).toMatchObject({
        outcome: 'INVALID',
        staleReason: 'MISSING_BINDING',
        shouldClearCookie: false,
      });

      // Wrong binding -> INVALID, shouldClearCookie=false
      const wrongRes = await appRepo.rotateRefreshSession({
        tokenHash: sha256Hex(tok1Raw),
        nextTokenHash: sha256Hex(`wrong-${randomUUID()}`),
        nextExpiresAt: new Date(Date.now() + 600_000),
        browserBindingHash: otherBindingHash,
      });
      expect(wrongRes).toMatchObject({
        outcome: 'INVALID',
        staleReason: 'BINDING_MISMATCH',
        shouldClearCookie: false,
      });

      // Cross-owner transfer on same binding fails closed with 409 without reversing lock order
      await expect(
        appRepo.createRefreshSession({
          userId: mgr.id,
          tokenHash: sha256Hex(`mgr-tok-${randomUUID()}`),
          expiresAt: new Date(Date.now() + 600_000),
          authMethod: 'PASSWORD',
          browserBindingHash: bindingHash,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'OIDC_RESTART_REQUIRED' });

      // Matching binding rotates cleanly
      const tok2Raw = `tok-2-${randomUUID()}`;
      const okRes = await appRepo.rotateRefreshSession({
        tokenHash: sha256Hex(tok1Raw),
        nextTokenHash: sha256Hex(tok2Raw),
        nextExpiresAt: new Date(Date.now() + 600_000),
        browserBindingHash: bindingHash,
      });
      expect(okRes.outcome).toBe('ROTATED');

      // Stale logout with wrong binding does NOT revoke active session or clear cookie
      const staleLogout = await appRepo.revokeSessionByTokenHash({
        tokenHash: sha256Hex(tok2Raw),
        browserBindingHash: otherBindingHash,
      });
      expect(staleLogout).toEqual({ revoked: false, shouldClearCookie: false });

      // Reuse detection on matching binding commits revoke BEFORE returning REUSE_DETECTED
      const reuseRes = await appRepo.rotateRefreshSession({
        tokenHash: sha256Hex(tok1Raw),
        nextTokenHash: sha256Hex(`reuse-${randomUUID()}`),
        nextExpiresAt: new Date(Date.now() + 600_000),
        browserBindingHash: bindingHash,
      });
      expect(reuseRes).toEqual({ outcome: 'REUSE_DETECTED', shouldClearCookie: true });

      const famAfterReuse = await adminDb('refresh_token_families')
        .where({ id: s1.familyId })
        .first('revoked_at', 'reuse_detected_at');
      expect(famAfterReuse.revoked_at).toBeTruthy();
      expect(famAfterReuse.reuse_detected_at).toBeTruthy();

      const epochAfterReuse = await adminDb('oidc_browser_epochs')
        .where({ binding_hash: bindingHash })
        .first('epoch', 'current_family_id');
      expect(Number(epochAfterReuse.epoch)).toBe(2);
      expect(epochAfterReuse.current_family_id).toBeNull();
    });

    it('bumps security_version, cancels pending OIDC tx, invalidates live access JWTs, and resists concurrent contention', async () => {
      const cust = DEMO_USERS.customer;
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: cust.email, password: demoPassword });
      expect(loginRes.status).toBe(200);
      const tokenBefore = loginRes.body.data.accessToken;
      const refreshCookie = parseSetCookie(loginRes.headers['set-cookie'], 'cb_refresh');
      const rawRefresh = refreshCookie.split('=')[1];

      // Seed a pending LINK oidc_transaction for this user
      const bHash = sha256Hex(`link-binding-${randomUUID()}`);
      const now = new Date();
      const exp = new Date(now.getTime() + 300_000);
      await adminDb('oidc_browser_epochs').insert({
        binding_hash: bHash,
        epoch: 0,
        expires_at: exp,
      });
      const pendingTxId = randomUUID();
      await adminDb('oidc_transactions').insert({
        id: pendingTxId,
        binding_hash: bHash,
        intent: 'LINK',
        phase: 'OPEN',
        return_key: 'PROFILE',
        config_version: 3,
        expected_epoch: 0,
        expected_security_version: 0,
        expected_sid: randomUUID(),
        link_user_id: cust.id,
        reauthenticated_at: now,
        state_hash: sha256Hex(`s-${pendingTxId}`),
        nonce_hash: sha256Hex(`n-${pendingTxId}`),
        tx_cookie_hash: sha256Hex(`c-${pendingTxId}`),
        verifier_ciphertext: Buffer.from('enc-fixture'),
        aead_key_version: 'k1',
        created_at: now,
        expires_at: exp,
      });

      const svBefore = await adminDb('users').where({ id: cust.id }).first('security_version');

      // Concurrent contention: refresh rotation + revokeAllUserSessions on same user (zero deadlock 40P01)
      const results = await Promise.allSettled([
        appRepo.rotateRefreshSession({
          tokenHash: sha256Hex(rawRefresh),
          nextTokenHash: sha256Hex(`race-next-${randomUUID()}`),
          nextExpiresAt: new Date(Date.now() + 600_000),
        }),
        appRepo.revokeAllUserSessions({ userId: cust.id }),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') {
          expect(r.reason?.code).not.toBe('40P01');
        }
      }

      const svAfter = await adminDb('users').where({ id: cust.id }).first('security_version');
      expect(Number(svAfter.security_version)).toBeGreaterThan(Number(svBefore.security_version));

      // Pending LINK tx was cancelled by cb_core_app & trigger wiped secret ciphertext
      const txAfter = await adminDb('oidc_transactions')
        .where({ id: pendingTxId })
        .first('phase', 'terminal_at', 'verifier_ciphertext');
      expect(txAfter.phase).toBe('CANCELLED');
      expect(txAfter.terminal_at).toBeTruthy();
      expect(txAfter.verifier_ciphertext).toBeNull();

      // Even before access JWT exp, /users/me MUST return 401
      const meAfter = await request(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${tokenBefore}`);
      expect(meAfter.status).toBe(401);

      // Direct security_version mismatch check (even on an unrevoked family!)
      const activeFamilyId = randomUUID();
      await adminDb('refresh_token_families').insert({
        id: activeFamilyId,
        user_id: cust.id,
        auth_method: 'PASSWORD',
        security_version: Number(svBefore.security_version), // stale version!
        created_at: now,
      });
      const { SignJWT } = await import('jose');
      const nowSec = Math.floor(Date.now() / 1000);
      const staleSvJwt = await new SignJWT({
        iss: 'cinebook-core',
        aud: 'cinebook-web',
        sub: cust.id,
        sid: activeFamilyId,
        jti: randomUUID(),
        roles: ['customer'],
        iat: nowSec,
        nbf: nowSec,
        exp: nowSec + 900,
      })
        .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: 'ext02-p2-k1' })
        .sign(authKp.privateKey);
      const staleMeRes = await request(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${staleSvJwt}`);
      expect(staleMeRes.status).toBe(401);
    });
  },
);
