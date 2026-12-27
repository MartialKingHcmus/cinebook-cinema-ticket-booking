import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveComposeAutoDemoSeedConfig } from '../../infra/postgres/governance/compose-bootstrap.js';
import {
  buildAdminPricingRulesReadbackPath,
  buildB43RunIdentifiers,
  buildPartialFailureSummary,
  buildRunnerExecutionPlan,
  formatVietnamLocalDateTimeInput,
  hasAuthorizationHeader,
  resolveBrowserLaunchOptions,
  selectEligibleBookingMovie,
} from './playwright-mvp-e2e.mjs';
import { evaluateWorkspaceCoverageSummaries } from './verify-coverage-reports.mjs';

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
    assert.ok(runnerSource.includes("getByRole('combobox', { name: 'Phim', exact: true })"));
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
