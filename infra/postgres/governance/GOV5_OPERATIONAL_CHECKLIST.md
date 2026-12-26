# GOV.5 Operational Readiness & Backup/Restore Runbook (Independent Scope)

> **Scope Boundary:** Covers independent **GOV-D10 / DB-GOV-01 / DB-SEC-01** operational preparation, encrypted backup/restore drills, live catalog inspection, and deployment configuration checks. Core PII retention enforcement (**GOV-D06** redact job) remains disabled until the time-bounded retention exception mechanism is implemented & verified, and runtime **GOV-D09** / **M065-D09-01** / **M065-PAY-01** switches stay fail-closed until TV4/TV5 runtime PRs implement them.

## 1. Independent GOV.5 Modules & CLI

- `infra/postgres/governance/backup-restore.js`:
  - `createEncryptedLogicalBackup`: AES-256-GCM encrypted snapshot (`BACKUP_FORMAT_VERSION = 1`) binding AAD metadata (`keyId`, `service`, `databaseName`, `createdAt`, `payloadSha256`), capturing all business tables + `migration_meta.knex_migrations*` inside `REPEATABLE READ READ ONLY`.
  - `buildPgDumpCommandArgs` / `buildPgRestoreCommandArgs`: safe argument builders for `pg_dump --format=custom --no-owner --no-privileges` and `pg_restore --single-transaction --exit-on-error` (rejects direct automated restore onto `core_db` / `payment_db` / `notification_db`).
  - `executeIsolatedRestoreDrill`: fail-closed isolated restore requiring `workersOffline: true`, re-applying governed ACLs (`applyGovernedObjectAcls`) and `inspectLiveGovernanceState`, running Day-7/Day-30 catch-up via `cb_notification_retention` routine-only login, and counting overdue expired Auth verification/reset tokens without leaking PII.
- `infra/postgres/governance/deployment-readiness.js`:
  - `verifyDeploymentReadinessEnv`: checks `DB_GOVERNANCE_MODE=governed`, `DB_SSL_MODE=verify-full` + CA cert, zero `*_MIGRATION_DATABASE_URL` leaked to runtime, `WEB_ORIGIN` HTTPS in production, Ed25519 JWT/bcrypt floors, and optional 32-byte `GOV_BACKUP_ENCRYPTION_KEY`.
  - `runDbSec01VerificationMatrix`: executes real SQL queries across `cb_*_app`, `cb_*_migrator`, `cb_notification_retention`, and developer roles to verify actual PostgreSQL privileges (`DELETE`/`TRUNCATE`/`DDL`/`SET ROLE`/cross-DB/`migration_meta`/PII columns/`SECURITY DEFINER` `proconfig`).
- `infra/postgres/governance/ops-readiness-cli.js`:
  - Allowlisted CLI (`--action verify-env|verify-backup --service core|payment|notification [--file <path>] [--require-backup-key]`), blocking secret CLI flags.

## 2. Pre-Deployment & Backup/Restore Operational Checklist

### Pre-Migration & Cutover

- [ ] Confirm `M065-D09-01` and `M065-PAY-01` deferred switches stay disabled until owner PRs land.
- [ ] Verify runtime environment via `node infra/postgres/governance/ops-readiness-cli.js --action verify-env --service <svc> --require-backup-key` (never pass secrets as CLI flags).
- [ ] Capture encrypted backup BEFORE applying any schema migration (`createEncryptedLogicalBackup` or `pg_dump` wrapped with AES-256-GCM + SHA-256 manifest stored outside Git).
- [ ] Confirm maintenance isolation (`knex_migrations_lock.is_locked = 0`, single deployment job) before running `migrate:governed`.
- [ ] Run `runGovernedSeedsByTier({ tier: 'reference' })` only in production (`demo` seeds strictly blocked when `NODE_ENV=production`).
- [ ] Run `node infra/postgres/governance/inspect-cli.js --service <svc> --database <db> [--check-retention]` to assert zero unclassified catalog objects, zero `PUBLIC` leaks, and intact `cb_notification_retention` isolation.

### Isolated Restore Drill Sequence (`GOV-D10`)

- [ ] Confirm target database is an isolated recovery database (never live shared/production directly without cutover maintenance window).
- [ ] Confirm background API, SMTP, Payment, and retention workers are stopped (`workersOffline: true`).
- [ ] Verify backup envelope integrity (AES-256-GCM authTag + SHA-256 checksum).
- [ ] Restore schema, data, and `migration_meta` ledger under DBA/owner session.
- [ ] Re-apply `applyGovernedObjectAcls` + `provisionNotificationRetentionRoleAndRoutines` before opening any runtime connection.
- [ ] Verify `inspectLiveGovernanceState(..., { checkRetention: true })` passes with zero unclassified objects or `PUBLIC` grants.
- [ ] Execute overdue Day-7 (`retention_anonymize_notification_pii`) and Day-30 (`retention_purge_expired_notifications`) routines using ONLY `cb_notification_retention` login before enabling workers.
- [ ] Confirm expired `email_verification_tokens` and `password_reset_tokens` remain blocked (`410 TOKEN_EXPIRED`) and zero legacy queue jobs re-dispatch expired Auth links.
- [ ] Re-enable application workers only after `runDbSec01VerificationMatrix` reports `allPassed: true`.

## 3. Open Gates Before Closing `DB-GOV-01 = Done` & `DB-SEC-01 = PASS`

- [ ] Sequential merge of prerequisite PRs (`A1 #48` -> `A2` -> `M06.5` -> `M06.6` -> `M07` -> `GOV.3` -> `GOV.4` -> `M06.7`).
- [ ] Confirm TV4/TV5 runtime alignment with TV1-approved **GOV-D06** (retention exception mechanism & completion guards, Core redact disabled until verified) and **GOV-D09** (`confirmed_at + 15m` deadline, `30/60/120/240/420s` retry schedule, `M065-D09-01` / `M065-PAY-01` fail-closed `unrepresentable` handling).
- [ ] Fresh `docker compose` cutover rehearsal + full §8 `DB-SEC-01` log sign-off on live shared deployment environment.
