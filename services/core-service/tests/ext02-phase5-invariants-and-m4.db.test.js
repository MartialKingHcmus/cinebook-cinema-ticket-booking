// EXT-02 Phase 5/6 — Isolated PG17 Test Source (PREPARED ONLY — NOT RUN during Agent B Heavy Window).
// Covers:
//   - CR-09 deferred SECURITY INVOKER constraint triggers:
//       * READ COMMITTED (deterministic two-session barriers, zero sleep reliance)
//       * REPEATABLE READ (explicit SQLSTATE 0A000 rejection — closes lock-only write-skew!)
//       * SERIALIZABLE (40001 / 23514 fail-closed)
//       * Concurrent last-auth removal, privileged promotion, identity ownership mutation
//       * SET CONSTRAINTS ALL IMMEDIATE & multi-user sorted lock order
//   - Group 24: failpoint rollback after INSERT users/user_roles -> zero orphan rows
//   - Group 25: auth provenance (NULL legacy, PASSWORD, GOOGLE_OIDC), rotate preservation, revoke-all
//   - Group 26 / M4: blank-hash forward block, fail-closed SET NOT NULL rollback, count=0 clean rollback
//   - CR-06 V2: expired OPEN/EXCHANGING/READY terminalization + secret wipe, 7-day boundary
//     (6d23h59m kept vs 7d1s purged, active refresh_token_families keeps epoch),
//     REPEATABLE READ rejection on maintenance routines (0A000), batch limit 1..500,
//     actual-role positive & negative ACL cases (SET LOCAL ROLE inside transactions).
//   - Note: For Group 28 two independent Core OS processes, use scripts/verification/ext02-group28-two-core-replicas.mjs.
//
// Enable explicitly with RUN_EXT02_PHASE5_PG17=1 against a disposable isolated PG17 DB.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import knex from 'knex';
import pg from 'pg';
import { sha256Hex } from '../src/modules/auth/oidc-security.js';
import {
  createAuthRepository,
  revokeAllUserSessionsInTrx,
} from '../src/modules/auth/auth.repository.js';
import { up as m3Cr09Up } from '../src/db/migrations/202612270003_tv1_ext02_cr09_deferred_auth_invariants.js';
import {
  up as m4Up,
  down as m4Down,
} from '../src/db/migrations/202612270004_tv1_ext02_m4_nullable_password_hash.js';
import { provisionCoreOidcGovernanceRolesAndRoutines } from '../../../infra/postgres/governance/acl-policy.js';

const ENABLED = process.env.RUN_EXT02_PHASE5_PG17 === '1';
const ADMIN_URL = process.env.EXT02_PHASE5_PG_ADMIN_URL;
const CR09_SQL_PATH = process.env.EXT02_CR09_SQL_PATH || '';
const M4_SQL_PATH = process.env.EXT02_M4_SQL_PATH || '';
const CR06_V2_SQL_PATH = process.env.EXT02_CR06_V2_SQL_PATH || '';

function createDeferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function extractM4RollbackSql(fullSql) {
  const marker = '-- ROLLBACK (down — FAIL-CLOSED)';
  const idx = fullSql.indexOf(marker);
  expect(idx).toBeGreaterThan(0);
  return fullSql.slice(idx);
}

describe.skipIf(!ENABLED || !ADMIN_URL)(
  'EXT-02 Phase 5/6 PG17 invariants (CR-09), M4, CR-06 V2, and Groups 24–26',
  () => {
    it('CR-09: enforces final-state invariants, SET CONSTRAINTS IMMEDIATE, and rejects REPEATABLE READ (0A000)', async () => {
      const db = knex({ client: 'pg', connection: ADMIN_URL, pool: { min: 2, max: 6 } });
      try {
        await db.transaction(async (trx) => {
          if (CR09_SQL_PATH) await trx.raw(fs.readFileSync(CR09_SQL_PATH, 'utf8'));
          else await m3Cr09Up(trx);
          if (M4_SQL_PATH) {
            const m4Full = fs.readFileSync(M4_SQL_PATH, 'utf8');
            await trx.raw(m4Full.slice(0, m4Full.indexOf('-- ROLLBACK (down — FAIL-CLOSED)')));
          } else {
            await m4Up(trx);
          }
        });

        const customerRole = await db('roles').where({ code: 'customer' }).first('id');
        const managerRole = await db('roles').where({ code: 'manager' }).first('id');

        // 1) Valid multi-statement Google-only customer creation succeeds at COMMIT.
        const gUserId = randomUUID();
        await db.transaction(async (trx) => {
          await trx('users').insert({
            id: gUserId,
            email: `g-${gUserId}@gmail.com`,
            password_hash: null,
            full_name: 'Google Only',
            status: 'ACTIVE',
            email_verified_at: new Date(),
          });
          await trx('user_roles').insert({ user_id: gUserId, role_id: customerRole.id });
          await trx('user_external_identities').insert({
            id: randomUUID(),
            user_id: gUserId,
            provider: 'google',
            subject: `sub-${gUserId}`,
          });
        });

        // 2) SET CONSTRAINTS ALL IMMEDIATE catches intermediate invalid state immediately.
        await expect(
          db.transaction(async (trx) => {
            await trx.raw('SET CONSTRAINTS ALL IMMEDIATE');
            await trx('users').insert({
              id: randomUUID(),
              email: `imm-${randomUUID()}@gmail.com`,
              password_hash: null,
              full_name: 'Immediate Fail',
              status: 'ACTIVE',
              email_verified_at: new Date(),
            });
          }),
        ).rejects.toMatchObject({ code: '23514' });

        // 3) REPEATABLE READ is explicitly rejected (0A000) to eliminate lock-only write-skew.
        await expect(
          db.transaction(async (trx) => {
            await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            await trx('user_roles').insert({ user_id: gUserId, role_id: managerRole.id });
          }),
        ).rejects.toMatchObject({ code: '0A000' });

        // 4) Direct SQL mutations removing last auth method, promoting Google-only, or dropping role fail (23514).
        await expect(
          db.transaction(async (trx) => {
            await trx('user_external_identities').where({ user_id: gUserId }).del();
          }),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          db.transaction(async (trx) => {
            await trx('user_roles').insert({ user_id: gUserId, role_id: managerRole.id });
          }),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          db.transaction(async (trx) => {
            await trx('user_roles').where({ user_id: gUserId }).del();
          }),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await db.destroy();
      }
    });

    it('CR-09 deterministic two-session barriers: READ COMMITTED and SERIALIZABLE preserve final state', async () => {
      const dbA = knex({ client: 'pg', connection: ADMIN_URL, pool: { min: 1, max: 1 } });
      const dbB = knex({ client: 'pg', connection: ADMIN_URL, pool: { min: 1, max: 1 } });
      try {
        const customerRole = await dbA('roles').where({ code: 'customer' }).first('id');
        const managerRole = await dbA('roles').where({ code: 'manager' }).first('id');
        const dualId = randomUUID();
        await dbA('users').insert({
          id: dualId,
          email: `dual-${dualId}@gmail.com`,
          password_hash: '$2b$12$dualAccountHash00000000000000000000000000000000000',
          full_name: 'Dual Auth',
          status: 'ACTIVE',
          email_verified_at: new Date(),
        });
        await dbA('user_roles').insert({ user_id: dualId, role_id: customerRole.id });
        await dbA('user_external_identities').insert({
          id: randomUUID(),
          user_id: dualId,
          provider: 'google',
          subject: `dual-sub-${dualId}`,
        });

        // Deterministic barrier: both sessions stage DML BEFORE either attempts COMMIT.
        const aReady = createDeferred();
        const bReady = createDeferred();
        const releaseCommit = createDeferred();

        const txA = dbA.transaction(async (trx) => {
          await trx('users').where({ id: dualId }).update({ password_hash: null });
          aReady.resolve();
          await releaseCommit.promise;
        });
        const txB = dbB.transaction(async (trx) => {
          await trx('user_external_identities').where({ user_id: dualId }).del();
          bReady.resolve();
          await releaseCommit.promise;
        });
        await Promise.all([aReady.promise, bReady.promise]);
        releaseCommit.resolve();

        const results = await Promise.allSettled([txA, txB]);
        const rcErrors = results.filter((r) => r.status === 'rejected').map((r) => r.reason?.code);
        expect(rcErrors.length).toBeGreaterThanOrEqual(1);
        expect(rcErrors).toContain('23514');
        expect(rcErrors).not.toContain('40P01');

        // Assert FINAL PERSISTED DB STATE (never trust transaction status alone).
        const finalUser = await dbA('users').where({ id: dualId }).first('password_hash');
        const finalIdentities = await dbA('user_external_identities').where({ user_id: dualId });
        expect(finalUser.password_hash !== null || finalIdentities.length > 0).toBe(true);

        // Repeat deterministic barrier under SERIALIZABLE for password drop vs privileged promotion.
        const serUserId = randomUUID();
        await dbA('users').insert({
          id: serUserId,
          email: `ser-${serUserId}@gmail.com`,
          password_hash: '$2b$12$serAccountHash000000000000000000000000000000000000',
          full_name: 'Serializable Dual',
          status: 'ACTIVE',
          email_verified_at: new Date(),
        });
        await dbA('user_roles').insert({ user_id: serUserId, role_id: customerRole.id });
        await dbA('user_external_identities').insert({
          id: randomUUID(),
          user_id: serUserId,
          provider: 'google',
          subject: `ser-sub-${serUserId}`,
        });

        const sA = createDeferred();
        const sB = createDeferred();
        const sGo = createDeferred();
        const pA = dbA.transaction(async (trx) => {
          await trx.raw('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          await trx('users').where({ id: serUserId }).update({ password_hash: null });
          sA.resolve();
          await sGo.promise;
        });
        const pB = dbB.transaction(async (trx) => {
          await trx.raw('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          await trx('user_roles').insert({ user_id: serUserId, role_id: managerRole.id });
          sB.resolve();
          await sGo.promise;
        });
        await Promise.all([sA.promise, sB.promise]);
        sGo.resolve();

        const serResults = await Promise.allSettled([pA, pB]);
        const serErrors = serResults
          .filter((r) => r.status === 'rejected')
          .map((r) => r.reason?.code);
        expect(serErrors.length).toBeGreaterThanOrEqual(1);
        for (const code of serErrors) {
          expect(['40001', '23514']).toContain(code);
        }
        expect(serErrors).not.toContain('40P01');

        const serFinalUser = await dbA('users').where({ id: serUserId }).first('password_hash');
        const serFinalRoles = await dbA('user_roles')
          .join('roles', 'user_roles.role_id', 'roles.id')
          .where('user_roles.user_id', serUserId)
          .pluck('roles.code');
        if (serFinalRoles.some((code) => code !== 'customer')) {
          expect(serFinalUser.password_hash).not.toBeNull();
        }
      } finally {
        await dbA.destroy();
        await dbB.destroy();
      }
    });

    it('Group 24 failpoint & Group 25 auth provenance: rollback leaves zero orphans; rotation preserves source', async () => {
      const db = knex({ client: 'pg', connection: ADMIN_URL });
      try {
        const repo = createAuthRepository(db);
        const customerRole = await db('roles').where({ code: 'customer' }).first('id');

        // Group 24 failpoint: error after INSERT users + user_roles rolls back everything.
        const orphanId = randomUUID();
        await expect(
          db.transaction(async (trx) => {
            await trx('users').insert({
              id: orphanId,
              email: `fail-${orphanId}@gmail.com`,
              password_hash: null,
              full_name: 'Orphan Failpoint',
              status: 'ACTIVE',
              email_verified_at: new Date(),
            });
            await trx('user_roles').insert({ user_id: orphanId, role_id: customerRole.id });
            throw new Error('INJECTED_FAILPOINT_BEFORE_IDENTITY');
          }),
        ).rejects.toThrow(/INJECTED_FAILPOINT_BEFORE_IDENTITY/);
        expect(await db('users').where({ id: orphanId }).first('id')).toBeUndefined();

        // Group 25: legacy NULL, PASSWORD, GOOGLE_OIDC families preserve auth_method across rotate & revoke-all.
        const userId = randomUUID();
        await db('users').insert({
          id: userId,
          email: `prov-${userId}@example.test`,
          password_hash: '$2b$12$provenanceHash000000000000000000000000000000000000',
          full_name: 'Provenance User',
          status: 'ACTIVE',
          email_verified_at: new Date(),
        });
        await db('user_roles').insert({ user_id: userId, role_id: customerRole.id });

        const legacyFamilyId = randomUUID();
        await db('refresh_token_families').insert({
          id: legacyFamilyId,
          user_id: userId,
          auth_method: null,
        });
        const pwSession = await repo.createRefreshSession({
          userId,
          tokenHash: sha256Hex('pw-t1'),
          expiresAt: new Date(Date.now() + 86_400_000),
          authMethod: 'PASSWORD',
        });
        const gSession = await repo.createRefreshSession({
          userId,
          tokenHash: sha256Hex('g-t1'),
          expiresAt: new Date(Date.now() + 86_400_000),
          authMethod: 'GOOGLE_OIDC',
        });

        const rotatedG = await repo.rotateRefreshSession({
          tokenHash: sha256Hex('g-t1'),
          nextTokenHash: sha256Hex('g-t2'),
          nextExpiresAt: new Date(Date.now() + 86_400_000),
        });
        expect(rotatedG.outcome).toBe('ROTATED');
        expect(rotatedG.authMethod).toBe('GOOGLE_OIDC');

        const legacyRow = await db('refresh_token_families')
          .where({ id: legacyFamilyId })
          .first('auth_method');
        expect(legacyRow.auth_method).toBeNull();

        await db.transaction(async (trx) => {
          await trx('users').where({ id: userId }).forUpdate().first('id');
          await revokeAllUserSessionsInTrx(trx, userId, new Date(), {
            bumpSecurityVersion: true,
            invalidateBrowserBindings: true,
          });
        });
        const activeCount = await db('refresh_token_families')
          .whereIn('id', [legacyFamilyId, pwSession.familyId, gSession.familyId])
          .whereNull('revoked_at')
          .count({ c: '*' });
        expect(Number(activeCount[0].c)).toBe(0);
      } finally {
        await db.destroy();
      }
    });

    it('Group 26 / M4: refuses blank-hash forward and refuses SET NOT NULL rollback when NULL exists', async () => {
      const db = knex({ client: 'pg', connection: ADMIN_URL });
      try {
        const runM4Forward = async (trx) => {
          if (M4_SQL_PATH) {
            const m4Full = fs.readFileSync(M4_SQL_PATH, 'utf8');
            return trx.raw(m4Full.slice(0, m4Full.indexOf('-- ROLLBACK (down — FAIL-CLOSED)')));
          }
          return m4Up(trx);
        };
        const runM4Rollback = async (trx) => {
          if (M4_SQL_PATH) {
            return trx.raw(extractM4RollbackSql(fs.readFileSync(M4_SQL_PATH, 'utf8')));
          }
          return m4Down(trx);
        };

        // 1) Fail-closed rollback when any password_hash IS NULL row exists.
        await expect(db.transaction((trx) => runM4Rollback(trx))).rejects.toMatchObject({
          code: '23514',
          message: expect.stringMatching(/M4_ROLLBACK_BLOCKED/),
        });

        // 2) Clean rollback succeeds inside an isolated rolled-back tx when passwordless rows = 0,
        //    and forward M4 blocks pre-existing blank password_hash ('   ') with M4_FORWARD_BLOCKED.
        await expect(
          db.transaction(async (trx) => {
            const nullUsers = await trx('users').whereNull('password_hash').select('id');
            const nullIds = nullUsers.map((u) => u.id);
            if (nullIds.length > 0) {
              await trx('user_external_identities').whereIn('user_id', nullIds).del();
              await trx('user_roles').whereIn('user_id', nullIds).del();
              await trx('users').whereIn('id', nullIds).del();
            }
            await runM4Rollback(trx);
            const blankId = randomUUID();
            await trx('users').insert({
              id: blankId,
              email: `blank-${blankId}@example.test`,
              password_hash: '   ',
              full_name: 'Blank Hash',
              status: 'ACTIVE',
              email_verified_at: new Date(),
            });
            await runM4Forward(trx);
          }),
        ).rejects.toMatchObject({
          code: '23514',
          message: expect.stringMatching(/M4_FORWARD_BLOCKED/),
        });
      } finally {
        await db.destroy();
      }
    });

    it('CR-06 V2: 7-day boundary, secret wipe, REPEATABLE READ guard (0A000), batch limit, and actual-role ACLs', async () => {
      const db = knex({ client: 'pg', connection: ADMIN_URL });
      try {
        if (CR06_V2_SQL_PATH) {
          await db.raw(fs.readFileSync(CR06_V2_SQL_PATH, 'utf8'));
        } else {
          const parsed = new URL(ADMIN_URL);
          const dba = new pg.Client({ connectionString: ADMIN_URL });
          await dba.connect();
          try {
            await provisionCoreOidcGovernanceRolesAndRoutines(dba, {
              expectedDatabase: parsed.pathname.slice(1),
            });
          } finally {
            await dba.end().catch(() => {});
          }
        }

        const now = Date.now();
        const bOld = sha256Hex('epoch-old-unreferenced');
        const bRef = sha256Hex('epoch-old-referenced');
        const bNear = sha256Hex('epoch-6d23h59m');
        await db('oidc_browser_epochs').insert([
          { binding_hash: bOld, epoch: 1, expires_at: new Date(now - 7 * 86_400_000 - 60_000) },
          { binding_hash: bRef, epoch: 1, expires_at: new Date(now - 7 * 86_400_000 - 60_000) },
          { binding_hash: bNear, epoch: 1, expires_at: new Date(now - 7 * 86_400_000 + 60_000) },
        ]);

        // Attach a refresh_token_families row to bRef so cleanup MUST retain bRef.
        const anyUser = await db('users').first('id');
        await db('refresh_token_families').insert({
          id: randomUUID(),
          user_id: anyUser.id,
          auth_method: 'GOOGLE_OIDC',
          browser_binding_hash: bRef,
          issued_epoch: 1,
          security_version: 0,
        });

        // Stale OPEN, EXCHANGING, and READY txs -> terminalize + wipe secrets.
        const txOpen = randomUUID();
        const txExchanging = randomUUID();
        const txReady = randomUUID();
        const bOpen = sha256Hex('epoch-stale-open');
        const bReady = sha256Hex('epoch-stale-ready');
        await db('oidc_browser_epochs').insert([
          { binding_hash: bOpen, epoch: 1, expires_at: new Date(now + 86_400_000) },
          { binding_hash: bReady, epoch: 1, expires_at: new Date(now + 86_400_000) },
        ]);
        await db('oidc_transactions').insert([
          {
            id: txOpen,
            binding_hash: bOpen,
            intent: 'LOGIN',
            phase: 'OPEN',
            return_key: 'HOME',
            config_version: 1,
            expected_epoch: 1,
            state_hash: sha256Hex('op-s'),
            nonce_hash: sha256Hex('op-n'),
            tx_cookie_hash: sha256Hex('op-t'),
            verifier_ciphertext: Buffer.from('op-secret'),
            aead_key_version: 'k1',
            created_at: new Date(now - 600_000),
            expires_at: new Date(now - 5_000),
          },
          {
            id: txExchanging,
            binding_hash: bNear,
            intent: 'LOGIN',
            phase: 'EXCHANGING',
            return_key: 'HOME',
            config_version: 1,
            expected_epoch: 1,
            state_hash: sha256Hex('ex-s'),
            nonce_hash: sha256Hex('ex-n'),
            tx_cookie_hash: sha256Hex('ex-t'),
            claim_id: randomUUID(),
            claim_expires_at: new Date(now - 5_000),
            verifier_ciphertext: Buffer.from('ex-secret'),
            aead_key_version: 'k1',
            created_at: new Date(now - 60_000),
            expires_at: new Date(now + 60_000),
          },
          {
            id: txReady,
            binding_hash: bReady,
            intent: 'LOGIN',
            phase: 'READY',
            step: 'SIGN_IN',
            return_key: 'HOME',
            config_version: 1,
            expected_epoch: 1,
            state_hash: sha256Hex('rd-s'),
            nonce_hash: sha256Hex('rd-n'),
            tx_cookie_hash: sha256Hex('rd-t'),
            finish_hash: sha256Hex('rd-f'),
            confirmation_id: randomUUID(),
            claims_ciphertext: Buffer.from('rd-secret'),
            aead_key_version: 'k1',
            created_at: new Date(now - 120_000),
            expires_at: new Date(now + 60_000),
            finish_expires_at: new Date(now - 5_000),
          },
        ]);

        // REPEATABLE READ must fail closed (0A000) on maintenance routines.
        await expect(
          db.transaction(async (trx) => {
            await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            await trx.raw('SELECT public.maintenance_expire_stale_oidc_transactions(10)');
          }),
        ).rejects.toMatchObject({ code: '0A000' });

        // Batch limit outside 1..500 rejected (22023).
        await expect(
          db.raw('SELECT public.maintenance_purge_expired_oidc_records(501)'),
        ).rejects.toMatchObject({ code: '22023' });

        // Terminalize stale OPEN/EXCHANGING/READY rows and verify immediate secret wipe.
        await db.transaction(async (trx) => {
          await trx.raw('SET LOCAL ROLE cb_core_maintenance');
          await trx.raw('SELECT public.maintenance_expire_stale_oidc_transactions(100)');
        });
        for (const staleId of [txOpen, txExchanging, txReady]) {
          const expRow = await db('oidc_transactions').where({ id: staleId }).first('*');
          expect(expRow.phase).toBe('EXPIRED');
          expect(expRow.verifier_ciphertext).toBeNull();
          expect(expRow.claims_ciphertext).toBeNull();
          expect(expRow.claim_id).toBeNull();
        }

        // Terminal tx retention boundary (6d23h59m kept vs 7d1m purged) + cross-epoch p_batch_limit=2 cap.
        const txKeep = randomUUID();
        const txPurgeA = randomUUID();
        const txPurgeB = randomUUID();
        const txPurgeC = randomUUID();
        const bCapA = sha256Hex('epoch-cap-a');
        const bCapB = sha256Hex('epoch-cap-b');
        await db('oidc_browser_epochs').insert([
          { binding_hash: bCapA, epoch: 1, expires_at: new Date(now - 8 * 86_400_000) },
          { binding_hash: bCapB, epoch: 1, expires_at: new Date(now - 8 * 86_400_000) },
        ]);
        await db('oidc_transactions').insert([
          {
            id: txKeep,
            binding_hash: bNear,
            intent: 'LOGIN',
            phase: 'CANCELLED',
            return_key: 'HOME',
            config_version: 1,
            expected_epoch: 1,
            state_hash: sha256Hex('kp-s'),
            nonce_hash: sha256Hex('kp-n'),
            tx_cookie_hash: sha256Hex('kp-t'),
            created_at: new Date(now - 8 * 86_400_000),
            expires_at: new Date(now - 7 * 86_400_000),
          },
          ...[
            [txPurgeA, bCapA, 'pa'],
            [txPurgeB, bCapA, 'pb'],
            [txPurgeC, bCapB, 'pc'],
          ].map(([id, binding_hash, tag]) => ({
            id,
            binding_hash,
            intent: 'LOGIN',
            phase: 'CANCELLED',
            return_key: 'HOME',
            config_version: 1,
            expected_epoch: 1,
            state_hash: sha256Hex(`${tag}-s`),
            nonce_hash: sha256Hex(`${tag}-n`),
            tx_cookie_hash: sha256Hex(`${tag}-t`),
            created_at: new Date(now - 9 * 86_400_000),
            expires_at: new Date(now - 8 * 86_400_000),
          })),
        ]);
        // Isolated fixture-only backdate of terminal_at to exercise exact 7-day boundary.
        await db.raw(
          'ALTER TABLE public.oidc_transactions DISABLE TRIGGER trg_oidc_tx_enforce_terminal_at',
        );
        await db('oidc_transactions')
          .where({ id: txKeep })
          .update({ terminal_at: new Date(now - 7 * 86_400_000 + 60_000) });
        await db('oidc_transactions')
          .whereIn('id', [txPurgeA, txPurgeB, txPurgeC])
          .update({ terminal_at: new Date(now - 7 * 86_400_000 - 60_000) });
        await db.raw(
          'ALTER TABLE public.oidc_transactions ENABLE TRIGGER trg_oidc_tx_enforce_terminal_at',
        );

        // First call with p_batch_limit=2 MUST purge AT MOST 2 transactions globally across epochs.
        const capRes = await db.transaction(async (trx) => {
          await trx.raw('SET LOCAL ROLE cb_core_maintenance');
          return trx.raw('SELECT * FROM public.maintenance_purge_expired_oidc_records(2)');
        });
        expect(Number(capRes.rows[0].purged_transactions)).toBeLessThanOrEqual(2);

        // Second call finishes remaining eligible terminal tx + bOld, while keeping bRef, bNear, txKeep.
        await db.transaction(async (trx) => {
          await trx.raw('SET LOCAL ROLE cb_core_maintenance');
          await trx.raw('SELECT * FROM public.maintenance_purge_expired_oidc_records(100)');
        });
        expect(await db('oidc_transactions').where({ id: txKeep }).first()).toBeDefined();
        expect(
          await db('oidc_transactions').whereIn('id', [txPurgeA, txPurgeB, txPurgeC]),
        ).toHaveLength(0);
        expect(
          await db('oidc_browser_epochs').where({ binding_hash: bOld }).first(),
        ).toBeUndefined();
        expect(await db('oidc_browser_epochs').where({ binding_hash: bRef }).first()).toBeDefined();
        expect(
          await db('oidc_browser_epochs').where({ binding_hash: bNear }).first(),
        ).toBeDefined();

        // Negative actual-role ACL matrix (42501).
        for (const [role, sql] of [
          ['cb_core_app', 'SELECT public.maintenance_purge_expired_oidc_records(10)'],
          ['cb_core_app', 'SELECT public.maintenance_expire_stale_oidc_transactions(10)'],
          [
            'cb_core_app',
            'SELECT * FROM public.operator_update_oidc_policy(1, false, false, false)',
          ],
          ['cb_core_maintenance', 'DELETE FROM public.refresh_token_families'],
          ['cb_core_maintenance', 'SELECT * FROM public.user_external_identities'],
          ['cb_core_maintenance', 'SELECT verifier_ciphertext FROM public.oidc_transactions'],
          ['cb_core_maintenance', 'SELECT * FROM public.oidc_transactions'],
          ['cb_core_policy_operator', 'UPDATE public.oidc_policy_versions SET enabled = true'],
          ['cb_core_policy_operator', 'SELECT public.maintenance_purge_expired_oidc_records(10)'],
        ]) {
          await expect(
            db.transaction(async (trx) => {
              await trx.raw(`SET LOCAL ROLE ${role}`);
              await trx.raw(sql);
            }),
          ).rejects.toMatchObject({ code: '42501' });
        }
      } finally {
        await db.destroy();
      }
    });
  },
);
