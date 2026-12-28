import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RENDER_API_BASE = 'https://api.render.com/v1';
const SHA_REGEX = /^[0-9a-f]{40}$/;

const TERMINAL_FAILURE_STATUSES = new Set([
  'build_failed',
  'update_failed',
  'canceled',
  'deactivated',
  'pre_deploy_failed',
]);

const DEFAULT_SERVICES = Object.freeze([
  {
    name: 'cinebook-core',
    idEnv: 'RENDER_SERVICE_ID_CORE',
    defaultId: 'srv-dcp35kt6e07s73ckb2pg',
    originEnv: 'CLOUD_CORE_ORIGIN',
    defaultOrigin: 'https://cinebook-core.onrender.com',
  },
  {
    name: 'cinebook-payment',
    idEnv: 'RENDER_SERVICE_ID_PAYMENT',
    defaultId: 'srv-dcp35ll6e07s73ckb5t0',
    originEnv: 'CLOUD_PAYMENT_ORIGIN',
    defaultOrigin: 'https://cinebook-payment.onrender.com',
  },
  {
    name: 'cinebook-notification',
    idEnv: 'RENDER_SERVICE_ID_NOTIFICATION',
    defaultId: 'srv-dcp35mks728c73atosdg',
    originEnv: 'CLOUD_NOTIFICATION_ORIGIN',
    defaultOrigin: 'https://cinebook-notification.onrender.com',
  },
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeOrigin(value, fallback, label) {
  const raw = typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https://`);
  }
  return parsed.origin;
}

export function parseReleaseSha(rawSha) {
  const normalized = typeof rawSha === 'string' ? rawSha.trim().toLowerCase() : '';
  if (!SHA_REGEX.test(normalized)) {
    throw new Error('RELEASE_SHA must be a full 40-character lowercase hex Git commit SHA');
  }
  return normalized;
}

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export async function triggerRenderDeploy({
  serviceId,
  serviceName,
  releaseSha,
  apiKey,
  fetchImpl = fetch,
}) {
  if (!apiKey || typeof apiKey !== 'string') {
    throw new Error('RENDER_API_KEY is required');
  }
  const url = `${RENDER_API_BASE}/services/${encodeURIComponent(serviceId)}/deploys`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      commitId: releaseSha,
      clearCache: 'do_not_clear',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new Error(`Failed to trigger Render deploy for ${serviceName} (HTTP ${res.status})`);
  }
  const deployId = body?.id;
  if (typeof deployId !== 'string' || deployId.trim().length === 0) {
    throw new Error(`Render API did not return a deploy ID for ${serviceName}`);
  }
  return deployId.trim();
}

export async function waitForRenderDeployLive({
  serviceId,
  serviceName,
  deployId,
  releaseSha,
  apiKey,
  timeoutSeconds = 600,
  pollIntervalMs = 15_000,
  fetchImpl = fetch,
  sleepImpl = sleep,
}) {
  const url = `${RENDER_API_BASE}/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}`;
  const deadlineMs = Date.now() + timeoutSeconds * 1000;
  let lastStatus = 'unknown';

  while (Date.now() <= deadlineMs) {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(30_000),
    });
    const body = await readJsonSafe(res);
    if (!res.ok) {
      throw new Error(
        `Failed to poll Render deploy ${deployId} for ${serviceName} (HTTP ${res.status})`,
      );
    }

    const status = typeof body?.status === 'string' ? body.status : 'unknown';
    lastStatus = status;

    if (TERMINAL_FAILURE_STATUSES.has(status)) {
      throw new Error(
        `Render deploy ${deployId} for ${serviceName} failed with terminal status "${status}"`,
      );
    }

    if (status === 'live') {
      const deployedSha =
        typeof body?.commit?.id === 'string' ? body.commit.id.trim().toLowerCase() : '';
      if (deployedSha !== releaseSha) {
        throw new Error(
          `PROVENANCE_MISMATCH: ${serviceName} deploy ${deployId} is live on "${deployedSha || 'missing'}", expected "${releaseSha}"`,
        );
      }
      return {
        serviceName,
        serviceId,
        deployId,
        status,
        commitId: deployedSha,
      };
    }

    if (Date.now() + pollIntervalMs > deadlineMs) {
      break;
    }
    await sleepImpl(pollIntervalMs);
  }

  throw new Error(
    `Timed out waiting for ${serviceName} deploy ${deployId} to become live (last status: "${lastStatus}")`,
  );
}

export async function verifyServiceReady({
  serviceName,
  origin,
  timeoutSeconds = 90,
  pollIntervalMs = 5_000,
  fetchImpl = fetch,
  sleepImpl = sleep,
}) {
  const readyUrl = `${origin}/ready`;
  const deadlineMs = Date.now() + timeoutSeconds * 1000;
  let lastDetail = 'timeout';

  while (Date.now() <= deadlineMs) {
    const startedAt = Date.now();
    try {
      const res = await fetchImpl(readyUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
      const body = await readJsonSafe(res);
      if (res.status === 200 && body?.data?.status === 'ready') {
        return {
          serviceName,
          ready: true,
          status: res.status,
          ms: Date.now() - startedAt,
        };
      }
      lastDetail = `HTTP ${res.status}`;
    } catch (error) {
      lastDetail = error instanceof Error ? error.name : 'fetch_error';
    }
    if (Date.now() + pollIntervalMs > deadlineMs) {
      break;
    }
    await sleepImpl(pollIntervalMs);
  }

  throw new Error(`${serviceName} readiness check failed at ${readyUrl} (${lastDetail})`);
}

function writeSummary(results) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  const lines = [
    '## Render Backend Deploy Provenance',
    '',
    '| Service | Deploy ID | Verified Commit SHA | Render Status | Readiness |',
    '| --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.serviceName} | \`${r.deployId}\` | \`${r.commitId}\` | ${r.status} | HTTP ${r.readyStatus} (${r.readyMs}ms) |`,
    ),
    '',
  ];
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

export async function deployAndVerifyRenderServices({
  services,
  releaseSha,
  apiKey,
  deployTimeoutSeconds = 600,
  readyTimeoutSeconds = 90,
  pollIntervalMs = 15_000,
  readyPollIntervalMs = 5_000,
  fetchImpl = fetch,
  sleepImpl = sleep,
  logger = console,
}) {
  const verifiedSha = parseReleaseSha(releaseSha);
  if (!apiKey || typeof apiKey !== 'string') {
    throw new Error('RENDER_API_KEY is required');
  }

  const triggered = [];
  for (const svc of services) {
    const deployId = await triggerRenderDeploy({
      serviceId: svc.serviceId,
      serviceName: svc.name,
      releaseSha: verifiedSha,
      apiKey,
      fetchImpl,
    });
    logger.log(`Triggered ${svc.name} deploy ${deployId} for commit ${verifiedSha}`);
    triggered.push({ ...svc, deployId });
  }

  const liveResults = await Promise.all(
    triggered.map((svc) =>
      waitForRenderDeployLive({
        serviceId: svc.serviceId,
        serviceName: svc.name,
        deployId: svc.deployId,
        releaseSha: verifiedSha,
        apiKey,
        timeoutSeconds: deployTimeoutSeconds,
        pollIntervalMs,
        fetchImpl,
        sleepImpl,
      }),
    ),
  );

  const readinessResults = await Promise.all(
    triggered.map((svc) =>
      verifyServiceReady({
        serviceName: svc.name,
        origin: svc.origin,
        timeoutSeconds: readyTimeoutSeconds,
        pollIntervalMs: readyPollIntervalMs,
        fetchImpl,
        sleepImpl,
      }),
    ),
  );

  return liveResults.map((live, idx) => ({
    ...live,
    readyStatus: readinessResults[idx].status,
    readyMs: readinessResults[idx].ms,
  }));
}

async function main() {
  const releaseSha = parseReleaseSha(process.env.RELEASE_SHA);
  const apiKey = process.env.RENDER_API_KEY?.trim() ?? '';
  if (!apiKey) {
    throw new Error('RENDER_API_KEY is required');
  }

  const rawTimeout = Number.parseInt(process.env.RENDER_DEPLOY_TIMEOUT_SECONDS ?? '600', 10);
  const deployTimeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 600;

  const services = DEFAULT_SERVICES.map((svc) => ({
    name: svc.name,
    serviceId: process.env[svc.idEnv]?.trim() || svc.defaultId,
    origin: normalizeOrigin(process.env[svc.originEnv], svc.defaultOrigin, svc.originEnv),
  }));

  const results = await deployAndVerifyRenderServices({
    services,
    releaseSha,
    apiKey,
    deployTimeoutSeconds,
  });

  writeSummary(results);
  for (const r of results) {
    console.log(
      `[LIVE] ${r.serviceName}: deploy=${r.deployId} commit=${r.commitId} ready=HTTP ${r.readyStatus} (${r.readyMs}ms)`,
    );
  }
}

const isCliEntry =
  typeof process.argv[1] === 'string' && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isCliEntry) {
  main().catch((error) => {
    console.error(
      'Render deploy verification failed:',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}
