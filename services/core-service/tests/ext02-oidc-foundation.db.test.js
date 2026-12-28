import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import knex from 'knex';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyGovernedObjectAcls,
  inspectLiveGovernanceState,
} from '../../../infra/postgres/governance/acl-policy.js';
import {
  OIDC_POLICY_ADVISORY_LOCK_KEY,
  readPolicyWithSharedLock,
  sha256Hex,
} from '../src/modules/auth/oidc-security.js';
import {
  up as m1Up,
  down as m1Down,
} from '../src/db/migrations/202612270001_tv1_ext02_m1_auth_provenance_and_security_version.js';
import {
  up as m2Up,
  down as m2Down,
} from '../src/db/migrations/202612270002_tv1_ext02_m2_oidc_foundation_tables.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(__dirname, '../src/db/migrations');
const dbUrl = process.env.EXT02_TEST_DATABASE_URL || '';
const runDbTests = Boolean(dbUrl);
const skipAutoMigrate = process.env.EXT02_SKIP_AUTO_MIGRATE === '1';

describe.skipIf(!runDbTests)(
  'EXT-02 Phase 1 isolated PG17 migrations, constraints & CR-06 locking',
  () => {
    let db;
    let adminPool;

    beforeAll(async () => {
      adminPool = new pg.Pool({ connectionString: dbUrl });
      db = knex({
        client: 'pg',
        connection: dbUrl,
        migrations: { directory: migrationsDir, loadExtensions: ['.js'] },
      });
      if (!skipAutoMigrate) {
        await db.migrate.latest();
      }
    });

    afterAll(async () => {
      await db?.destroy();
      await adminPool?.end();
    });

    it('keeps legacy refresh_token_families.auth_method NULL and supports M2/M1 rollback + re-apply', async () => {
      const userId = randomUUID();
      const familyId = randomUUID();
      await db('users').insert({
        id: userId,
        email: `legacy-${userId}@example.test`,
        password_hash: '$2b$10$legacyhashplaceholder0000000000000000000000000000',
        full_name: 'Legacy User',
        status: 'ACTIVE',
      });
      await db('refresh_token_families').insert({ id: familyId, user_id: userId });

      const [row] = await db('refresh_token_families')
        .where({ id: familyId })
        .select('auth_method');
      expect(row.auth_method).toBeNull();

      if (!skipAutoMigrate) {
        // Down/Up reversibility check for M2 then M1 on empty OIDC tables
        await m2Down(db);
        await m1Down(db);
        await m1Up(db);
        await m2Up(db);
      }

      const [afterRow] = await db('refresh_token_families')
        .where({ id: familyId })
        .select('auth_method', 'browser_binding_hash', 'issued_epoch');
      expect(afterRow.auth_method).toBeNull();
      expect(afterRow.browser_binding_hash).toBeNull();
      expect(afterRow.issued_epoch).toBeNull();
    });

    it('enforces unique/COLLATE C/immutability/customer-only on user_external_identities', async () => {
      const roleCust = randomUUID();
      const roleAdmin = randomUUID();
      await db('roles')
        .insert([
          { id: roleCust, code: 'customer', name: 'Customer' },
          { id: roleAdmin, code: 'admin', name: 'Admin' },
        ])
        .onConflict('code')
        .ignore();
      const [{ id: custRoleId }] = await db('roles').where({ code: 'customer' }).select('id');
      const [{ id: adminRoleId }] = await db('roles').where({ code: 'admin' }).select('id');

      const u1 = randomUUID();
      const u2 = randomUUID();
      const uAdmin = randomUUID();
      await db('users').insert([
        {
          id: u1,
          email: `u1-${u1}@example.test`,
          password_hash: '$2b$10$hash',
          full_name: 'User One',
          status: 'ACTIVE',
        },
        {
          id: u2,
          email: `u2-${u2}@example.test`,
          password_hash: '$2b$10$hash',
          full_name: 'User Two',
          status: 'ACTIVE',
        },
        {
          id: uAdmin,
          email: `adm-${uAdmin}@example.test`,
          password_hash: '$2b$10$hash',
          full_name: 'Admin User',
          status: 'ACTIVE',
        },
      ]);
      await db('user_roles').insert([
        { user_id: u1, role_id: custRoleId },
        { user_id: u2, role_id: custRoleId },
        { user_id: uAdmin, role_id: adminRoleId },
      ]);

      // Case-sensitive COLLATE "C" subject uniqueness
      const id1 = randomUUID();
      await db('user_external_identities').insert({
        id: id1,
        user_id: u1,
        provider: 'google',
        subject: 'SubCaseSensitive',
      });
      await db('user_external_identities').insert({
        id: randomUUID(),
        user_id: u2,
        provider: 'google',
        subject: 'subcasesensitive',
      });

      // Duplicate (provider, subject) rejected
      await expect(
        db('user_external_identities').insert({
          id: randomUUID(),
          user_id: u2,
          provider: 'google',
          subject: 'SubCaseSensitive',
        }),
      ).rejects.toThrow();

      // Immutable subject rejected
      await expect(
        db('user_external_identities').where({ id: id1 }).update({ subject: 'Mutated' }),
      ).rejects.toThrow(/immutable/);

      // Privileged account cannot link Google identity
      await expect(
        db('user_external_identities').insert({
          id: randomUUID(),
          user_id: uAdmin,
          provider: 'google',
          subject: 'admin-sub',
        }),
      ).rejects.toThrow(/Privileged accounts/);

      // FK ON DELETE RESTRICT
      await expect(db('users').where({ id: u1 }).delete()).rejects.toThrow();
    });

    it('enforces single-use terminal phase, DB-controlled terminal_at, and active partial unique index', async () => {
      const binding = sha256Hex(`binding-${randomUUID()}`);
      const now = new Date();
      const exp = new Date(now.getTime() + 300_000);
      await db('oidc_browser_epochs').insert({
        binding_hash: binding,
        epoch: 0,
        expires_at: new Date(now.getTime() + 86_400_000),
      });

      const txId = randomUUID();
      const verifierSecret = Buffer.from('v1-encrypted-verifier-fixture');
      const claimsSecret = Buffer.from('v1-encrypted-claims-fixture');
      await db('oidc_transactions').insert({
        id: txId,
        binding_hash: binding,
        intent: 'LOGIN',
        phase: 'OPEN',
        return_key: 'HOME',
        config_version: 1,
        expected_epoch: 0,
        state_hash: sha256Hex(`s-${txId}`),
        nonce_hash: sha256Hex(`n-${txId}`),
        tx_cookie_hash: sha256Hex(`c-${txId}`),
        verifier_ciphertext: verifierSecret,
        claims_ciphertext: claimsSecret,
        aead_key_version: 'k1',
        created_at: now,
        expires_at: exp,
      });

      // Dangling half-claim violates ck_oidc_tx_claim_pair
      await expect(
        db('oidc_transactions')
          .where({ id: txId })
          .update({ claim_id: randomUUID(), claim_expires_at: null }),
      ).rejects.toThrow();

      // Second active tx on same binding violates partial unique index
      const tx2 = randomUUID();
      await expect(
        db('oidc_transactions').insert({
          id: tx2,
          binding_hash: binding,
          intent: 'LOGIN',
          phase: 'OPEN',
          return_key: 'HOME',
          config_version: 1,
          expected_epoch: 0,
          state_hash: sha256Hex(`s-${tx2}`),
          nonce_hash: sha256Hex(`n-${tx2}`),
          tx_cookie_hash: sha256Hex(`c-${tx2}`),
          created_at: now,
          expires_at: exp,
        }),
      ).rejects.toThrow();

      // Transition to CONSUMED sets DB terminal_at automatically (ignores backdated value)
      // and wipes single-use secret ciphertext/claim fields.
      const fakeBackdate = new Date('2020-01-01T00:00:00Z');
      await db('oidc_transactions').where({ id: txId }).update({
        phase: 'CONSUMED',
        consumed_at: now,
        terminal_at: fakeBackdate,
        claim_id: randomUUID(),
        claim_expires_at: exp,
      });
      const [consumed] = await db('oidc_transactions')
        .where({ id: txId })
        .select(
          'terminal_at',
          'verifier_ciphertext',
          'claims_ciphertext',
          'aead_key_version',
          'claim_id',
          'claim_expires_at',
        );
      expect(consumed.terminal_at).toBeTruthy();
      expect(new Date(consumed.terminal_at).getFullYear()).toBeGreaterThanOrEqual(2026);
      expect(consumed.verifier_ciphertext).toBeNull();
      expect(consumed.claims_ciphertext).toBeNull();
      expect(consumed.aead_key_version).toBeNull();
      expect(consumed.claim_id).toBeNull();
      expect(consumed.claim_expires_at).toBeNull();

      // Reopening a CONSUMED tx fails (single-use enforcement)
      await expect(
        db('oidc_transactions').where({ id: txId }).update({ phase: 'OPEN' }),
      ).rejects.toThrow(/already terminal/);

      // Re-attaching secret material to a terminal tx fails
      await expect(
        db('oidc_transactions')
          .where({ id: txId })
          .update({ verifier_ciphertext: Buffer.from('reinjected') }),
      ).rejects.toThrow(/cannot retain or attach secret proof material/);

      // Backdating terminal_at on a terminal tx fails
      await expect(
        db('oidc_transactions').where({ id: txId }).update({ terminal_at: fakeBackdate }),
      ).rejects.toThrow(/terminal_at is immutable/);
    });

    it('enforces users.password_hash nullability contract for current migration stage (pre-M4 vs post-M4)', async () => {
      const m4Name = '202612270004_tv1_ext02_m4_nullable_password_hash.js';
      const { rows: migTableRows } = await adminPool.query(
        `SELECT to_regclass('migration_meta.knex_migrations') AS meta_tbl,
                to_regclass('public.knex_migrations') AS pub_tbl`,
      );
      const ledgerTable = migTableRows[0].meta_tbl
        ? 'migration_meta.knex_migrations'
        : migTableRows[0].pub_tbl
          ? 'public.knex_migrations'
          : null;
      expect(ledgerTable).not.toBeNull();
      const { rows: m4AppliedRows } = await adminPool.query(
        `SELECT 1 FROM ${ledgerTable} WHERE name = $1 LIMIT 1`,
        [m4Name],
      );
      const m4Applied = m4AppliedRows.length > 0;

      const {
        rows: [col],
      } = await adminPool.query(
        `SELECT is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'`,
      );
      const { rows: nonBlankRows } = await adminPool.query(
        `SELECT conname FROM pg_catalog.pg_constraint c
         JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = 'public' AND t.relname = 'users' AND c.conname = 'ck_users_password_hash_nonblank'`,
      );

      if (!m4Applied) {
        // Pre-M4 stage: password_hash must stay strictly NOT NULL and M4 check constraint absent.
        expect(col.is_nullable).toBe('NO');
        expect(nonBlankRows.length).toBe(0);
      } else {
        // Post-M4 stage: nullable password_hash is permitted ONLY with M4 non-blank CHECK and CR-09 trigger.
        expect(col.is_nullable).toBe('YES');
        expect(nonBlankRows.length).toBe(1);
        const { rows: cr09Triggers } = await adminPool.query(
          `SELECT tgname FROM pg_catalog.pg_trigger tg
           JOIN pg_catalog.pg_class t ON t.oid = tg.tgrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = 'public' AND t.relname = 'users'
             AND NOT tg.tgisinternal AND tg.tgname = 'trg_cr09_users_auth_invariants'`,
        );
        expect(cr09Triggers.length).toBe(1);
      }
    });

    it('enforces CR-06 shared/exclusive advisory lock blocking and rejects REPEATABLE READ', async () => {
      const exclusiveClient = await adminPool.connect();
      try {
        await expect(
          db.transaction(async (trx) => {
            await trx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            return readPolicyWithSharedLock(trx, { lockTimeoutMs: 500 });
          }),
        ).rejects.toThrow(/READ COMMITTED/);

        await exclusiveClient.query('BEGIN');
        await exclusiveClient.query(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [OIDC_POLICY_ADVISORY_LOCK_KEY],
        );

        await expect(
          db.transaction(async (trx) => readPolicyWithSharedLock(trx, { lockTimeoutMs: 250 })),
        ).rejects.toThrow(/lock timeout/i);

        await exclusiveClient.query('COMMIT');

        const row = await db.transaction(async (trx) =>
          readPolicyWithSharedLock(trx, { lockTimeoutMs: 1_000 }),
        );
        expect(row.id).toBe('google_oidc');
        expect(row.enabled).toBe(false);
      } finally {
        await exclusiveClient.query('ROLLBACK').catch(() => {});
        exclusiveClient.release();
      }
    });

    it('registers governed ACLs, passes inspectLiveGovernanceState, and enforces cb_core_app negative ACLs', async () => {
      if (process.env.EXT02_VERIFY_GOVERNED_ACL !== '1') return;
      const client = await adminPool.connect();
      try {
        await applyGovernedObjectAcls(client, {
          service: 'core',
          expectedDatabase: process.env.EXT02_TEST_DATABASE_NAME,
        });
        const state = await inspectLiveGovernanceState(client, {
          service: 'core',
          expectedDatabase: process.env.EXT02_TEST_DATABASE_NAME,
        });
        expect(state.classifiedRoutineCount).toBeGreaterThanOrEqual(2);
      } finally {
        client.release();
      }

      const appUrl = process.env.EXT02_CORE_APP_DATABASE_URL || '';
      if (!appUrl) return;
      const appClient = new pg.Client({ connectionString: appUrl });
      await appClient.connect();
      try {
        // Allowed: SELECT policy + shared advisory lock under READ COMMITTED
        await appClient.query('BEGIN');
        await appClient.query(
          'SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended($1, 0))',
          [OIDC_POLICY_ADVISORY_LOCK_KEY],
        );
        const { rows: policyRows } = await appClient.query(
          "SELECT id, config_version, enabled, signup_enabled, linking_enabled FROM public.oidc_policy_versions WHERE id = 'google_oidc'",
        );
        expect(policyRows).toHaveLength(1);
        expect(policyRows[0].enabled).toBe(false);
        await appClient.query('COMMIT');

        // Denied (42501): FOR SHARE, UPDATE, DELETE on oidc_policy_versions
        for (const sql of [
          "SELECT id FROM public.oidc_policy_versions WHERE id = 'google_oidc' FOR SHARE",
          "UPDATE public.oidc_policy_versions SET enabled = true WHERE id = 'google_oidc'",
          "DELETE FROM public.oidc_policy_versions WHERE id = 'google_oidc'",
        ]) {
          await expect(appClient.query(sql)).rejects.toMatchObject({ code: '42501' });
        }

        // Allowed: INSERT + UPDATE(last_login_at) on user_external_identities (trigger runs with PUBLIC revoked)
        const [{ id: custRoleId }] = await db('roles').where({ code: 'customer' }).select('id');
        const uId = randomUUID();
        await db('users').insert({
          id: uId,
          email: `acl-${uId}@example.test`,
          password_hash: '$2b$10$hash',
          full_name: 'ACL Customer',
          status: 'ACTIVE',
        });
        await db('user_roles').insert({ user_id: uId, role_id: custRoleId });
        const ueiId = randomUUID();
        await appClient.query(
          `INSERT INTO public.user_external_identities (id, user_id, provider, subject)
         VALUES ($1, $2, 'google', $3)`,
          [ueiId, uId, `sub-${ueiId}`],
        );
        await appClient.query(
          'UPDATE public.user_external_identities SET last_login_at = clock_timestamp() WHERE id = $1',
          [ueiId],
        );

        // Denied (42501): UPDATE(subject), UPDATE(user_id), DELETE on user_external_identities
        for (const sql of [
          `UPDATE public.user_external_identities SET subject = 'evil' WHERE id = '${ueiId}'`,
          `UPDATE public.user_external_identities SET user_id = '${uId}' WHERE id = '${ueiId}'`,
          `DELETE FROM public.user_external_identities WHERE id = '${ueiId}'`,
        ]) {
          await expect(appClient.query(sql)).rejects.toMatchObject({ code: '42501' });
        }

        // Allowed: INSERT/UPDATE phase on oidc_browser_epochs + oidc_transactions; trigger fires as cb_core_app
        const bHash = sha256Hex(`acl-binding-${randomUUID()}`);
        const now = new Date();
        const exp = new Date(now.getTime() + 300_000);
        await appClient.query(
          `INSERT INTO public.oidc_browser_epochs (binding_hash, epoch, expires_at) VALUES ($1, 0, $2)`,
          [bHash, exp],
        );
        const txId = randomUUID();
        await appClient.query(
          `INSERT INTO public.oidc_transactions
           (id, binding_hash, intent, phase, return_key, config_version, expected_epoch, state_hash, nonce_hash, tx_cookie_hash, verifier_ciphertext, aead_key_version, created_at, expires_at)
         VALUES ($1, $2, 'LOGIN', 'OPEN', 'HOME', 1, 0, $3, $4, $5, $6, 'k1', $7, $8)`,
          [
            txId,
            bHash,
            sha256Hex(`s-${txId}`),
            sha256Hex(`n-${txId}`),
            sha256Hex(`c-${txId}`),
            Buffer.from('enc-fixture'),
            now,
            exp,
          ],
        );
        await appClient.query(
          `UPDATE public.oidc_transactions SET phase = 'CANCELLED', terminal_reason = 'USER_CANCELLED' WHERE id = $1`,
          [txId],
        );
        const {
          rows: [txAfter],
        } = await appClient.query(
          'SELECT phase, terminal_at, verifier_ciphertext, aead_key_version FROM public.oidc_transactions WHERE id = $1',
          [txId],
        );
        expect(txAfter.phase).toBe('CANCELLED');
        expect(txAfter.terminal_at).toBeTruthy();
        expect(txAfter.verifier_ciphertext).toBeNull();
        expect(txAfter.aead_key_version).toBeNull();

        // Denied (42501): UPDATE(terminal_at), UPDATE(state_hash), DELETE on oidc_transactions; DELETE on oidc_browser_epochs; direct EXECUTE on trigger functions
        for (const sql of [
          `UPDATE public.oidc_transactions SET terminal_at = '2020-01-01T00:00:00Z' WHERE id = '${txId}'`,
          `UPDATE public.oidc_transactions SET state_hash = '${sha256Hex('evil')}' WHERE id = '${txId}'`,
          `DELETE FROM public.oidc_transactions WHERE id = '${txId}'`,
          `DELETE FROM public.oidc_browser_epochs WHERE binding_hash = '${bHash}'`,
          'SELECT public.fn_oidc_tx_enforce_terminal_at()',
          'SELECT public.fn_uei_enforce_immutable_and_customer_only()',
        ]) {
          await expect(appClient.query(sql)).rejects.toMatchObject({ code: '42501' });
        }
      } finally {
        await appClient.end();
      }
    });
  },
);
