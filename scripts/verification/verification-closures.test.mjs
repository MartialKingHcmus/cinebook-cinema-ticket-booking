import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveComposeAutoDemoSeedConfig } from '../../infra/postgres/governance/compose-bootstrap.js';
import {
  buildAdminPricingRulesReadbackPath,
  buildB43RunIdentifiers,
  buildFlow5RoomSpec,
  buildPartialFailureSummary,
  buildRunnerExecutionPlan,
  chooseSafeNonOrphanSeat,
  computeCandidateFlow5Slots,
  computeFlow5StartAt,
  createOrSelectFlow5CheckInShowtime,
  fetchAllPaginatedPages,
  findReusableFlow5Showtime,
  formatVietnamLocalDateTimeInput,
  hasAuthorizationHeader,
  hasStrictSafeSingleSeat,
  isShowtimeOverlapError,
  resolveBrowserLaunchOptions,
  selectEligibleBookingMovie,
  selectFlow5Movie,
} from './playwright-mvp-e2e.mjs';
import { evaluateWorkspaceCoverageSummaries } from './verify-coverage-reports.mjs';

const allowedNginxLogFields = [
  'ts',
  'source',
  'client',
  'method',
  'route',
  'protocol',
  'status',
  'bytes',
  'durationSec',
  'upstreamStatus',
  'upstreamResponseSec',
  'requestId',
];
const allowedNginxRouteLabels = new Set([
  'HOME',
  'VERIFY_EMAIL',
  'RESET_PASSWORD',
  'AUTH',
  'LOGIN',
  'REGISTER',
  'SHARE_MOVIE',
  'WEBSOCKET',
  'API_AUTH',
  'API_ADMIN',
  'API_MANAGER',
  'API_STAFF',
  'API_MOVIES',
  'API_GENRES',
  'API_SHOWTIMES',
  'API_CINEMAS',
  'API_ROOMS',
  'API_BOOKINGS',
  'API_TICKETS',
  'API_PAYMENTS',
  'API_REPORTS',
  'API_NOTIFICATIONS',
  'API_OTHER',
  'MOVIES',
  'SHOWTIMES',
  'SEAT_MAP',
  'CHECKOUT',
  'PAYMENT',
  'BOOKINGS',
  'TICKETS',
  'ACCOUNT',
  'ADMIN',
  'MANAGER',
  'STAFF',
]);
function assertSafeNginxConfigText(configuration) {
  const activeLines = configuration
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
  const accessLogDirectives = activeLines.filter((line) => /^access_log\b/.test(line));
  const errorLogDirectives = activeLines.filter((line) => /^error_log\b/.test(line));
  assert.deepEqual(accessLogDirectives, ['access_log /var/log/nginx/access.log cinebook_safe;']);
  assert.deepEqual(errorLogDirectives, ['error_log /dev/null crit;']);

  const routeMap = configuration.match(
    /map\s+\$uri\s+\$cinebook_log_route\s*\{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(routeMap, 'Missing fixed route-category map');
  const routeMapLines = routeMap
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
  assert.deepEqual(routeMapLines[0], 'default OTHER;');
  assert.ok(
    routeMapLines.slice(1).every((line) => {
      const match = line.match(/^~[~^$()|?:/a-z0-9-]+\s+([A-Z_]+);$/);
      return match !== null && allowedNginxRouteLabels.has(match[1]);
    }),
  );
  assert.equal(routeMap.includes('$uri;'), false);
  assert.equal(routeMap.includes('$1'), false);

  const methodMap = configuration.match(
    /map\s+\$request_method\s+\$cinebook_log_method\s*\{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(methodMap, 'Missing fixed method allowlist');
  assert.deepEqual(
    methodMap
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, '').trim())
      .filter(Boolean),
    [
      'default OTHER;',
      'GET GET;',
      'HEAD HEAD;',
      'POST POST;',
      'PUT PUT;',
      'PATCH PATCH;',
      'DELETE DELETE;',
      'OPTIONS OPTIONS;',
    ],
  );

  const requestIdMap = configuration.match(
    /map\s+\$upstream_http_x_request_id\s+\$cinebook_log_request_id\s*\{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(requestIdMap, 'Missing upstream requestId validation map');
  const requestIdMapLines = requestIdMap
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
  assert.equal(requestIdMapLines[0], 'default "";');
  assert.equal(
    requestIdMapLines[1],
    '"~^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[47][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$" $upstream_http_x_request_id;',
  );

  const logFormat = configuration.match(/log_format\s+cinebook_safe\s+escape=json([\s\S]*?);/)?.[0];
  assert.ok(logFormat, 'Missing cinebook_safe JSON log format');
  const fieldNames = [...logFormat.matchAll(/"([A-Za-z][A-Za-z0-9]*)":/g)].map(([, name]) => name);
  assert.deepEqual(fieldNames, allowedNginxLogFields);
  const logVariables = [...logFormat.matchAll(/\$[A-Za-z_][A-Za-z0-9_]*/g)]
    .map(([name]) => name)
    .sort();
  assert.deepEqual(logVariables, [
    '$body_bytes_sent',
    '$cinebook_log_method',
    '$cinebook_log_request_id',
    '$cinebook_log_route',
    '$remote_addr',
    '$request_time',
    '$server_protocol',
    '$status',
    '$time_iso8601',
    '$upstream_response_time',
    '$upstream_status',
  ]);
}

describe('CI-F03 browser selection and fail-closed executable handling', () => {
  it('uses explicit CHROME_EXECUTABLE_PATH when present on disk', () => {
    const resolved = resolveBrowserLaunchOptions(
      { CHROME_EXECUTABLE_PATH: '/usr/bin/google-chrome' },
      { fsExists: (p) => p === '/usr/bin/google-chrome' },
    );
    assert.equal(resolved.mode, 'explicit-executable');
    assert.equal(resolved.launchOpts.executablePath, '/usr/bin/google-chrome');
    assert.equal(resolved.launchOpts.channel, undefined);
    assert.equal(resolved.launchOpts.timeout, 60_000);
  });

  it('never silently falls back when explicit CHROME_EXECUTABLE_PATH is missing', () => {
    assert.throws(
      () =>
        resolveBrowserLaunchOptions(
          {
            CHROME_EXECUTABLE_PATH: '/nonexistent/chrome',
            PLAYWRIGHT_USE_BUNDLED_CHROMIUM: '1',
          },
          { fsExists: () => false },
        ),
      /Configured CHROME_EXECUTABLE_PATH does not exist/,
    );
  });

  it('uses Playwright-managed Chromium without channel:chrome when PLAYWRIGHT_USE_BUNDLED_CHROMIUM=1', () => {
    const resolved = resolveBrowserLaunchOptions({ PLAYWRIGHT_USE_BUNDLED_CHROMIUM: '1' });
    assert.equal(resolved.mode, 'bundled-chromium');
    assert.equal(resolved.launchOpts.channel, undefined);
    assert.equal(resolved.launchOpts.executablePath, undefined);
    assert.equal(resolved.launchOpts.timeout, 60_000);
  });

  it('defaults to system chrome channel when neither override is set', () => {
    const resolved = resolveBrowserLaunchOptions({});
    assert.equal(resolved.mode, 'system-chrome-channel');
    assert.equal(resolved.launchOpts.channel, 'chrome');
  });
});

describe('CI-F04 deterministic booking movie selection', () => {
  it('ignores array ordering and prefers now_showing movies with bookable on_sale showtime', () => {
    const chosen = selectEligibleBookingMovie({
      movies: [
        { id: '10000000-0000-4000-8000-000000000011', status: 'hidden' },
        { id: '10000000-0000-4000-8000-000000000010', status: 'coming_soon' },
        { id: '10000000-0000-4000-8000-000000000006', status: 'now_showing' },
        { id: '10000000-0000-4000-8000-000000000002', status: 'now_showing' },
      ],
      showtimes: [
        {
          id: 'st-2',
          movieId: '10000000-0000-4000-8000-000000000006',
          status: 'on_sale',
          isBookable: true,
        },
        {
          id: 'st-draft',
          movieId: '10000000-0000-4000-8000-000000000002',
          status: 'draft',
          isBookable: false,
        },
      ],
    });
    assert.equal(chosen.id, '10000000-0000-4000-8000-000000000006');
  });

  it('fails clearly when dataset has only non-now_showing or wrong-case statuses', () => {
    assert.throws(
      () =>
        selectEligibleBookingMovie({
          movies: [
            { id: 'm1', status: 'coming_soon' },
            { id: 'm2', status: 'NOW_SHOWING' },
          ],
          showtimes: [],
        }),
      /No eligible movie with exact status "now_showing"/,
    );
  });
});

describe('COV-F01 workspace coverage anti-masking gate', () => {
  it('fails when any single workspace is below 60% even if aggregate exceeds 60%', () => {
    const result = evaluateWorkspaceCoverageSummaries({
      'core-service': { totalLines: 1000, coveredLines: 900, pct: 90 },
      'payment-service': { totalLines: 100, coveredLines: 45, pct: 45 },
      'notification-service': { totalLines: 100, coveredLines: 95, pct: 95 },
      web: { totalLines: 500, coveredLines: 400, pct: 80 },
    });
    assert.equal(result.status, 'FAIL');
    assert.ok(result.servicesAggregate.pct > 60);
    assert.match(result.failures[0], /payment-service: 45% < 60%/);
  });

  it('passes only when every required workspace meets >= 60%', () => {
    const result = evaluateWorkspaceCoverageSummaries({
      'core-service': { totalLines: 1000, coveredLines: 890, pct: 89 },
      'payment-service': { totalLines: 100, coveredLines: 90, pct: 90 },
      'notification-service': { totalLines: 100, coveredLines: 98, pct: 98 },
      web: { totalLines: 500, coveredLines: 405, pct: 81 },
    });
    assert.equal(result.status, 'PASS');
    assert.equal(result.failures.length, 0);
  });
});

describe('DOCKER-BOOT-01 guarded opt-in automatic demo seed config', () => {
  it('defaults to disabled reference-only tier when unset or false', () => {
    assert.deepEqual(resolveComposeAutoDemoSeedConfig({ NODE_ENV: 'development' }), {
      enabled: false,
      seedTier: 'reference',
    });
    assert.deepEqual(
      resolveComposeAutoDemoSeedConfig({
        NODE_ENV: 'production',
        ENABLE_COMPOSE_AUTO_DEMO_SEED: 'false',
      }),
      { enabled: false, seedTier: 'reference' },
    );
  });

  it('forbids demo seeding in production even when opt-in flag is true', () => {
    assert.throws(
      () =>
        resolveComposeAutoDemoSeedConfig({
          NODE_ENV: 'production',
          ENABLE_COMPOSE_AUTO_DEMO_SEED: 'true',
          CORE_SEED_DEMO_PASSWORD: 'ValidLocalPassword!123',
        }),
      (err) => err?.code === 'GOV2_SEED_FORBIDDEN_IN_PRODUCTION',
    );
  });

  it('requires CORE_SEED_DEMO_PASSWORD (never hardcodes defaults) when enabled in development', () => {
    assert.throws(
      () =>
        resolveComposeAutoDemoSeedConfig({
          NODE_ENV: 'development',
          ENABLE_COMPOSE_AUTO_DEMO_SEED: 'true',
        }),
      /CORE_SEED_DEMO_PASSWORD/,
    );

    const enabled = resolveComposeAutoDemoSeedConfig({
      NODE_ENV: 'development',
      ENABLE_COMPOSE_AUTO_DEMO_SEED: 'true',
      CORE_SEED_DEMO_PASSWORD: 'ValidLocalPassword!123',
    });
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.seedTier, 'demo');
    assert.equal(enabled.nodeEnv, 'development');
  });
});

describe('B43/B46 verification runner pure helpers', () => {
  it('generates unique prefixed B43 identifiers with UTC stamp + UUID suffix', () => {
    const fixedNow = new Date('2026-12-27T08:15:30.000Z');
    const idA = buildB43RunIdentifiers({
      now: fixedNow,
      uuid: '12345678-aaaa-4bbb-8ccc-000000000001',
    });
    const idB = buildB43RunIdentifiers({
      now: fixedNow,
      uuid: '87654321-aaaa-4bbb-8ccc-000000000002',
    });
    assert.notEqual(idA.runId, idB.runId);
    assert.match(idA.runId, /^20261227081530-12345678$/);
    assert.match(idA.clusterCode, /^CLU-12345678$/);
    assert.equal(idA.releaseDate, '2026-12-27');
    assert.ok(idA.movieSlug.startsWith('b43-movie-'));
    assert.ok(idA.genreSlug.startsWith('b43-genre-'));
    assert.notEqual(idA.guestSuccessEmail, idA.guestFailureEmail);
  });

  it('formats timestamps into Asia/Ho_Chi_Minh UTC+7 datetime-local strings', () => {
    assert.equal(formatVietnamLocalDateTimeInput('2026-12-27T08:15:00.000Z'), '2026-12-27T15:15');
    assert.equal(formatVietnamLocalDateTimeInput('2026-12-27T17:05:00.000Z'), '2026-12-28T00:05');
    assert.throws(() => formatVietnamLocalDateTimeInput('not-a-date'));
  });

  it('detects Authorization headers case-insensitively without exposing values', () => {
    assert.equal(hasAuthorizationHeader(null), false);
    assert.equal(hasAuthorizationHeader({ Origin: 'http://localhost:5173' }), false);
    assert.equal(hasAuthorizationHeader({ authorization: 'Bearer redacted' }), true);
    assert.equal(hasAuthorizationHeader({ Authorization: 'Bearer redacted' }), true);
    assert.equal(hasAuthorizationHeader([['AUTHORIZATION', 'Bearer redacted']]), true);
    assert.equal(hasAuthorizationHeader(new Headers({ Authorization: 'Bearer x' })), true);
  });

  it('keeps ACTUAL_5_BUSINESS_FLOWS classification with B43, B46 and explicit B47 boundary', () => {
    const plan = buildRunnerExecutionPlan();
    assert.equal(plan.status, 'DRY_RUN_PLAN');
    assert.equal(plan.flowClassification, 'ACTUAL_5_BUSINESS_FLOWS');
    assert.equal(plan.b47RuntimeAutomation, 'NOT_PROVEN_BY_RUNNER_WAITING_OWNER');
    assert.equal(
      plan.flows.flow2Tv2AdminCatalogAndSeatLayout.mode,
      'B43_ADMIN_CREATED_CHAIN_NO_SEEDED_SUBSTITUTION',
    );
    assert.ok(
      plan.flows.flow4GuestPaymentAndLookup.guestSuccess.includes(
        'NOT_INDEPENDENTLY_PROVEN_BY_BROWSER_API',
      ),
    );
    assert.ok(plan.flows.flow4GuestPaymentAndLookup.guestSuccess.includes('NOT_RUN_OPTIONAL'));
    assert.ok(plan.flows.flow4GuestPaymentAndLookup.guestFailure);
  });

  it('uses canonical /admin/pricing-rules readback path for B43 verification', () => {
    const path = buildAdminPricingRulesReadbackPath({
      scopeType: 'CINEMA',
      scopeId: '30000000-0000-4000-8000-000000000001',
      pageSize: 50,
    });
    assert.equal(
      path,
      '/admin/pricing-rules?scopeType=CINEMA&scopeId=30000000-0000-4000-8000-000000000001&pageSize=50',
    );
    assert.equal(path.startsWith('/pricing-rules'), false);
    assert.throws(() => buildAdminPricingRulesReadbackPath({ scopeType: 'CINEMA' }), /scopeId/);
  });

  it('builds sanitized FAIL partial summary marking remaining flows NOT_RUN and redacting secrets', () => {
    const err = new assert.AssertionError({
      message:
        'Expected 404 === 200 Bearer eyJhbGciOiJIUzI1NiJ9.secret token=abc123 password=MySecret!1 qa-user@example.test',
      actual: 404,
      expected: 200,
    });
    const out = buildPartialFailureSummary({
      summary: {
        status: 'RUNNING',
        flows: {
          initialBundleNetworkTrace: { status: 'PASS' },
          flow1Tv1AuthAndRbac: { status: 'PASS' },
        },
      },
      error: err,
      currentFlow: 'flow2Tv2AdminCatalogAndSeatLayout',
      currentStage: 'b43-readback-pricing-rules',
      lastApiCall: {
        method: 'GET',
        path: '/admin/pricing-rules?scopeType=CINEMA&token=secret-tok',
        status: 404,
        requestId: '33b7cb9c-c908-4006-b76a-9c8118ce29ec',
      },
      partialFlowData: { b43CatalogTrace: { seededEntitySubstituted: false } },
    });
    assert.equal(out.status, 'FAIL');
    assert.equal(out.flows.initialBundleNetworkTrace.status, 'PASS');
    assert.equal(out.flows.flow1Tv1AuthAndRbac.status, 'PASS');
    assert.equal(out.flows.flow2Tv2AdminCatalogAndSeatLayout.status, 'FAIL');
    assert.equal(out.flows.flow2Tv2AdminCatalogAndSeatLayout.stage, 'b43-readback-pricing-rules');
    assert.equal(
      out.flows.flow2Tv2AdminCatalogAndSeatLayout.b43CatalogTrace.seededEntitySubstituted,
      false,
    );
    assert.equal(out.flows.flow3CustomerBookingPaymentQrMailpitCancelRefund.status, 'NOT_RUN');
    assert.equal(out.flows.flow4GuestFailedPaymentAndLookup.status, 'NOT_RUN');
    assert.equal(out.flows.flow5ManagerReportsAndStaffCheckIn.status, 'NOT_RUN');
    assert.equal(out.failure.expected, 200);
    assert.equal(out.failure.actual, 404);
    assert.equal(out.failure.lastApiCall.requestId, '33b7cb9c-c908-4006-b76a-9c8118ce29ec');
    assert.equal(out.failure.lastApiCall.path.includes('secret-tok'), false);
    assert.equal(out.failure.message.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(out.failure.message.includes('abc123'), false);
    assert.equal(out.failure.message.includes('MySecret!1'), false);
    assert.equal(out.failure.message.includes('qa-user@example.test'), false);
    assert.ok(out.failure.message.includes('[REDACTED]'));
    assert.ok(out.failure.message.includes('[EMAIL_REDACTED]'));
  });

  it('includes sanitized diagnostics (DOM state, 429 count, errors) in partial failure summary', () => {
    const out = buildPartialFailureSummary({
      summary: { status: 'RUNNING', flows: {} },
      error: new Error('Timeout waiting for heading'),
      currentFlow: 'flow2Tv2AdminCatalogAndSeatLayout',
      currentStage: 'b43-showtime-publish-discovery',
      diagnostics: {
        domState: {
          sanitizedPathname: '/movies/11111111-1111-4111-8111-111111111111',
          visibleHeadings: ['Quá nhiều yêu cầu'],
          routeBoundaryState: 'alert-visible',
          loading: false,
          errorState: true,
          emptyState: false,
        },
        pageErrors: ['Boom token=supersecret123'],
        consoleErrors: ['Failed to load resource: 429 qa-leak@example.test'],
        requestFailed: [
          {
            method: 'GET',
            path: '/api/v1/movies/11111111-1111-4111-8111-111111111111?token=hide',
            reason: 'net::ERR_ABORTED',
          },
        ],
        httpDiagnostics: {
          totalApiResponses: 12,
          rateLimitedCount429: 3,
          errorResponses: [
            {
              method: 'GET',
              path: '/api/v1/movies/11111111-1111-4111-8111-111111111111',
              status: 429,
              requestId: 'req-429-test-1',
            },
          ],
        },
      },
    });
    assert.equal(out.failure.diagnostics.domState.sanitizedPathname, '/movies/:id');
    assert.equal(out.failure.diagnostics.domState.routeBoundaryState, 'alert-visible');
    assert.equal(out.failure.diagnostics.httpDiagnostics.rateLimitedCount429, 3);
    assert.equal(out.failure.diagnostics.httpDiagnostics.errorResponses[0].status, 429);
    assert.equal(out.failure.diagnostics.pageErrors[0].includes('supersecret123'), false);
    assert.equal(out.failure.diagnostics.consoleErrors[0].includes('qa-leak@example.test'), false);
    assert.equal(out.failure.diagnostics.requestFailed[0].path.includes('hide'), false);
  });
});

describe('E2E-B43-02/03 disambiguated semantic locator contracts', () => {
  const runnerSource = readFileSync(
    fileURLToPath(new URL('./playwright-mvp-e2e.mjs', import.meta.url)),
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('removes ambiguous unscoped Admin Movie labels (Tên phim and Trạng thái)', () => {
    assert.equal(runnerSource.includes("page.getByLabel('Tên phim')"), false);
    assert.equal(runnerSource.includes("page.getByLabel('Trạng thái')"), false);
  });

  it('scopes Admin Movie creation form and uses exact semantic roles', () => {
    assert.ok(
      runnerSource.includes(
        "page.locator('form', {\n        has: page.getByRole('heading', { name: 'Thêm phim mới', exact: true }),\n      })",
      ),
    );
    assert.ok(runnerSource.includes("getByRole('textbox', { name: 'Tên phim', exact: true })"));
    assert.ok(runnerSource.includes("getByRole('combobox', { name: 'Trạng thái', exact: true })"));
  });

  it('scopes Admin Showtime creation form and tightens MovieDetailPage/Checkout/Ticket locators', () => {
    assert.ok(
      runnerSource.includes(
        "page.locator('form', {\n        has: page.getByRole('heading', { name: 'Tạo suất chiếu nháp mới', exact: true }),\n      })",
      ),
    );
    assert.ok(runnerSource.includes("getByLabel('Phim', { exact: true })"));
    assert.ok(
      runnerSource.includes(
        "getByRole('heading', { level: 1, name: b43Ids.movieTitle, exact: true })",
      ),
    );
    assert.ok(
      runnerSource.includes(
        "getByRole('button', { name: `Tăng ${b43Ids.comboName}`, exact: true })",
      ),
    );
    assert.ok(
      runnerSource.includes("getByRole('textbox', { name: 'Mã đơn đặt vé', exact: true })"),
    );
    assert.ok(runnerSource.includes("getByRole('textbox', { name: 'Email đặt vé', exact: true })"));
  });
});

describe('SEC-LOG-01 fail-closed Nginx error_log and safe JSON telemetry guards', () => {
  const nginxConf = readFileSync(
    fileURLToPath(new URL('../../infra/docker/nginx.conf', import.meta.url)),
    'utf8',
  );
  const webDockerfile = readFileSync(
    fileURLToPath(new URL('../../infra/docker/web.Dockerfile', import.meta.url)),
    'utf8',
  );
  it('uses only the one safe access sink and suppressed native error sink', () => {
    assertSafeNginxConfigText(nginxConf);
  });

  it('uses fixed route/method labels and validates upstream requestId before telemetry', () => {
    assertSafeNginxConfigText(nginxConf);
    assert.match(nginxConf, /default OTHER;/);
  });

  it('fails regression guards for extra raw sinks, location overrides and unsafe defaults', () => {
    const routeMapRawFallback = nginxConf.replace(
      /(map\s+\$uri\s+\$cinebook_log_route\s*\{[\s\S]*?default )OTHER;/,
      '$1$uri;',
    );
    const unallowlistedJsonField = nginxConf.replace(
      '\'"source":"nginx",\'',
      '\'"source":"nginx",\'\n  \'"referer":"$http_referer",\'',
    );
    const unsafeConfigurations = [
      `${nginxConf}\naccess_log /var/log/nginx/access.log combined;`,
      `${nginxConf}\naccess_log /var/log/nginx/access.log main;`,
      `${nginxConf}\nerror_log /dev/stderr warn;`,
      nginxConf.replace(
        'location / {',
        'location / {\n    access_log /var/log/nginx/access.log combined;',
      ),
      routeMapRawFallback,
      unallowlistedJsonField,
    ];
    for (const candidate of unsafeConfigurations) {
      assert.throws(() => assertSafeNginxConfigText(candidate));
    }
  });

  it('fails image construction if inherited main/http logging directives are added', () => {
    assert.ok(
      webDockerfile.includes(
        'test "$(grep -Ec \'^[[:space:]]*error_log[[:space:]]+\' /etc/nginx/nginx.conf)" = 1',
      ),
    );
    assert.ok(
      webDockerfile.includes(
        'test "$(grep -Ec \'^[[:space:]]*access_log[[:space:]]+\' /etc/nginx/nginx.conf)" = 1',
      ),
    );
    assert.ok(
      webDockerfile.includes("grep -Eq '^error_log[[:space:]]+/dev/null[[:space:]]+crit;$'"),
    );
    assert.ok(webDockerfile.includes("grep -Eq '^[[:space:]]*access_log[[:space:]]+off;$'"));
  });

  it('preserves WebSocket proxy, SSR proxy, and Referrer-Policy contract', () => {
    assert.ok(nginxConf.includes('map $http_upgrade $connection_upgrade'));
    assert.ok(nginxConf.includes('location ^~ /ws/v1/'));
    assert.ok(nginxConf.includes('location ^~ /share/movies/'));
    const shareBlock = nginxConf.match(/location \^~ \/share\/movies\/ \{[\s\S]*?\}/)?.[0] ?? '';
    assert.equal(shareBlock.includes('Referrer-Policy'), false);
    assert.ok(nginxConf.includes('add_header Referrer-Policy "no-referrer" always;'));
  });

  it('overrides main-context error_log and http-context main access_log in web.Dockerfile', () => {
    assert.ok(webDockerfile.includes('error_log  /dev/null crit;'));
    assert.ok(webDockerfile.includes('access_log  off;'));
    assert.ok(webDockerfile.includes('grep -Eq'));
    assert.ok(webDockerfile.includes('! grep -Eq'));
    assert.ok(webDockerfile.includes('test "$(grep -Ec'));
  });
});

describe('TV1 Flow 5 deterministic fixture stability regressions (R01-R16)', () => {
  const makeSeat = (seatId, seatCode, positionX, overrides = {}) => ({
    seatId,
    seatCode,
    rowLabel: 'A',
    seatNumber: positionX + 1,
    positionX,
    positionY: 0,
    seatType: 'NORMAL',
    physicalStatus: 'ACTIVE',
    status: 'AVAILABLE',
    holdExpiresAt: null,
    ...overrides,
  });

  it('R01: dedicated room avoids seed 08 collision window around 11:45-13:05 UTC+7', async () => {
    const fixedNow = new Date('2026-12-28T04:45:00.000Z');
    const calls = [];
    const apiJsonFn = async (path, opts = {}) => {
      calls.push({ method: opts.method ?? 'GET', path });
      if (path.startsWith('/admin/cinemas/') && path.endsWith('/rooms')) {
        return { status: 201, payload: { data: { id: 'room-f5-isolated' } } };
      }
      if (path === '/admin/rooms/room-f5-isolated/seats') {
        return { status: 200, payload: { data: { roomId: 'room-f5-isolated' } } };
      }
      if (path === '/manager/showtimes' && opts.method === 'POST') {
        return {
          status: 201,
          payload: {
            data: {
              id: 'st-f5-1',
              roomId: opts.body.roomId,
              startAt: opts.body.startAt,
              status: 'draft',
            },
          },
        };
      }
      if (path === '/manager/showtimes/st-f5-1/publish') {
        return {
          status: 200,
          payload: {
            data: {
              id: 'st-f5-1',
              roomId: 'room-f5-isolated',
              status: 'on_sale',
              startAt: '2026-12-28T05:20:00.000Z',
            },
          },
        };
      }
      if (path === '/showtimes/st-f5-1/seats') {
        return {
          status: 200,
          payload: {
            data: {
              seatMap: {
                seats: [0, 1, 2, 3].map((x) => makeSeat(`s-${x}`, `A0${x + 1}`, x)),
              },
            },
          },
        };
      }
      throw new Error(`Unexpected call: ${opts.method ?? 'GET'} ${path}`);
    };

    const result = await createOrSelectFlow5CheckInShowtime({
      apiJsonFn,
      adminToken: 'adm-tok',
      managerToken: 'mgr-tok',
      movie: { id: 'm-short', durationMinutes: 67, status: 'now_showing' },
      now: () => fixedNow,
      uuid: () => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    });

    assert.equal(result.fixtureSource, 'dedicated_room');
    assert.equal(result.roomId, 'room-f5-isolated');
    assert.equal(result.overlapRetries, 0);
    assert.equal(result.showtime.id, 'st-f5-1');
    assert.match(result.roomName, /^E2E_F5_Room_20261228044500_AAAAAAAA$/);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        'POST /admin/cinemas/30000000-0000-4000-8000-000000000001/rooms',
        'PUT /admin/rooms/room-f5-isolated/seats',
        'POST /manager/showtimes',
        'POST /manager/showtimes/st-f5-1/publish',
        'GET /showtimes/st-f5-1/seats',
      ],
    );
  });

  it('R02: slot planner skips occupied seeded intervals and honors buffer minutes', () => {
    const now = new Date('2026-12-28T03:05:00.000Z');
    const rooms = [
      { id: 'room-1', name: 'R1', status: 'ACTIVE', supportedFormats: ['2D'] },
      { id: 'room-2', name: 'R2', status: 'ACTIVE', supportedFormats: ['2D'] },
      { id: 'room-inactive', name: 'RI', status: 'INACTIVE', supportedFormats: ['2D'] },
      { id: 'room-imax-only', name: 'RX', status: 'ACTIVE', supportedFormats: ['IMAX'] },
    ];
    const existingShowtimes = [
      {
        roomId: 'room-1',
        startAt: '2026-12-28T03:00:00.000Z',
        endAt: '2026-12-28T05:31:00.000Z',
        occupiedUntilAt: '2026-12-28T05:46:00.000Z',
      },
      {
        roomId: 'room-2',
        startAt: '2026-12-28T02:00:00.000Z',
        endAt: '2026-12-28T03:15:00.000Z',
        occupiedUntilAt: '2026-12-28T03:30:00.000Z',
      },
    ];
    const slots = computeCandidateFlow5Slots({
      now,
      rooms,
      existingShowtimes,
      durationMinutes: 67,
      bufferMinutes: 15,
    });
    assert.ok(slots.length > 0);
    assert.ok(slots.every((s) => s.roomId === 'room-2'));
    assert.ok(slots.every((s) => Date.parse(s.startAt) >= Date.parse('2026-12-28T03:30:00.000Z')));
    assert.ok(slots.every((s) => s.leadMinutes >= 15 && s.leadMinutes <= 55));
  });

  it('R03: computes valid UTC timestamps across UTC and UTC+7 midnight boundaries', () => {
    for (const iso of [
      '2026-12-28T16:50:00.000Z',
      '2026-12-28T17:05:00.000Z',
      '2026-12-28T23:45:00.000Z',
    ]) {
      const now = new Date(iso);
      const startAt = computeFlow5StartAt({ now });
      const leadMin = (Date.parse(startAt) - now.getTime()) / 60_000;
      assert.ok(leadMin >= 15 && leadMin <= 55, `Unexpected leadMin ${leadMin} for ${iso}`);
      assert.equal(Date.parse(startAt) % 300_000, 0);
    }
  });

  it('R04: isShowtimeOverlapError matches only 409 SHOWTIME_OVERLAP', () => {
    assert.equal(isShowtimeOverlapError(409, { error: { code: 'SHOWTIME_OVERLAP' } }), true);
    assert.equal(isShowtimeOverlapError(409, { error: { code: 'SHOWTIME_NOT_SELLABLE' } }), false);
    assert.equal(isShowtimeOverlapError(409, { error: { code: 'MOVIE_NOT_PUBLIC' } }), false);
    assert.equal(isShowtimeOverlapError(409, { error: { code: 'SEAT_CODE_CONFLICT' } }), false);
    assert.equal(isShowtimeOverlapError(409, {}), false);
    assert.equal(isShowtimeOverlapError(400, { error: { code: 'SHOWTIME_OVERLAP' } }), false);
    assert.equal(isShowtimeOverlapError(500, { error: { code: 'SHOWTIME_OVERLAP' } }), false);
  });

  it('R05: retries only on 409 SHOWTIME_OVERLAP and stops immediately on other 409 errors', async () => {
    const now = new Date('2026-12-28T03:00:00.000Z');
    let postAttempts = 0;
    const apiJsonFn = async (path, opts = {}) => {
      if (path.startsWith('/manager/cinemas/') && path.includes('/rooms')) {
        return {
          status: 200,
          payload: {
            data: [{ id: 'room-a', name: 'A', status: 'ACTIVE', supportedFormats: ['2D'] }],
            meta: { totalPages: 1, totalItems: 1 },
          },
        };
      }
      if (path.startsWith('/manager/showtimes?')) {
        return { status: 200, payload: { data: [], meta: { totalPages: 1, totalItems: 0 } } };
      }
      if (path === '/manager/showtimes' && opts.method === 'POST') {
        postAttempts += 1;
        if (postAttempts === 1) {
          return { status: 409, payload: { error: { code: 'SHOWTIME_OVERLAP' } } };
        }
        return {
          status: 409,
          payload: { error: { code: 'SHOWTIME_NOT_SELLABLE', message: 'Not sellable' } },
        };
      }
      throw new Error(`Unexpected call: ${opts.method ?? 'GET'} ${path}`);
    };

    await assert.rejects(
      () =>
        createOrSelectFlow5CheckInShowtime({
          apiJsonFn,
          managerToken: 'mgr-tok',
          movie: { id: 'm1', durationMinutes: 90, status: 'now_showing' },
          now: () => now,
          dedicatedRoomEnabled: false,
        }),
      /HTTP 409.*SHOWTIME_NOT_SELLABLE/,
    );
    assert.equal(postAttempts, 2);
  });

  it('R06: fails immediately on 401/403/500 without retrying or masking errors', async () => {
    for (const status of [401, 403, 500]) {
      let calls = 0;
      await assert.rejects(
        () =>
          createOrSelectFlow5CheckInShowtime({
            apiJsonFn: async () => {
              calls += 1;
              return { status, payload: { error: { code: `ERR_${status}` } } };
            },
            adminToken: 'adm-tok',
            managerToken: 'mgr-tok',
            movie: { id: 'm1', durationMinutes: 90, status: 'now_showing' },
          }),
        new RegExp(`HTTP ${status}`),
      );
      assert.equal(calls, 1);
    }
  });

  it('R07: rejects orphan-creating seats and COUPLE-only showtimes strictly', () => {
    const seats = [
      makeSeat('s1', 'A01', 0, { status: 'AVAILABLE' }),
      makeSeat('s2', 'A02', 1, { status: 'AVAILABLE' }),
      makeSeat('s3', 'A03', 2, { status: 'BOOKED' }),
    ];
    assert.equal(chooseSafeNonOrphanSeat(seats).seatCode, 'A02');

    const coupleOnly = [
      makeSeat('c1', 'A01', 0, { seatType: 'COUPLE' }),
      makeSeat('c2', 'A02', 1, { seatType: 'COUPLE' }),
    ];
    assert.equal(hasStrictSafeSingleSeat(coupleOnly), false);
    assert.throws(
      () => chooseSafeNonOrphanSeat(coupleOnly),
      /No safe non-orphan single AVAILABLE seat/,
    );

    const trappedMiddle = [
      makeSeat('s1', 'A01', 0, { status: 'BOOKED' }),
      makeSeat('s2', 'A02', 1, { status: 'AVAILABLE' }),
      makeSeat('s3', 'A03', 2, { status: 'AVAILABLE' }),
      makeSeat('s4', 'A04', 3, { status: 'AVAILABLE' }),
      makeSeat('s5', 'A05', 4, { status: 'BOOKED' }),
    ];
    const picked = chooseSafeNonOrphanSeat(trappedMiddle);
    assert.ok(['A02', 'A04'].includes(picked.seatCode));
  });

  it('R08: findReusableFlow5Showtime enforces window, bookability, reservation, and orphan safety', () => {
    const now = new Date('2026-12-28T03:00:00.000Z');
    const safeSeats = [makeSeat('s1', 'A01', 0), makeSeat('s2', 'A02', 1)];
    const fullSeats = [makeSeat('s1', 'A01', 0, { status: 'BOOKED' })];
    const coupleSeats = [makeSeat('c1', 'A01', 0, { seatType: 'COUPLE' })];
    const showtimes = [
      {
        id: 'st-closing',
        status: 'on_sale',
        isBookable: true,
        startAt: '2026-12-28T03:06:00.000Z',
      },
      {
        id: 'st-too-far',
        status: 'on_sale',
        isBookable: true,
        startAt: '2026-12-28T04:10:00.000Z',
      },
      {
        id: 'st-reserved',
        status: 'on_sale',
        isBookable: true,
        startAt: '2026-12-28T03:35:00.000Z',
      },
      { id: 'st-full', status: 'on_sale', isBookable: true, startAt: '2026-12-28T03:30:00.000Z' },
      {
        id: 'st-couple',
        status: 'on_sale',
        isBookable: true,
        startAt: '2026-12-28T03:32:00.000Z',
      },
      {
        id: 'st-draft',
        status: 'draft',
        isBookable: false,
        startAt: '2026-12-28T03:34:00.000Z',
      },
      { id: 'st-valid', status: 'on_sale', isBookable: true, startAt: '2026-12-28T03:40:00.000Z' },
    ];
    const chosen = findReusableFlow5Showtime({
      showtimes,
      seatsByShowtimeId: new Map([
        ['st-closing', safeSeats],
        ['st-too-far', safeSeats],
        ['st-reserved', safeSeats],
        ['st-full', fullSeats],
        ['st-couple', coupleSeats],
        ['st-draft', safeSeats],
        ['st-valid', safeSeats],
      ]),
      now,
      reservedShowtimeIds: ['st-reserved'],
    });
    assert.equal(chosen?.id, 'st-valid');
  });

  it('R09: computeCandidateFlow5Slots excludes reservedRoomIds', () => {
    const slots = computeCandidateFlow5Slots({
      now: new Date('2026-12-28T03:00:00.000Z'),
      rooms: [
        { id: 'room-b43', name: 'B43', status: 'ACTIVE', supportedFormats: ['2D'] },
        { id: 'room-ok', name: 'OK', status: 'ACTIVE', supportedFormats: ['2D'] },
      ],
      existingShowtimes: [],
      reservedRoomIds: ['room-b43'],
    });
    assert.ok(slots.length > 0);
    assert.ok(slots.every((s) => s.roomId === 'room-ok'));
  });

  it('R10: fetchAllPaginatedPages reads all pages when totalPages > 1', async () => {
    const pages = {
      1: {
        status: 200,
        payload: { data: [{ id: 'a' }, { id: 'b' }], meta: { totalPages: 3, totalItems: 5 } },
      },
      2: {
        status: 200,
        payload: { data: [{ id: 'c' }, { id: 'd' }], meta: { totalPages: 3, totalItems: 5 } },
      },
      3: { status: 200, payload: { data: [{ id: 'e' }], meta: { totalPages: 3, totalItems: 5 } } },
    };
    const items = await fetchAllPaginatedPages(async ({ page }) => pages[page], { pageSize: 2 });
    assert.deepEqual(
      items.map((x) => x.id),
      ['a', 'b', 'c', 'd', 'e'],
    );
  });

  it('R11: selectFlow5Movie prefers shortest valid now_showing movie deterministically', () => {
    const chosen = selectFlow5Movie({
      movies: [
        { id: 'm-152', status: 'now_showing', durationMinutes: 152 },
        { id: 'm-hidden', status: 'hidden', durationMinutes: 40 },
        { id: 'm-67-b', status: 'now_showing', durationMinutes: 67 },
        { id: 'm-67-a', status: 'now_showing', durationMinutes: 67 },
      ],
      showtimes: [{ movieId: 'm-67-b', status: 'on_sale', isBookable: true }],
    });
    assert.equal(chosen.id, 'm-67-b');
  });

  it('R12: falls back to safe reusable open-window showtime when no slot is free', async () => {
    const now = new Date('2026-12-28T03:00:00.000Z');
    const reusable = {
      id: 'st-open-1',
      roomId: 'room-a',
      movieId: 'm1',
      status: 'on_sale',
      isBookable: true,
      startAt: '2026-12-28T03:35:00.000Z',
    };
    let overlapCount = 0;
    const apiJsonFn = async (path, opts = {}) => {
      if (path.startsWith('/manager/cinemas/') && path.includes('/rooms')) {
        return {
          status: 200,
          payload: {
            data: [{ id: 'room-a', name: 'A', status: 'ACTIVE', supportedFormats: ['2D'] }],
            meta: { totalPages: 1, totalItems: 1 },
          },
        };
      }
      if (path.startsWith('/manager/showtimes?')) {
        return {
          status: 200,
          payload: { data: [reusable], meta: { totalPages: 1, totalItems: 1 } },
        };
      }
      if (path === '/manager/showtimes' && opts.method === 'POST') {
        overlapCount += 1;
        return { status: 409, payload: { error: { code: 'SHOWTIME_OVERLAP' } } };
      }
      if (path === '/showtimes/st-open-1/seats') {
        return {
          status: 200,
          payload: {
            data: { seatMap: { seats: [makeSeat('s1', 'A01', 0), makeSeat('s2', 'A02', 1)] } },
          },
        };
      }
      throw new Error(`Unexpected call: ${opts.method ?? 'GET'} ${path}`);
    };
    const result = await createOrSelectFlow5CheckInShowtime({
      apiJsonFn,
      managerToken: 'mgr-tok',
      movie: { id: 'm1', durationMinutes: 90, status: 'now_showing' },
      now: () => now,
      dedicatedRoomEnabled: false,
    });
    assert.equal(result.fixtureSource, 'existing_open_window');
    assert.equal(result.showtime.id, 'st-open-1');
    assert.equal(overlapCount, 0);
  });

  it('R13: fails clearly with sanitized counts when no candidate slot or reusable showtime exists', async () => {
    const now = new Date('2026-12-28T03:00:00.000Z');
    const blockingShowtime = {
      id: 'st-block',
      roomId: 'room-a',
      status: 'on_sale',
      isBookable: true,
      startAt: '2026-12-28T02:00:00.000Z',
      endAt: '2026-12-28T05:30:00.000Z',
      occupiedUntilAt: '2026-12-28T05:45:00.000Z',
    };
    await assert.rejects(
      () =>
        createOrSelectFlow5CheckInShowtime({
          apiJsonFn: async (path) => {
            if (path.includes('/rooms')) {
              return {
                status: 200,
                payload: {
                  data: [{ id: 'room-a', name: 'A', status: 'ACTIVE', supportedFormats: ['2D'] }],
                  meta: { totalPages: 1, totalItems: 1 },
                },
              };
            }
            return {
              status: 200,
              payload: { data: [blockingShowtime], meta: { totalPages: 1, totalItems: 1 } },
            };
          },
          managerToken: 'mgr-tok',
          movie: { id: 'm1', durationMinutes: 120, status: 'now_showing' },
          now: () => now,
          dedicatedRoomEnabled: false,
        }),
      /No conflict-free Flow 5 slot or reusable open-window showtime available \(rooms=1, candidateSlots=0, overlapRetries=0/,
    );
  });

  it('R14: buildFlow5RoomSpec creates unique valid 2D room with 4 contiguous ACTIVE NORMAL seats', () => {
    const now = new Date('2026-12-28T05:00:00.000Z');
    const specA = buildFlow5RoomSpec({ now, uuid: '11111111-2222-4333-8444-555555555555' });
    const specB = buildFlow5RoomSpec({ now, uuid: '99999999-2222-4333-8444-555555555555' });
    assert.notEqual(specA.room.name, specB.room.name);
    assert.equal(specA.room.screenType, '2D');
    assert.deepEqual(specA.room.supportedFormats, ['2D']);
    assert.equal(specA.room.status, 'ACTIVE');
    assert.equal(specA.seatLayout.totalRows, 1);
    assert.equal(specA.seatLayout.totalCols, 4);
    assert.equal(specA.seatLayout.seats.length, 4);
    assert.ok(
      specA.seatLayout.seats.every(
        (s) => s.seatTypeCode === 'NORMAL' && s.seatGroupId === null && s.status === 'ACTIVE',
      ),
    );
  });

  it('R15: runner executes Flow 5 fixture setup after Flow 4 completes', () => {
    const runnerSource = readFileSync(
      fileURLToPath(new URL('./playwright-mvp-e2e.mjs', import.meta.url)),
      'utf8',
    );
    const flow3Idx = runnerSource.indexOf(
      "currentFlow = 'flow3CustomerBookingPaymentQrMailpitCancelRefund';",
    );
    const flow4Idx = runnerSource.indexOf("currentFlow = 'flow4GuestFailedPaymentAndLookup';");
    const flow5Idx = runnerSource.indexOf("currentFlow = 'flow5ManagerReportsAndStaffCheckIn';");
    assert.ok(flow3Idx > 0 && flow4Idx > flow3Idx && flow5Idx > flow4Idx);
  });

  it('R16: runner checks strict SHOWTIME_OVERLAP and uses dedicated room provisioning', () => {
    const runnerSource = readFileSync(
      fileURLToPath(new URL('./playwright-mvp-e2e.mjs', import.meta.url)),
      'utf8',
    );
    assert.equal(runnerSource.includes('if (created.status === 409)'), false);
    assert.ok(runnerSource.includes('isShowtimeOverlapError(created.status, created.payload)'));
    assert.ok(runnerSource.includes('createOrSelectFlow5CheckInShowtime({'));
    assert.ok(runnerSource.includes('fixtureSource: flow5Fixture.fixtureSource'));
  });
});

describe('Initial JS+CSS gzip budget gate', () => {
  it('fails closed when JS alone is under 250 KiB but JS+CSS reaches or exceeds 250000 B', async () => {
    const { assertInitialAssetBudget, evaluateInitialAssetBudget } =
      await import('./measure-csr-ssr-and-assets.mjs');

    const overTotal = evaluateInitialAssetBudget([
      { kind: 'js-script', path: '/assets/index.js', rawBytes: 600_000, gzipBytes: 220_000 },
      { kind: 'css', path: '/assets/index.css', rawBytes: 170_000, gzipBytes: 35_000 },
    ]);
    assert.equal(overTotal.within250KbBudget, true);
    assert.equal(overTotal.withinTotal250KbDecimalBudget, false);
    assert.throws(() => assertInitialAssetBudget(overTotal), /255000 B must be < 250000 B/);

    const exactBoundary = evaluateInitialAssetBudget([
      { kind: 'js-script', path: '/assets/index.js', rawBytes: 500_000, gzipBytes: 218_000 },
      { kind: 'js-inline', path: '<inline-script-1>', rawBytes: 1_000, gzipBytes: 600 },
      { kind: 'css', path: '/assets/index.css', rawBytes: 150_000, gzipBytes: 31_400 },
    ]);
    assert.equal(exactBoundary.totalInitialAssetsGzipBytes, 250_000);
    assert.equal(exactBoundary.withinTotal250KbDecimalBudget, false);
    assert.throws(() => assertInitialAssetBudget(exactBoundary), /250000 B must be < 250000 B/);

    const underBudget = evaluateInitialAssetBudget([
      { kind: 'js-script', path: '/assets/index.js', rawBytes: 560_000, gzipBytes: 175_000 },
      { kind: 'js-inline', path: '<inline-script-1>', rawBytes: 1_000, gzipBytes: 600 },
      { kind: 'css', path: '/assets/index.css', rawBytes: 165_000, gzipBytes: 31_260 },
    ]);
    assert.equal(underBudget.totalInitialAssetsGzipBytes, 206_860);
    assert.equal(underBudget.within250KbBudget, true);
    assert.equal(underBudget.withinTotal250KbDecimalBudget, true);
    assert.doesNotThrow(() => assertInitialAssetBudget(underBudget));
  });
});
