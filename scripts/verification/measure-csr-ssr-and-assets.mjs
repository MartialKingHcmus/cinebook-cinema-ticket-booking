import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const INITIAL_JS_BUDGET_BYTES = 250 * 1024;
export const INITIAL_TOTAL_DECIMAL_BUDGET_BYTES = 250_000;

export function evaluateInitialAssetBudget(measuredAssets) {
  const jsAssets = measuredAssets.filter((a) => a.kind.startsWith('js-'));
  const cssAssets = measuredAssets.filter((a) => a.kind === 'css');
  const totalInitialJsGzipBytes = jsAssets.reduce((acc, a) => acc + a.gzipBytes, 0);
  const totalInitialCssGzipBytes = cssAssets.reduce((acc, a) => acc + a.gzipBytes, 0);
  const totalInitialAssetsGzipBytes = totalInitialJsGzipBytes + totalInitialCssGzipBytes;
  return {
    assets: measuredAssets,
    totalInitialJsGzipBytes,
    totalInitialJsGzipKb: Number((totalInitialJsGzipBytes / 1024).toFixed(2)),
    totalInitialCssGzipBytes,
    totalInitialAssetsGzipBytes,
    totalInitialAssetsGzipKb: Number((totalInitialAssetsGzipBytes / 1024).toFixed(2)),
    budget250KbLimitBytes: INITIAL_JS_BUDGET_BYTES,
    budget250DecimalBytes: INITIAL_TOTAL_DECIMAL_BUDGET_BYTES,
    within250KbBudget: totalInitialJsGzipBytes <= INITIAL_JS_BUDGET_BYTES,
    withinTotal250KbDecimalBudget: totalInitialAssetsGzipBytes < INITIAL_TOTAL_DECIMAL_BUDGET_BYTES,
  };
}

export function assertInitialAssetBudget(budget) {
  assert.equal(
    budget.within250KbBudget,
    true,
    `Initial JS gzip ${budget.totalInitialJsGzipBytes} B exceeds ${budget.budget250KbLimitBytes} B`,
  );
  assert.equal(
    budget.withinTotal250KbDecimalBudget,
    true,
    `Total initial JS+CSS gzip ${budget.totalInitialAssetsGzipBytes} B must be < ${budget.budget250DecimalBytes} B`,
  );
}

const WEB_URL = process.env.WEB_BASE_URL || 'http://localhost:5173';
const CORE_URL = process.env.CORE_BASE_URL || 'http://localhost:3001';
const CORE_API_BASE = `${CORE_URL}/api/v1`;
const ITERATIONS = Number(process.env.CSR_SSR_ITERATIONS || 15);
const CONCURRENCY = Number(process.env.CSR_SSR_CONCURRENCY || 4);

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return {
    count: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: Number(pct(0.5).toFixed(2)),
    p95Ms: Number(pct(0.95).toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function extractInitialAssets(html) {
  const seen = new Set();
  const assets = [];
  const inlineScripts = [];
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const linkRegex =
    /<link\b[^>]*\brel=["'](?:modulepreload|stylesheet)["'][^>]*\bhref=["']([^"']+)["'][^>]*>|<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["'](?:modulepreload|stylesheet)["'][^>]*>/gi;

  for (const match of html.matchAll(scriptRegex)) {
    const attrs = match[1] || '';
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    if (srcMatch) {
      const path = srcMatch[1];
      if (!seen.has(path)) {
        seen.add(path);
        assets.push({ kind: 'js-script', path });
      }
    } else if (!/\btype=["']application\/(?:ld\+)?json["']/i.test(attrs) && match[2].trim()) {
      inlineScripts.push(match[2]);
    }
  }
  for (const match of html.matchAll(linkRegex)) {
    const href = match[1] || match[2];
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const kind = href.endsWith('.css') ? 'css' : 'js-modulepreload';
    assets.push({ kind, path: href });
  }
  return { assets, inlineScripts };
}

async function fetchJson(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200, `Expected 200 from ${url}, got ${res.status}`);
  return (await res.json()).data;
}

async function measureHttpTarget(url) {
  const t0 = performance.now();
  const res = await fetch(url, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  const tHeaders = performance.now();
  const body = await res.text();
  const tDone = performance.now();
  const rawBytes = Buffer.byteLength(body, 'utf8');
  const gzipBytes = gzipSync(Buffer.from(body, 'utf8')).length;
  return {
    status: res.status,
    contentType: res.headers.get('content-type') || '',
    headers: {
      xContentTypeOptions: res.headers.get('x-content-type-options'),
      xFrameOptions: res.headers.get('x-frame-options'),
      csp: res.headers.get('content-security-policy'),
      cacheControl: res.headers.get('cache-control'),
    },
    ttfbMs: tHeaders - t0,
    totalMs: tDone - t0,
    rawBytes,
    gzipBytes,
    body,
  };
}

async function benchmarkHttpTarget(
  url,
  iterations,
  concurrency,
  { expectedSubstring = null } = {},
) {
  await measureHttpTarget(url);
  await measureHttpTarget(url);

  const seqTtfb = [];
  const seqTotal = [];
  let sampleResult;
  for (let i = 0; i < iterations; i += 1) {
    const sample = await measureHttpTarget(url);
    assert.equal(sample.status, 200, `HTTP ${sample.status} on ${url}`);
    seqTtfb.push(sample.ttfbMs);
    seqTotal.push(sample.totalMs);
    sampleResult = sample;
  }

  const concurrentBatches = [];
  const rounds = Math.max(2, Math.floor(iterations / concurrency));
  for (let r = 0; r < rounds; r += 1) {
    const results = await Promise.all(
      Array.from({ length: concurrency }, () => measureHttpTarget(url)),
    );
    for (const item of results) {
      assert.equal(item.status, 200, `Concurrent HTTP ${item.status} on ${url}`);
      concurrentBatches.push(item.totalMs);
    }
  }

  return {
    url,
    rawBytes: sampleResult.rawBytes,
    gzipBytes: sampleResult.gzipBytes,
    contentType: sampleResult.contentType,
    securityHeaders: sampleResult.headers,
    initialContentInHtml: expectedSubstring ? sampleResult.body.includes(expectedSubstring) : false,
    hasCanonicalLink: sampleResult.body.includes('rel="canonical"'),
    hasOpenGraphMeta: sampleResult.body.includes('property="og:title"'),
    hasScriptTag: /<script\b/i.test(sampleResult.body),
    sequentialTtfb: summarize(seqTtfb),
    sequentialTotal: summarize(seqTotal),
    concurrentTotal: summarize(concurrentBatches),
  };
}

async function main() {
  // 1. Measure all initial JS + CSS assets declared in initial HTML from Docker Nginx `/`
  const csrRoot = await measureHttpTarget(`${WEB_URL}/`);
  assert.equal(csrRoot.status, 200, `Failed to load ${WEB_URL}/`);
  const { assets: assetRefs, inlineScripts } = extractInitialAssets(csrRoot.body);
  const measuredAssets = [];
  for (const ref of assetRefs) {
    const assetUrl = new URL(ref.path, WEB_URL).toString();
    const res = await fetch(assetUrl);
    assert.equal(res.status, 200, `Failed to fetch initial asset ${assetUrl}`);
    const buf = Buffer.from(await res.arrayBuffer());
    measuredAssets.push({
      kind: ref.kind,
      path: ref.path,
      rawBytes: buf.length,
      gzipBytes: gzipSync(buf).length,
    });
  }
  for (let i = 0; i < inlineScripts.length; i += 1) {
    const buf = Buffer.from(inlineScripts[i], 'utf8');
    measuredAssets.push({
      kind: 'js-inline',
      path: `<inline-script-${i + 1}>`,
      rawBytes: buf.length,
      gzipBytes: gzipSync(buf).length,
    });
  }

  const initialAssetsFromHtml = evaluateInitialAssetBudget(measuredAssets);

  // 2. Select real public movie for CSR (/movies/:id) vs SSR (/share/movies/:id) HTTP comparison
  const movies = await fetchJson(`${CORE_API_BASE}/movies`);
  assert.ok(movies.length > 0, 'Expected at least 1 public movie in Core DB');
  const movie = movies[0];

  // 3. Verify 400 and 404 edge statuses through Nginx /share/movies/ proxy return UTF-8 HTML
  const badIdRes = await fetch(`${WEB_URL}/share/movies/not-a-uuid`);
  const missingIdRes = await fetch(`${WEB_URL}/share/movies/99999999-9999-4999-8999-999999999999`);
  assert.equal(badIdRes.status, 400, `Expected 400 for invalid UUID, got ${badIdRes.status}`);
  assert.match(badIdRes.headers.get('content-type') || '', /^text\/html; charset=utf-8/i);
  assert.equal(
    missingIdRes.status,
    404,
    `Expected 404 for missing UUID, got ${missingIdRes.status}`,
  );
  assert.match(missingIdRes.headers.get('content-type') || '', /^text\/html; charset=utf-8/i);

  // 4. Compare real Docker HTTP targets on identical public movie
  const csrMovieReport = await benchmarkHttpTarget(
    `${WEB_URL}/movies/${movie.id}`,
    ITERATIONS,
    CONCURRENCY,
    { expectedSubstring: movie.title },
  );
  const ssrNginxMovieReport = await benchmarkHttpTarget(
    `${WEB_URL}/share/movies/${movie.id}`,
    ITERATIONS,
    CONCURRENCY,
    { expectedSubstring: movie.title },
  );
  const apiDetailReport = await benchmarkHttpTarget(
    `${CORE_API_BASE}/movies/${movie.id}`,
    ITERATIONS,
    CONCURRENCY,
    { expectedSubstring: movie.title },
  );

  assert.equal(csrMovieReport.initialContentInHtml, false);
  assert.equal(ssrNginxMovieReport.initialContentInHtml, true);
  assert.equal(ssrNginxMovieReport.hasCanonicalLink, true);
  assert.equal(ssrNginxMovieReport.hasOpenGraphMeta, true);
  assert.equal(ssrNginxMovieReport.hasScriptTag, false);

  const output = {
    status: 'PASS',
    timestamp: new Date().toISOString(),
    sourceCheckpoint: (() => {
      try {
        return {
          gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
          branch: execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
            encoding: 'utf8',
          }).trim(),
        };
      } catch {
        return {
          gitHead: process.env.GITHUB_SHA || 'unknown',
          branch: process.env.GITHUB_REF_NAME || 'unknown',
        };
      }
    })(),
    runtimeManifest: {
      webUrl: WEB_URL,
      coreUrl: CORE_URL,
    },
    movie: { id: movie.id, title: movie.title },
    initialAssetsFromHtml,
    httpErrorStatusChecks: {
      invalidMovieIdStatus: badIdRes.status,
      missingMovieIdStatus: missingIdRes.status,
    },
    csrVsSsrDockerComparison: {
      csrNginxRoute: csrMovieReport,
      ssrNginxToCoreShareRoute: ssrNginxMovieReport,
      coreJsonMovieDetailApi: apiDetailReport,
    },
  };
  assertInitialAssetBudget(output.initialAssetsFromHtml);
  console.log(JSON.stringify(output, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
