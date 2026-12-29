import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveComposeAutoDemoSeedConfig } from '../../infra/postgres/governance/compose-bootstrap.js';
import {
  buildAdminPricingRulesReadbackPath,
  buildB43RunIdentifiers,
  buildFlow5CheckInStartAt,
  buildFlow5RoomSeatLayout,
  buildPartialFailureSummary,
  buildRunnerExecutionPlan,
  formatVietnamLocalDateTimeInput,
  hasAuthorizationHeader,
  hasEffectivePricingRuleAt,
  resolveBrowserLaunchOptions,
  selectEligibleBookingMovie,
  selectFlow5TargetCinema,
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
  );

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

describe('E2E-FLOW5-ISOLATION clock- and seed-independent check-in fixture', () => {
  const runnerSource = readFileSync(
    fileURLToPath(new URL('./playwright-mvp-e2e.mjs', import.meta.url)),
    'utf8',
  );

  it('computes startAt strictly inside both online-booking and 60-minute check-in windows across seeded collision hours', () => {
    const wallClockSamples = [
      '2026-12-29T10:00:00+07:00',
      '2026-12-29T10:30:17+07:00',
      '2026-12-29T14:15:42+07:00',
      '2026-12-29T18:00:00+07:00',
      '2026-12-29T23:55:30+07:00',
    ];
    for (const sample of wallClockSamples) {
      const nowMs = Date.parse(sample);
      const startAt = buildFlow5CheckInStartAt({ now: new Date(nowMs) });
      const startMs = Date.parse(startAt);
      const leadMs = startMs - nowMs;
      assert.ok(
        leadMs >= 35 * 60_000,
        `Expected >= 35m booking margin for ${sample}, got ${leadMs}`,
      );
      assert.ok(leadMs <= 36 * 60_000, `Expected <= 36m lead for ${sample}, got ${leadMs}`);
      assert.ok(
        nowMs >= startMs - 60 * 60_000,
        `Check-in window must already be open at ${sample}`,
      );
    }
    assert.throws(() => buildFlow5CheckInStartAt({ now: 'invalid-date' }));
    assert.throws(() => buildFlow5CheckInStartAt({ leadMinutes: 65 }));
    assert.throws(() => buildFlow5CheckInStartAt({ leadMinutes: 5 }));
  });

  it('builds a deterministic 2x4 NORMAL seat layout with unique codes/coords and no orphan-seat trap', () => {
    const layout = buildFlow5RoomSeatLayout();
    assert.equal(layout.totalRows, 2);
    assert.equal(layout.totalCols, 4);
    assert.equal(layout.seats.length, 8);
    assert.equal(new Set(layout.seats.map((s) => s.seatCode)).size, 8);
    assert.equal(new Set(layout.seats.map((s) => `${s.positionX}:${s.positionY}`)).size, 8);
    assert.ok(
      layout.seats.every(
        (s) =>
          s.status === 'ACTIVE' &&
          s.seatTypeCode === 'NORMAL' &&
          s.seatGroupId === null &&
          s.positionX < layout.totalCols &&
          s.positionY < layout.totalRows,
      ),
    );
  });

  it('selects preferred ACTIVE cinema in manager scope and falls back deterministically', () => {
    const preferred = '30000000-0000-4000-8000-000000000001';
    const pickedPreferred = selectFlow5TargetCinema([
      { id: '30000000-0000-4000-8000-000000000099', status: 'ACTIVE' },
      { id: preferred, status: 'ACTIVE' },
    ]);
    assert.equal(pickedPreferred.id, preferred);

    const pickedFallback = selectFlow5TargetCinema([
      { id: preferred, status: 'INACTIVE' },
      { id: '30000000-0000-4000-8000-000000000020', status: 'ACTIVE' },
      { id: '30000000-0000-4000-8000-000000000010', status: 'ACTIVE' },
    ]);
    assert.equal(pickedFallback.id, '30000000-0000-4000-8000-000000000010');

    assert.throws(
      () => selectFlow5TargetCinema([{ id: preferred, status: 'INACTIVE' }]),
      /No ACTIVE cinema/,
    );
  });

  it('checks effective ACTIVE pricing rules across both publish and showtime timestamps', () => {
    const now = '2026-12-29T03:30:00.000Z';
    const startAt = '2026-12-29T04:05:00.000Z';
    assert.equal(
      hasEffectivePricingRuleAt(
        [{ status: 'ACTIVE', validFrom: '2026-01-01T00:00:00.000Z', validTo: null }],
        [now, startAt],
      ),
      true,
    );
    assert.equal(
      hasEffectivePricingRuleAt(
        [
          {
            status: 'ACTIVE',
            validFrom: '2025-01-01T00:00:00.000Z',
            validTo: '2025-12-31T23:59:59.000Z',
          },
        ],
        [now, startAt],
      ),
      false,
    );
    assert.equal(
      hasEffectivePricingRuleAt(
        [{ status: 'INACTIVE', validFrom: null, validTo: null }],
        [now, startAt],
      ),
      false,
    );
    assert.equal(
      hasEffectivePricingRuleAt(
        [{ status: 'ACTIVE', validFrom: '2026-12-29T04:00:00.000Z', validTo: null }],
        [now, startAt],
      ),
      false,
    );
  });

  it('provisions Flow 5 dedicated room after Flow 4 instead of reusing seeded rooms or retrying overlap offsets', () => {
    const flow3Idx = runnerSource.indexOf(
      "currentFlow = 'flow3CustomerBookingPaymentQrMailpitCancelRefund'",
    );
    const flow4Idx = runnerSource.indexOf("currentFlow = 'flow4GuestFailedPaymentAndLookup'");
    const flow5Idx = runnerSource.indexOf("currentFlow = 'flow5ManagerReportsAndStaffCheckIn'");
    assert.ok(flow3Idx > 0 && flow4Idx > flow3Idx && flow5Idx > flow4Idx);
    assert.equal(runnerSource.includes('offsetsMin = [35, 45, 25, 50, 20, 15]'), false);
    assert.ok(runnerSource.includes('name: `Flow5_Room_${b43Ids.runId}`'));
    assert.ok(runnerSource.includes("fixtureIsolation: 'DEDICATED_PER_RUN_ROOM'"));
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
