// EXT-02 Group 28 — Two Independent Core OS Processes Sharing Governed PostgreSQL 17
// Status: PREPARED ONLY — NOT RUN during Agent B Heavy Verification Window!
//
// Proves multi-replica atomic policy disable across two real separate Node HTTP processes
// (NOT two service objects in the same process):
//   - Replica A (child process portA) and Replica B (child process portB) share the same
//     governed PostgreSQL 17 DB using cb_core_app.
//   - Operator flips oidc_policy_versions via public.operator_update_oidc_policy(...) using
//     cb_core_policy_operator (no direct UPDATE outside protocol!).
//   - Verifies both processes immediately report enabled=false and reject in-flight flows,
//     re-enable does not resurrect stale config_version=2 transactions.
//   - NOTE: Minimal OIDC child replica does NOT mount /api/v1/auth/login; password login
//     is reported explicitly as NOT_MOUNTED_IN_MINIMAL_OIDC_REPLICA unless run against full Core.
//
// Usage (after Agent B releases Heavy Window against isolated governed PG17 DB):
//   RUN_EXT02_GROUP28=1 CORE_APP_DB_URL=... CORE_POLICY_OPERATOR_DB_URL=... \
//     node scripts/verification/ext02-group28-two-core-replicas.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import knex from 'knex';

const RUN = process.env.RUN_EXT02_GROUP28 === '1';
const APP_DB_URL = process.env.CORE_APP_DB_URL;
const OPERATOR_DB_URL = process.env.CORE_POLICY_OPERATOR_DB_URL;
const WORKER_FLAG = '--replica-child';
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:5173';

if (process.argv.includes(WORKER_FLAG)) {
  const { default: http } = await import('node:http');
  const { default: express } = await import('express');
  const { default: cookieParser } = await import('cookie-parser');
  const { createOidcRepository } =
    await import('../../services/core-service/src/modules/auth/oidc.repository.js');
  const { createAuthRepository } =
    await import('../../services/core-service/src/modules/auth/auth.repository.js');
  const { createOidcService } =
    await import('../../services/core-service/src/modules/auth/oidc.service.js');
  const { createOidcRouter } =
    await import('../../services/core-service/src/modules/auth/oidc.router.js');
  const { createAeadKeyring } =
    await import('../../services/core-service/src/modules/auth/oidc-security.js');

  const db = knex({ client: 'pg', connection: process.env.CORE_APP_DB_URL });
  const { privateKey } = await globalThis.crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ]);
  const service = createOidcService({
    oidcRepository: createOidcRepository(db),
    authRepository: createAuthRepository(db),
    provider: {
      async buildAuthorizationUrl({ state }) {
        return new URL(`https://accounts.google.com/o/oauth2/v2/auth?state=${state}`);
      },
    },
    keyring: createAeadKeyring({ k1: Buffer.alloc(32, 0x42) }, 'k1'),
    envFlags: { enabled: true, signupEnabled: false, linkingEnabled: true },
    privateKey,
    webOrigin: WEB_ORIGIN,
  });

  const app = express();
  app.use(cookieParser());
  app.use(
    '/api/v1/auth/google',
    createOidcRouter({
      service,
      optionalAuthenticate: () => (_req, _res, next) => next(),
      rateLimitMiddleware: false,
    }),
  );
  app.use((err, _req, res, _next) =>
    res.status(err.status ?? 500).json({ error: { code: err.code ?? 'INTERNAL_ERROR' } }),
  );
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  process.stdout.write(`READY:${port}\n`);
  process.on('SIGTERM', async () => {
    server.close();
    await db.destroy();
    process.exit(0);
  });
} else if (!RUN) {
  console.log(
    JSON.stringify({
      group: '28',
      status: 'NOT_RUN',
      reason: 'Set RUN_EXT02_GROUP28=1 with isolated governed PG17 URLs.',
    }),
  );
  process.exit(0);
} else {
  if (!APP_DB_URL || !OPERATOR_DB_URL) {
    throw new Error('CORE_APP_DB_URL and CORE_POLICY_OPERATOR_DB_URL are required.');
  }

  const { once } = await import('node:events');
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const stopReplica = async (rep) => {
    const child = rep?.child;
    if (!child || child.exitCode !== null || child.killed) return;
    child.kill('SIGTERM');
    await Promise.race([
      once(child, 'exit').catch(() => {}),
      new Promise((resolve) => {
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve();
        }, 3_000);
      }),
    ]);
  };
  const spawnReplica = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [selfPath, WORKER_FLAG], {
        env: { ...process.env, CORE_APP_DB_URL: APP_DB_URL, WEB_ORIGIN },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderrTail = '';
      child.stderr.on('data', (buf) => {
        stderrTail = `${stderrTail}${buf.toString('utf8')}`.slice(-1024);
      });
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`Replica startup timeout${stderrTail ? `: ${stderrTail.trim()}` : ''}`));
      }, 10_000);
      child.stdout.on('data', (buf) => {
        const line = buf.toString('utf8');
        const m = /READY:(\d+)/.exec(line);
        if (m) {
          clearTimeout(timer);
          resolve({ child, url: `http://127.0.0.1:${m[1]}` });
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Replica exited early with code ${code}${stderrTail ? `: ${stderrTail.trim()}` : ''}`,
          ),
        );
      });
    });

  const opDb = knex({ client: 'pg', connection: OPERATOR_DB_URL });
  let repA;
  let repB;
  try {
    const settled = await Promise.allSettled([spawnReplica(), spawnReplica()]);
    if (settled[0].status === 'fulfilled') repA = settled[0].value;
    if (settled[1].status === 'fulfilled') repB = settled[1].value;
    const failed = settled.find((s) => s.status === 'rejected');
    if (failed) throw failed.reason;

    // Enable policy version 1 -> 2 via governed operator routine.
    await opDb.raw('SELECT * FROM public.operator_update_oidc_policy(1, true, false, true)');
    const capsA1 = await (await fetch(`${repA.url}/api/v1/auth/google/capabilities`)).json();
    const capsB1 = await (await fetch(`${repB.url}/api/v1/auth/google/capabilities`)).json();
    assert.equal(capsA1.data.enabled, true);
    assert.equal(capsB1.data.enabled, true);

    // Start an in-flight LOGIN transaction on Replica A at config_version=2 before disabling.
    const bindResA = await fetch(`${repA.url}/api/v1/auth/google/start`, {
      method: 'POST',
      headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: 'BIND' }),
    });
    assert.equal(bindResA.status, 200);
    const bindCookies = (bindResA.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]);
    const loginStartA = await fetch(`${repA.url}/api/v1/auth/google/start`, {
      method: 'POST',
      headers: {
        Origin: WEB_ORIGIN,
        'Content-Type': 'application/json',
        Cookie: bindCookies.join('; '),
      },
      body: JSON.stringify({ intent: 'LOGIN', returnKey: 'HOME' }),
    });
    assert.equal(loginStartA.status, 200);
    const loginStartBody = await loginStartA.json();
    const staleState = new URL(loginStartBody.data.authorizationUrl).searchParams.get('state');
    assert.ok(staleState, 'LOGIN start must yield authorizationUrl with state');
    const txCookies = [
      ...bindCookies,
      ...(loginStartA.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]),
    ];

    // Disable policy version 2 -> 3.
    await opDb.raw('SELECT * FROM public.operator_update_oidc_policy(2, false, false, false)');
    const capsA2 = await (await fetch(`${repA.url}/api/v1/auth/google/capabilities`)).json();
    const capsB2 = await (await fetch(`${repB.url}/api/v1/auth/google/capabilities`)).json();
    assert.equal(capsA2.data.enabled, false);
    assert.equal(capsB2.data.enabled, false);

    // Both replicas immediately reject BIND with 404.
    for (const rep of [repA, repB]) {
      const bindRes = await fetch(`${rep.url}/api/v1/auth/google/start`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      assert.equal(bindRes.status, 404);
    }

    // Re-enable 3 -> 4; stale version conflicts must fail closed.
    await assert.rejects(
      () => opDb.raw('SELECT * FROM public.operator_update_oidc_policy(2, true, false, false)'),
      (err) => err?.code === '40001',
    );
    await opDb.raw('SELECT * FROM public.operator_update_oidc_policy(3, true, false, false)');
    const capsB3 = await (await fetch(`${repB.url}/api/v1/auth/google/capabilities`)).json();
    assert.equal(capsB3.data.enabled, true);
    assert.equal(capsB3.data.linkingEnabled, false);

    // Stale config_version=2 callback sent to Replica B after re-enable MUST fail closed (no finish cookie).
    const staleCbRes = await fetch(
      `${repB.url}/api/v1/auth/google/callback?state=${encodeURIComponent(staleState)}&code=dummy-code`,
      { redirect: 'manual', headers: { Cookie: txCookies.join('; ') } },
    );
    assert.ok([400, 409].includes(staleCbRes.status), `Expected 400/409, got ${staleCbRes.status}`);
    const staleCbSetCookies = staleCbRes.headers.getSetCookie?.() ?? [];
    assert.equal(
      staleCbSetCookies.some((sc) => sc.startsWith('cb_oidc_finish=')),
      false,
      'Stale config_version callback must not issue cb_oidc_finish',
    );

    console.log(
      JSON.stringify({
        group: '28',
        status: 'PASS',
        independentProcesses: 2,
        staleVersionRejected: true,
        staleConfigTxNotResurrected: true,
        passwordLoginCheck: 'NOT_MOUNTED_IN_MINIMAL_OIDC_REPLICA',
      }),
    );
  } finally {
    await Promise.all([stopReplica(repA), stopReplica(repB)]);
    await opDb.destroy();
  }
}
