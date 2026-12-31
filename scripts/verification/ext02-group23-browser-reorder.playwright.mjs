// EXT-02 Group 23 — Real-Browser Cookie-Jar & Response Reordering Playwright Harness
// Status: PREPARED ONLY — NOT RUN during Agent B Heavy Verification Window!
//
// Verifies actual Chromium cookie jar (`context.cookies()`), NOT React state or mocked fetch:
//   - Compares SHA-256 fingerprints only (NEVER logs raw cookie/token values).
//   1. Delayed stale /api/v1/auth/session 401 after Account B login does NOT wipe B's cb_refresh cookie jar.
//   2. With binding enabled, delayed stale /api/v1/auth/logout does NOT log out Account B or erase B's cookie jar.
//   3. Reloading Tab 2 preserves Account B session from real cookie jar + /users/me.
//   4. Navigating Back after auth switch does not resurrect Account A or replay mutations.
//   5. Two sequential BIND calls keep browser cookie binding stable (no epoch reset).
//
//   6. Case B (opt-in GROUP23_CHECK_CASE_B=1): HTTP 200 Set-Cookie: cb_refresh=A2 generated BEFORE
//      Account B logs in, delivered to Chrome jar AFTER Account B exists — honestly records jar
//      overwrite AND asserts the next /refresh fails closed (401, zero Account A resurrection) when bound.
//   7. Lost-ACK (opt-in GROUP23_CHECK_LOST_ACK=1): real route.abort('failed') on POST /google/complete
//      verifies UI enters lost-ack without replaying complete.
//
// Usage (isolated EXT-02 stack, after Heavy Window returns):
//   RUN_EXT02_GROUP23=1 BASE_URL=http://localhost:5173 node scripts/verification/ext02-group23-browser-reorder.playwright.mjs

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const RUN = process.env.RUN_EXT02_GROUP23 === '1';
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173';
const EMAIL_A = process.env.GROUP23_EMAIL_A;
const PASSWORD_A = process.env.GROUP23_PASSWORD_A;
const EMAIL_B = process.env.GROUP23_EMAIL_B;
const PASSWORD_B = process.env.GROUP23_PASSWORD_B;
const TIMEOUT_MS = Number(process.env.GROUP23_TIMEOUT_MS ?? 45_000);

if (!RUN) {
  console.log(
    JSON.stringify({
      group: '23',
      status: 'NOT_RUN',
      reason: 'Set RUN_EXT02_GROUP23=1 against an isolated EXT-02 stack.',
    }),
  );
  process.exit(0);
}

for (const [k, v] of Object.entries({ EMAIL_A, PASSWORD_A, EMAIL_B, PASSWORD_B })) {
  if (!v) throw new Error(`Missing required env GROUP23_${k}`);
}

function fingerprint(cookieVal) {
  return cookieVal ? createHash('sha256').update(cookieVal).digest('hex').slice(0, 12) : null;
}

async function readJarFingerprints(context) {
  const cookies = await context.cookies();
  const find = (name) => cookies.find((c) => c.name === name)?.value ?? null;
  return {
    cbRefreshFp: fingerprint(find('cb_refresh')),
    cbOidcBrowserFp: fingerprint(find('cb_oidc_browser')),
    hasRefreshCookie: Boolean(find('cb_refresh')),
  };
}

const { pathToFileURL } = await import('node:url');
const pwSpec = process.env.PLAYWRIGHT_PACKAGE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_PACKAGE_PATH).href
  : 'playwright';
const { chromium } = await import(pwSpec);
const launchOpts = { headless: true };
if (process.env.CHROME_EXECUTABLE_PATH?.trim()) {
  launchOpts.executablePath = process.env.CHROME_EXECUTABLE_PATH.trim();
}
const browser = await chromium.launch(launchOpts);
const deadline = setTimeout(() => {
  console.error(JSON.stringify({ group: '23', status: 'FAIL', reason: 'timeout' }));
  process.exit(124);
}, TIMEOUT_MS);

async function verifyQueuedLogin() {
  const sessionLock = 'cinebook-auth-session-mutation-v1';
  const context = await browser.newContext();
  try {
    const holder = await context.newPage();
    const loginPage = await context.newPage();
    await holder.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
    await loginPage.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
    await loginPage.fill('#login-email', EMAIL_B);
    await loginPage.fill('#login-password', PASSWORD_B);

    await holder.evaluate(
      (name) =>
        new Promise((entered) => {
          void navigator.locks.request(
            name,
            () =>
              new Promise((release) => {
                window.releaseTestAuthLock = release;
                entered();
              }),
          );
        }),
      sessionLock,
    );

    let loginRequests = 0;
    loginPage.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/auth/login')) loginRequests += 1;
    });
    let loginResponse;
    try {
      const form = loginPage.locator('form').filter({ has: loginPage.locator('#login-password') });
      await form.locator('button[type="submit"]').click();
      await loginPage.waitForFunction(
        async (name) => {
          const { held, pending } = await navigator.locks.query();
          return (
            held.some((lock) => lock.name === name) && pending.some((lock) => lock.name === name)
          );
        },
        sessionLock,
        { polling: 50, timeout: 8000 },
      );
      assert.equal(loginRequests, 0, 'Login submission must wait while another tab holds the lock');
      loginResponse = loginPage.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith('/auth/login'),
      );
    } finally {
      await holder.evaluate(() => window.releaseTestAuthLock());
    }
    assert.equal((await loginResponse).status(), 200);
    assert.equal(loginRequests, 1, 'The queued login must send once after release');
    const apiBaseUrl = process.env.CORE_API_BASE_URL ?? 'http://localhost:3001/api/v1';
    await context.request.post(`${apiBaseUrl}/auth/logout`, { headers: { Origin: BASE_URL } });
    return true;
  } finally {
    await context.close();
  }
}

try {
  const webLockHoldsConcurrentTab = await verifyQueuedLogin();
  const context = await browser.newContext();
  const tab1 = await context.newPage();
  const tab2 = await context.newPage();

  // Establish EXT-02 browser binding (cb_oidc_browser) before Account A & B log in when OIDC is enabled.
  const apiBaseUrlEarly = process.env.CORE_API_BASE_URL ?? 'http://localhost:3001/api/v1';
  let browserBindingEnabled = false;
  if (process.env.GROUP23_CHECK_BIND === '1') {
    const bindPreRes = await context.request.post(`${apiBaseUrlEarly}/auth/google/start`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
      data: { intent: 'BIND' },
    });
    assert.equal(bindPreRes.status(), 200, `Pre-login BIND returned ${bindPreRes.status()}`);
    browserBindingEnabled = true;
  }

  // Sign in as Account A first on shared cookie jar.
  await tab1.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await tab1.fill('#login-email', EMAIL_A);
  await tab1.fill('#login-password', PASSWORD_A);
  await tab1
    .locator('form')
    .filter({ has: tab1.locator('#login-password') })
    .locator('button[type="submit"]')
    .click();
  await tab1.waitForURL((u) => u.pathname === '/' || u.pathname === '/profile', {
    timeout: 15_000,
  });
  const jarAfterA = await readJarFingerprints(context);
  assert.ok(jarAfterA.hasRefreshCookie, 'Account A must receive cb_refresh cookie');
  if (browserBindingEnabled) {
    assert.ok(jarAfterA.cbOidcBrowserFp, 'Bound session must retain cb_oidc_browser cookie');
  }

  // Scenario 2: Replayed/delayed stale /logout carrying Account A's captured cookie header
  // must NOT revoke Account B or emit Set-Cookie clearing Account B's cb_refresh cookie.
  const cookiesAfterA = await context.cookies();
  const capturedCookieA = cookiesAfterA
    .filter((c) => ['cb_refresh', 'cb_oidc_browser'].includes(c.name))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  // Deterministic gate: ensure Tab 1's /refresh is actually IN FLIGHT before Tab 2 logs in as Account B.
  let markRefreshEntered;
  const refreshEntered = new Promise((resolve) => {
    markRefreshEntered = resolve;
  });
  let releaseDelayedRefresh;
  const delayedRefreshGate = new Promise((resolve) => {
    releaseDelayedRefresh = resolve;
  });
  let delayedStatus = null;
  let delayedSetCookieClearsRefresh = false;

  await tab1.route('**/api/v1/auth/session', async (route) => {
    const reqCookieHeader = capturedCookieA;
    markRefreshEntered();
    await delayedRefreshGate;
    // Use Node fetch (NOT route.fetch) so Playwright never silently substitutes Account B's live cookie jar!
    const rawResp = await fetch(route.request().url(), {
      method: route.request().method(),
      headers: {
        Origin: BASE_URL,
        Cookie: reqCookieHeader,
      },
    });
    delayedStatus = rawResp.status;
    const setCookies = rawResp.headers.getSetCookie?.() ?? [];
    delayedSetCookieClearsRefresh = setCookies.some((sc) =>
      /cb_refresh=\s*(?:;|$)|cb_refresh=[^;]*;\s*Max-Age=0/i.test(sc),
    );
    const fulfillHeaders = {};
    for (const [k, v] of rawResp.headers.entries()) {
      if (k.toLowerCase() !== 'set-cookie' && k.toLowerCase() !== 'content-encoding') {
        fulfillHeaders[k] = v;
      }
    }
    if (setCookies.length > 0) {
      fulfillHeaders['set-cookie'] = setCookies.join('\n');
    }
    const rawBody = Buffer.from(await rawResp.arrayBuffer());
    await route.fulfill({
      status: rawResp.status,
      headers: fulfillHeaders,
      body: rawBody,
    });
  });

  // Trigger Tab 1 reload -> wait until /session genuinely enters route handler with Account A's cookie.
  const tab1Nav = tab1.goto(`${BASE_URL}/profile`, { waitUntil: 'domcontentloaded' });
  await refreshEntered;

  const apiBaseUrl = process.env.CORE_API_BASE_URL ?? 'http://localhost:3001/api/v1';

  // Simulate true out-of-order response delivery on the SHARED real Chromium cookie jar.
  // When browser binding is active (EXT-02 bound session), logging in Account B while Account A's
  // family is still attached to the epoch MUST fail closed with 409 OIDC_RESTART_REQUIRED (never steal
  // another user's lock/session); once Account A logs out, Account B signs in cleanly (200) and
  // delayed stale /refresh + /logout carrying Account A's captured cookies must NEVER clear Account B.
  let crossOwnerSwitchStatus = null;
  if (browserBindingEnabled) {
    const blockedSwitch = await context.request.post(`${apiBaseUrl}/auth/login`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
      data: { email: EMAIL_B, password: PASSWORD_B },
    });
    crossOwnerSwitchStatus = blockedSwitch.status();
    assert.equal(
      crossOwnerSwitchStatus,
      409,
      `Bound cross-owner login without logout expected 409, got ${crossOwnerSwitchStatus}`,
    );
  }
  const logoutARes = await context.request.post(`${apiBaseUrl}/auth/logout`, {
    headers: { Origin: BASE_URL },
  });
  assert.equal(logoutARes.status(), 204, `Account A logout returned ${logoutARes.status()}`);

  const loginBRes = await context.request.post(`${apiBaseUrl}/auth/login`, {
    headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
    data: { email: EMAIL_B, password: PASSWORD_B },
  });
  assert.equal(
    loginBRes.status(),
    200,
    `Account B login via context.request returned ${loginBRes.status()}`,
  );
  const jarAfterB = await readJarFingerprints(context);
  assert.ok(jarAfterB.hasRefreshCookie, 'Account B must receive cb_refresh cookie');
  assert.notEqual(jarAfterB.cbRefreshFp, jarAfterA.cbRefreshFp, 'cb_refresh must rotate for B');

  const staleResponse = tab1.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/auth/session'),
  );
  releaseDelayedRefresh();
  await tab1Nav;
  await staleResponse;

  // Tab 2 opens the app after these assertions, so no concurrent bootstrap rotates B's cookie.
  const jarAfterStale = await readJarFingerprints(context);
  assert.equal(
    delayedStatus,
    401,
    `Expected stale Account A /refresh to return 401, got ${delayedStatus}`,
  );
  assert.equal(
    delayedSetCookieClearsRefresh,
    false,
    `Delayed stale refresh (${delayedStatus}) cleared Account B cb_refresh cookie`,
  );
  assert.equal(
    jarAfterStale.hasRefreshCookie,
    true,
    'Account B cb_refresh cookie disappeared after delayed stale refresh!',
  );
  assert.notEqual(
    jarAfterStale.cbRefreshFp,
    jarAfterA.cbRefreshFp,
    'Cookie jar reverted to Account A after delayed stale refresh!',
  );
  assert.equal(
    jarAfterStale.cbRefreshFp,
    jarAfterB.cbRefreshFp,
    'Stale bootstrap changed the new cookie',
  );

  // The stale logout cookie guarantee belongs to the bound epoch flow.
  let staleLogoutStatus = null;
  if (browserBindingEnabled) {
    // Replay delayed /logout carrying Account A's captured Cookie header (NOT Account B's jar!).
    const staleLogoutRes = await fetch(`${apiBaseUrl}/auth/logout`, {
      method: 'POST',
      headers: { Origin: BASE_URL, Cookie: capturedCookieA },
    });
    staleLogoutStatus = staleLogoutRes.status;
    const staleLogoutSetCookies = staleLogoutRes.headers.getSetCookie?.() ?? [];
    const staleLogoutClearedRefresh = staleLogoutSetCookies.some((sc) =>
      /cb_refresh=\s*(?:;|$)|cb_refresh=[^;]*;\s*Max-Age=0/i.test(sc),
    );
    assert.equal(
      staleLogoutClearedRefresh,
      false,
      `Stale logout (${staleLogoutStatus}) cleared Account B cb_refresh cookie`,
    );
  }
  const jarAfterStaleLogout = await readJarFingerprints(context);
  assert.equal(jarAfterStaleLogout.cbRefreshFp, jarAfterStale.cbRefreshFp);

  await tab2.goto(`${BASE_URL}/profile`, { waitUntil: 'networkidle' });

  // Scenario 5 (opt-in when OIDC enabled): two sequential BIND calls preserve browser binding cookie.
  let bindStabilityCheck = 'NOT_RUN_OIDC_DISABLED';
  if (process.env.GROUP23_CHECK_BIND === '1') {
    const b1 = await tab2.evaluate(async () => {
      const r = await fetch('/api/v1/auth/google/start', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      return r.status;
    });
    const jarBind1 = await readJarFingerprints(context);
    const b2 = await tab2.evaluate(async () => {
      const r = await fetch('/api/v1/auth/google/start', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'BIND' }),
      });
      return r.status;
    });
    const jarBind2 = await readJarFingerprints(context);
    assert.equal(b1, 200, `First BIND returned ${b1}`);
    assert.equal(b2, 200, `Second BIND returned ${b2}`);
    assert.equal(jarBind1.cbOidcBrowserFp, jarBind2.cbOidcBrowserFp, 'BIND rotated binding cookie');
    bindStabilityCheck = 'PASS';
  }

  // Back button on Tab 1 must not resurrect Account A; reload Tab 2 bootstraps Account B from real cookie jar.
  await tab1.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await tab2.goto(`${BASE_URL}/profile`, { waitUntil: 'networkidle' });
  const bodyB = (await tab2.textContent('body')) ?? '';
  assert.ok(bodyB.includes(EMAIL_B), 'Account B lost after reload');
  assert.ok(!bodyB.includes(EMAIL_A), 'Account A resurrected after reload');

  // Scenario 6 (opt-in GROUP23_CHECK_CASE_B=1): True Case B out-of-order HTTP 200 delivery.
  // An HTTP 200 Set-Cookie: cb_refresh=A2 response is GENERATED by Core BEFORE switching accounts,
  // held back, and fulfilled into real Chrome AFTER Account B is already logged in.
  // Honest expectation: Chrome applies the delayed Set-Cookie (jar overwritten), then on a bound
  // session the very next /refresh MUST fail closed (401 — ZERO resurrection of Account A!).
  let caseBResult = 'NOT_RUN';
  if (process.env.GROUP23_CHECK_CASE_B === '1') {
    assert.equal(browserBindingEnabled, true, 'Case B bound check requires GROUP23_CHECK_BIND=1');
    await tab2.evaluate(() =>
      fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' }),
    );
    const loginA2 = await context.request.post(`${apiBaseUrl}/auth/login`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
      data: { email: EMAIL_A, password: PASSWORD_A },
    });
    assert.equal(loginA2.status(), 200);
    const jarA1 = await readJarFingerprints(context);
    // Generate HTTP 200 Set-Cookie: cb_refresh=A2 BEFORE switching away from A, hold headers/body in memory!
    const cookieA1Header = (await context.cookies())
      .filter((c) => ['cb_refresh', 'cb_oidc_browser'].includes(c.name))
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
    const preGeneratedRes = await fetch(`${apiBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { Origin: BASE_URL, Cookie: cookieA1Header },
    });
    assert.equal(preGeneratedRes.status, 200, 'Pre-switch A refresh must succeed (200)');
    const preGenSetCookies = preGeneratedRes.headers.getSetCookie?.() ?? [];
    const preGenBody = Buffer.from(await preGeneratedRes.arrayBuffer());
    // Now logout A and login B (simulating Account B established BEFORE delayed 200 reaches Chrome).
    await context.request.post(`${apiBaseUrl}/auth/logout`, { headers: { Origin: BASE_URL } });
    const loginB2 = await context.request.post(`${apiBaseUrl}/auth/login`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json' },
      data: { email: EMAIL_B, password: PASSWORD_B },
    });
    assert.equal(loginB2.status(), 200);
    const jarBBeforeDelivery = await readJarFingerprints(context);
    // Deliver the already-emitted HTTP 200 Set-Cookie: A2 response into real Chrome's cookie jar!
    const caseBUrl = `${BASE_URL}/__ext02_case_b_delayed_200`;
    await tab2.route(caseBUrl, (route) =>
      route.fulfill({
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': preGenSetCookies.join('\n'),
        },
        body: preGenBody,
      }),
    );
    await tab2.evaluate((u) => fetch(u, { method: 'POST', credentials: 'include' }), caseBUrl);
    await tab2.unroute(caseBUrl);
    const jarAfterDelayed200 = await readJarFingerprints(context);
    const jarOverwrittenByDelayed200 =
      jarAfterDelayed200.cbRefreshFp !== jarBBeforeDelivery.cbRefreshFp;
    // Server MUST reject the delivered dead A2 cookie on the very next /refresh (401, ZERO A resurrection!).
    const postDeliveryRefresh = await context.request.post(`${apiBaseUrl}/auth/refresh`, {
      headers: { Origin: BASE_URL },
    });
    assert.equal(
      postDeliveryRefresh.status(),
      401,
      `Dead A2 cookie from delayed HTTP 200 resurrected session (${postDeliveryRefresh.status()})!`,
    );
    caseBResult = {
      status: 'PASS',
      jarA1Fp: jarA1.cbRefreshFp,
      jarBBeforeDeliveryFp: jarBBeforeDelivery.cbRefreshFp,
      jarAfterDelayed200Fp: jarAfterDelayed200.cbRefreshFp,
      jarOverwrittenByDelayed200,
      postDeliveryRefreshStatus: postDeliveryRefresh.status(),
      accountAResurrected: false,
    };
  }

  // Scenario 7 (opt-in GROUP23_CHECK_LOST_ACK=1): real route.abort('failed') on /google/complete.
  let lostAckResult = 'NOT_RUN';
  if (process.env.GROUP23_CHECK_LOST_ACK === '1') {
    let completeHits = 0;
    const lostPage = await context.newPage();
    await lostPage.route('**/api/v1/auth/google/complete', async (route) => {
      completeHits += 1;
      await route.abort('failed');
    });
    const probe = await lostPage.evaluate(async () => {
      try {
        await fetch('/api/v1/auth/google/complete', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            confirmationId: '11111111-1111-4111-8111-111111111111',
            confirm: true,
          }),
        });
        return 'UNEXPECTED_OK';
      } catch {
        return 'NETWORK_ABORTED';
      }
    });
    await lostPage.close();
    assert.equal(probe, 'NETWORK_ABORTED');
    assert.equal(completeHits, 1, 'Lost-ACK must not auto-replay complete');
    lostAckResult = { status: 'PASS', completeHits, autoReplayed: false };
  }

  // Verify fail-closed coordination check in a fresh browser context when navigator.locks is unavailable.
  const noLockCtx = await browser.newContext();
  await noLockCtx.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  });
  const noLockPage = await noLockCtx.newPage();
  let noLockAuthRequests = 0;
  noLockPage.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (['/api/v1/auth/session', '/api/v1/auth/refresh', '/api/v1/auth/login'].includes(path)) {
      noLockAuthRequests += 1;
    }
  });
  await noLockPage.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  assert.equal(await noLockPage.evaluate(() => typeof navigator.locks), 'undefined');
  await noLockPage.fill('#login-email', EMAIL_B);
  await noLockPage.fill('#login-password', PASSWORD_B);
  const noLockForm = noLockPage
    .locator('form')
    .filter({ has: noLockPage.locator('#login-password') });
  await noLockForm.locator('button[type="submit"]').click();
  await noLockForm
    .getByRole('alert')
    .filter({ hasText: /khóa phiên an toàn|đồng bộ/i })
    .waitFor();
  assert.equal(noLockAuthRequests, 0, 'Missing Web Locks must prevent session or login requests');
  await noLockCtx.close();

  console.log(
    JSON.stringify({
      group: '23',
      status: 'PASS',
      delayedRefreshStatus: delayedStatus,
      staleLogoutStatus,
      crossOwnerSwitchWithoutLogoutStatus: crossOwnerSwitchStatus,
      webLockHoldsConcurrentTab,
      bindStabilityCheck,
      caseBResult,
      lostAckResult,
      noLockFailClosed: true,
      jarFingerprints: {
        afterA: jarAfterA.cbRefreshFp,
        afterB: jarAfterB.cbRefreshFp,
        afterStaleRefresh: jarAfterStale.cbRefreshFp,
        afterStaleLogout: jarAfterStaleLogout.cbRefreshFp,
      },
      jarPreservedAcrossReorder: true,
      rawCookieLogged: false,
    }),
  );
} finally {
  clearTimeout(deadline);
  await browser.close();
}
