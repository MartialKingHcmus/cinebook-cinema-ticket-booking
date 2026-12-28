import { appendFileSync } from 'node:fs';

const DEFAULTS = Object.freeze({
  webOrigin: 'https://cinebook-web.cinebook-hoang.workers.dev',
  coreOrigin: 'https://cinebook-core.onrender.com',
  paymentOrigin: 'https://cinebook-payment.onrender.com',
  notificationOrigin: 'https://cinebook-notification.onrender.com',
});

function normalizeOrigin(value, fallback, label) {
  const raw = typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https://`);
  }
  return parsed.origin;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, timeoutMs = 30_000) {
  const startedAt = Date.now();
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    ms: Date.now() - startedAt,
    contentType: (res.headers.get('content-type') ?? '').split(';')[0].trim(),
    json,
  };
}

async function waitForReady(name, url, deadlineMs) {
  let attempt = 0;
  let lastError = 'timeout';

  while (Date.now() < deadlineMs) {
    attempt += 1;
    try {
      const res = await fetchWithTimeout(url, 30_000);
      if (res.status === 200 && res.json?.data?.status === 'ready') {
        return {
          name,
          url,
          ok: true,
          status: res.status,
          ms: res.ms,
          detail: `ready (attempt ${attempt})`,
        };
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.name : 'fetch_error';
    }
    if (Date.now() < deadlineMs) {
      await sleep(5_000);
    }
  }

  return {
    name,
    url,
    ok: false,
    status: 0,
    ms: 0,
    detail: `not ready after ${attempt} attempts (${lastError})`,
  };
}

async function runEdgeCheck(name, url, validate) {
  try {
    const res = await fetchWithTimeout(url, 20_000);
    const verdict = validate(res);
    return {
      name,
      url,
      ok: verdict.ok,
      status: res.status,
      ms: res.ms,
      detail: verdict.detail,
    };
  } catch (error) {
    return {
      name,
      url,
      ok: false,
      status: 0,
      ms: 0,
      detail: error instanceof Error ? error.name : 'fetch_error',
    };
  }
}

function writeSummary(results) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }

  const lines = [
    '## Cloud Post-Deploy Smoke Check',
    '',
    '| Check | Status | HTTP | Latency | Detail |',
    '| --- | --- | --- | --- | --- |',
    ...results.map((r) => {
      const icon = r.ok ? 'PASS' : 'FAIL';
      const http = r.status > 0 ? String(r.status) : '-';
      const latency = r.ms > 0 ? `${r.ms}ms` : '-';
      return `| ${r.name} | ${icon} | ${http} | ${latency} | ${r.detail} |`;
    }),
    '',
  ];
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

async function main() {
  const webOrigin = normalizeOrigin(
    process.env.CLOUD_WEB_ORIGIN,
    DEFAULTS.webOrigin,
    'CLOUD_WEB_ORIGIN',
  );
  const coreOrigin = normalizeOrigin(
    process.env.CLOUD_CORE_ORIGIN,
    DEFAULTS.coreOrigin,
    'CLOUD_CORE_ORIGIN',
  );
  const paymentOrigin = normalizeOrigin(
    process.env.CLOUD_PAYMENT_ORIGIN,
    DEFAULTS.paymentOrigin,
    'CLOUD_PAYMENT_ORIGIN',
  );
  const notificationOrigin = normalizeOrigin(
    process.env.CLOUD_NOTIFICATION_ORIGIN,
    DEFAULTS.notificationOrigin,
    'CLOUD_NOTIFICATION_ORIGIN',
  );

  const rawMaxWait = Number.parseInt(process.env.SMOKE_MAX_WAIT_SECONDS ?? '120', 10);
  const maxWaitSeconds = Number.isFinite(rawMaxWait) && rawMaxWait > 0 ? rawMaxWait : 120;
  const checkOpenApi = (process.env.SMOKE_CHECK_OPENAPI ?? 'true').trim().toLowerCase() !== 'false';
  const deadlineMs = Date.now() + maxWaitSeconds * 1000;

  const readyResults = await Promise.all([
    waitForReady('render:core /ready', `${coreOrigin}/ready`, deadlineMs),
    waitForReady('render:payment /ready', `${paymentOrigin}/ready`, deadlineMs),
    waitForReady('render:notification /ready', `${notificationOrigin}/ready`, deadlineMs),
  ]);

  const edgeChecks = [
    runEdgeCheck('edge:GET /', `${webOrigin}/`, (res) => ({
      ok: res.status === 200 && res.contentType === 'text/html',
      detail: res.contentType || 'missing content-type',
    })),
    runEdgeCheck('edge:GET /movies (SPA fallback)', `${webOrigin}/movies`, (res) => ({
      ok: res.status === 200 && res.contentType === 'text/html',
      detail: res.contentType || 'missing content-type',
    })),
    runEdgeCheck('edge:GET /ready', `${webOrigin}/ready`, (res) => ({
      ok: res.status === 200 && res.json?.data?.status === 'ready',
      detail: res.json?.data?.status ?? 'unexpected body',
    })),
    runEdgeCheck('edge:GET /api/v1/movies', `${webOrigin}/api/v1/movies?pageSize=2`, (res) => ({
      ok: res.status === 200 && Array.isArray(res.json?.data),
      detail: Array.isArray(res.json?.data) ? `${res.json.data.length} items` : 'invalid data',
    })),
    runEdgeCheck('edge:GET /api/v1/cinemas', `${webOrigin}/api/v1/cinemas`, (res) => ({
      ok: res.status === 200 && Array.isArray(res.json?.data),
      detail: Array.isArray(res.json?.data) ? `${res.json.data.length} items` : 'invalid data',
    })),
  ];

  if (checkOpenApi) {
    edgeChecks.push(
      runEdgeCheck('edge:GET /openapi.json', `${webOrigin}/openapi.json`, (res) => {
        const version = res.json?.openapi;
        return {
          ok: res.status === 200 && typeof version === 'string' && version.startsWith('3.'),
          detail: typeof version === 'string' ? `OpenAPI ${version}` : 'missing openapi version',
        };
      }),
      runEdgeCheck('edge:GET /docs/', `${webOrigin}/docs/`, (res) => ({
        ok: res.status === 200 && res.contentType === 'text/html',
        detail: res.contentType || 'missing content-type',
      })),
    );
  }

  const edgeResults = await Promise.all(edgeChecks);
  const results = [...readyResults, ...edgeResults];

  for (const r of results) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    const http = r.status > 0 ? `HTTP ${r.status}` : 'NO_RESP';
    console.log(`[${tag}] ${r.name} — ${http} (${r.ms}ms) ${r.detail}`);
  }

  writeSummary(results);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSmoke summary: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Smoke check failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
