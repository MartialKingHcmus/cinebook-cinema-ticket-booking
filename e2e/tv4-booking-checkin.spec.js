/**
 * TV4 Playwright E2E Scenarios — Booking, SeatMap, Seat POV, Two-Browser Race/Concurrency,
 * EXT-04 WebSocket (opt-in), Guest Lookup/Cancel/Refund, Customer History, Staff Check-in
 * (200 + Duplicate 409 + Attendees), and Manager/Admin Scoped Bookings.
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.4) for integration
 * into TV1's shared Playwright harness / accepted Docker Compose verification flow (G4).
 * Do NOT create a separate standalone runner; plug this spec into TV1's shared harness.
 *
 * Repeatability, isolation & cleanup verification design (TV4-E2E-04):
 *   - MUST run ONLY against an isolated ephemeral Docker Compose / CI database (never shared dev
 *     or production).
 *   - Separates frontend origin (`E2E_BASE_URL` / `WEB_BASE_URL`, default `http://localhost:5173`)
 *     from Core API origin (`E2E_API_BASE_URL` / `CORE_API_BASE_URL`, default `http://localhost:3001`),
 *     normalizing `/api/v1` so callers may pass either the bare origin or the `/api/v1` prefix.
 *   - Verifies pre-flight API authentication (`requireApiToken`) BEFORE creating mutating fixtures.
 *   - Uses unique run suffixes (timestamp + random bytes) for synthetic guest emails.
 *   - Active seat holds (`Test 1–3`) are released via UI or fallback `DELETE /seat-holds/:holdId`
 *     (`X-Hold-Token`) in `finally` and polled back to `AVAILABLE`.
 *   - Refundable `CONFIRMED` bookings (`Test 4`, `Test 6`, and `Test 7` if aborted before check-in)
 *     are cancelled/refunded via UI or fallback `POST /bookings/:bookingCode/cancel` in `finally`;
 *     audit/ledger rows remain immutable per governance.
 *   - `PAYMENT_FAILED` guest bookings (`Test 5`) auto-release their seat to `AVAILABLE`, while the
 *     failed booking row persists as an immutable record with a unique synthetic email.
 *   - Near-term check-in `showtimes`, their booking, and `CHECKED_IN` tickets (`Test 7`) cannot be
 *     hard-deleted via runtime APIs (immutable audit/check-in history). Running `Test 7` twice on
 *     the same non-reset DB may hit `409 SHOWTIME_OVERLAP` on the room's check-in window, which
 *     throws `[FIXTURE_ISOLATION_FAILURE]` clearly instead of masking stale state.
 *   - Throws explicit `[SCENARIO_FAILURE]` vs `[CLEANUP_FAILURE]` errors so cleanup never fails
 *     silently, never logs sensitive tokens (`accessToken`, `holdToken`, `qrToken`) or raw emails,
 *     and skips auth/WS suites explicitly when required environment variables are unset.
 *
 * Environment variables (all optional unless noted for specific suites):
 *   - E2E_BASE_URL / WEB_BASE_URL               (default: http://localhost:5173)
 *   - E2E_API_BASE_URL / CORE_API_BASE_URL      (default: http://localhost:3001)
 *   - E2E_SHOWTIME_ID                           (optional override for on_sale showtime UUID)
 *   - ENABLE_TV4_SEAT_AVAILABILITY_WS           (`true`/`1` — backend EXT-04 WS feature flag)
 *   - VITE_SEAT_AVAILABILITY_WS_ENABLED         (`true`/`1` — frontend EXT-04 WS feature flag;
 *                                                BOTH flags must be enabled for Test 3)
 *   - E2E_CUSTOMER_EMAIL / E2E_CUSTOMER_PASSWORD (falls back to CORE_SEED_DEMO_PASSWORD when email is set)
 *   - E2E_STAFF_EMAIL    / E2E_STAFF_PASSWORD    (falls back to CORE_SEED_DEMO_PASSWORD when email is set)
 *   - E2E_MANAGER_EMAIL  / E2E_MANAGER_PASSWORD  (falls back to CORE_SEED_DEMO_PASSWORD when email is set)
 *   - E2E_ADMIN_EMAIL    / E2E_ADMIN_PASSWORD    (falls back to CORE_SEED_DEMO_PASSWORD when email is set)
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE_URL = (process.env.E2E_BASE_URL || process.env.WEB_BASE_URL || 'http://localhost:5173')
  .trim()
  .replace(/\/$/, '');

function normalizeApiPrefix(raw) {
  const cleaned = String(raw || 'http://localhost:3001')
    .trim()
    .replace(/\/$/, '');
  return cleaned.endsWith('/api/v1') ? cleaned : `${cleaned}/api/v1`;
}

const API_PREFIX = normalizeApiPrefix(
  process.env.E2E_API_BASE_URL || process.env.CORE_API_BASE_URL,
);

const CUSTOMER_EMAIL = process.env.E2E_CUSTOMER_EMAIL || '';
const CUSTOMER_PASSWORD =
  process.env.E2E_CUSTOMER_PASSWORD ||
  (CUSTOMER_EMAIL ? process.env.CORE_SEED_DEMO_PASSWORD || '' : '');
const STAFF_EMAIL = process.env.E2E_STAFF_EMAIL || '';
const STAFF_PASSWORD =
  process.env.E2E_STAFF_PASSWORD || (STAFF_EMAIL ? process.env.CORE_SEED_DEMO_PASSWORD || '' : '');
const MANAGER_EMAIL = process.env.E2E_MANAGER_EMAIL || '';
const MANAGER_PASSWORD =
  process.env.E2E_MANAGER_PASSWORD ||
  (MANAGER_EMAIL ? process.env.CORE_SEED_DEMO_PASSWORD || '' : '');
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || '';
const ADMIN_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD || (ADMIN_EMAIL ? process.env.CORE_SEED_DEMO_PASSWORD || '' : '');

function isTruthyEnv(value) {
  return value === 'true' || value === '1';
}

// EXT-04 WebSocket contract (docs/api-contracts/tv4-ext04-seat-availability-ws.md)
const BACKEND_WS_ENABLED = isTruthyEnv(process.env.ENABLE_TV4_SEAT_AVAILABILITY_WS);
const FRONTEND_WS_ENABLED = isTruthyEnv(process.env.VITE_SEAT_AVAILABILITY_WS_ENABLED);
const WS_ENABLED = BACKEND_WS_ENABLED && FRONTEND_WS_ENABLED;
const WS_EVENT_VERSION = 1;
const WS_FORBIDDEN_FIELDS = Object.freeze([
  'bookingCode',
  'holdId',
  'holdToken',
  'userId',
  'guestName',
  'guestEmail',
  'guestPhone',
  'paymentId',
]);

// Deterministic demo fixture UUIDs from 02_tv2_cinema_room_seat.js & 06_tv3_showtime.js
const DEMO_HCM_CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const DEMO_IMAX_SHOWTIME_ID = '31000000-0000-4000-8000-000000000001';
const DEMO_ALT_SHOWTIME_ID = '31000000-0000-4000-8000-000000000002';

// Exact SEAT_STATUS_LABELS from apps/web/src/features/booking/booking.helpers.js
const SEAT_STATUS_LABEL = Object.freeze({
  AVAILABLE: 'Trống',
  SELECTED: 'Đang chọn',
  CURRENT_HOLD: 'Bạn đang giữ',
  HELD: 'Người khác đang giữ',
  BOOKED: 'Đã đặt',
  BLOCKED: 'Ngưng bán',
});

function apiUrl(pathname) {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${API_PREFIX}${normalized}`;
}

function uniqueTag() {
  return `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

function hasAuthorizationHeader(headers) {
  if (!headers) return false;
  if (typeof headers.has === 'function') {
    return headers.has('authorization');
  }
  if (Array.isArray(headers)) {
    return headers.some(([key]) => String(key).toLowerCase() === 'authorization');
  }
  return Object.keys(headers).some((key) => String(key).toLowerCase() === 'authorization');
}

function seatButtonLocator(page, seatCode, statusLabel) {
  const escapedCode = String(seatCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedStatus = statusLabel
    ? String(statusLabel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : '';
  const pattern = statusLabel
    ? new RegExp(`^Ghế (?:[^,]*–)?${escapedCode}(?:–[^,]*)?, .*${escapedStatus}$`, 'i')
    : new RegExp(`^Ghế (?:[^,]*–)?${escapedCode}(?:–[^,]*)?, `, 'i');
  return page.getByRole('button', { name: pattern }).first();
}

async function clickDialogConfirm(page, buttonLabel) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: buttonLabel, exact: true }).click();
}

async function loginViaUi(page, email, password) {
  await page.goto(`${BASE_URL}/login`);
  const emailInput = page.getByLabel(/Email/i);
  await expect(emailInput).toBeVisible();
  await emailInput.fill(email);
  await page.locator('#login-password').fill(password);
  const [loginRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname.endsWith('/api/v1/auth/login'),
    ),
    page.getByRole('button', { name: /Đăng nhập/i }).click(),
  ]);
  expect(loginRes.status(), `UI login failed for ${email}`).toBe(200);
  await expect(page).not.toHaveURL(/\/login$/);
  await expect(page.getByRole('button', { name: 'Đăng xuất', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Đăng nhập', exact: true })).toHaveCount(0);
}

async function requireApiToken(request, email, password, roleLabel) {
  const res = await request.post(apiUrl('/auth/login'), {
    data: { email, password },
  });
  if (res.status() !== 200) {
    throw new Error(
      `[AUTH_PREFLIGHT_FAILURE] ${roleLabel} login failed (HTTP ${res.status()}) at ${apiUrl('/auth/login')}`,
    );
  }
  const body = await res.json();
  const token = body?.data?.accessToken;
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error(`[AUTH_PREFLIGHT_FAILURE] ${roleLabel} login response missing accessToken`);
  }
  return token;
}

async function fetchShowtimeSeats(request, showtimeId) {
  const res = await request.get(apiUrl(`/showtimes/${encodeURIComponent(showtimeId)}/seats`));
  expect(res.status(), `GET seats for showtime ${showtimeId} failed`).toBe(200);
  const body = await res.json();
  return Array.isArray(body?.data?.seatMap?.seats) ? body.data.seatMap.seats : [];
}

function isSeatAvailable(seat) {
  return seat && seat.physicalStatus === 'ACTIVE' && seat.status === 'AVAILABLE';
}

function isSeatBlocked(seat) {
  return seat && (seat.physicalStatus !== 'ACTIVE' || seat.status === 'BLOCKED');
}

function findAvailableCouplePair(seats) {
  const groups = new Map();
  for (const seat of seats) {
    if (seat?.seatType !== 'COUPLE' || !seat.seatGroupId) continue;
    const list = groups.get(seat.seatGroupId) || [];
    list.push(seat);
    groups.set(seat.seatGroupId, list);
  }
  for (const groupSeats of groups.values()) {
    if (groupSeats.length === 2 && groupSeats.every(isSeatAvailable)) {
      return [...groupSeats].sort((a, b) => (a.positionX ?? 0) - (b.positionX ?? 0));
    }
  }
  return null;
}

function chooseSafeNonOrphanSeat(seats) {
  const candidates = seats.filter((s) => isSeatAvailable(s) && s.seatType !== 'COUPLE');
  if (candidates.length === 0) {
    throw new Error('No available non-couple seat found for test showtime');
  }

  const byRow = new Map();
  for (const seat of seats) {
    const key = seat.rowLabel ?? String(seat.positionY ?? 0);
    const list = byRow.get(key) || [];
    list.push(seat);
    byRow.set(key, list);
  }

  for (const candidate of candidates) {
    const rowSeats = [...(byRow.get(candidate.rowLabel ?? String(candidate.positionY ?? 0)) || [])]
      .filter((s) => s.physicalStatus === 'ACTIVE')
      .sort((a, b) => (a.positionX ?? 0) - (b.positionX ?? 0));
    const idx = rowSeats.findIndex((s) => s.seatId === candidate.seatId);
    if (idx === -1) continue;

    // Simulate marking the candidate held and verify it does not isolate a 1-seat gap.
    const wouldOrphan = (neighborIdx) => {
      if (neighborIdx < 0 || neighborIdx >= rowSeats.length) return false;
      const neighbor = rowSeats[neighborIdx];
      if (!isSeatAvailable(neighbor)) return false;
      const farIdx = neighborIdx < idx ? neighborIdx - 1 : neighborIdx + 1;
      if (farIdx < 0 || farIdx >= rowSeats.length) return true;
      return !isSeatAvailable(rowSeats[farIdx]);
    };

    const orphansLeft = wouldOrphan(idx - 1);
    const orphansRight = wouldOrphan(idx + 1);
    // Allow isolated single-seat rows (e.g., B01 in seed 02) where neighbors do not exist.
    if (!orphansLeft && !orphansRight) {
      return candidate;
    }
  }

  return candidates[0];
}

async function findBookableShowtime(
  request,
  { requireCouple = false, requireBlocked = false, excludeIds = [] } = {},
) {
  const excluded = new Set(excludeIds);
  const candidateIds = [];

  if (process.env.E2E_SHOWTIME_ID && !excluded.has(process.env.E2E_SHOWTIME_ID)) {
    candidateIds.push(process.env.E2E_SHOWTIME_ID);
  }
  if (!excluded.has(DEMO_IMAX_SHOWTIME_ID)) candidateIds.push(DEMO_IMAX_SHOWTIME_ID);
  if (!excluded.has(DEMO_ALT_SHOWTIME_ID)) candidateIds.push(DEMO_ALT_SHOWTIME_ID);

  for (const id of candidateIds) {
    const res = await request.get(apiUrl(`/showtimes/${encodeURIComponent(id)}/seats`));
    if (res.status() !== 200) continue;
    const body = await res.json();
    const seats = Array.isArray(body?.data?.seatMap?.seats) ? body.data.seatMap.seats : [];
    const hasBlocked = seats.some(isSeatBlocked);
    const couplePair = findAvailableCouplePair(seats);
    const hasSingle = seats.some((s) => isSeatAvailable(s) && s.seatType !== 'COUPLE');
    if (
      (!requireBlocked || hasBlocked) &&
      (!requireCouple || Boolean(couplePair)) &&
      (requireCouple || hasSingle)
    ) {
      return { showtimeId: id, seats };
    }
  }

  const listRes = await request.get(apiUrl('/showtimes?pageSize=100'));
  expect(listRes.status(), 'GET /api/v1/showtimes failed').toBe(200);
  const listBody = await listRes.json();
  const showtimes = Array.isArray(listBody?.data) ? listBody.data : [];

  for (const st of showtimes) {
    if (!st?.id || excluded.has(st.id) || st.status !== 'on_sale') continue;
    const seats = await fetchShowtimeSeats(request, st.id);
    const hasBlocked = seats.some(isSeatBlocked);
    const couplePair = findAvailableCouplePair(seats);
    const hasSingle = seats.some((s) => isSeatAvailable(s) && s.seatType !== 'COUPLE');
    if (
      (!requireBlocked || hasBlocked) &&
      (!requireCouple || Boolean(couplePair)) &&
      (requireCouple || hasSingle)
    ) {
      return { showtimeId: st.id, seats };
    }
  }

  throw new Error(
    `No eligible on_sale showtime found (requireCouple=${requireCouple}, requireBlocked=${requireBlocked})`,
  );
}

async function releaseHoldViaApi(request, holdId, holdToken) {
  if (!holdId) return;
  const headers = holdToken ? { 'X-Hold-Token': holdToken } : {};
  const res = await request.delete(apiUrl(`/seat-holds/${encodeURIComponent(holdId)}`), {
    headers,
  });
  if ([200, 204, 404].includes(res.status())) return;
  throw new Error(
    `[CLEANUP_FAILURE] DELETE /seat-holds/${holdId} returned unexpected HTTP ${res.status()}`,
  );
}

async function waitForSeatAvailable(request, showtimeId, seatId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const seats = await fetchShowtimeSeats(request, showtimeId);
    const found = seats.find((s) => s.seatId === seatId);
    if (found && isSeatAvailable(found)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

async function verifyCancelCleanup(request, response, code, showtimeId, seatId) {
  if (![200, 202, 409].includes(response.status())) {
    throw new Error('Cancel cleanup HTTP ' + response.status());
  }
  // A conflict may mean the cutoff passed or a ticket was checked in.
  // A pending refund is not proof of cancellation either.
  await expect
    .poll(
      async () => {
        const read = await request.get(apiUrl('/bookings/' + encodeURIComponent(code)));
        if (read.status() !== 200) throw new Error('Cleanup lookup HTTP ' + read.status());
        const { data } = await read.json();
        return (
          data?.bookingCode === code &&
          data.status === 'CANCELLED' &&
          data.refundStatus === 'SUCCEEDED'
        );
      },
      {
        timeout: 10000,
        intervals: [500, 1000, 2000],
        message: 'Booking cancellation/refund not verified',
      },
    )
    .toBe(true);
  if (!(await waitForSeatAvailable(request, showtimeId, seatId))) {
    throw new Error('Seat not AVAILABLE after cancellation');
  }
}

async function submitGuestBooking(page) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.request().method() === 'POST' && res.url() === apiUrl('/bookings'),
    ),
    page.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click(),
  ]);
  expect([200, 201]).toContain(response.status());
  const { data } = await response.json();
  expect(data?.bookingCode).toBeTruthy();
  return data.bookingCode;
}

function createWsObserver(page) {
  const openedUrls = [];
  const connectedFrames = [];
  const changedFrames = [];
  const forbiddenFieldHits = [];

  page.on('websocket', (ws) => {
    openedUrls.push(ws.url());
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      for (const forbidden of WS_FORBIDDEN_FIELDS) {
        if (Object.hasOwn(parsed, forbidden)) {
          forbiddenFieldHits.push({ type: parsed.type, field: forbidden });
        }
      }
      if (parsed.type === 'seat_availability.connected') {
        connectedFrames.push(parsed);
      } else if (parsed.type === 'seat_availability.changed') {
        changedFrames.push(parsed);
      }
    });
  });

  async function waitForConnected(expectedShowtimeId, timeoutMs = 5_000) {
    const target = String(expectedShowtimeId).toLowerCase();
    await expect
      .poll(
        () =>
          connectedFrames.some(
            (frame) =>
              frame.version === WS_EVENT_VERSION &&
              typeof frame.showtimeId === 'string' &&
              frame.showtimeId.toLowerCase() === target,
          ),
        {
          timeout: timeoutMs,
          message: `Expected seat_availability.connected (version=${WS_EVENT_VERSION}) for showtime ${expectedShowtimeId}`,
        },
      )
      .toBe(true);
  }

  async function waitForChanged({ showtimeId, reason, seatId, minCount = 1 }, timeoutMs = 2_500) {
    const target = String(showtimeId).toLowerCase();
    const targetSeat = seatId ? String(seatId).toLowerCase() : null;
    await expect
      .poll(
        () =>
          changedFrames.filter(
            (frame) =>
              frame.version === WS_EVENT_VERSION &&
              typeof frame.showtimeId === 'string' &&
              frame.showtimeId.toLowerCase() === target &&
              (!reason || frame.reason === reason) &&
              (!targetSeat ||
                (Array.isArray(frame.seatIds) &&
                  frame.seatIds.some((id) => String(id).toLowerCase() === targetSeat))),
          ).length,
        {
          timeout: timeoutMs,
          message: `Expected seat_availability.changed (reason=${reason}, showtimeId=${showtimeId})`,
        },
      )
      .toBeGreaterThanOrEqual(minCount);
  }

  return {
    openedUrls,
    connectedFrames,
    changedFrames,
    forbiddenFieldHits,
    waitForConnected,
    waitForChanged,
  };
}

function rethrowWithCleanup(scenarioErr, cleanupErrs) {
  if (cleanupErrs.length === 0) {
    if (scenarioErr) throw scenarioErr;
    return;
  }
  const cleanupSummary = cleanupErrs.map((err) => err?.message || String(err)).join('; ');
  if (scenarioErr) {
    throw new Error(
      `[SCENARIO_FAILURE] ${scenarioErr?.message || String(scenarioErr)} | [CLEANUP_FAILURE] ${cleanupSummary}`,
    );
  }
  throw new Error(`[CLEANUP_FAILURE] ${cleanupSummary}`);
}

test.describe('TV4 SeatMap, Seat POV, Concurrency & WebSocket', () => {
  test('renders BLOCKED seat disabled, selects COUPLE pair atomically, opens/closes Seat POV via keyboard without mutating selection, then holds & releases', async ({
    page,
    request,
  }) => {
    const { showtimeId, seats } = await findBookableShowtime(request, {
      requireCouple: true,
      requireBlocked: true,
    });
    const blockedSeat = seats.find(isSeatBlocked);
    const couplePair = findAvailableCouplePair(seats);
    expect(blockedSeat).toBeTruthy();
    expect(couplePair).toHaveLength(2);

    const [coupleA, coupleB] = couplePair;
    let holdId = null;
    let holdToken = null;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await page.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`);
      await expect(page.getByLabel('Sơ đồ ghế phòng chiếu')).toBeVisible();

      // 1. BLOCKED seat (physical INACTIVE or status BLOCKED) must be disabled with label "Ngưng bán"
      const blockedBtn = seatButtonLocator(page, blockedSeat.seatCode, SEAT_STATUS_LABEL.BLOCKED);
      await expect(blockedBtn).toBeVisible();
      await expect(blockedBtn).toBeDisabled();

      // 2. Clicking one COUPLE seat selects BOTH seats in the pair atomically
      await seatButtonLocator(page, coupleA.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      await expect(
        seatButtonLocator(page, coupleA.seatCode, SEAT_STATUS_LABEL.SELECTED),
      ).toBeVisible();
      await expect(
        seatButtonLocator(page, coupleB.seatCode, SEAT_STATUS_LABEL.SELECTED),
      ).toBeVisible();

      // 3. Seat POV Preview card & keyboard Escape close must NOT mutate seat selection
      const povCard = page.getByLabel('Mô phỏng góc nhìn từ ghế', { exact: true });
      await expect(povCard).toBeVisible();
      await expect(povCard.getByTestId('pov-seat-badge')).toBeVisible();

      await page
        .getByRole('button', { name: 'Phóng to mô phỏng góc nhìn từ ghế', exact: true })
        .click();
      const povDialog = page.getByRole('dialog');
      await expect(povDialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(povDialog).toBeHidden();

      await expect(
        seatButtonLocator(page, coupleA.seatCode, SEAT_STATUS_LABEL.SELECTED),
      ).toBeVisible();
      await expect(
        seatButtonLocator(page, coupleB.seatCode, SEAT_STATUS_LABEL.SELECTED),
      ).toBeVisible();

      // 4. Guest hold (7 min) without Authorization header
      const [holdRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/showtimes/${showtimeId}/seat-holds`),
        ),
        page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click(),
      ]);
      expect(hasAuthorizationHeader(holdRes.request().headers())).toBe(false);
      expect(holdRes.status()).toBe(201);
      const holdBody = await holdRes.json();
      holdId = holdBody?.data?.holdId ?? null;
      holdToken = holdBody?.data?.holdToken ?? null;
      expect(holdId).toBeTruthy();

      await expect(page.getByText(/Giữ ghế:/)).toBeVisible();
      // Per SeatMapPage.jsx & BookingFlow.test.jsx:973, selected seats keep aria-pressed="true" and
      // label SELECTED ('Đang chọn') while held; verify persisted hold ownership via authoritative API readback.
      const heldBtnA = seatButtonLocator(page, coupleA.seatCode, SEAT_STATUS_LABEL.SELECTED);
      await expect(heldBtnA).toBeVisible();
      await expect(heldBtnA).toHaveAttribute('aria-pressed', 'true');
      const seatsAfterHold = await fetchShowtimeSeats(request, showtimeId);
      expect(seatsAfterHold.find((s) => s.seatId === coupleA.seatId)?.status).toBe('HELD');
      expect(seatsAfterHold.find((s) => s.seatId === coupleB.seatId)?.status).toBe('HELD');

      // 5. Release hold via UI and verify both COUPLE seats return to AVAILABLE
      const [releaseRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'DELETE' &&
            new URL(res.url()).pathname.endsWith(`/seat-holds/${holdId}`),
        ),
        page.getByRole('button', { name: 'Hủy giữ ghế', exact: true }).click(),
      ]);
      expect(releaseRes.status()).toBe(204);
      holdId = null;
      holdToken = null;

      await expect(page.getByText('Đã hủy giữ ghế thành công.')).toBeVisible();
      await expect(
        seatButtonLocator(page, coupleA.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeVisible();
      await expect(
        seatButtonLocator(page, coupleB.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeVisible();
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (holdId) {
        try {
          await releaseHoldViaApi(request, holdId, holdToken);
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });

  test('enforces single-holder concurrency across two browsers (HTTP 409 on competing hold)', async ({
    browser,
    request,
  }) => {
    const { showtimeId, seats } = await findBookableShowtime(request);
    const targetSeat = chooseSafeNonOrphanSeat(seats);

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    let holdId = null;
    let holdToken = null;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await Promise.all([
        pageA.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`),
        pageB.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`),
      ]);
      await expect(
        seatButtonLocator(pageA, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeVisible();
      await expect(
        seatButtonLocator(pageB, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeVisible();

      // Browser A acquires hold first
      await seatButtonLocator(pageA, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      const [holdResA] = await Promise.all([
        pageA.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/showtimes/${showtimeId}/seat-holds`),
        ),
        pageA.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click(),
      ]);
      expect(holdResA.status()).toBe(201);
      const bodyA = await holdResA.json();
      holdId = bodyA?.data?.holdId ?? null;
      holdToken = bodyA?.data?.holdToken ?? null;
      expect(holdId).toBeTruthy();

      const heldBtnA2 = seatButtonLocator(pageA, targetSeat.seatCode, SEAT_STATUS_LABEL.SELECTED);
      await expect(heldBtnA2).toBeVisible();
      await expect(heldBtnA2).toHaveAttribute('aria-pressed', 'true');
      const seatsAfterHoldA = await fetchShowtimeSeats(request, showtimeId);
      expect(seatsAfterHoldA.find((s) => s.seatId === targetSeat.seatId)?.status).toBe('HELD');

      // Browser B attempts competing hold (either via UI before poll/WS update, or direct API if already disabled)
      const btnB = seatButtonLocator(pageB, targetSeat.seatCode);
      if (await btnB.isEnabled()) {
        await btnB.click();
        const holdBtnB = pageB.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true });
        if (await holdBtnB.isEnabled()) {
          const [holdResB] = await Promise.all([
            pageB.waitForResponse(
              (res) =>
                res.request().method() === 'POST' &&
                new URL(res.url()).pathname.endsWith(`/showtimes/${showtimeId}/seat-holds`),
            ),
            holdBtnB.click(),
          ]);
          expect(holdResB.status()).toBe(409);
          await expect(pageB.getByRole('alert')).toBeVisible();
        } else {
          const cookiesB = await contextB.cookies();
          expect(
            cookiesB.some((c) => c.name === 'cbk_guest_sid' && c.value),
            'Browser B must hold valid cbk_guest_sid cookie before API contention check',
          ).toBe(true);
          const apiConflict = await contextB.request.post(
            apiUrl(`/showtimes/${encodeURIComponent(showtimeId)}/seat-holds`),
            {
              data: { seatIds: [targetSeat.seatId] },
              headers: { 'Idempotency-Key': randomUUID() },
            },
          );
          expect(apiConflict.status()).toBe(409);
        }
      } else {
        const cookiesB = await contextB.cookies();
        expect(
          cookiesB.some((c) => c.name === 'cbk_guest_sid' && c.value),
          'Browser B must hold valid cbk_guest_sid cookie before API contention check',
        ).toBe(true);
        const apiConflict = await contextB.request.post(
          apiUrl(`/showtimes/${encodeURIComponent(showtimeId)}/seat-holds`),
          {
            data: { seatIds: [targetSeat.seatId] },
            headers: { 'Idempotency-Key': randomUUID() },
          },
        );
        expect(apiConflict.status()).toBe(409);
      }

      // Authoritative seat state remains HELD by single holder
      const refreshedSeats = await fetchShowtimeSeats(request, showtimeId);
      const refreshedTarget = refreshedSeats.find((s) => s.seatId === targetSeat.seatId);
      expect(refreshedTarget?.status).toBe('HELD');
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (holdId) {
        try {
          await releaseHoldViaApi(request, holdId, holdToken);
          const released = await waitForSeatAvailable(request, showtimeId, targetSeat.seatId);
          if (!released) {
            cleanupErrs.push(
              new Error(`Seat ${targetSeat.seatCode} did not return AVAILABLE after cleanup`),
            );
          }
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      await contextA.close();
      await contextB.close();
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });

  test('delivers EXT-04 WebSocket invalidation events without PII and isolates unrelated showtimes', async ({
    browser,
    request,
  }) => {
    test.skip(
      !WS_ENABLED,
      'Requires BOTH ENABLE_TV4_SEAT_AVAILABILITY_WS=true and VITE_SEAT_AVAILABILITY_WS_ENABLED=true',
    );

    const primary = await findBookableShowtime(request);
    const secondary = await findBookableShowtime(request, { excludeIds: [primary.showtimeId] });
    const targetSeat = chooseSafeNonOrphanSeat(primary.seats);

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextOther = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageOther = await contextOther.newPage();

    const wsObserverB = createWsObserver(pageB);
    const wsObserverOther = createWsObserver(pageOther);
    const otherShowtimeCrossRefRequests = [];
    const primaryLower = primary.showtimeId.toLowerCase();
    const secondaryLower = secondary.showtimeId.toLowerCase();

    pageOther.on('request', (req) => {
      const pathname = new URL(req.url()).pathname.toLowerCase();
      if (pathname.includes(`/showtimes/${primaryLower}`)) {
        otherShowtimeCrossRefRequests.push(`${req.method()} ${pathname}`);
      }
    });

    let holdId = null;
    let holdToken = null;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await Promise.all([
        pageA.goto(`${BASE_URL}/showtimes/${primary.showtimeId}/seats`),
        pageB.goto(`${BASE_URL}/showtimes/${primary.showtimeId}/seats`),
        pageOther.goto(`${BASE_URL}/showtimes/${secondary.showtimeId}/seats`),
      ]);
      await expect(
        seatButtonLocator(pageB, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeVisible();
      await expect(pageOther.getByLabel('Sơ đồ ghế phòng chiếu')).toBeVisible();

      // Confirm real WS subscriptions completed on BOTH matching and unrelated showtimes
      await Promise.all([
        wsObserverB.waitForConnected(primary.showtimeId),
        wsObserverOther.waitForConnected(secondary.showtimeId),
      ]);
      expect(
        wsObserverOther.openedUrls.every((url) =>
          new URL(url).pathname.toLowerCase().endsWith(`/ws/v1/showtimes/${secondaryLower}/seats`),
        ),
      ).toBe(true);

      // Browser A holds seat -> Browser B MUST receive seat_availability.changed (HOLD_CREATED)
      await seatButtonLocator(pageA, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      const [holdRes] = await Promise.all([
        pageA.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/showtimes/${primary.showtimeId}/seat-holds`),
        ),
        pageA.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click(),
      ]);
      expect(holdRes.status()).toBe(201);
      const holdBody = await holdRes.json();
      holdId = holdBody?.data?.holdId ?? null;
      holdToken = holdBody?.data?.holdToken ?? null;

      await wsObserverB.waitForChanged({
        showtimeId: primary.showtimeId,
        reason: 'HOLD_CREATED',
        seatId: targetSeat.seatId,
      });
      await expect(
        seatButtonLocator(pageB, targetSeat.seatCode, SEAT_STATUS_LABEL.HELD),
      ).toBeDisabled({ timeout: 2500 });

      // Browser A releases seat -> Browser B MUST receive seat_availability.changed (HOLD_RELEASED)
      const [release] = await Promise.all([
        pageA.waitForResponse(
          (res) =>
            res.request().method() === 'DELETE' && res.url() === apiUrl('/seat-holds/' + holdId),
        ),
        pageA.getByRole('button', { name: 'Hủy giữ ghế', exact: true }).click(),
      ]);
      expect(release.status()).toBe(204);
      holdId = null;
      holdToken = null;

      await wsObserverB.waitForChanged({
        showtimeId: primary.showtimeId,
        reason: 'HOLD_RELEASED',
        seatId: targetSeat.seatId,
      });
      await expect(
        seatButtonLocator(pageB, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE),
      ).toBeEnabled({ timeout: 2500 });

      // Allow a brief settle window to catch any delayed cross-showtime WS leak
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Verify zero forbidden PII/secret fields on WS frames
      expect(wsObserverB.forbiddenFieldHits).toEqual([]);
      expect(wsObserverOther.forbiddenFieldHits).toEqual([]);

      // Strong cross-showtime isolation oracle on unrelated showtime subscriber
      const leakedFrames = wsObserverOther.changedFrames.filter(
        (frame) =>
          typeof frame.showtimeId === 'string' && frame.showtimeId.toLowerCase() === primaryLower,
      );
      expect(leakedFrames).toEqual([]);
      expect(
        wsObserverOther.connectedFrames.every(
          (frame) =>
            typeof frame.showtimeId === 'string' &&
            frame.showtimeId.toLowerCase() === secondaryLower,
        ),
      ).toBe(true);
      expect(otherShowtimeCrossRefRequests).toEqual([]);
      await expect(pageOther.getByRole('alert')).toHaveCount(0);
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (holdId) {
        try {
          await releaseHoldViaApi(request, holdId, holdToken);
          if (!(await waitForSeatAvailable(request, primary.showtimeId, targetSeat.seatId))) {
            cleanupErrs.push(new Error('WS cleanup did not restore seat availability'));
          }
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      await contextA.close();
      await contextB.close();
      await contextOther.close();
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });
});

test.describe('TV4 Guest Checkout, Payment, Lookup, QR & Refund', () => {
  test('completes Guest booking -> Mock SUCCEEDED -> fresh /bookings lookup -> wrong-email 403/404 & valid QR -> guest cancel/refund', async ({
    browser,
    request,
  }) => {
    const { showtimeId, seats } = await findBookableShowtime(request);
    const targetSeat = chooseSafeNonOrphanSeat(seats);
    const tag = uniqueTag();
    const guestEmail = `qa-tv4-ok-${tag}@example.test`;

    const context = await browser.newContext();
    const page = await context.newPage();
    const guestAuthViolations = [];
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (
        (path.includes('/seat-holds') ||
          path.endsWith('/bookings') ||
          path.includes('/mock-payment') ||
          path.includes('/tickets/')) &&
        hasAuthorizationHeader(req.headers())
      ) {
        guestAuthViolations.push(`${req.method()} ${path}`);
      }
    });

    let freshContext = null;
    let holdId = null;
    let holdToken = null;
    let bookingCode = null;
    let cancelled = false;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await page.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`);
      await seatButtonLocator(page, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();

      const [holdRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/showtimes/${showtimeId}/seat-holds`),
        ),
        page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click(),
      ]);
      expect(holdRes.status()).toBe(201);
      const holdBody = await holdRes.json();
      holdId = holdBody?.data?.holdId ?? null;
      holdToken = holdBody?.data?.holdToken ?? null;

      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await expect(page).toHaveURL(/\/checkout$/);

      await page.fill('#guestName', 'QA TV4 Guest');
      await page.fill('#guestEmail', guestEmail);
      await page.fill('#guestPhone', '0901234568');
      bookingCode = await submitGuestBooking(page);
      holdId = null;
      holdToken = null;

      await page.fill('#guest-proof', guestEmail);
      await page.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      await page
        .getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true })
        .click();
      await expect(page.getByText('Đặt vé thành công', { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      });

      expect(new URL(page.url()).searchParams.get('bookingCode')).toBe(bookingCode);
      expect(bookingCode).toBeTruthy();
      expect(guestAuthViolations).toEqual([]);

      // Fresh unauthenticated context: /bookings lookup -> /tickets/:ticketCode QR access guard
      freshContext = await browser.newContext();
      const freshPage = await freshContext.newPage();

      await freshPage.goto(`${BASE_URL}/bookings`);
      await freshPage.fill('#bookingCodeSearch', bookingCode);
      await freshPage.getByRole('button', { name: 'Tra cứu', exact: true }).click();
      await expect(freshPage).toHaveURL(new RegExp(`/bookings/${bookingCode}$`));
      await expect(freshPage.getByText(bookingCode).first()).toBeVisible();
      await expect(freshPage.getByText('Người đặt', { exact: true })).toBeVisible();
      await expect(freshPage.getByText('Email', { exact: true })).toBeVisible();

      const ticketLink = freshPage.locator('a[href^="/tickets/"]').first();
      await expect(ticketLink).toBeVisible();
      const ticketHref = await ticketLink.getAttribute('href');
      const ticketCode = ticketHref?.split('/').pop();
      expect(ticketCode).toBeTruthy();
      await ticketLink.click();

      await freshPage
        .getByRole('textbox', { name: 'Mã đơn đặt vé', exact: true })
        .fill(bookingCode);
      await freshPage
        .getByRole('textbox', { name: 'Email đặt vé', exact: true })
        .fill(`wrong-${guestEmail}`);
      const [negAccessRes] = await Promise.all([
        freshPage.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/tickets/${ticketCode}/access`),
        ),
        freshPage.getByRole('button', { name: 'Mở vé & mã QR', exact: true }).click(),
      ]);
      expect([403, 404]).toContain(negAccessRes.status());
      await expect(freshPage.getByTestId('ticket-qr-token')).toHaveCount(0);

      await freshPage.getByRole('textbox', { name: 'Email đặt vé', exact: true }).fill(guestEmail);
      const [okAccessRes] = await Promise.all([
        freshPage.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/tickets/${ticketCode}/access`),
        ),
        freshPage.getByRole('button', { name: 'Mở vé & mã QR', exact: true }).click(),
      ]);
      expect(okAccessRes.status()).toBe(200);
      await expect(freshPage.getByTestId('ticket-qr-token')).toBeVisible();
      const qrTokenText = (await freshPage.getByTestId('ticket-qr-token').innerText()).trim();
      expect(qrTokenText.length).toBeGreaterThan(0);

      // Cancel & refund via guest email verification so seat returns to AVAILABLE
      await freshPage.goto(`${BASE_URL}/bookings/${bookingCode}`);
      await freshPage.getByRole('button', { name: 'Hủy đơn & Hoàn tiền', exact: true }).click();
      await freshPage.fill('#cancelEmail', guestEmail);
      await freshPage.getByRole('button', { name: 'Tiếp tục hủy', exact: true }).click();
      await clickDialogConfirm(freshPage, 'Xác nhận hủy đơn');
      await expect(freshPage.getByText(/Đã hoàn tiền|Đã hủy đơn và hoàn tiền/).first()).toBeVisible(
        { timeout: 20_000 },
      );
      cancelled = true;

      const released = await waitForSeatAvailable(request, showtimeId, targetSeat.seatId);
      expect(released).toBe(true);
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (holdId) {
        try {
          await releaseHoldViaApi(request, holdId, holdToken);
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      if (bookingCode && !cancelled) {
        try {
          const res = await request.post(apiUrl(`/bookings/${bookingCode}/cancel`), {
            data: { email: guestEmail },
          });
          await verifyCancelCleanup(request, res, bookingCode, showtimeId, targetSeat.seatId);
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      if (freshContext) await freshContext.close();
      await context.close();
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });

  test('releases seat back to AVAILABLE on Guest Mock Payment FAILED and keeps lookup intact with no issued tickets', async ({
    browser,
    request,
  }) => {
    const { showtimeId, seats } = await findBookableShowtime(request);
    const targetSeat = chooseSafeNonOrphanSeat(seats);
    const guestEmail = `qa-tv4-fail-${uniqueTag()}@example.test`;

    const context = await browser.newContext();
    const page = await context.newPage();
    let holdId = null;
    let holdToken = null;
    let failedBookingCode = null;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await page.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`);
      await seatButtonLocator(page, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      const [holdRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith(`/showtimes/${showtimeId}/seat-holds`),
        ),
        page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click(),
      ]);
      expect(hasAuthorizationHeader(holdRes.request().headers())).toBe(false);
      expect(holdRes.status()).toBe(201);
      const holdBody = await holdRes.json();
      holdId = holdBody?.data?.holdId ?? null;
      holdToken = holdBody?.data?.holdToken ?? null;

      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await expect(page).toHaveURL(/\/checkout$/);

      await page.fill('#guestName', 'QA TV4 Failed Guest');
      await page.fill('#guestEmail', guestEmail);
      await page.fill('#guestPhone', '0901234567');
      failedBookingCode = await submitGuestBooking(page);
      holdId = null;
      holdToken = null;

      await page.fill('#guest-proof', guestEmail);
      await page.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      await page.getByRole('button', { name: 'Giả lập thanh toán thất bại', exact: true }).click();
      await expect(
        page.getByText('Thanh toán chưa thành công', { exact: true }).first(),
      ).toBeVisible({ timeout: 20_000 });

      expect(new URL(page.url()).searchParams.get('bookingCode')).toBe(failedBookingCode);

      const released = await waitForSeatAvailable(request, showtimeId, targetSeat.seatId);
      expect(released).toBe(true);

      await page.goto(`${BASE_URL}/bookings`);
      await page.fill('#bookingCodeSearch', failedBookingCode);
      await page.getByRole('button', { name: 'Tra cứu', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/bookings/${failedBookingCode}$`));
      await expect(page.getByText(failedBookingCode).first()).toBeVisible();
      await expect(page.locator('a[href^="/tickets/"]')).toHaveCount(0);
      const booking = await request.get(apiUrl(`/bookings/${failedBookingCode}`));
      expect(booking.status()).toBe(200);
      const { data: failedBooking } = await booking.json();
      expect(failedBooking.status).toBe('PAYMENT_FAILED');
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (holdId) {
        try {
          await releaseHoldViaApi(request, holdId, holdToken);
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      await context.close();
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });
});

test.describe('TV4 Customer History, Staff Check-in & Backoffice Bookings', () => {
  test('displays confirmed booking in /account/bookings and supports customer cancel/refund', async ({
    page,
    request,
  }) => {
    test.skip(
      !CUSTOMER_EMAIL || !CUSTOMER_PASSWORD,
      'Requires E2E_CUSTOMER_EMAIL and E2E_CUSTOMER_PASSWORD (or CORE_SEED_DEMO_PASSWORD)',
    );

    const customerToken = await requireApiToken(
      request,
      CUSTOMER_EMAIL,
      CUSTOMER_PASSWORD,
      'Customer',
    );
    const { showtimeId, seats } = await findBookableShowtime(request);
    const targetSeat = chooseSafeNonOrphanSeat(seats);
    let bookingCode = null;
    let cancelled = false;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await loginViaUi(page, CUSTOMER_EMAIL, CUSTOMER_PASSWORD);
      await page.goto(`${BASE_URL}/showtimes/${showtimeId}/seats`);
      await seatButtonLocator(page, targetSeat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      await page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await expect(page).toHaveURL(/\/checkout$/);

      await page.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await page
        .getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true })
        .click();
      await expect(page.getByText('Đặt vé thành công', { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      });

      bookingCode = new URL(page.url()).searchParams.get('bookingCode');
      expect(bookingCode).toBeTruthy();

      await page.goto(`${BASE_URL}/account/bookings`);
      await expect(page.getByRole('heading', { level: 1, name: 'Lịch sử đặt vé' })).toBeVisible();
      await expect(page.getByText(bookingCode).first()).toBeVisible();

      await page.goto(`${BASE_URL}/bookings/${bookingCode}`);
      await page.getByRole('button', { name: 'Hủy đơn & Hoàn tiền', exact: true }).click();
      await clickDialogConfirm(page, 'Xác nhận hủy đơn');
      await expect(page.getByText(/Đã hoàn tiền|Đã hủy đơn và hoàn tiền/).first()).toBeVisible({
        timeout: 20_000,
      });
      cancelled = true;

      const released = await waitForSeatAvailable(request, showtimeId, targetSeat.seatId);
      expect(released).toBe(true);
    } catch (err) {
      scenarioErr = err;
    } finally {
      if (bookingCode && !cancelled) {
        try {
          const res = await request.post(apiUrl(`/bookings/${bookingCode}/cancel`), {
            headers: { Authorization: `Bearer ${customerToken}` },
            data: {},
          });
          await verifyCancelCleanup(request, res, bookingCode, showtimeId, targetSeat.seatId);
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });

  test('checks in a valid ticket once (200), rejects duplicate check-in (409), and lists attendees', async ({
    browser,
    request,
  }) => {
    test.skip(
      !MANAGER_EMAIL ||
        !MANAGER_PASSWORD ||
        !CUSTOMER_EMAIL ||
        !CUSTOMER_PASSWORD ||
        !STAFF_EMAIL ||
        !STAFF_PASSWORD,
      'Requires E2E_MANAGER_*, E2E_CUSTOMER_*, and E2E_STAFF_* credentials',
    );

    const managerToken = await requireApiToken(request, MANAGER_EMAIL, MANAGER_PASSWORD, 'Manager');
    const customerToken = await requireApiToken(
      request,
      CUSTOMER_EMAIL,
      CUSTOMER_PASSWORD,
      'Customer',
    );
    await requireApiToken(request, STAFF_EMAIL, STAFF_PASSWORD, 'Staff');

    // Create a within-60-minute published showtime under seeded HCM-CENTRAL cinema for check-in window.
    // Note: published showtimes and CHECKED_IN tickets are immutable audit artifacts and are NOT
    // hard-deleted via runtime APIs — run on an isolated ephemeral Docker Compose/CI database.
    const moviesRes = await request.get(apiUrl('/movies?status=now_showing&pageSize=50'));
    expect(moviesRes.status()).toBe(200);
    const moviesBody = await moviesRes.json();
    // Pick the shortest now_showing movie first so a within-60m check-in slot maximizes
    // clearance before seeded afternoon showtimes (e.g. 07:00Z) on a fresh DB.
    const eligibleMovie = [...(moviesBody?.data || [])]
      .filter((m) => m?.id)
      .sort((a, b) => (a.durationMinutes ?? 9999) - (b.durationMinutes ?? 9999))[0];
    expect(eligibleMovie).toBeTruthy();

    const roomsRes = await request.get(
      apiUrl(`/manager/cinemas/${DEMO_HCM_CINEMA_ID}/rooms?pageSize=50`),
      { headers: { Authorization: `Bearer ${managerToken}` } },
    );
    expect(roomsRes.status()).toBe(200);
    const roomsBody = await roomsRes.json();
    const eligibleRooms = (roomsBody?.data || []).filter(
      (r) =>
        r?.status === 'ACTIVE' &&
        Array.isArray(r.supportedFormats) &&
        r.supportedFormats.includes('2D'),
    );
    expect(eligibleRooms.length).toBeGreaterThan(0);

    // Try all active 2D rooms and check-in-window offsets (still strictly within 60m check-in window)
    // so Test 7 does not collide with Flow 5's earlier showtime on the first seeded room.
    // Sales close at startAt (seat-reservations/service.js), and check-in opens 60m before startAt
    // (booking-tickets/service.js), so every candidate must leave enough buffer for hold + checkout.
    const CHECKOUT_BUFFER_MS = 10 * 60_000;
    const CHECKIN_LEAD_MS = 60 * 60_000;
    const checkInOffsetsMin = [35, 45, 25, 50, 20, 15];
    let createdShowBody = null;
    let overlapAttempts = 0;
    let lastOverlapDetail = '';
    for (const candidateRoom of eligibleRooms) {
      for (const offsetMin of checkInOffsetsMin) {
        const soonStartAt = new Date(
          Math.ceil((Date.now() + offsetMin * 60_000) / 300_000) * 300_000,
        ).toISOString();
        const createdShowRes = await request.post(apiUrl('/manager/showtimes'), {
          headers: { Authorization: `Bearer ${managerToken}` },
          data: {
            movieId: eligibleMovie.id,
            cinemaId: DEMO_HCM_CINEMA_ID,
            roomId: candidateRoom.id,
            format: '2D',
            startAt: soonStartAt,
          },
        });
        if (createdShowRes.status() === 409) {
          let errorBody = null;
          try {
            errorBody = await createdShowRes.json();
          } catch {
            errorBody = null;
          }
          const errorCode = errorBody?.error?.code;
          if (errorCode === 'SHOWTIME_OVERLAP') {
            overlapAttempts += 1;
            lastOverlapDetail = `${soonStartAt} on room ${candidateRoom.id}`;
            continue;
          }
          throw new Error(
            `[FIXTURE_ISOLATION_FAILURE] POST /manager/showtimes returned non-overlap HTTP 409 (code=${errorCode ?? 'UNKNOWN'}, message=${errorBody?.error?.message ?? 'none'}) at ${soonStartAt} on room ${candidateRoom.id}`,
          );
        }
        expect(createdShowRes.status()).toBe(201);
        createdShowBody = await createdShowRes.json();
        break;
      }
      if (createdShowBody) break;
    }

    let checkInShowtimeId = createdShowBody?.data?.id ?? null;
    const fallbackRejections = [];
    if (!checkInShowtimeId) {
      const existingRes = await request.get(
        apiUrl(`/showtimes?cinemaId=${DEMO_HCM_CINEMA_ID}&status=on_sale&pageSize=100`),
      );
      if (existingRes.status() !== 200) {
        fallbackRejections.push(`GET /showtimes returned HTTP ${existingRes.status()}`);
      } else {
        const existingBody = await existingRes.json();
        const nowMs = Date.now();
        const eligibleCandidates = [];
        for (const st of existingBody?.data || []) {
          if (!st?.id || st.status !== 'on_sale' || !st.isBookable) continue;
          const startMs = Date.parse(st?.startAt || '');
          if (Number.isNaN(startMs)) {
            fallbackRejections.push(`${st.id}: invalid startAt`);
            continue;
          }
          const remainingMs = startMs - nowMs;
          if (remainingMs < CHECKOUT_BUFFER_MS || remainingMs > CHECKIN_LEAD_MS) {
            fallbackRejections.push(
              `${st.id}: startAt ${st.startAt} outside [${CHECKOUT_BUFFER_MS / 60_000}m, ${CHECKIN_LEAD_MS / 60_000}m] checkout/check-in window`,
            );
            continue;
          }
          eligibleCandidates.push({ st, remainingMs });
        }
        // Prefer the candidate with the largest remaining checkout buffer inside the 60m check-in window.
        eligibleCandidates.sort((a, b) => b.remainingMs - a.remainingMs);
        for (const { st } of eligibleCandidates) {
          let candidateSeats;
          try {
            candidateSeats = await fetchShowtimeSeats(request, st.id);
          } catch (err) {
            fallbackRejections.push(`${st.id}: GET /seats failed (${err?.message || String(err)})`);
            continue;
          }
          let candidateSeat;
          try {
            candidateSeat = chooseSafeNonOrphanSeat(candidateSeats);
          } catch (err) {
            fallbackRejections.push(`${st.id}: ${err?.message || 'no AVAILABLE non-couple seat'}`);
            continue;
          }
          if (!candidateSeat) {
            fallbackRejections.push(`${st.id}: no AVAILABLE non-couple seat`);
            continue;
          }
          checkInShowtimeId = st.id;
          break;
        }
      }
    }
    if (!checkInShowtimeId) {
      const reasonDetail =
        fallbackRejections.length > 0
          ? fallbackRejections.slice(0, 5).join('; ')
          : 'no eligible on_sale candidates returned';
      throw new Error(
        `[FIXTURE_ISOLATION_FAILURE] Unable to create or reuse a check-in showtime in cinema ${DEMO_HCM_CINEMA_ID}: ${overlapAttempts} room/slot attempts hit 409 SHOWTIME_OVERLAP (last: ${lastOverlapDetail || 'none'}), and no fallback candidate satisfied checkout buffer (>=${CHECKOUT_BUFFER_MS / 60_000}m), check-in lead (<=${CHECKIN_LEAD_MS / 60_000}m), and AVAILABLE single-seat checks (${reasonDetail}). Run Test 7 against a fresh ephemeral DB or dedicated room fixture.`,
      );
    }

    if (createdShowBody) {
      const pubRes = await request.post(apiUrl(`/manager/showtimes/${checkInShowtimeId}/publish`), {
        headers: { Authorization: `Bearer ${managerToken}` },
        data: {},
      });
      expect(pubRes.status()).toBe(200);
    }

    const custCtx = await browser.newContext();
    const staffCtx = await browser.newContext();
    const custPage = await custCtx.newPage();
    const staffPage = await staffCtx.newPage();
    let checkInSeatId;
    let checkInBookingCode = null;
    let ticketCheckedIn = false;
    let scenarioErr = null;
    const cleanupErrs = [];

    try {
      await loginViaUi(custPage, CUSTOMER_EMAIL, CUSTOMER_PASSWORD);
      const seats = await fetchShowtimeSeats(request, checkInShowtimeId);
      const seat = chooseSafeNonOrphanSeat(seats);
      checkInSeatId = seat.seatId;

      await custPage.goto(`${BASE_URL}/showtimes/${checkInShowtimeId}/seats`);
      await seatButtonLocator(custPage, seat.seatCode, SEAT_STATUS_LABEL.AVAILABLE).click();
      await custPage.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await custPage.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await expect(custPage).toHaveURL(/\/checkout$/);
      await custPage.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await custPage
        .getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true })
        .click();
      await expect(custPage.getByText('Đặt vé thành công', { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      });

      checkInBookingCode = new URL(custPage.url()).searchParams.get('bookingCode');
      await custPage.getByRole('link', { name: 'Xem vé', exact: true }).first().click();
      await custPage.locator('a[href^="/tickets/"]').first().click();
      const qrToken = (await custPage.getByTestId('ticket-qr-token').innerText()).trim();
      expect(qrToken.length).toBeGreaterThan(0);

      // Staff check-in succeeds once (2-step: verify -> confirm admission)
      await loginViaUi(staffPage, STAFF_EMAIL, STAFF_PASSWORD);
      await staffPage.goto(`${BASE_URL}/staff/check-ins?showtimeId=${checkInShowtimeId}`);
      await staffPage.fill('[name="qrToken"]', qrToken);
      const [firstVerifyRes] = await Promise.all([
        staffPage.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/staff/check-ins/verify'),
        ),
        staffPage.getByRole('button', { name: 'Kiểm tra vé', exact: true }).click(),
      ]);
      expect(firstVerifyRes.status()).toBe(200);
      await expect(staffPage.getByText(/Vé hợp lệ/i).first()).toBeVisible();

      const [firstCheckInRes] = await Promise.all([
        staffPage.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/staff/check-ins'),
        ),
        staffPage.getByRole('button', { name: 'Xác nhận vào rạp', exact: true }).click(),
      ]);
      expect(firstCheckInRes.status()).toBe(200);
      ticketCheckedIn = true;
      await expect(
        staffPage.getByText('Check-in thành công', { exact: true }).first(),
      ).toBeVisible();

      // Duplicate check-in must be rejected at verify step (HTTP 409) and show alert
      await staffPage.fill('[name="qrToken"]', qrToken);
      const [dupVerifyRes] = await Promise.all([
        staffPage.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/staff/check-ins/verify'),
        ),
        staffPage.getByRole('button', { name: 'Kiểm tra vé', exact: true }).click(),
      ]);
      expect(dupVerifyRes.status()).toBe(409);
      await expect(staffPage.getByRole('alert')).toBeVisible();

      // Attendees table renders checked-in ticket
      await staffPage.goto(`${BASE_URL}/staff/showtimes/${checkInShowtimeId}/attendees`);
      await expect(staffPage.getByLabel('Danh sách khách tham dự suất chiếu')).toBeVisible();
      await expect(staffPage.locator('tbody tr').first()).toBeVisible();
    } catch (err) {
      scenarioErr = err;
    } finally {
      // Only cancel/refund the booking if check-in did NOT succeed; once CHECKED_IN, tickets and
      // their showtime remain immutable audit artifacts on the ephemeral test DB.
      if (checkInBookingCode && !ticketCheckedIn) {
        try {
          const res = await request.post(apiUrl(`/bookings/${checkInBookingCode}/cancel`), {
            headers: { Authorization: `Bearer ${customerToken}` },
            data: {},
          });
          await verifyCancelCleanup(
            request,
            res,
            checkInBookingCode,
            checkInShowtimeId,
            checkInSeatId,
          );
        } catch (err) {
          cleanupErrs.push(err);
        }
      }
      await custCtx.close();
      await staffCtx.close();
    }

    rethrowWithCleanup(scenarioErr, cleanupErrs);
  });

  test('loads scoped PII-masked bookings table on /manager/bookings', async ({ browser }) => {
    test.skip(!MANAGER_EMAIL || !MANAGER_PASSWORD, 'Requires E2E_MANAGER_EMAIL and password');

    const managerCtx = await browser.newContext();
    const managerPage = await managerCtx.newPage();
    try {
      await loginViaUi(managerPage, MANAGER_EMAIL, MANAGER_PASSWORD);
      const [mgrRes] = await Promise.all([
        managerPage.waitForResponse(
          (res) =>
            res.request().method() === 'GET' &&
            new URL(res.url()).pathname.endsWith('/manager/bookings'),
        ),
        managerPage.goto(`${BASE_URL}/manager/bookings`),
      ]);
      expect(mgrRes.status()).toBe(200);
      await expect(
        managerPage.getByRole('heading', { level: 1, name: 'Điều phối đơn đặt vé' }),
      ).toBeVisible();
      await expect(managerPage.getByTestId('ticket-qr-token')).toHaveCount(0);
    } finally {
      await managerCtx.close();
    }
  });

  test('loads PII-masked bookings table on /admin/bookings', async ({ browser }) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Requires E2E_ADMIN_EMAIL and password');

    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    try {
      await loginViaUi(adminPage, ADMIN_EMAIL, ADMIN_PASSWORD);
      const [adminRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) =>
            res.request().method() === 'GET' &&
            new URL(res.url()).pathname.endsWith('/manager/bookings'),
        ),
        adminPage.goto(`${BASE_URL}/admin/bookings`),
      ]);
      expect(adminRes.status()).toBe(200);
      await expect(
        adminPage.getByRole('heading', { level: 1, name: 'Điều phối đơn đặt vé' }),
      ).toBeVisible();
      await expect(adminPage.getByTestId('ticket-qr-token')).toHaveCount(0);
    } finally {
      await adminCtx.close();
    }
  });
});
