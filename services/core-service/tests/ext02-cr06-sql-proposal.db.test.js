// HISTORICAL PHASE 3 TEST ONLY — DO NOT USE AS CURRENT CR-06 V2.1 7-DAY ACCEPTANCE EVIDENCE.
// Superseded coverage matrix:
//   - 7-day retention boundary, secret wipe, REPEATABLE READ (0A000), batch limit 1..500, and
//     actual-role ACLs: covered by `ext02-phase5-invariants-and-m4.db.test.js` (CR-06 V2).
//   - Governed install/teardown, routine-only operator ACL, and zero ACL violations: covered by
//     `infra/postgres/governance/ext02-lifecycle.js`, GOV.2 (`credential-separation.test.js`), and
//     Phase 2 populated upgrade verification.
// To execute this historical proposal test manually, supply BOTH EXT02_CR06_DISPOSABLE_ADMIN_URL
// and EXT02_CR06_PROPOSAL_SQL_PATH pointing to the archived Phase 3 SQL file.
import fs from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/modules/auth/oidc-security.js';

const proposalSqlPath = process.env.EXT02_CR06_PROPOSAL_SQL_PATH || '';
const adminDbUrl = process.env.EXT02_CR06_DISPOSABLE_ADMIN_URL || '';
const runSuite = Boolean(adminDbUrl && proposalSqlPath);

describe.skipIf(!runSuite)(
  'EXT-02 CR-06 SQL Proposal Verification (disposable isolated PG17 DB ONLY)',
  () => {
    let adminClient;
    let operatorClient;
    let maintClient;
    let appClient;
    let opPw;
    let maintPw;
    let appPw;

    beforeAll(async () => {
      const parsed = new URL(adminDbUrl);
      opPw = randomBytes(16).toString('hex');
      maintPw = randomBytes(16).toString('hex');
      appPw = process.env.EXT02_CR06_APP_PASSWORD || randomBytes(16).toString('hex');

      adminClient = new pg.Client({ connectionString: adminDbUrl });
      await adminClient.connect();

      const proposalSql = await fs.readFile(proposalSqlPath, 'utf8');
      await adminClient.query(proposalSql);
      await adminClient.query(`ALTER ROLE cb_core_policy_operator PASSWORD '${opPw}'`);
      await adminClient.query(`ALTER ROLE cb_core_maintenance PASSWORD '${maintPw}'`);
      await adminClient.query(
        `GRANT CONNECT ON DATABASE ${parsed.pathname.slice(1)} TO cb_core_policy_operator, cb_core_maintenance`,
      );

      operatorClient = new pg.Client({
        connectionString: `postgresql://cb_core_policy_operator:${opPw}@${parsed.hostname}:${parsed.port}${parsed.pathname}`,
      });
      maintClient = new pg.Client({
        connectionString: `postgresql://cb_core_maintenance:${maintPw}@${parsed.hostname}:${parsed.port}${parsed.pathname}`,
      });
      appClient = new pg.Client({
        connectionString: `postgresql://cb_core_app:${appPw}@${parsed.hostname}:${parsed.port}${parsed.pathname}`,
      });
      await operatorClient.connect();
      await maintClient.connect();
      await appClient.connect();
    });

    afterAll(async () => {
      await operatorClient?.end().catch(() => {});
      await maintClient?.end().catch(() => {});
      await appClient?.end().catch(() => {});
      await adminClient?.end().catch(() => {});
    });

    it('restricts operator policy updates exclusively to cb_core_policy_operator via SECURITY DEFINER routine', async () => {
      // cb_core_app and cb_core_maintenance CANNOT call operator_update_oidc_policy
      await expect(
        appClient.query('SELECT * FROM public.operator_update_oidc_policy(1, true, false, false)'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        maintClient.query(
          'SELECT * FROM public.operator_update_oidc_policy(1, true, false, false)',
        ),
      ).rejects.toMatchObject({ code: '42501' });
      // Operator CANNOT directly UPDATE table bypassing routine
      await expect(
        operatorClient.query(
          "UPDATE public.oidc_policy_versions SET enabled = true WHERE id = 'google_oidc'",
        ),
      ).rejects.toMatchObject({ code: '42501' });

      // Operator succeeds via routine with monotonic config_version increment
      const { rows } = await operatorClient.query(
        'SELECT * FROM public.operator_update_oidc_policy(1, true, false, true)',
      );
      expect(Number(rows[0].config_version)).toBe(2);
      expect(rows[0].enabled).toBe(true);
      expect(rows[0].linking_enabled).toBe(true);

      // Stale expected_config_version fails (40001)
      await expect(
        operatorClient.query(
          'SELECT * FROM public.operator_update_oidc_policy(1, false, false, false)',
        ),
      ).rejects.toMatchObject({ code: '40001' });

      // Restore disabled (version 3)
      const reset = await operatorClient.query(
        'SELECT * FROM public.operator_update_oidc_policy(2, false, false, false)',
      );
      expect(Number(reset.rows[0].config_version)).toBe(3);
      expect(reset.rows[0].enabled).toBe(false);
    });

    it('enforces least privilege on cb_core_maintenance (no ciphertext/policy/identity access) and purges only eligible expired rows', async () => {
      // Denied direct table reads/writes and routine cross-calls
      for (const sql of [
        'SELECT verifier_ciphertext FROM public.oidc_transactions',
        'SELECT claims_ciphertext FROM public.oidc_transactions',
        'SELECT * FROM public.oidc_policy_versions',
        'SELECT * FROM public.user_external_identities',
        'DELETE FROM public.oidc_transactions',
      ]) {
        await expect(maintClient.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
      await expect(
        appClient.query('SELECT * FROM public.maintenance_purge_expired_oidc_records(10)'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        maintClient.query('SELECT * FROM public.maintenance_purge_expired_oidc_records(501)'),
      ).rejects.toMatchObject({ code: '22023' });

      // Seed 1 eligible expired epoch + terminal tx (>24h ago via superuser/owner DDL setup) and 1 recent epoch + live tx
      const oldBinding = sha256Hex(`old-${randomUUID()}`);
      const freshBinding = sha256Hex(`fresh-${randomUUID()}`);
      const oldTx = randomUUID();
      const freshTx = randomUUID();
      await adminClient.query(
        `INSERT INTO public.oidc_browser_epochs (binding_hash, epoch, expires_at)
         VALUES ($1, 1, clock_timestamp() - interval '30 hours'),
                ($2, 0, clock_timestamp() + interval '1 day')`,
        [oldBinding, freshBinding],
      );
      await adminClient.query(
        `INSERT INTO public.oidc_transactions
           (id, binding_hash, intent, phase, return_key, config_version, expected_epoch, state_hash, nonce_hash, tx_cookie_hash, created_at, expires_at)
         VALUES
           ($1, $2, 'LOGIN', 'CANCELLED', 'HOME', 1, 0, $3, $4, $5, clock_timestamp() - interval '30 hours', clock_timestamp() - interval '29 hours'),
           ($6, $7, 'LOGIN', 'OPEN', 'HOME', 1, 0, $8, $9, $10, clock_timestamp(), clock_timestamp() + interval '5 minutes')`,
        [
          oldTx,
          oldBinding,
          sha256Hex(`os-${oldTx}`),
          sha256Hex(`on-${oldTx}`),
          sha256Hex(`oc-${oldTx}`),
          freshTx,
          freshBinding,
          sha256Hex(`fs-${freshTx}`),
          sha256Hex(`fn-${freshTx}`),
          sha256Hex(`fc-${freshTx}`),
        ],
      );
      // Temporarily disable trigger as DBA ONLY to backdate terminal_at > 24h for fixture
      await adminClient.query(
        'ALTER TABLE public.oidc_transactions DISABLE TRIGGER trg_oidc_tx_enforce_terminal_at',
      );
      await adminClient.query(
        "UPDATE public.oidc_transactions SET terminal_at = clock_timestamp() - interval '25 hours' WHERE id = $1",
        [oldTx],
      );
      await adminClient.query(
        'ALTER TABLE public.oidc_transactions ENABLE TRIGGER trg_oidc_tx_enforce_terminal_at',
      );

      const { rows } = await maintClient.query(
        'SELECT * FROM public.maintenance_purge_expired_oidc_records(100)',
      );
      expect(rows[0].purged_transactions).toBe(1);
      expect(rows[0].purged_epochs).toBe(1);

      // Fresh tx & epoch untouched!
      const { rows: remaining } = await adminClient.query(
        'SELECT id FROM public.oidc_transactions WHERE id = $1',
        [freshTx],
      );
      expect(remaining).toHaveLength(1);
    });
  },
);
