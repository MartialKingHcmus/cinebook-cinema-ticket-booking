// EXT-02 Phase 6 Executable Verification Runner
// Status: PREPARED ONLY — do NOT start during Agent B's Heavy Verification Window.
//
// Supports running individual groups independently with:
//   - isolated workspace/DB naming (ext02_p6_<group>_<ts>)
//   - explicit per-group timeout
//   - unique synthetic canaries (never written to evidence JSON!)
//   - sanitized JSON evidence (PASS / FAIL / NOT_RUN / SKIPPED)
//   - clean exit codes (0 = all requested executed cleanly, 1 = any FAIL)
//
// Usage:
//   node scripts/verification/run-ext02-phase6.mjs --dry-run
//   node scripts/verification/run-ext02-phase6.mjs --group=unit
//   node scripts/verification/run-ext02-phase6.mjs --group=23
//   node scripts/verification/run-ext02-phase6.mjs --group=all --evidence=D:\tmp\ext02-p6-evidence.json

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }),
);

const DRY_RUN = args.has('dry-run');
const GROUP = args.get('group') ?? 'all';
const EVIDENCE_PATH = args.get('evidence') ?? null;
const TIMEOUT_MS = Number(args.get('timeout-ms') ?? 120_000);
const RUN_ID = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;

const GROUPS = Object.freeze([
  {
    id: 'unit',
    label: 'Groups 02-05, 09, 17, 27 + Phase 5 security fixes (lightweight Vitest)',
    requiresHeavy: false,
    cmd: process.execPath,
    cmdArgs: [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--root',
      'services/core-service',
      'tests/ext02-oidc-security.test.js',
      'tests/ext02-oidc-phase2-unit.test.js',
      'tests/ext02-group17-redaction.test.js',
      'tests/ext02-group27-aead-rotation.test.js',
      'tests/ext02-phase5-security-unit.test.js',
      'tests/auth.test.js',
    ],
    extraEnv: {},
  },
  {
    id: '18-24-25-26',
    label: 'PG17 CR-09 invariants, concurrency barriers, M4 rollback, CR-06 V2 7-day & ACLs',
    requiresHeavy: true,
    requiredEnv: ['EXT02_PHASE5_PG_ADMIN_URL'],
    cmd: process.execPath,
    cmdArgs: [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--root',
      'services/core-service',
      'tests/ext02-phase5-invariants-and-m4.db.test.js',
    ],
    extraEnv: { RUN_EXT02_PHASE5_PG17: '1' },
  },
  {
    id: '23',
    label: 'Group 23 real-browser Chromium cookie-jar response reordering',
    requiresHeavy: true,
    requiredEnv: [
      'BASE_URL',
      'GROUP23_EMAIL_A',
      'GROUP23_PASSWORD_A',
      'GROUP23_EMAIL_B',
      'GROUP23_PASSWORD_B',
    ],
    cmd: process.execPath,
    cmdArgs: ['scripts/verification/ext02-group23-browser-reorder.playwright.mjs'],
    extraEnv: { RUN_EXT02_GROUP23: '1' },
  },
  {
    id: '28',
    label: 'Group 28 two independent Core OS processes sharing governed PG17',
    requiresHeavy: true,
    requiredEnv: ['CORE_APP_DB_URL', 'CORE_POLICY_OPERATOR_DB_URL'],
    cmd: process.execPath,
    cmdArgs: ['scripts/verification/ext02-group28-two-core-replicas.mjs'],
    extraEnv: { RUN_EXT02_GROUP28: '1' },
  },
]);

function selectGroups(groupArg) {
  if (groupArg === 'all') return [...GROUPS];
  const found = GROUPS.find((g) => g.id === groupArg);
  if (!found) {
    throw new Error(
      `Unknown --group=${groupArg}. Valid: ${GROUPS.map((g) => g.id).join(', ')}, all`,
    );
  }
  return [found];
}

function runCommandWithTimeout(cmd, cmdArgs, env, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, cmdArgs, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    let stdoutBytes = 0;
    let stderrBytes = 0;
    child.stdout.on('data', (b) => {
      stdoutBytes += b.length;
    });
    child.stderr.on('data', (b) => {
      stderrBytes += b.length;
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        signal: signal ?? null,
        timedOut,
        durationMs: Date.now() - start,
        stdoutBytes,
        stderrBytes,
      });
    });
  });
}

const selected = selectGroups(GROUP);
const results = [];
let hasFailure = false;

for (const g of selected) {
  const missingEnv = (g.requiredEnv ?? []).filter((name) => !process.env[name]);
  const dbName = `ext02_p6_${g.id.replace(/[^a-z0-9]/g, '_')}_${RUN_ID.slice(0, 15).replace(/[^a-z0-9]/gi, '')}`;
  if (DRY_RUN) {
    results.push({
      group: g.id,
      label: g.label,
      isolatedDbName: dbName,
      status: 'NOT_RUN',
      reason: 'dry-run',
      missingEnv,
    });
    continue;
  }
  if (missingEnv.length > 0) {
    results.push({
      group: g.id,
      label: g.label,
      isolatedDbName: dbName,
      status: 'NOT_RUN',
      reason: 'missing-required-env',
      missingEnv,
    });
    continue;
  }
  const outcome = await runCommandWithTimeout(
    g.cmd,
    g.cmdArgs,
    {
      ...process.env,
      ...g.extraEnv,
      EXT02_PHASE6_DB_NAME: dbName,
      EXT02_PHASE6_CANARY_SEED: randomBytes(8).toString('hex'),
    },
    TIMEOUT_MS,
  );
  const status = outcome.exitCode === 0 ? 'PASS' : 'FAIL';
  if (status === 'FAIL') hasFailure = true;
  results.push({
    group: g.id,
    label: g.label,
    isolatedDbName: dbName,
    status,
    ...outcome,
    secretsLogged: false,
  });
}

const report = {
  runId: RUN_ID,
  dryRun: DRY_RUN,
  requestedGroup: GROUP,
  timeoutMs: TIMEOUT_MS,
  generatedAt: new Date().toISOString(),
  results,
};

if (EVIDENCE_PATH) {
  fs.mkdirSync(path.dirname(path.resolve(EVIDENCE_PATH)), { recursive: true });
  fs.writeFileSync(EVIDENCE_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}
console.log(JSON.stringify(report, null, 2));
process.exit(hasFailure ? 1 : 0);
