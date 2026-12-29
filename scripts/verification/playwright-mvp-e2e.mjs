import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const BASE_URL = process.env.WEB_BASE_URL || 'http://localhost:5173';
const API_BASE = process.env.CORE_API_BASE_URL || 'http://localhost:3001/api/v1';
const MAILPIT_URL = process.env.MAILPIT_BASE_URL || 'http://localhost:8025';
const DEMO_PASSWORD = process.env.CORE_SEED_DEMO_PASSWORD;
const MAX_INITIAL_JS_GZIP_BYTES = 250 * 1024;
const BROWSER_LAUNCH_TIMEOUT_MS = 60_000;
const ELIGIBLE_BOOKING_MOVIE_STATUS = 'now_showing';
const HCM_CENTRAL_CINEMA_ID_FOR_FLOW5 = '30000000-0000-4000-8000-000000000001';
export const FLOW5_CHECKIN_LEAD_MINUTES = 60;
export const FLOW5_DEFAULT_BUFFER_MINUTES = 15;
export const FLOW5_MIN_BOOKING_BUFFER_MINUTES = 15;
export const FLOW5_MAX_START_LEAD_MINUTES = 55;
export const FLOW5_SLOT_STEP_MINUTES = 5;
export const FLOW5_DEFAULT_TARGET_LEAD_MINUTES = 35;
const MINUTE_MS = 60_000;

/**
 * Generates deterministic-format unique identifiers for a single B43 catalog run.
 * Combines UTC timestamp with a random UUID suffix (never Date.now() alone).
 */
export function buildB43RunIdentifiers({ now = new Date(), uuid = randomUUID() } = {}) {
  const stamp = now
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  const shortUuid = String(uuid).replace(/-/g, '').slice(0, 8).toUpperCase();
  const runId = `${stamp}-${shortUuid}`;
  const slugSuffix = `${stamp}-${shortUuid.toLowerCase()}`;
  const releaseDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return {
    runId,
    clusterCode: `CLU-${shortUuid}`,
    clusterName: `B43 Cluster ${runId}`,
    cinemaName: `B43 Cinema ${runId}`,
    roomName: `B43_Room_${runId}`,
    comboName: `B43 Combo ${runId}`,
    genreName: `B43 Genre ${runId}`,
    genreSlug: `b43-genre-${slugSuffix}`,
    movieTitle: `B43 Movie ${runId}`,
    movieSlug: `b43-movie-${slugSuffix}`,
    releaseDate,
    normalPricingName: `B43 Normal 2D ${runId}`,
    vipPricingName: `B43 VIP 2D ${runId}`,
    guestSuccessEmail: `qa-guest-ok-${slugSuffix}@example.test`,
    guestFailureEmail: `qa-guest-fail-${slugSuffix}@example.test`,
  };
}

/**
 * Converts a Date or ISO timestamp into an Asia/Ho_Chi_Minh (UTC+7)
 * `YYYY-MM-DDTHH:mm` string accepted by `<input type="datetime-local">`.
 */
export function formatVietnamLocalDateTimeInput(value) {
  const dt = value instanceof Date ? value : new Date(value);
  assert.ok(!Number.isNaN(dt.getTime()), 'Invalid timestamp for Vietnam local datetime formatting');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
}

/**
 * Builds the canonical Admin pricing-rules readback path for B43 verification.
 * Core mounts createAdminPricingRouter at /api/v1/admin (GET /api/v1/admin/pricing-rules).
 */
export function buildAdminPricingRulesReadbackPath({
  scopeType = 'CINEMA',
  scopeId,
  pageSize = 50,
} = {}) {
  assert.ok(typeof scopeId === 'string' && scopeId.length > 0, 'scopeId is required');
  return `/admin/pricing-rules?scopeType=${encodeURIComponent(scopeType)}&scopeId=${encodeURIComponent(scopeId)}&pageSize=${pageSize}`;
}

export const RUNNER_FLOW_KEYS = [
  'initialBundleNetworkTrace',
  'flow1Tv1AuthAndRbac',
  'flow2Tv2AdminCatalogAndSeatLayout',
  'flow3CustomerBookingPaymentQrMailpitCancelRefund',
  'flow4GuestFailedPaymentAndLookup',
  'flow5ManagerReportsAndStaffCheckIn',
];

export function sanitizeDiagnosticText(value, maxLength = 400) {
  if (value === null || value === undefined) return null;
  let text = String(value).replace(/\s+/g, ' ').trim();
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  text = text.replace(
    /((?:access_?token|refresh_?token|token|password|cookie|authorization)\s*[=:]\s*)[^\s,;'"&)]+/gi,
    '$1[REDACTED]',
  );
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL_REDACTED]');
  if (text.length > maxLength) {
    return `${text.slice(0, maxLength - 3)}...`;
  }
  return text;
}

function sanitizeExpectedActual(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return sanitizeDiagnosticText(value, 120);
}

function sanitizeApiPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  return sanitizeDiagnosticText(
    rawPath
      .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '/:id')
      .replace(/([?&](?:token|accessToken|refreshToken|email|password)=)[^&]+/gi, '$1[REDACTED]'),
    240,
  );
}

/**
 * Builds a sanitized partial-failure summary for stdout capture (playwright-5flows.json)
 * while preserving top-level status='FAIL' so callers never mistake partial output for PASS.
 */
export function buildPartialFailureSummary({
  summary = {},
  error,
  currentFlow = 'unknown',
  currentStage = 'unknown',
  lastApiCall = null,
  partialFlowData = null,
  diagnostics = null,
} = {}) {
  const flows = {};
  const existingFlows = summary?.flows && typeof summary.flows === 'object' ? summary.flows : {};

  for (const key of Object.keys(existingFlows)) {
    flows[key] = existingFlows[key];
  }

  if (currentFlow && currentFlow !== 'unknown') {
    flows[currentFlow] = {
      ...(partialFlowData && typeof partialFlowData === 'object' ? partialFlowData : {}),
      status: 'FAIL',
      stage: sanitizeDiagnosticText(currentStage, 120),
    };
  }

  for (const key of RUNNER_FLOW_KEYS) {
    if (!Object.hasOwn(flows, key)) {
      flows[key] = { status: 'NOT_RUN' };
    }
  }

  const sanitizedLastApi = lastApiCall
    ? {
        method: sanitizeDiagnosticText(lastApiCall.method ?? 'GET', 16),
        path: sanitizeApiPath(lastApiCall.path),
        status: typeof lastApiCall.status === 'number' ? lastApiCall.status : null,
        requestId:
          typeof lastApiCall.requestId === 'string' && lastApiCall.requestId.length > 0
            ? sanitizeDiagnosticText(lastApiCall.requestId, 120)
            : null,
      }
    : null;

  let sanitizedDiagnostics = null;
  if (diagnostics && typeof diagnostics === 'object') {
    const sanitizeList = (list, limit = 15) =>
      Array.isArray(list)
        ? list.slice(-limit).map((item) => sanitizeDiagnosticText(item, 240))
        : [];
    const errorResponses = Array.isArray(diagnostics.httpDiagnostics?.errorResponses)
      ? diagnostics.httpDiagnostics.errorResponses.slice(-20).map((entry) => ({
          method: sanitizeDiagnosticText(entry?.method ?? 'GET', 16),
          path: sanitizeApiPath(entry?.path),
          status: typeof entry?.status === 'number' ? entry.status : null,
          requestId:
            typeof entry?.requestId === 'string' && entry.requestId.length > 0
              ? sanitizeDiagnosticText(entry.requestId, 120)
              : null,
        }))
      : [];
    sanitizedDiagnostics = {
      domState:
        diagnostics.domState && typeof diagnostics.domState === 'object'
          ? {
              sanitizedPathname: sanitizeApiPath(diagnostics.domState.sanitizedPathname),
              visibleHeadings: sanitizeList(diagnostics.domState.visibleHeadings, 10),
              routeBoundaryState: sanitizeDiagnosticText(
                diagnostics.domState.routeBoundaryState ?? 'unknown',
                80,
              ),
              loading: Boolean(diagnostics.domState.loading),
              errorState: Boolean(diagnostics.domState.errorState),
              emptyState: Boolean(diagnostics.domState.emptyState),
            }
          : null,
      pageErrors: sanitizeList(diagnostics.pageErrors, 15),
      consoleErrors: sanitizeList(diagnostics.consoleErrors, 15),
      requestFailed: Array.isArray(diagnostics.requestFailed)
        ? diagnostics.requestFailed.slice(-15).map((entry) => ({
            method: sanitizeDiagnosticText(entry?.method ?? 'GET', 16),
            path: sanitizeApiPath(entry?.path),
            reason: sanitizeDiagnosticText(entry?.reason ?? 'failed', 120),
          }))
        : [],
      httpDiagnostics: {
        totalApiResponses:
          typeof diagnostics.httpDiagnostics?.totalApiResponses === 'number'
            ? diagnostics.httpDiagnostics.totalApiResponses
            : 0,
        rateLimitedCount429:
          typeof diagnostics.httpDiagnostics?.rateLimitedCount429 === 'number'
            ? diagnostics.httpDiagnostics.rateLimitedCount429
            : 0,
        errorResponses,
      },
    };
  }

  return {
    ...summary,
    status: 'FAIL',
    flows,
    failure: {
      flow: sanitizeDiagnosticText(currentFlow, 120),
      stage: sanitizeDiagnosticText(currentStage, 120),
      errorName: sanitizeDiagnosticText(error?.name ?? 'Error', 80),
      errorCode: error?.code ? sanitizeDiagnosticText(error.code, 80) : null,
      message: sanitizeDiagnosticText(error?.message ?? 'Unknown verification error', 400),
      expected: sanitizeExpectedActual(error?.expected),
      actual: sanitizeExpectedActual(error?.actual),
      lastApiCall: sanitizedLastApi,
      ...(sanitizedDiagnostics ? { diagnostics: sanitizedDiagnostics } : {}),
    },
  };
}

/**
 * Case-insensitive check for whether request headers carry an Authorization header.
 * Returns only a boolean so callers never log header values or tokens.
 */
export function hasAuthorizationHeader(headers) {
  if (!headers) return false;
  if (typeof headers.has === 'function') {
    return headers.has('authorization');
  }
  if (Array.isArray(headers)) {
    return headers.some(([key]) => String(key).toLowerCase() === 'authorization');
  }
  return Object.keys(headers).some((key) => String(key).toLowerCase() === 'authorization');
}

/**
 * Returns the static execution plan for `--dry-run-plan` without making network calls.
 */
export function buildRunnerExecutionPlan() {
  return {
    status: 'DRY_RUN_PLAN',
    flowClassification: 'ACTUAL_5_BUSINESS_FLOWS',
    b47RuntimeAutomation: 'NOT_PROVEN_BY_RUNNER_WAITING_OWNER',
    flows: {
      initialBundleNetworkTrace: 'Cold load / initial JS/CSS gzip check (<= 250 KB JS)',
      flow1Tv1AuthAndRbac:
        'Guard redirect -> register -> Mailpit verify -> login -> reload -> role deny',
      flow2Tv2AdminCatalogAndSeatLayout: {
        mode: 'B43_ADMIN_CREATED_CHAIN_NO_SEEDED_SUBSTITUTION',
        steps: [
          'POST /api/v1/admin/cinema-clusters (201) + readback',
          'POST /api/v1/admin/cinemas (201) + reload link check',
          'Admin combo lifecycle ACTIVE -> INACTIVE -> ACTIVE (preserved)',
          'POST /api/v1/admin/cinemas/:cinemaId/rooms (201) + 4x6 -> 5x6 + VIP E01 - A06 = 24 seats + reload',
          'POST /api/v1/admin/pricing-rules (201) CINEMA-scoped 2D NORMAL + VIP + readback',
          'POST /api/v1/admin/genres (201) + readback',
          'POST /api/v1/admin/movies (201) now_showing + public readback',
          '/admin/showtimes create draft + publish + GET on_sale verification',
          'Public /movies & /movies/:movieId discovery verification',
          'Public /showtimes/:showtimeId/seats SeatMap 24 seatIds match check',
        ],
        downstreamShowtimeConsumers: ['flow3', 'flow4.guestSuccess', 'flow4.guestFailure'],
      },
      flow3CustomerBookingPaymentQrMailpitCancelRefund:
        'Authenticated Customer control on B43-created future showtime',
      flow4GuestPaymentAndLookup: {
        guestSuccess:
          'B46 unauthenticated Hold -> Checkout -> Mock SUCCEEDED -> Core CONFIRMED + ticket -> Mailpit metadata -> fresh context lookup/reload + wrong-email negative (403/404) + matching-email QR visible (no token logged); webhookTransportTrace=NOT_INDEPENDENTLY_PROVEN_BY_BROWSER_API; guestCancelRefund=NOT_RUN_OPTIONAL',
        guestFailure:
          'Existing Guest Mock FAILED -> seat AVAILABLE -> /bookings lookup preserved intact',
      },
      flow5ManagerReportsAndStaffCheckIn:
        'Manager showtimes/reports + Staff check-in 200 & duplicate 409 using separate seeded HCM-CENTRAL check-in fixture',
    },
  };
}

/**
 * Resolves Playwright browser launch options without silently falling back when
 * an explicit executable path is misconfigured.
 */
export function resolveBrowserLaunchOptions(env = process.env, { fsExists = existsSync } = {}) {
  const explicitPath = env.CHROME_EXECUTABLE_PATH?.trim();
  if (explicitPath) {
    if (!fsExists(explicitPath)) {
      throw new Error(`Configured CHROME_EXECUTABLE_PATH does not exist: ${explicitPath}`);
    }
    return {
      mode: 'explicit-executable',
      launchOpts: {
        headless: true,
        timeout: BROWSER_LAUNCH_TIMEOUT_MS,
        executablePath: explicitPath,
      },
    };
  }
  if (env.PLAYWRIGHT_USE_BUNDLED_CHROMIUM === '1') {
    return {
      mode: 'bundled-chromium',
      launchOpts: {
        headless: true,
        timeout: BROWSER_LAUNCH_TIMEOUT_MS,
      },
    };
  }
  return {
    mode: 'system-chrome-channel',
    launchOpts: {
      headless: true,
      timeout: BROWSER_LAUNCH_TIMEOUT_MS,
      channel: 'chrome',
    },
  };
}

/**
 * Deterministically picks an eligible `now_showing` movie from Core catalog/showtimes
 * without relying on array ordering (`data[0]`).
 */
export function selectEligibleBookingMovie({ movies, showtimes = [] } = {}) {
  assert.ok(Array.isArray(movies), 'Core /movies response data must be an array');
  const eligible = movies
    .filter(
      (movie) =>
        movie &&
        typeof movie.id === 'string' &&
        movie.id.length > 0 &&
        movie.status === ELIGIBLE_BOOKING_MOVIE_STATUS,
    )
    .sort((a, b) => a.id.localeCompare(b.id, 'en'));

  if (eligible.length === 0) {
    throw new Error(
      `No eligible movie with exact status "${ELIGIBLE_BOOKING_MOVIE_STATUS}" available in Core catalog`,
    );
  }

  const bookableShowtimeMovieIds = new Set(
    (Array.isArray(showtimes) ? showtimes : [])
      .filter(
        (showtime) =>
          showtime &&
          typeof showtime.movieId === 'string' &&
          showtime.status === 'on_sale' &&
          showtime.isBookable === true,
      )
      .map((showtime) => showtime.movieId),
  );

  return eligible.find((movie) => bookableShowtimeMovieIds.has(movie.id)) ?? eligible[0];
}

/**
 * Strict check matching Core SHOWTIME_OVERLAP error contract.
 * Never swallows other HTTP 409 conflicts (e.g. SEAT_CODE_CONFLICT, SHOWTIME_NOT_SELLABLE).
 */
export function isShowtimeOverlapError(status, payload) {
  return status === 409 && payload?.error?.code === 'SHOWTIME_OVERLAP';
}

/**
 * Selects an eligible `now_showing` movie for Flow 5 deterministically.
 * Prefers shortest valid positive durationMinutes (minimizing room occupancy window),
 * then movies with a bookable `on_sale` showtime, then ascending ID tie-break.
 */
export function selectFlow5Movie({ movies, showtimes = [] } = {}) {
  assert.ok(Array.isArray(movies), 'Core /movies response data must be an array');
  const bookableShowtimeMovieIds = new Set(
    (Array.isArray(showtimes) ? showtimes : [])
      .filter(
        (showtime) =>
          showtime &&
          typeof showtime.movieId === 'string' &&
          showtime.status === 'on_sale' &&
          showtime.isBookable === true,
      )
      .map((showtime) => showtime.movieId),
  );

  const eligible = movies.filter(
    (movie) =>
      movie &&
      typeof movie.id === 'string' &&
      movie.id.length > 0 &&
      movie.status === ELIGIBLE_BOOKING_MOVIE_STATUS,
  );
  if (eligible.length === 0) {
    throw new Error(
      `No eligible movie with exact status "${ELIGIBLE_BOOKING_MOVIE_STATUS}" available for Flow 5`,
    );
  }

  eligible.sort((a, b) => {
    const durA =
      Number.isInteger(a.durationMinutes) && a.durationMinutes > 0
        ? a.durationMinutes
        : Number.MAX_SAFE_INTEGER;
    const durB =
      Number.isInteger(b.durationMinutes) && b.durationMinutes > 0
        ? b.durationMinutes
        : Number.MAX_SAFE_INTEGER;
    if (durA !== durB) return durA - durB;
    const hasBookableA = bookableShowtimeMovieIds.has(a.id) ? 0 : 1;
    const hasBookableB = bookableShowtimeMovieIds.has(b.id) ? 0 : 1;
    if (hasBookableA !== hasBookableB) return hasBookableA - hasBookableB;
    return a.id.localeCompare(b.id, 'en');
  });

  return eligible[0];
}

/**
 * Builds an isolated 2D room and 4-seat single-row non-orphan layout specification
 * for Flow 5 check-in verification under HCM-CENTRAL (zero seeded showtimes).
 */
export function buildFlow5RoomSpec({ now = new Date(), uuid = randomUUID() } = {}) {
  const dt = now instanceof Date ? now : new Date(now);
  assert.ok(!Number.isNaN(dt.getTime()), 'Invalid timestamp for Flow 5 room spec');
  const stamp = dt
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  const shortUuid = String(uuid).replace(/-/g, '').slice(0, 8).toUpperCase();
  const roomName = `E2E_F5_Room_${stamp}_${shortUuid}`;
  const seats = [1, 2, 3, 4].map((seatNumber, idx) => ({
    seatCode: `A0${seatNumber}`,
    rowLabel: 'A',
    seatNumber,
    displayOrder: idx,
    positionX: idx,
    positionY: 0,
    seatTypeCode: 'NORMAL',
    seatGroupId: null,
    status: 'ACTIVE',
  }));
  return {
    room: {
      name: roomName,
      screenType: '2D',
      supportedFormats: ['2D'],
      totalRows: 1,
      totalCols: 4,
      status: 'ACTIVE',
    },
    seatLayout: {
      totalRows: 1,
      totalCols: 4,
      seats,
    },
  };
}

function roundUpToStepMs(timestampMs, stepMinutes = FLOW5_SLOT_STEP_MINUTES) {
  const stepMs = stepMinutes * MINUTE_MS;
  return Math.ceil(timestampMs / stepMs) * stepMs;
}

/**
 * Computes a UTC ISO startAt strictly inside the check-in lead window
 * [startAt - 60m, endAt] while retaining enough booking lead time for checkout.
 * Uses pure UTC epoch arithmetic so UTC and UTC+7 day rollovers behave identically.
 */
export function computeFlow5StartAt({
  now = new Date(),
  leadMinutes = FLOW5_DEFAULT_TARGET_LEAD_MINUTES,
  minLeadMinutes = FLOW5_MIN_BOOKING_BUFFER_MINUTES,
  maxLeadMinutes = FLOW5_MAX_START_LEAD_MINUTES,
  stepMinutes = FLOW5_SLOT_STEP_MINUTES,
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  assert.ok(Number.isFinite(nowMs), 'Invalid timestamp for computeFlow5StartAt');
  assert.ok(
    minLeadMinutes >= 1 && maxLeadMinutes >= minLeadMinutes,
    'Invalid Flow 5 lead minute bounds',
  );
  const clampedLead = Math.min(Math.max(leadMinutes, minLeadMinutes), maxLeadMinutes);
  let candidateMs = roundUpToStepMs(nowMs + clampedLead * MINUTE_MS, stepMinutes);
  const maxAllowedMs = nowMs + maxLeadMinutes * MINUTE_MS;
  if (candidateMs > maxAllowedMs) {
    candidateMs = Math.floor(maxAllowedMs / (stepMinutes * MINUTE_MS)) * (stepMinutes * MINUTE_MS);
  }
  const minAllowedMs = nowMs + minLeadMinutes * MINUTE_MS;
  assert.ok(
    candidateMs >= minAllowedMs && candidateMs <= maxAllowedMs,
    'Unable to compute Flow 5 startAt within safe check-in and booking bounds',
  );
  return new Date(candidateMs).toISOString();
}

function resolveOccupiedWindowMs(showtime, fallbackDurationMinutes = 120, bufferMinutes = 15) {
  const startMs = Date.parse(showtime?.startAt);
  if (!Number.isFinite(startMs)) return null;
  const occMs = showtime?.occupiedUntilAt ? Date.parse(showtime.occupiedUntilAt) : NaN;
  if (Number.isFinite(occMs) && occMs > startMs) {
    return { startMs, occupiedUntilMs: occMs };
  }
  const endMs = showtime?.endAt ? Date.parse(showtime.endAt) : NaN;
  if (Number.isFinite(endMs) && endMs > startMs) {
    return { startMs, occupiedUntilMs: endMs + bufferMinutes * MINUTE_MS };
  }
  return {
    startMs,
    occupiedUntilMs: startMs + (fallbackDurationMinutes + bufferMinutes) * MINUTE_MS,
  };
}

/**
 * Pure deterministic slot planner for Flow 5 fallback scheduling.
 * Filters out inactive/non-2D/reserved rooms, computes conflict-free slots against
 * live room occupancy (including bufferMinutes), and orders candidates closest to
 * targetLeadMinutes within [minLeadMinutes, maxLeadMinutes].
 */
export function computeCandidateFlow5Slots({
  now = new Date(),
  rooms = [],
  existingShowtimes = [],
  durationMinutes = 120,
  bufferMinutes = FLOW5_DEFAULT_BUFFER_MINUTES,
  minLeadMinutes = FLOW5_MIN_BOOKING_BUFFER_MINUTES,
  maxLeadMinutes = FLOW5_MAX_START_LEAD_MINUTES,
  targetLeadMinutes = FLOW5_DEFAULT_TARGET_LEAD_MINUTES,
  stepMinutes = FLOW5_SLOT_STEP_MINUTES,
  reservedRoomIds = [],
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  assert.ok(Number.isFinite(nowMs), 'Invalid timestamp for computeCandidateFlow5Slots');
  assert.ok(
    Number.isInteger(durationMinutes) && durationMinutes > 0,
    'durationMinutes must be a positive integer',
  );
  const reservedSet = new Set(reservedRoomIds);
  const activeRooms = (Array.isArray(rooms) ? rooms : []).filter(
    (room) =>
      room &&
      typeof room.id === 'string' &&
      room.id.length > 0 &&
      !reservedSet.has(room.id) &&
      room.status === 'ACTIVE' &&
      Array.isArray(room.supportedFormats) &&
      room.supportedFormats.includes('2D'),
  );

  const occupancyByRoom = new Map();
  for (const st of Array.isArray(existingShowtimes) ? existingShowtimes : []) {
    if (!st || typeof st.roomId !== 'string') continue;
    const win = resolveOccupiedWindowMs(st, durationMinutes, bufferMinutes);
    if (!win) continue;
    const list = occupancyByRoom.get(st.roomId) ?? [];
    list.push(win);
    occupancyByRoom.set(st.roomId, list);
  }

  const firstStartMs = roundUpToStepMs(nowMs + minLeadMinutes * MINUTE_MS, stepMinutes);
  const maxStartMs = nowMs + maxLeadMinutes * MINUTE_MS;
  const candidateStarts = [];
  for (let ms = firstStartMs; ms <= maxStartMs; ms += stepMinutes * MINUTE_MS) {
    candidateStarts.push(ms);
  }

  const targetMs = nowMs + targetLeadMinutes * MINUTE_MS;
  const candidates = [];
  for (const room of activeRooms) {
    const roomWindows = occupancyByRoom.get(room.id) ?? [];
    for (const startMs of candidateStarts) {
      const occupiedUntilMs = startMs + (durationMinutes + bufferMinutes) * MINUTE_MS;
      const overlaps = roomWindows.some(
        (existing) => startMs < existing.occupiedUntilMs && occupiedUntilMs > existing.startMs,
      );
      if (overlaps) continue;
      candidates.push({
        roomId: room.id,
        roomName: room.name ?? null,
        startAt: new Date(startMs).toISOString(),
        occupiedUntilAt: new Date(occupiedUntilMs).toISOString(),
        leadMinutes: Number(((startMs - nowMs) / MINUTE_MS).toFixed(2)),
        roomScheduleCount: roomWindows.length,
        distanceFromTargetMs: Math.abs(startMs - targetMs),
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.roomScheduleCount !== b.roomScheduleCount) {
      return a.roomScheduleCount - b.roomScheduleCount;
    }
    if (a.distanceFromTargetMs !== b.distanceFromTargetMs) {
      return a.distanceFromTargetMs - b.distanceFromTargetMs;
    }
    const timeCmp = a.startAt.localeCompare(b.startAt, 'en');
    if (timeCmp !== 0) return timeCmp;
    return a.roomId.localeCompare(b.roomId, 'en');
  });

  return candidates;
}

/**
 * Fetches all pages deterministically for a paginated Core API list endpoint.
 */
export async function fetchAllPaginatedPages(fetchPage, { pageSize = 100, maxPages = 20 } = {}) {
  const items = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await fetchPage({ page, pageSize });
    assert.equal(res.status, 200, `Paginated fetch failed on page ${page}: HTTP ${res.status}`);
    const pageItems = Array.isArray(res.payload?.data) ? res.payload.data : [];
    items.push(...pageItems);
    const totalPages = res.payload?.meta?.totalPages;
    const totalItems = res.payload?.meta?.totalItems;
    if (typeof totalPages === 'number' && page >= totalPages) break;
    if (typeof totalItems === 'number' && items.length >= totalItems) break;
    if (pageItems.length < pageSize) break;
  }
  return items;
}

/**
 * Selects a strictly safe reusable on_sale showtime inside the Flow 5 check-in window
 * that has at least one valid non-orphan single AVAILABLE seat.
 */
export function findReusableFlow5Showtime({
  showtimes = [],
  seatsByShowtimeId = new Map(),
  now = new Date(),
  minLeadMinutes = FLOW5_MIN_BOOKING_BUFFER_MINUTES,
  maxLeadMinutes = FLOW5_MAX_START_LEAD_MINUTES,
  targetLeadMinutes = FLOW5_DEFAULT_TARGET_LEAD_MINUTES,
  reservedShowtimeIds = [],
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  assert.ok(Number.isFinite(nowMs), 'Invalid timestamp for findReusableFlow5Showtime');
  const reservedSet = new Set(reservedShowtimeIds);
  const minLeadMs = minLeadMinutes * MINUTE_MS;
  const maxLeadMs = maxLeadMinutes * MINUTE_MS;
  const targetLeadMs = targetLeadMinutes * MINUTE_MS;

  const eligible = [];
  for (const st of Array.isArray(showtimes) ? showtimes : []) {
    if (!st || typeof st.id !== 'string' || reservedSet.has(st.id)) continue;
    if (st.status !== 'on_sale' || st.isBookable === false) continue;
    const startMs = Date.parse(st.startAt);
    if (!Number.isFinite(startMs)) continue;
    const leadMs = startMs - nowMs;
    if (leadMs < minLeadMs || leadMs > maxLeadMs) continue;
    const seats =
      seatsByShowtimeId instanceof Map ? seatsByShowtimeId.get(st.id) : seatsByShowtimeId?.[st.id];
    if (!Array.isArray(seats) || seats.length === 0) continue;
    if (!hasStrictSafeSingleSeat(seats, { nowMs })) continue;
    eligible.push({
      showtime: st,
      distanceFromTargetMs: Math.abs(leadMs - targetLeadMs),
    });
  }

  eligible.sort((a, b) => {
    if (a.distanceFromTargetMs !== b.distanceFromTargetMs) {
      return a.distanceFromTargetMs - b.distanceFromTargetMs;
    }
    return a.showtime.id.localeCompare(b.showtime.id, 'en');
  });

  return eligible.length > 0 ? eligible[0].showtime : null;
}

/**
 * Orchestrates deterministic Flow 5 check-in showtime provisioning:
 * 1. Primary (Priority A): Creates a dedicated ephemeral 2D room under HCM-CENTRAL with
 *    4 contiguous ACTIVE NORMAL seats (zero seeded showtimes, zero time-of-day overlap),
 *    then creates and publishes a fresh showtime via Manager API.
 * 2. Fallback (Priority B/C, when dedicatedRoomEnabled=false): Scans live paginated room
 *    schedules, computes conflict-free candidate slots, retries strictly on
 *    HTTP 409 SHOWTIME_OVERLAP, then falls back to safe reusable open-window showtimes.
 */
export async function createOrSelectFlow5CheckInShowtime({
  apiJsonFn,
  adminToken = null,
  managerToken,
  cinemaId = HCM_CENTRAL_CINEMA_ID_FOR_FLOW5,
  movie,
  now = () => new Date(),
  uuid = randomUUID,
  dedicatedRoomEnabled = true,
  reservedRoomIds = [],
  reservedShowtimeIds = [],
  bufferMinutes = FLOW5_DEFAULT_BUFFER_MINUTES,
  minLeadMinutes = FLOW5_MIN_BOOKING_BUFFER_MINUTES,
  maxLeadMinutes = FLOW5_MAX_START_LEAD_MINUTES,
} = {}) {
  assert.equal(typeof apiJsonFn, 'function', 'apiJsonFn is required');
  assert.ok(managerToken, 'managerToken is required for Flow 5 fixture setup');
  assert.ok(movie?.id, 'Eligible movie is required for Flow 5 fixture setup');

  const durationMinutes =
    Number.isInteger(movie.durationMinutes) && movie.durationMinutes > 0
      ? movie.durationMinutes
      : 120;
  let overlapRetries = 0;

  if (dedicatedRoomEnabled) {
    assert.ok(adminToken, 'adminToken is required to provision dedicated Flow 5 room');
    const spec = buildFlow5RoomSpec({ now: now(), uuid: uuid() });
    const createdRoom = await apiJsonFn(`/admin/cinemas/${encodeURIComponent(cinemaId)}/rooms`, {
      method: 'POST',
      token: adminToken,
      body: spec.room,
    });
    assert.equal(
      createdRoom.status,
      201,
      `Create dedicated Flow 5 room failed: HTTP ${createdRoom.status} ${sanitizeDiagnosticText(JSON.stringify(createdRoom.payload?.error ?? {}), 200)}`,
    );
    const roomId = createdRoom.payload?.data?.id;
    assert.ok(roomId, 'Missing roomId from dedicated Flow 5 room creation');

    const replacedSeats = await apiJsonFn(`/admin/rooms/${encodeURIComponent(roomId)}/seats`, {
      method: 'PUT',
      token: adminToken,
      body: spec.seatLayout,
    });
    assert.equal(
      replacedSeats.status,
      200,
      `Save dedicated Flow 5 room seats failed: HTTP ${replacedSeats.status} ${sanitizeDiagnosticText(JSON.stringify(replacedSeats.payload?.error ?? {}), 200)}`,
    );

    const startAt = computeFlow5StartAt({
      now: now(),
      leadMinutes: FLOW5_DEFAULT_TARGET_LEAD_MINUTES,
      minLeadMinutes,
      maxLeadMinutes,
    });
    const createdShowtime = await apiJsonFn('/manager/showtimes', {
      method: 'POST',
      token: managerToken,
      body: {
        movieId: movie.id,
        cinemaId,
        roomId,
        format: '2D',
        startAt,
      },
    });
    assert.equal(
      createdShowtime.status,
      201,
      `Create Flow 5 check-in showtime in dedicated room failed: HTTP ${createdShowtime.status} ${sanitizeDiagnosticText(JSON.stringify(createdShowtime.payload?.error ?? {}), 200)}`,
    );
    const showtimeId = createdShowtime.payload?.data?.id;
    assert.ok(showtimeId, 'Missing showtimeId from POST /manager/showtimes');

    const published = await apiJsonFn(
      `/manager/showtimes/${encodeURIComponent(showtimeId)}/publish`,
      {
        method: 'POST',
        token: managerToken,
        body: {},
      },
    );
    assert.equal(
      published.status,
      200,
      `Publish Flow 5 check-in showtime failed: HTTP ${published.status} ${sanitizeDiagnosticText(JSON.stringify(published.payload?.error ?? {}), 200)}`,
    );

    const seatsRes = await apiJsonFn(`/showtimes/${encodeURIComponent(showtimeId)}/seats`);
    assert.equal(seatsRes.status, 200, `Read Flow 5 seats failed: HTTP ${seatsRes.status}`);
    const seats = seatsRes.payload?.data?.seatMap?.seats || [];
    assert.ok(
      hasStrictSafeSingleSeat(seats, { nowMs: now().getTime() }),
      'Dedicated Flow 5 showtime has no strict non-orphan single AVAILABLE seat',
    );

    return {
      showtime: published.payload?.data ?? createdShowtime.payload.data,
      fixtureSource: 'dedicated_room',
      roomId,
      roomName: spec.room.name,
      movieId: movie.id,
      durationMinutes,
      overlapRetries: 0,
    };
  }

  // Fallback path: Priority B deterministic slot planning + Priority C safe reuse.
  const rooms = await fetchAllPaginatedPages(({ page, pageSize }) =>
    apiJsonFn(
      `/manager/cinemas/${encodeURIComponent(cinemaId)}/rooms?page=${page}&pageSize=${pageSize}`,
      { token: managerToken },
    ),
  );
  const existingShowtimes = await fetchAllPaginatedPages(({ page, pageSize }) =>
    apiJsonFn(
      `/manager/showtimes?cinemaId=${encodeURIComponent(cinemaId)}&page=${page}&pageSize=${pageSize}`,
      { token: managerToken },
    ),
  );

  const slots = computeCandidateFlow5Slots({
    now: now(),
    rooms,
    existingShowtimes,
    durationMinutes,
    bufferMinutes,
    minLeadMinutes,
    maxLeadMinutes,
    reservedRoomIds,
  });

  let lastOverlapError = null;
  for (const slot of slots) {
    const created = await apiJsonFn('/manager/showtimes', {
      method: 'POST',
      token: managerToken,
      body: {
        movieId: movie.id,
        cinemaId,
        roomId: slot.roomId,
        format: '2D',
        startAt: slot.startAt,
      },
    });
    if (isShowtimeOverlapError(created.status, created.payload)) {
      overlapRetries += 1;
      lastOverlapError = created.payload?.error?.code ?? 'SHOWTIME_OVERLAP';
      continue;
    }
    assert.equal(
      created.status,
      201,
      `Create Flow 5 check-in showtime failed: HTTP ${created.status} ${sanitizeDiagnosticText(JSON.stringify(created.payload?.error ?? {}), 200)}`,
    );
    const showtimeId = created.payload?.data?.id;
    assert.ok(showtimeId, 'Missing showtimeId from POST /manager/showtimes');
    const published = await apiJsonFn(
      `/manager/showtimes/${encodeURIComponent(showtimeId)}/publish`,
      {
        method: 'POST',
        token: managerToken,
        body: {},
      },
    );
    assert.equal(
      published.status,
      200,
      `Publish Flow 5 check-in showtime failed: HTTP ${published.status} ${sanitizeDiagnosticText(JSON.stringify(published.payload?.error ?? {}), 200)}`,
    );
    const seatsRes = await apiJsonFn(`/showtimes/${encodeURIComponent(showtimeId)}/seats`);
    assert.equal(seatsRes.status, 200, `Read Flow 5 seats failed: HTTP ${seatsRes.status}`);
    const seats = seatsRes.payload?.data?.seatMap?.seats || [];
    assert.ok(
      hasStrictSafeSingleSeat(seats, { nowMs: now().getTime() }),
      'Scheduled Flow 5 showtime has no strict non-orphan single AVAILABLE seat',
    );
    return {
      showtime: published.payload?.data ?? created.payload.data,
      fixtureSource: 'scheduled_slot',
      roomId: slot.roomId,
      roomName: slot.roomName,
      movieId: movie.id,
      durationMinutes,
      overlapRetries,
    };
  }

  // Priority C: reuse an existing open-window on_sale showtime with strict non-orphan seat.
  const openShowtimes = existingShowtimes.filter(
    (st) => st?.status === 'on_sale' && st?.isBookable !== false,
  );
  const seatsByShowtimeId = new Map();
  const nowMs = now().getTime();
  for (const st of openShowtimes) {
    const startMs = Date.parse(st?.startAt);
    if (!Number.isFinite(startMs)) continue;
    const leadMs = startMs - nowMs;
    if (leadMs < minLeadMinutes * MINUTE_MS || leadMs > maxLeadMinutes * MINUTE_MS) continue;
    const seatsRes = await apiJsonFn(`/showtimes/${encodeURIComponent(st.id)}/seats`);
    if (seatsRes.status === 200) {
      seatsByShowtimeId.set(st.id, seatsRes.payload?.data?.seatMap?.seats || []);
    }
  }
  const reusable = findReusableFlow5Showtime({
    showtimes: openShowtimes,
    seatsByShowtimeId,
    now: now(),
    minLeadMinutes,
    maxLeadMinutes,
    reservedShowtimeIds,
  });
  if (reusable) {
    return {
      showtime: reusable,
      fixtureSource: 'existing_open_window',
      roomId: reusable.roomId ?? null,
      roomName: null,
      movieId: reusable.movieId ?? movie.id,
      durationMinutes,
      overlapRetries,
    };
  }

  assert.fail(
    `No conflict-free Flow 5 slot or reusable open-window showtime available (rooms=${rooms.length}, candidateSlots=${slots.length}, overlapRetries=${overlapRetries}, lastOverlap=${lastOverlapError ?? 'none'})`,
  );
}

async function loadPlaywright() {
  const overridePath = process.env.PLAYWRIGHT_PACKAGE_PATH;
  if (overridePath) {
    const spec =
      overridePath.endsWith('.js') || overridePath.endsWith('.mjs')
        ? pathToFileURL(overridePath).href
        : overridePath;
    return import(spec);
  }
  try {
    return await import('playwright');
  } catch (err) {
    throw new Error(
      'Unable to import "playwright". Run with `npx --yes --package=playwright node scripts/verification/playwright-mvp-e2e.mjs` or set PLAYWRIGHT_PACKAGE_PATH=/path/to/playwright/index.mjs.',
      { cause: err },
    );
  }
}

function normalizePath(urlString) {
  const parsed = new URL(urlString);
  return parsed.pathname.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '/:id');
}

let lastApiCall = null;

async function apiJson(path, { method = 'GET', token = null, body = null } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Origin: BASE_URL,
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await res.json().catch(() => ({}));
  const requestId = res.headers?.get?.('x-request-id') ?? payload?.meta?.requestId ?? null;
  lastApiCall = {
    method,
    path: sanitizeApiPath(path),
    status: res.status,
    requestId,
  };
  return { status: res.status, payload, requestId };
}

async function loginApi(email, password) {
  const { status, payload } = await apiJson('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(status, 200, `API login failed for ${email}: HTTP ${status}`);
  return payload.data.accessToken;
}

async function pollMailpitForMessage(recipientEmail, matcher, timeoutMs = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const listRes = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=30`);
    if (listRes.ok) {
      const box = await listRes.json();
      const hits = (box.messages || []).filter((m) =>
        (m.To || []).some(
          (to) => String(to.Address).toLowerCase() === recipientEmail.toLowerCase(),
        ),
      );
      for (const msg of hits) {
        const msgRes = await fetch(`${MAILPIT_URL}/api/v1/message/${msg.ID}`);
        if (msgRes.ok) {
          const full = await msgRes.json();
          const matched = matcher(full);
          if (matched) return { message: full, matched };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for Mailpit email to ${recipientEmail}`);
}

function resolveOrphanRowKey(seat) {
  if (typeof seat?.rowLabel === 'string' && seat.rowLabel.trim().length > 0) {
    return seat.rowLabel.trim();
  }
  if (Number.isInteger(seat?.positionY)) {
    return `y:${seat.positionY}`;
  }
  return null;
}

function resolveOrphanColCoord(seat) {
  if (Number.isInteger(seat?.positionX)) return seat.positionX;
  if (Number.isInteger(seat?.seatNumber)) return seat.seatNumber;
  return null;
}

function isUnexpiredHoldSeat(seat, nowMs) {
  if (seat?.status !== 'HELD') return false;
  if (seat.holdExpiresAt === null || seat.holdExpiresAt === undefined) return true;
  const expMs = Date.parse(seat.holdExpiresAt);
  return !Number.isFinite(expMs) || expMs > nowMs;
}

function wouldCreateOrphanSeat(seats, candidateSeatId, nowMs = Date.now()) {
  const byRow = new Map();
  for (const s of seats) {
    const key = resolveOrphanRowKey(s);
    if (!key) continue;
    const list = byRow.get(key) ?? [];
    list.push(s);
    byRow.set(key, list);
  }
  for (const row of byRow.values()) {
    const sorted = [...row].sort((a, b) => {
      const colA = resolveOrphanColCoord(a) ?? 0;
      const colB = resolveOrphanColCoord(b) ?? 0;
      if (colA !== colB) return colA - colB;
      return (a.seatNumber ?? 0) - (b.seatNumber ?? 0);
    });
    const blocks = [];
    let current = [];
    let prevCol = null;
    for (const seat of sorted) {
      if (!seat || seat.physicalStatus !== 'ACTIVE' || seat.status === 'BLOCKED') {
        if (current.length > 0) blocks.push(current);
        current = [];
        prevCol = null;
        continue;
      }
      const col = resolveOrphanColCoord(seat);
      if (current.length > 0 && prevCol !== null && col !== null && col - prevCol > 1) {
        blocks.push(current);
        current = [];
      }
      current.push(seat);
      prevCol = col;
    }
    if (current.length > 0) blocks.push(current);

    for (const block of blocks) {
      if (block.length < 3 || !block.some((s) => s.seatId === candidateSeatId)) continue;
      const occupied = block.map(
        (s) =>
          s.seatId === candidateSeatId || s.status === 'BOOKED' || isUnexpiredHoldSeat(s, nowMs),
      );
      for (let i = 1; i < block.length - 1; i += 1) {
        if (occupied[i]) continue;
        if (!occupied[i - 1] || !occupied[i + 1]) continue;
        if (block[i - 1].seatId === candidateSeatId || block[i + 1].seatId === candidateSeatId) {
          return true;
        }
      }
    }
  }
  return false;
}

export function chooseSafeNonOrphanSeat(seats, { nowMs = Date.now() } = {}) {
  assert.ok(Array.isArray(seats), 'seats must be an array');
  const byRow = new Map();
  for (const s of seats) {
    const key = resolveOrphanRowKey(s);
    if (!key) continue;
    const list = byRow.get(key) ?? [];
    list.push(s);
    byRow.set(key, list);
  }
  const candidates = [];
  for (const row of byRow.values()) {
    const sorted = [...row].sort((a, b) => {
      const colA = resolveOrphanColCoord(a) ?? 0;
      const colB = resolveOrphanColCoord(b) ?? 0;
      if (colA !== colB) return colA - colB;
      return (a.seatNumber ?? 0) - (b.seatNumber ?? 0);
    });
    for (let i = 0; i < sorted.length; i += 1) {
      const seat = sorted[i];
      if (
        !seat ||
        seat.status !== 'AVAILABLE' ||
        seat.seatType === 'COUPLE' ||
        seat.physicalStatus !== 'ACTIVE'
      ) {
        continue;
      }
      if (wouldCreateOrphanSeat(seats, seat.seatId, nowMs)) {
        continue;
      }
      const isEdge = i === 0 || i === sorted.length - 1;
      candidates.push({
        seat,
        score: isEdge ? 0 : 1,
      });
    }
  }
  candidates.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return String(a.seat.seatCode ?? a.seat.seatId ?? '').localeCompare(
      String(b.seat.seatCode ?? b.seat.seatId ?? ''),
      'en',
    );
  });
  assert.ok(candidates.length > 0, 'No safe non-orphan single AVAILABLE seat found on showtime');
  return candidates[0].seat;
}

export function hasStrictSafeSingleSeat(seats, options = {}) {
  try {
    chooseSafeNonOrphanSeat(seats, options);
    return true;
  } catch {
    return false;
  }
}

async function openFreshContext(browser, onApiEvent = null) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const events = [];
  const pageErrors = [];
  const consoleErrors = [];
  const requestFailed = [];
  page.on('pageerror', (err) => pageErrors.push(sanitizeDiagnosticText(err.message, 240)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(sanitizeDiagnosticText(msg.text(), 240));
    }
  });
  page.on('requestfailed', (req) => {
    try {
      const u = new URL(req.url());
      requestFailed.push({
        method: req.method(),
        path: sanitizeApiPath(u.pathname),
        reason: sanitizeDiagnosticText(req.failure()?.errorText || 'request_failed', 120),
      });
    } catch {
      requestFailed.push({
        method: req.method(),
        path: null,
        reason: sanitizeDiagnosticText(req.failure()?.errorText || 'request_failed', 120),
      });
    }
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (url.pathname.startsWith('/api/') && res.request().method() !== 'OPTIONS') {
      const reqHeaders = res.request().headers();
      const resHeaders = res.headers();
      const event = {
        status: res.status(),
        method: res.request().method(),
        path: normalizePath(res.url()),
        hasAuthHeader: hasAuthorizationHeader(reqHeaders),
        requestId: resHeaders['x-request-id'] || null,
      };
      events.push(event);
      if (typeof onApiEvent === 'function') {
        onApiEvent(event);
      }
    }
  });
  return { context, page, events, pageErrors, consoleErrors, requestFailed };
}

async function collectFailureDiagnostics(activeCtx) {
  if (!activeCtx) return null;
  let domState = null;
  try {
    if (activeCtx.page && !activeCtx.page.isClosed()) {
      domState = await activeCtx.page.evaluate(() => {
        const headingEls = Array.from(document.querySelectorAll('h1, h2, h3')).filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        const visibleHeadings = headingEls
          .slice(0, 10)
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        const bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ');
        const hasAlert = Boolean(document.querySelector('[role="alert"]'));
        const hasBusy =
          Boolean(document.querySelector('[aria-busy="true"]')) || /Đang tải/.test(bodyText);
        const hasErrorBoundary = /Đã xảy ra lỗi|Không thể tải trang|ErrorBoundary/i.test(bodyText);
        const hasEmptyState = /Không tìm thấy|Chưa có dữ liệu|Không có kết quả/i.test(bodyText);
        return {
          sanitizedPathname: window.location.pathname,
          visibleHeadings,
          routeBoundaryState: hasErrorBoundary
            ? 'error-boundary'
            : hasAlert
              ? 'alert-visible'
              : 'normal',
          loading: hasBusy,
          errorState: hasAlert || hasErrorBoundary,
          emptyState: hasEmptyState,
        };
      });
    }
  } catch {
    domState = null;
  }
  const events = Array.isArray(activeCtx.events) ? activeCtx.events : [];
  return {
    domState,
    pageErrors: activeCtx.pageErrors ?? [],
    consoleErrors: activeCtx.consoleErrors ?? [],
    requestFailed: activeCtx.requestFailed ?? [],
    httpDiagnostics: {
      totalApiResponses: events.length,
      rateLimitedCount429: events.filter((e) => e.status === 429).length,
      errorResponses: events.filter((e) => e.status >= 400).slice(-20),
    },
  };
}

async function navigateAdminSidebar(page, linkLabel, expectedPathname) {
  const sidebar = page.locator('aside.cine-sidebar').first();
  if ((await sidebar.count()) > 0) {
    await sidebar.hover().catch(() => {});
  }
  const nav = page.getByRole('navigation', { name: /Điều hướng điều hành|Menu chính/ });
  const byHref = nav.locator(`a[href="${expectedPathname}"]`).first();
  if ((await byHref.count()) > 0) {
    await byHref.click();
  } else {
    await nav.getByRole('link', { name: linkLabel, exact: true }).click();
  }
  await page.waitForURL((u) => u.pathname === expectedPathname);
  await page.waitForLoadState('networkidle');
  // Move off the expanded sidebar so it no longer covers left-aligned form actions.
  await page.getByRole('main').hover();
}

async function uiLogin(page, email, password) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.locator('form:has(#login-email) button[type="submit"]').click();
  await page.waitForURL((u) => u.pathname !== '/login');
}

async function clickDialogButton(page, name) {
  const dialog = page.locator('dialog[open], [role="dialog"]').first();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name, exact: true }).click();
}

function readSourceCheckpoint() {
  const git = (args) => {
    try {
      return execFileSync('git', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  };
  return {
    gitHead: git(['rev-parse', 'HEAD']) || process.env.GITHUB_SHA || 'unknown',
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']) || process.env.GITHUB_REF_NAME || 'unknown',
  };
}

async function run() {
  if (process.argv.includes('--dry-run-plan')) {
    console.log(JSON.stringify(buildRunnerExecutionPlan(), null, 2));
    return;
  }
  if (!DEMO_PASSWORD) {
    throw new Error(
      'CORE_SEED_DEMO_PASSWORD environment variable is required to run Playwright E2E',
    );
  }
  const { chromium } = await loadPlaywright();
  const { mode: browserMode, launchOpts } = resolveBrowserLaunchOptions(process.env);

  const readyRes = await fetch(`${API_BASE.replace(/\/api\/v1$/, '')}/ready`).catch(() => null);
  let browser;
  try {
    browser = await chromium.launch(launchOpts);
  } catch (err) {
    throw new Error(
      `Failed to launch Playwright browser in mode "${browserMode}" (${launchOpts.executablePath || launchOpts.channel || 'bundled chromium'}): ${err.message}`,
      { cause: err },
    );
  }
  const summary = {
    status: 'RUNNING',
    flowClassification: 'ACTUAL_5_BUSINESS_FLOWS',
    timestamp: new Date().toISOString(),
    sourceCheckpoint: readSourceCheckpoint(),
    runtimeManifest: {
      webUrl: BASE_URL,
      apiBase: API_BASE,
      mailpitUrl: MAILPIT_URL,
      coreReadyHttpStatus: readyRes?.status ?? null,
      browserLaunchMode: browserMode,
    },
    chromeVersion: browser.version(),
    flows: {},
  };

  let currentFlow = 'initialBundleNetworkTrace';
  let currentStage = 'startup';
  let activePartialFlowData = null;
  let activeBrowserCtx = null;
  let totalBrowserApiResponses = 0;
  let totalRateLimit429Count = 0;
  let totalAuthRefreshRequests = 0;
  const openTrackedContext = async () => {
    const ctx = await openFreshContext(browser, (ev) => {
      totalBrowserApiResponses += 1;
      if (ev.status === 429) totalRateLimit429Count += 1;
      if (ev.method === 'POST' && ev.path === '/api/v1/auth/refresh') {
        totalAuthRefreshRequests += 1;
      }
    });
    activeBrowserCtx = ctx;
    return ctx;
  };
  const closeTrackedContext = async (ctx) => {
    await ctx.context.close();
    if (activeBrowserCtx === ctx) {
      activeBrowserCtx = null;
    }
  };
  lastApiCall = null;

  try {
    // -------------------------------------------------------------------------
    // STEP 0: Trace ALL initial network assets downloaded on cold load of `/`
    // -------------------------------------------------------------------------
    currentFlow = 'initialBundleNetworkTrace';
    currentStage = 'cold-load-home';
    {
      const tracked = await openTrackedContext();
      const { page, pageErrors } = tracked;
      const assetRequests = [];
      const assetPromises = [];
      page.on('response', (res) => {
        const u = new URL(res.url());
        if (u.origin === new URL(BASE_URL).origin && /\.(js|css)(\?|$)/.test(u.pathname)) {
          assetPromises.push(
            (async () => {
              try {
                const buf = await res.body();
                assetRequests.push({
                  path: u.pathname,
                  ext: u.pathname.endsWith('.css') ? 'css' : 'js',
                  status: res.status(),
                  rawBytes: buf.length,
                  gzipBytes: gzipSync(buf).length,
                });
              } catch {
                // ignore preflight/cancelled
              }
            })(),
          );
        }
      });
      await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
      await Promise.allSettled(assetPromises);
      const jsFiles = assetRequests.filter((a) => a.ext === 'js');
      const cssFiles = assetRequests.filter((a) => a.ext === 'css');
      const totalInitialJsGzipBytes = jsFiles.reduce((acc, a) => acc + a.gzipBytes, 0);
      const totalInitialCssGzipBytes = cssFiles.reduce((acc, a) => acc + a.gzipBytes, 0);
      assert.ok(jsFiles.length >= 2, `Expected >=2 initial JS files, saw ${jsFiles.length}`);
      assert.ok(
        totalInitialJsGzipBytes <= MAX_INITIAL_JS_GZIP_BYTES,
        `Total initial JS ${totalInitialJsGzipBytes} B exceeds ${MAX_INITIAL_JS_GZIP_BYTES} B`,
      );
      assert.equal(pageErrors.length, 0, `Page errors on /: ${pageErrors.join('; ')}`);
      summary.flows.initialBundleNetworkTrace = {
        status: 'PASS',
        jsFiles,
        cssFiles,
        totalInitialJsGzipBytes,
        totalInitialJsGzipKb: Number((totalInitialJsGzipBytes / 1024).toFixed(2)),
        totalInitialCssGzipBytes,
        within250KbLimit: true,
      };
      await closeTrackedContext(tracked);
    }

    // -------------------------------------------------------------------------
    // FLOW 1: TV1 Auth & RBAC (Guard redirect + Register -> Mailpit -> Login -> Reload -> Role deny)
    // -------------------------------------------------------------------------
    currentFlow = 'flow1Tv1AuthAndRbac';
    currentStage = 'guard-redirect-and-register';
    {
      const tracked = await openTrackedContext();
      const { page, events, pageErrors } = tracked;
      await page.goto(`${BASE_URL}/admin/cinemas`, { waitUntil: 'networkidle' });
      await page.waitForURL('**/login*');

      const email = `qa-e2e-${Date.now()}@example.test`;
      const password = `QaE2e!${randomUUID().slice(0, 12)}`;
      await page.goto(`${BASE_URL}/register`, { waitUntil: 'networkidle' });
      await page.fill('#register-name', 'E2E Runner Customer');
      await page.fill('#register-email', email);
      await page.fill('#register-password', password);
      const confirmPasswordField = page.locator('#register-confirm-password');
      if ((await confirmPasswordField.count()) > 0) {
        await confirmPasswordField.fill(password);
      }
      await page.getByRole('button', { name: 'Đăng ký' }).first().click();
      await page.getByText('Kiểm tra email', { exact: true }).first().waitFor();

      const { matched: verifyUrl } = await pollMailpitForMessage(email, (msg) => {
        const text = String(msg.Text || '') + ' ' + String(msg.HTML || '');
        const normalized = text.replace(/=\r?\n/g, '').replaceAll('=3D', '=');
        return normalized.match(/http:\/\/localhost:\d+\/verify-email\?token=[\w.-]+/)?.[0] || null;
      });
      await page.goto(verifyUrl, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !location.search.includes('token='));

      await uiLogin(page, email, password);
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/users/me/bookings') && r.status() === 200),
        page.goto(`${BASE_URL}/account/bookings`, { waitUntil: 'networkidle' }),
      ]);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: 'Lịch sử đặt vé', exact: true }).waitFor();

      const mark = events.length;
      await page.goto(`${BASE_URL}/manager/reports`, { waitUntil: 'networkidle' });
      assert.equal(
        events.slice(mark).some((e) => e.path.includes('/reports/') && e.status === 200),
        false,
        'Customer must not receive 200 from /reports/*',
      );
      assert.equal(pageErrors.length, 0);
      summary.flows.flow1Tv1AuthAndRbac = {
        status: 'PASS',
        syntheticAccountVerified: true,
        sessionReloaded: true,
      };
      await closeTrackedContext(tracked);
    }

    // -------------------------------------------------------------------------
    // FLOW 2 (B43): Admin Catalog from scratch (no seeded entity substitution)
    // Cluster -> Cinema -> Combos (preserved) -> Room -> Seat Layout (4x6 -> 5x6 + VIP E01 - A06 = 24)
    // -> Cinema-scoped 2D Pricing (NORMAL + VIP) -> Genre -> now_showing Movie
    // -> /admin/showtimes Create Draft & Publish -> Public Discovery -> SeatMap
    // -------------------------------------------------------------------------
    const b43Ids = buildB43RunIdentifiers();
    const futureStartAt = new Date(Date.now() + 48 * 3600 * 1000);
    const futureStartLocal = formatVietnamLocalDateTimeInput(futureStartAt);
    const b43Trace = {
      runId: b43Ids.runId,
      seededEntitySubstituted: false,
      clusterId: null,
      cinemaId: null,
      roomId: null,
      seatIds: [],
      pricingRuleIds: { normal: null, vip: null },
      genreId: null,
      movieId: null,
      showtimeId: null,
      requests: {},
    };
    const recordTraceReq = (label, status, payload) => {
      b43Trace.requests[label] = {
        status,
        requestId: payload?.meta?.requestId ?? null,
      };
    };
    currentFlow = 'flow2Tv2AdminCatalogAndSeatLayout';
    currentStage = 'b43-admin-cluster-cinema';
    activePartialFlowData = () => ({ b43CatalogTrace: b43Trace });
    let showtimeFuture;

    {
      const tracked = await openTrackedContext();
      const { page, events, pageErrors, consoleErrors, requestFailed } = tracked;
      await uiLogin(page, 'admin@example.test', DEMO_PASSWORD);

      // Step 1 & 2: Enter Backoffice /admin/cinemas, create Cluster and Cinema + reload link verification
      await page.goto(`${BASE_URL}/admin/cinemas`, { waitUntil: 'networkidle' });
      await page.getByRole('tab', { name: 'Cụm rạp' }).click();
      await page.getByRole('button', { name: 'Thêm cụm rạp', exact: true }).click();
      const clusterDialog = page.getByRole('dialog');
      await clusterDialog.getByLabel('Mã cụm').fill(b43Ids.clusterCode);
      await clusterDialog.getByLabel('Tên cụm rạp').fill(b43Ids.clusterName);
      await clusterDialog.getByLabel('Địa chỉ cụm').fill('1 B43 Test Street, Ho Chi Minh City');
      const [clusterRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().includes('/admin/cinema-clusters'),
        ),
        clusterDialog.getByRole('button', { name: 'Tạo cụm rạp', exact: true }).click(),
      ]);
      assert.equal(clusterRes.status(), 201, 'Create cluster must return HTTP 201');
      const clusterPayload = await clusterRes.json();
      b43Trace.clusterId = clusterPayload.data?.id;
      assert.ok(b43Trace.clusterId, 'Missing clusterId from POST /admin/cinema-clusters');
      recordTraceReq('createCluster', clusterRes.status(), clusterPayload);
      await page.locator('tr', { hasText: b43Ids.clusterCode }).waitFor({ state: 'visible' });

      const adminToken = await loginApi('admin@example.test', DEMO_PASSWORD);
      const clustersRead = await apiJson('/admin/cinema-clusters?pageSize=100', {
        token: adminToken,
      });
      assert.equal(clustersRead.status, 200);
      assert.ok(
        (clustersRead.payload.data || []).some(
          (cl) => cl.id === b43Trace.clusterId && cl.code === b43Ids.clusterCode,
        ),
        'Created cluster not found in GET /admin/cinema-clusters readback',
      );
      recordTraceReq('readClusters', clustersRead.status, clustersRead.payload);

      await page.getByRole('tab', { name: 'Rạp chiếu' }).click();
      await page.getByRole('button', { name: 'Thêm rạp chiếu', exact: true }).click();
      const cinemaDialog = page.getByRole('dialog');
      const dialogClusterSelect = cinemaDialog.getByLabel('Cụm rạp', { exact: true });
      await dialogClusterSelect
        .locator(`option[value="${b43Trace.clusterId}"]`)
        .waitFor({ state: 'attached' });
      await dialogClusterSelect.selectOption(b43Trace.clusterId);
      await cinemaDialog.getByLabel('Tên rạp').fill(b43Ids.cinemaName);
      await cinemaDialog.getByLabel('Địa chỉ rạp').fill('2 B43 Cinema Ave, Ho Chi Minh City');
      await cinemaDialog.getByLabel('Số điện thoại').fill('02812345678');
      const [cinemaRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().endsWith('/admin/cinemas'),
        ),
        cinemaDialog.getByRole('button', { name: 'Tạo rạp chiếu', exact: true }).click(),
      ]);
      assert.equal(cinemaRes.status(), 201, 'Create cinema must return HTTP 201');
      const cinemaPayload = await cinemaRes.json();
      b43Trace.cinemaId = cinemaPayload.data?.id;
      assert.ok(b43Trace.cinemaId, 'Missing cinemaId from POST /admin/cinemas');
      assert.equal(cinemaPayload.data?.clusterId, b43Trace.clusterId);
      recordTraceReq('createCinema', cinemaRes.status(), cinemaPayload);

      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('tr', { hasText: b43Ids.cinemaName }).waitFor({ state: 'visible' });
      const cinemasRead = await apiJson('/admin/cinemas?pageSize=100', { token: adminToken });
      assert.equal(cinemasRead.status, 200);
      assert.ok(
        (cinemasRead.payload.data || []).some(
          (c) => c.id === b43Trace.cinemaId && c.clusterId === b43Trace.clusterId,
        ),
        'Created cinema not linked to clusterId on readback',
      );
      recordTraceReq('readCinemas', cinemasRead.status, cinemasRead.payload);

      // Preserved existing combo lifecycle assertions
      currentStage = 'b43-combo-lifecycle';
      await navigateAdminSidebar(page, 'Combo', '/admin/combos');
      await page.getByRole('button', { name: '+ Tạo combo', exact: true }).first().click();
      await page.fill('#combo-name', b43Ids.comboName);
      await page.fill('#combo-price', '65000');
      await page.fill('#combo-desc', 'Automated E2E verification combo');
      await page.getByRole('button', { name: 'Lưu combo', exact: true }).click();
      const comboRow = page.locator('tr', { hasText: b43Ids.comboName });
      await comboRow.waitFor({ state: 'visible' });
      await comboRow.getByRole('button', { name: 'Ngừng bán', exact: true }).click();
      await clickDialogButton(page, 'Ngừng bán');
      await page.getByLabel('Lọc combo theo trạng thái', { exact: true }).selectOption('INACTIVE');
      await page.locator('tr', { hasText: b43Ids.comboName }).waitFor({ state: 'visible' });
      await page
        .locator('tr', { hasText: b43Ids.comboName })
        .getByRole('button', { name: 'Mở bán' })
        .click();
      await clickDialogButton(page, 'Mở bán');
      await page.getByLabel('Lọc combo theo trạng thái', { exact: true }).selectOption('ACTIVE');
      await page.locator('tr', { hasText: b43Ids.comboName }).waitFor({ state: 'visible' });

      // Step 3: Create Room under B43 cinemaId + Seat Layout (4x6 -> 5x6 + VIP E01 - A06 = 24 seats)
      currentStage = 'b43-room-seat-layout';
      await navigateAdminSidebar(page, 'Phòng chiếu', '/admin/rooms');
      const cinemaSelect = page.getByLabel('Chọn rạp chiếu', { exact: true });
      await cinemaSelect
        .locator(`option[value="${b43Trace.cinemaId}"]`)
        .waitFor({ state: 'attached' });
      await cinemaSelect.selectOption(b43Trace.cinemaId);
      await page
        .locator('button[aria-haspopup="dialog"]')
        .filter({ hasText: 'Thêm phòng chiếu' })
        .click();
      await page.fill('#room-name', b43Ids.roomName);
      await page.locator('#room-screen-type').selectOption('2D');
      const [roomRes] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().includes(`/admin/cinemas/${b43Trace.cinemaId}/rooms`),
        ),
        page.getByRole('button', { name: 'Tạo phòng chiếu', exact: true }).click(),
      ]);
      assert.equal(roomRes.status(), 201, 'Create room must return HTTP 201');
      const roomPayload = await roomRes.json();
      b43Trace.roomId = roomPayload.data?.id;
      assert.ok(b43Trace.roomId, 'Missing roomId from POST /rooms');
      recordTraceReq('createRoom', roomRes.status(), roomPayload);

      // Creating a room opens its seat designer automatically.
      const designer = page.getByRole('dialog', { name: `Sơ đồ ghế · ${b43Ids.roomName}` });
      await designer.getByRole('button', { name: 'Tạo lưới mẫu 4×6', exact: true }).click();

      const [put1] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/seats')),
        page.getByRole('button', { name: 'Lưu sơ đồ ghế', exact: true }).click(),
      ]);
      assert.equal(put1.status(), 200);
      await page.getByText('Đã lưu sơ đồ ghế thành công.').waitFor();

      await page.fill('#seat-layout-rows', '5');
      await page.fill('#seat-layout-columns', '6');
      await page.getByRole('button', { name: 'Áp dụng kích thước', exact: true }).click();
      await page.getByRole('button', { name: 'Ghế thường', exact: true }).click();
      await page.getByRole('button', { name: 'Ô trống hàng 5, cột 1', exact: true }).click();
      await page.getByRole('button', { name: 'Ghế VIP', exact: true }).click();
      await page.getByRole('button', { name: 'Ghế E01 - NORMAL - ACTIVE' }).click();
      const [put2] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'PUT' && r.url().includes('/seats') && r.status() === 200,
        ),
        page.getByRole('button', { name: 'Lưu sơ đồ ghế', exact: true }).click(),
      ]);
      assert.equal(put2.status(), 200);
      await page.getByText('Đã lưu sơ đồ ghế thành công.').waitFor();

      await page.getByRole('button', { name: 'Lối đi', exact: true }).click();
      await page.getByRole('button', { name: 'Ghế A06 - NORMAL - ACTIVE' }).click();
      const [put3] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'PUT' && r.url().includes('/seats') && r.status() === 200,
        ),
        page.getByRole('button', { name: 'Lưu sơ đồ ghế', exact: true }).click(),
      ]);
      assert.equal(put3.status(), 200);
      recordTraceReq('saveSeatLayoutFinal', put3.status(), await put3.json().catch(() => ({})));
      await page.getByText('Đã lưu sơ đồ ghế thành công.').waitFor();

      await page.reload({ waitUntil: 'networkidle' });
      const reloadedSelect = page.getByLabel('Chọn rạp chiếu', { exact: true });
      await reloadedSelect
        .locator(`option[value="${b43Trace.cinemaId}"]`)
        .waitFor({ state: 'attached' });
      await reloadedSelect.selectOption(b43Trace.cinemaId);
      await page
        .locator('tr', { hasText: b43Ids.roomName })
        .getByRole('button', { name: 'Sơ đồ ghế', exact: true })
        .click();
      await page.getByText(/5 hàng × 6 cột \(24 ghế\)/).waitFor();
      await designer.getByRole('button', { name: 'Đóng', exact: true }).click();

      const roomSeatsRead = await apiJson(`/rooms/${b43Trace.roomId}/seats`, { token: adminToken });
      assert.equal(roomSeatsRead.status, 200);
      const savedSeats = roomSeatsRead.payload.data?.seats || [];
      assert.equal(savedSeats.length, 24, `Expected 24 persisted seats, saw ${savedSeats.length}`);
      b43Trace.seatIds = savedSeats.map((s) => s.id).sort();
      recordTraceReq('readRoomSeats', roomSeatsRead.status, roomSeatsRead.payload);

      // Step 4: Create CINEMA-scoped 2D pricing rules for BOTH NORMAL and VIP seat types
      currentStage = 'b43-pricing-rules';
      await navigateAdminSidebar(page, 'Giá vé', '/admin/pricing');
      const createCinemaPricingRule = async ({ name, seatTypeCode, priceVnd, traceKey }) => {
        await page.getByRole('button', { name: 'Thêm quy tắc', exact: true }).click();
        const priceDialog = page.getByRole('dialog', { name: 'Thêm quy tắc giá' });
        await priceDialog.getByLabel('Tên quy tắc').fill(name);
        await priceDialog.getByLabel('Phạm vi', { exact: true }).selectOption('CINEMA');
        const cinemaTarget = priceDialog.getByLabel('Rạp áp dụng', { exact: true });
        await cinemaTarget
          .locator(`option[value="${b43Trace.cinemaId}"]`)
          .waitFor({ state: 'attached' });
        await cinemaTarget.selectOption(b43Trace.cinemaId);
        await priceDialog.getByLabel('Loại ghế', { exact: true }).selectOption(seatTypeCode);
        await priceDialog.getByLabel('Định dạng', { exact: true }).selectOption('2D');
        await priceDialog.getByLabel('Giá mỗi ghế (VND)').fill(String(priceVnd));
        await priceDialog.getByText('Nâng cao', { exact: true }).click();
        await priceDialog.getByLabel('Độ ưu tiên').fill('100');
        const [priceRes] = await Promise.all([
          page.waitForResponse(
            (r) => r.request().method() === 'POST' && r.url().includes('/admin/pricing-rules'),
          ),
          priceDialog.getByRole('button', { name: 'Thêm quy tắc', exact: true }).click(),
        ]);
        assert.equal(priceRes.status(), 201, `Create ${seatTypeCode} pricing rule failed`);
        const pricePayload = await priceRes.json();
        assert.equal(pricePayload.data?.scopeType, 'CINEMA');
        assert.equal(pricePayload.data?.scopeId, b43Trace.cinemaId);
        assert.equal(pricePayload.data?.priceVnd, priceVnd);
        recordTraceReq(traceKey, priceRes.status(), pricePayload);
        return pricePayload.data.id;
      };
      b43Trace.pricingRuleIds.normal = await createCinemaPricingRule({
        name: b43Ids.normalPricingName,
        seatTypeCode: 'NORMAL',
        priceVnd: 90000,
        traceKey: 'createPricingNormal',
      });
      b43Trace.pricingRuleIds.vip = await createCinemaPricingRule({
        name: b43Ids.vipPricingName,
        seatTypeCode: 'VIP',
        priceVnd: 130000,
        traceKey: 'createPricingVip',
      });
      currentStage = 'b43-readback-pricing-rules';
      const pricingRead = await apiJson(
        buildAdminPricingRulesReadbackPath({
          scopeType: 'CINEMA',
          scopeId: b43Trace.cinemaId,
          pageSize: 50,
        }),
        { token: adminToken },
      );
      assert.equal(pricingRead.status, 200);
      const readRuleIds = new Set((pricingRead.payload.data || []).map((r) => r.id));
      assert.ok(readRuleIds.has(b43Trace.pricingRuleIds.normal));
      assert.ok(readRuleIds.has(b43Trace.pricingRuleIds.vip));
      recordTraceReq('readPricingRules', pricingRead.status, pricingRead.payload);

      // Step 5: Create Genre and public now_showing Movie linked to genreId
      currentStage = 'b43-genre-movie';
      await navigateAdminSidebar(page, 'Thể loại', '/admin/genres');
      await page.getByRole('button', { name: 'Thêm thể loại', exact: true }).click();
      const createGenreDialog = page.getByRole('dialog', {
        name: 'Thêm thể loại mới',
        exact: true,
      });
      // Set the explicit slug before the name field's blur handler can generate one.
      await createGenreDialog.getByLabel('Slug', { exact: true }).fill(b43Ids.genreSlug);
      await createGenreDialog.getByLabel('Tên thể loại', { exact: true }).fill(b43Ids.genreName);
      const [genreRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().includes('/admin/genres'),
        ),
        createGenreDialog.getByRole('button', { name: 'Tạo thể loại', exact: true }).click(),
      ]);
      assert.equal(genreRes.status(), 201, 'Create genre must return HTTP 201');
      const genrePayload = await genreRes.json();
      b43Trace.genreId = genrePayload.data?.id;
      assert.ok(b43Trace.genreId, 'Missing genreId from POST /admin/genres');
      recordTraceReq('createGenre', genreRes.status(), genrePayload);

      const genresRead = await apiJson('/genres?pageSize=100');
      assert.equal(genresRead.status, 200);
      assert.ok((genresRead.payload.data || []).some((g) => g.id === b43Trace.genreId));
      recordTraceReq('readGenres', genresRead.status, genresRead.payload);

      await navigateAdminSidebar(page, 'Phim', '/admin/movies');
      await page.getByRole('button', { name: 'Thêm phim mới', exact: true }).click();
      const createMovieForm = page.locator('form', {
        has: page.getByRole('heading', { name: 'Thêm phim mới', exact: true }),
      });
      await createMovieForm
        .getByRole('textbox', { name: 'Tên phim', exact: true })
        .fill(b43Ids.movieTitle);
      await createMovieForm.locator('summary').filter({ hasText: 'Slug' }).click();
      await createMovieForm
        .getByRole('textbox', { name: 'Slug', exact: true })
        .fill(b43Ids.movieSlug);
      await createMovieForm
        .getByRole('spinbutton', { name: 'Thời lượng (phút)', exact: true })
        .fill('105');
      await createMovieForm.getByRole('combobox', { name: 'Trạng thái', exact: true }).click();
      await createMovieForm.getByRole('option', { name: 'Đang chiếu', exact: true }).click();
      await createMovieForm
        .getByLabel('Ngày khởi chiếu', { exact: true })
        .fill(b43Ids.releaseDate.split('-').reverse().join('/'));
      await createMovieForm.getByRole('combobox', { name: 'Thể loại' }).fill(b43Ids.genreName);
      await createMovieForm.getByRole('option', { name: b43Ids.genreName, exact: true }).click();
      const [movieRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().includes('/admin/movies'),
        ),
        page
          .getByRole('dialog', { name: 'Thêm phim mới', exact: true })
          .getByRole('button', { name: 'Tạo phim', exact: true })
          .click(),
      ]);
      assert.equal(movieRes.status(), 201, 'Create movie must return HTTP 201');
      const moviePayload = await movieRes.json();
      b43Trace.movieId = moviePayload.data?.id;
      assert.ok(b43Trace.movieId, 'Missing movieId from POST /admin/movies');
      recordTraceReq('createMovie', movieRes.status(), moviePayload);

      const publicMovieRead = await apiJson(`/movies/${b43Trace.movieId}`);
      assert.equal(publicMovieRead.status, 200);
      assert.equal(publicMovieRead.payload.data?.id, b43Trace.movieId);
      assert.equal(publicMovieRead.payload.data?.status, 'now_showing');
      assert.ok(
        (publicMovieRead.payload.data?.genres || []).some((g) => g.id === b43Trace.genreId),
        'Public movie detail must reference created genreId',
      );
      recordTraceReq('readPublicMovie', publicMovieRead.status, publicMovieRead.payload);

      // Step 6: Create & publish future showtime via /admin/showtimes UI
      currentStage = 'b43-showtime-publish-discovery';
      await navigateAdminSidebar(page, 'Suất chiếu', '/admin/showtimes');
      await page.getByRole('button', { name: 'Thêm suất chiếu', exact: true }).click();
      const createShowtimeForm = page.locator('form', {
        has: page.getByRole('heading', { name: 'Tạo suất chiếu nháp mới', exact: true }),
      });
      const movieSelect = createShowtimeForm.getByLabel('Phim', { exact: true });
      await movieSelect
        .locator(`option[value="${b43Trace.movieId}"]`)
        .waitFor({ state: 'attached' });
      await movieSelect.selectOption(b43Trace.movieId);

      const showtimeCinemaSelect = createShowtimeForm.getByLabel('Rạp chiếu', { exact: true });
      await showtimeCinemaSelect
        .locator(`option[value="${b43Trace.cinemaId}"]`)
        .waitFor({ state: 'attached' });
      await showtimeCinemaSelect.selectOption(b43Trace.cinemaId);

      const showtimeRoomSelect = createShowtimeForm.getByLabel('Phòng chiếu', { exact: true });
      await showtimeRoomSelect
        .locator(`option[value="${b43Trace.roomId}"]`)
        .waitFor({ state: 'attached' });
      await showtimeRoomSelect.selectOption(b43Trace.roomId);

      await createShowtimeForm.getByLabel('Định dạng', { exact: true }).selectOption('2D');
      await createShowtimeForm
        .getByLabel('Giờ bắt đầu (UTC+7)', { exact: true })
        .fill(futureStartLocal);

      const [createShowRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().endsWith('/manager/showtimes'),
        ),
        createShowtimeForm.getByRole('button', { name: 'Tạo suất nháp', exact: true }).click(),
      ]);
      assert.equal(createShowRes.status(), 201, 'Create showtime draft must return HTTP 201');
      const createShowPayload = await createShowRes.json();
      b43Trace.showtimeId = createShowPayload.data?.id;
      assert.ok(b43Trace.showtimeId, 'Missing showtimeId from POST /manager/showtimes');
      assert.equal(createShowPayload.data?.status, 'draft');
      recordTraceReq('createShowtimeDraft', createShowRes.status(), createShowPayload);

      await page.getByRole('button', { name: 'Danh sách', exact: true }).click();
      await page.getByLabel('Lọc theo rạp', { exact: true }).selectOption(b43Trace.cinemaId);
      await page.getByLabel('Lọc theo ngày', { exact: true }).fill(futureStartLocal.slice(0, 10));
      const showtimeRow = page.locator('tr', { hasText: b43Ids.movieTitle });
      await showtimeRow.waitFor({ state: 'visible' });
      await showtimeRow.getByRole('button', { name: 'Mở bán', exact: true }).click();
      const [publishRes] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().includes(`/manager/showtimes/${b43Trace.showtimeId}/publish`),
        ),
        clickDialogButton(page, 'Xác nhận mở bán'),
      ]);
      assert.equal(publishRes.status(), 200, 'Publish showtime must return HTTP 200');
      recordTraceReq('publishShowtime', publishRes.status(), await publishRes.json());

      const showtimeRead = await apiJson(`/manager/showtimes/${b43Trace.showtimeId}`, {
        token: adminToken,
      });
      assert.equal(showtimeRead.status, 200);
      assert.equal(showtimeRead.payload.data?.status, 'on_sale');
      assert.equal(showtimeRead.payload.data?.cinemaId, b43Trace.cinemaId);
      assert.equal(showtimeRead.payload.data?.roomId, b43Trace.roomId);
      assert.equal(showtimeRead.payload.data?.movieId, b43Trace.movieId);
      recordTraceReq('readManagerShowtime', showtimeRead.status, showtimeRead.payload);
      showtimeFuture = showtimeRead.payload.data;

      // Step 7: Public discovery verification (/movies, /movies/:movieId, public showtimes API)
      await page.goto(`${BASE_URL}/movies`, { waitUntil: 'networkidle' });
      await page.goto(`${BASE_URL}/movies/${b43Trace.movieId}`, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { level: 1, name: b43Ids.movieTitle, exact: true }).waitFor();
      const publicShowtimesRead = await apiJson(`/movies/${b43Trace.movieId}/showtimes`);
      assert.equal(publicShowtimesRead.status, 200);
      const matchedPublicShowtime = (publicShowtimesRead.payload.data || []).find(
        (s) => s.id === b43Trace.showtimeId,
      );
      assert.ok(matchedPublicShowtime, 'Published B43 showtime missing from public discovery');
      assert.equal(matchedPublicShowtime.status, 'on_sale');
      assert.equal(matchedPublicShowtime.isBookable, true);
      recordTraceReq(
        'readPublicShowtimes',
        publicShowtimesRead.status,
        publicShowtimesRead.payload,
      );

      // Step 8: Public SeatMap verification matches exact 24 saved seatIds
      await page.goto(`${BASE_URL}/showtimes/${b43Trace.showtimeId}/seats`, {
        waitUntil: 'networkidle',
      });
      const showtimeSeatsRead = await apiJson(`/showtimes/${b43Trace.showtimeId}/seats`);
      assert.equal(showtimeSeatsRead.status, 200);
      const mapSeats = showtimeSeatsRead.payload.data?.seatMap?.seats || [];
      assert.equal(mapSeats.length, 24, `Expected 24 SeatMap seats, saw ${mapSeats.length}`);
      const mapSeatIds = mapSeats.map((s) => s.seatId).sort();
      assert.deepEqual(mapSeatIds, b43Trace.seatIds, 'SeatMap seatIds must match saved layout');
      recordTraceReq('readShowtimeSeats', showtimeSeatsRead.status, showtimeSeatsRead.payload);

      assert.equal(pageErrors.length, 0);
      summary.flows.flow2Tv2AdminCatalogAndSeatLayout = {
        status: 'PASS',
        comboLifecycle: 'PASS',
        persistedSeatCountAfterReload: 24,
        browserApiResponseCount: events.length,
        rateLimited429Count: events.filter((e) => e.status === 429).length,
        consoleErrorCount: consoleErrors.length,
        requestFailedCount: requestFailed.length,
        b43CatalogTrace: b43Trace,
      };
      activePartialFlowData = null;
      await closeTrackedContext(tracked);
    }

    // -------------------------------------------------------------------------
    // FLOW 3: Customer Hold -> Checkout -> Mock Payment SUCCEEDED -> Ticket QR -> Mailpit -> Cancel & Refund
    // -------------------------------------------------------------------------
    currentFlow = 'flow3CustomerBookingPaymentQrMailpitCancelRefund';
    currentStage = 'customer-booking-payment-qr-refund';
    {
      const tracked = await openTrackedContext();
      const { page, pageErrors } = tracked;
      await uiLogin(page, 'demo@example.test', DEMO_PASSWORD);

      const seatsData = (await apiJson(`/showtimes/${showtimeFuture.id}/seats`)).payload.data
        .seatMap.seats;
      const safeSeat = chooseSafeNonOrphanSeat(seatsData);

      await page.goto(`${BASE_URL}/showtimes/${showtimeFuture.id}/seats`, {
        waitUntil: 'networkidle',
      });
      await page
        .locator(`button[aria-label^="Ghế ${safeSeat.seatCode}, "][aria-label$="Trống"]:enabled`)
        .first()
        .click();
      await page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await page.waitForURL('**/checkout');
      await page.getByRole('button', { name: `Tăng ${b43Ids.comboName}`, exact: true }).click();
      await page.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await page
        .getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true })
        .click();
      await page
        .getByText('Đặt vé thành công', { exact: true })
        .first()
        .waitFor({ timeout: 20_000 });

      const bookingCode = new URL(page.url()).searchParams.get('bookingCode');
      assert.ok(bookingCode, 'bookingCode missing on payment result URL');
      await page.getByRole('link', { name: 'Xem vé', exact: true }).first().click();
      await page.locator('a[href^="/tickets/"]').first().click();
      const qrToken = (await page.getByTestId('ticket-qr-token').innerText()).trim();
      assert.ok(qrToken.length > 0, 'Ticket QR token missing');

      await pollMailpitForMessage('demo@example.test', (msg) => {
        const text = String(msg.Text || '') + ' ' + String(msg.HTML || '');
        return text.includes(bookingCode) ? true : null;
      });

      await page.goto(`${BASE_URL}/bookings/${bookingCode}`, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: 'Hủy đơn & Hoàn tiền', exact: true }).click();
      await clickDialogButton(page, 'Xác nhận hủy đơn');
      await page
        .getByText(/Đã hoàn tiền|Đã hủy đơn và hoàn tiền/)
        .first()
        .waitFor({ timeout: 20_000 });

      assert.equal(pageErrors.length, 0);
      summary.flows.flow3CustomerBookingPaymentQrMailpitCancelRefund = {
        status: 'PASS',
        bookingCode,
        seatCode: safeSeat.seatCode,
      };
      await closeTrackedContext(tracked);
    }

    // -------------------------------------------------------------------------
    // FLOW 4: Guest Checkout split into guestSuccess (B46) and guestFailure (existing)
    // -------------------------------------------------------------------------
    currentFlow = 'flow4GuestFailedPaymentAndLookup';
    currentStage = 'guest-success-b46';
    let guestSuccessResult;
    {
      const tracked = await openTrackedContext();
      const { page, events, pageErrors } = tracked;
      const seatsBefore = (await apiJson(`/showtimes/${showtimeFuture.id}/seats`)).payload.data
        .seatMap.seats;
      const guestSeat = chooseSafeNonOrphanSeat(seatsBefore);

      await page.goto(`${BASE_URL}/showtimes/${showtimeFuture.id}/seats`, {
        waitUntil: 'networkidle',
      });
      await page
        .locator(`button[aria-label^="Ghế ${guestSeat.seatCode}, "][aria-label$="Trống"]:enabled`)
        .first()
        .click();
      await page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await page.waitForURL('**/checkout');

      await page.fill('#guestName', 'QA B46 Guest Success');
      await page.fill('#guestEmail', b43Ids.guestSuccessEmail);
      await page.fill('#guestPhone', '0901234568');
      await page.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await page.fill('#guest-proof', b43Ids.guestSuccessEmail);
      await page.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      const [mockPayRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.url().includes('/mock-payment'),
        ),
        page.getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true }).click(),
      ]);
      assert.equal(
        hasAuthorizationHeader(mockPayRes.request().headers()),
        false,
        'Guest mock-payment request must not include Authorization header',
      );
      await page
        .getByText('Đặt vé thành công', { exact: true })
        .first()
        .waitFor({ timeout: 20_000 });

      const guestSuccessBookingCode = new URL(page.url()).searchParams.get('bookingCode');
      assert.ok(guestSuccessBookingCode, 'bookingCode missing on guest success result URL');

      const guestRelevantEvents = events.filter(
        (e) =>
          e.path.includes('/seat-holds') ||
          e.path === '/api/v1/bookings' ||
          e.path.includes('/mock-payment') ||
          e.path.includes('/tickets/'),
      );
      assert.ok(
        guestRelevantEvents.every((e) => e.hasAuthHeader === false),
        'Guest API requests must not include an Authorization header',
      );

      // Authoritative booking readback confirming CONFIRMED status & ticket issuance
      const confirmedRead = await apiJson(`/bookings/${guestSuccessBookingCode}`);
      assert.equal(confirmedRead.status, 200);
      assert.equal(
        confirmedRead.payload.data?.status,
        'CONFIRMED',
        `Expected guest booking CONFIRMED, saw ${confirmedRead.payload.data?.status}`,
      );
      const guestTickets = confirmedRead.payload.data?.tickets || [];
      assert.ok(guestTickets.length >= 1, 'Expected at least 1 issued guest ticket');
      const guestTicketCode = guestTickets[0].ticketCode;
      assert.ok(guestTicketCode, 'Issued guest ticketCode missing');

      // Real Mailpit delivery check (record metadata only — never email body or PII)
      const { message: mailMsg } = await pollMailpitForMessage(b43Ids.guestSuccessEmail, (msg) => {
        const text = String(msg.Text || '') + ' ' + String(msg.HTML || '');
        return text.includes(guestSuccessBookingCode) ? true : null;
      });
      const mailpitMetadata = {
        mailpitMessageId: mailMsg?.ID ?? null,
        mailpitTimestamp: mailMsg?.Date ?? mailMsg?.Created ?? null,
      };
      assert.equal(pageErrors.length, 0);
      await closeTrackedContext(tracked);

      // Fresh unauthenticated context: direct lookup/reload + negative wrong-email + matching-email QR
      const freshTracked = await openTrackedContext();
      const { page: freshPage, events: freshEvents, pageErrors: freshErrors } = freshTracked;
      await freshPage.goto(`${BASE_URL}/bookings/${guestSuccessBookingCode}`, {
        waitUntil: 'networkidle',
      });
      await freshPage.reload({ waitUntil: 'networkidle' });
      await freshPage.getByText(guestSuccessBookingCode).first().waitFor();

      await freshPage.goto(`${BASE_URL}/tickets/${guestTicketCode}`, {
        waitUntil: 'networkidle',
      });
      await freshPage
        .getByRole('textbox', { name: 'Mã đơn đặt vé', exact: true })
        .fill(guestSuccessBookingCode);
      await freshPage
        .getByRole('textbox', { name: 'Email đặt vé', exact: true })
        .fill(`wrong-${b43Ids.guestSuccessEmail}`);
      const [negAccessRes] = await Promise.all([
        freshPage.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().includes(`/tickets/${guestTicketCode}/access`),
        ),
        freshPage.getByRole('button', { name: 'Mở vé & mã QR', exact: true }).click(),
      ]);
      assert.ok(
        [403, 404].includes(negAccessRes.status()),
        `Wrong-email guest ticket access must return 403/404, got ${negAccessRes.status()}`,
      );
      assert.equal(await freshPage.getByTestId('ticket-qr-token').count(), 0);

      await freshPage
        .getByRole('textbox', { name: 'Email đặt vé', exact: true })
        .fill(b43Ids.guestSuccessEmail);
      const [okAccessRes] = await Promise.all([
        freshPage.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            r.url().includes(`/tickets/${guestTicketCode}/access`),
        ),
        freshPage.getByRole('button', { name: 'Mở vé & mã QR', exact: true }).click(),
      ]);
      assert.equal(okAccessRes.status(), 200);
      await freshPage.getByTestId('ticket-qr-token').waitFor({ state: 'visible' });
      const guestQrLen = (await freshPage.getByTestId('ticket-qr-token').innerText()).trim().length;
      assert.ok(guestQrLen > 0, 'Guest ticket QR token must be non-empty');
      assert.ok(
        freshEvents
          .filter((e) => e.path.includes('/tickets/'))
          .every((e) => e.hasAuthHeader === false),
        'Guest ticket access must not send Authorization header',
      );
      assert.equal(freshErrors.length, 0);
      await closeTrackedContext(freshTracked);

      guestSuccessResult = {
        status: 'PASS',
        bookingCode: guestSuccessBookingCode,
        ticketCode: guestTicketCode,
        seatCode: guestSeat.seatCode,
        authorizationHeaderAbsent: true,
        confirmedStatusVerified: true,
        mailpitDelivered: true,
        ...mailpitMetadata,
        freshContextLookupAndQrVerified: true,
        wrongEmailRejectedStatus: negAccessRes.status(),
        webhookTransportTrace: 'NOT_INDEPENDENTLY_PROVEN_BY_BROWSER_API',
        guestCancelRefund: 'NOT_RUN_OPTIONAL',
      };
    }

    currentStage = 'guest-failure';
    let guestFailureResult;
    {
      const tracked = await openTrackedContext();
      const { page, events, pageErrors } = tracked;
      const seatsBefore = (await apiJson(`/showtimes/${showtimeFuture.id}/seats`)).payload.data
        .seatMap.seats;
      const guestSeat = chooseSafeNonOrphanSeat(seatsBefore);

      await page.goto(`${BASE_URL}/showtimes/${showtimeFuture.id}/seats`, {
        waitUntil: 'networkidle',
      });
      await page
        .locator(`button[aria-label^="Ghế ${guestSeat.seatCode}, "][aria-label$="Trống"]:enabled`)
        .first()
        .click();
      await page.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await page.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await page.waitForURL('**/checkout');

      await page.fill('#guestName', 'QA E2E Guest');
      await page.fill('#guestEmail', b43Ids.guestFailureEmail);
      await page.fill('#guestPhone', '0901234567');
      await page.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await page.fill('#guest-proof', b43Ids.guestFailureEmail);
      await page.getByRole('button', { name: 'Tiếp tục', exact: true }).click();
      await page.getByRole('button', { name: 'Giả lập thanh toán thất bại', exact: true }).click();
      await page
        .getByText('Thanh toán chưa thành công', { exact: true })
        .first()
        .waitFor({ timeout: 20_000 });

      const failedBookingCode = new URL(page.url()).searchParams.get('bookingCode');
      assert.ok(failedBookingCode);

      assert.ok(
        events
          .filter(
            (e) =>
              e.path.includes('/seat-holds') ||
              e.path === '/api/v1/bookings' ||
              e.path.includes('/mock-payment'),
          )
          .every((e) => e.hasAuthHeader === false),
        'Guest failure flow API requests must not include an Authorization header',
      );

      // Verify failed payment released the seat back to AVAILABLE
      let released = false;
      for (let i = 0; i < 15 && !released; i += 1) {
        const afterSeats = (await apiJson(`/showtimes/${showtimeFuture.id}/seats`)).payload.data
          .seatMap.seats;
        const found = afterSeats.find((s) => s.seatId === guestSeat.seatId);
        if (found?.status === 'AVAILABLE') {
          released = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      assert.equal(
        released,
        true,
        `Expected failed guest seat ${guestSeat.seatCode} to return AVAILABLE`,
      );

      // Guest lookup via /bookings
      await page.goto(`${BASE_URL}/bookings`, { waitUntil: 'networkidle' });
      await page.fill('#bookingCodeSearch', failedBookingCode);
      await page.getByRole('button', { name: 'Tra cứu', exact: true }).click();
      await page.waitForURL(`**/bookings/${failedBookingCode}`);
      await page.getByText(failedBookingCode).first().waitFor();

      assert.equal(pageErrors.length, 0);
      guestFailureResult = {
        status: 'PASS',
        bookingCode: failedBookingCode,
        seatCode: guestSeat.seatCode,
        authorizationHeaderAbsent: true,
        seatReleasedToAvailable: true,
      };
      await closeTrackedContext(tracked);
    }

    summary.flows.flow4GuestFailedPaymentAndLookup = {
      status: 'PASS',
      guestSuccess: guestSuccessResult,
      guestFailure: guestFailureResult,
    };

    // -------------------------------------------------------------------------
    // FLOW 5: Manager Showtimes & Reports Scope + Staff Check-in (200 + Duplicate 409)
    // Provision an isolated ephemeral 2D room under HCM-CENTRAL right before Flow 5 runs
    // so Flow 3/4 are never blocked by Flow 5 setup and seeded schedules cannot cause overlap.
    // -------------------------------------------------------------------------
    currentFlow = 'flow5ManagerReportsAndStaffCheckIn';
    currentStage = 'fixture-setup';
    const flow5AdminToken = await loginApi('admin@example.test', DEMO_PASSWORD);
    const flow5ManagerToken = await loginApi('manager@example.test', DEMO_PASSWORD);
    const flow5Movies = await fetchAllPaginatedPages(({ page, pageSize }) =>
      apiJson(`/movies?status=now_showing&page=${page}&pageSize=${pageSize}`),
    );
    const flow5PublicShowtimes = await fetchAllPaginatedPages(({ page, pageSize }) =>
      apiJson(`/showtimes?page=${page}&pageSize=${pageSize}`),
    );
    const selectedMovieForFlow5 = selectFlow5Movie({
      movies: flow5Movies,
      showtimes: flow5PublicShowtimes,
    });
    const flow5Fixture = await createOrSelectFlow5CheckInShowtime({
      apiJsonFn: apiJson,
      adminToken: flow5AdminToken,
      managerToken: flow5ManagerToken,
      cinemaId: HCM_CENTRAL_CINEMA_ID_FOR_FLOW5,
      movie: selectedMovieForFlow5,
      reservedRoomIds: b43Trace.roomId ? [b43Trace.roomId] : [],
      reservedShowtimeIds: b43Trace.showtimeId ? [b43Trace.showtimeId] : [],
    });
    const showtimeCheckIn = flow5Fixture.showtime;

    currentStage = 'manager-reports-and-staff-checkin';
    {
      // Create confirmed customer ticket on within-60-minute showtimeCheckIn via real browser flow
      const custTracked = await openTrackedContext();
      const { page: custPage } = custTracked;
      await uiLogin(custPage, 'demo@example.test', DEMO_PASSWORD);
      const seatsCheckIn = (await apiJson(`/showtimes/${showtimeCheckIn.id}/seats`)).payload.data
        .seatMap.seats;
      const checkInSeat = chooseSafeNonOrphanSeat(seatsCheckIn);
      await custPage.goto(`${BASE_URL}/showtimes/${showtimeCheckIn.id}/seats`, {
        waitUntil: 'networkidle',
      });
      await custPage
        .locator(`button[aria-label^="Ghế ${checkInSeat.seatCode}, "][aria-label$="Trống"]:enabled`)
        .first()
        .click();
      await custPage.getByRole('button', { name: 'Giữ ghế (7 phút)', exact: true }).click();
      await custPage.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
      await custPage.getByRole('button', { name: 'Tạo đơn & Thanh toán', exact: true }).click();
      await custPage
        .getByRole('button', { name: 'Giả lập thanh toán thành công', exact: true })
        .click();
      await custPage
        .getByText('Đặt vé thành công', { exact: true })
        .first()
        .waitFor({ timeout: 20_000 });
      await custPage.getByRole('link', { name: 'Xem vé', exact: true }).first().click();
      await custPage.locator('a[href^="/tickets/"]').first().click();
      const checkInQr = (await custPage.getByTestId('ticket-qr-token').innerText()).trim();
      await closeTrackedContext(custTracked);

      // Manager Reports & Manager Showtimes scoped check
      const mgrTracked = await openTrackedContext();
      const { page: mgrPage, events: mgrEvents, pageErrors: mgrErrors } = mgrTracked;
      await uiLogin(mgrPage, 'manager@example.test', DEMO_PASSWORD);
      await mgrPage.goto(`${BASE_URL}/manager/showtimes`, { waitUntil: 'networkidle' });
      assert.ok(mgrEvents.some((e) => e.path === '/api/v1/manager/cinemas' && e.status === 200));
      await navigateAdminSidebar(mgrPage, 'Báo cáo', '/manager/reports');
      await mgrPage.getByText('Doanh thu thuần', { exact: true }).first().waitFor();
      assert.ok(
        mgrEvents.some((e) => e.path.startsWith('/api/v1/reports/overview') && e.status === 200),
      );
      assert.equal(mgrErrors.length, 0);
      await closeTrackedContext(mgrTracked);

      // Staff Check-in 200 (2-step verify -> confirm) + duplicate conflict 409
      const staffTracked = await openTrackedContext();
      const { page: staffPage, events: staffEvents, pageErrors: staffErrors } = staffTracked;
      await uiLogin(staffPage, 'staff@example.test', DEMO_PASSWORD);
      await staffPage.goto(
        `${BASE_URL}/staff/check-ins?showtimeId=${encodeURIComponent(showtimeCheckIn.id)}`,
        { waitUntil: 'networkidle' },
      );
      await staffPage.fill('[name="qrToken"]', checkInQr);
      await staffPage.getByRole('button', { name: 'Kiểm tra vé', exact: true }).click();
      await staffPage.getByRole('button', { name: 'Xác nhận vào rạp', exact: true }).click();
      await staffPage.getByText('Check-in thành công', { exact: true }).first().waitFor();

      // Duplicate check-in must return HTTP 409 conflict
      await staffPage.fill('[name="qrToken"]', checkInQr);
      const [dupRes] = await Promise.all([
        staffPage.waitForResponse(
          (r) => r.url().includes('/staff/check-ins') && r.request().method() === 'POST',
        ),
        staffPage.getByRole('button', { name: 'Kiểm tra vé', exact: true }).click(),
      ]);
      assert.equal(
        dupRes.status(),
        409,
        `Expected 409 on duplicate check-in, got ${dupRes.status()}`,
      );
      assert.ok(staffEvents.some((e) => e.path === '/api/v1/staff/check-ins' && e.status === 200));
      assert.equal(staffErrors.length, 0);
      await closeTrackedContext(staffTracked);

      summary.flows.flow5ManagerReportsAndStaffCheckIn = {
        status: 'PASS',
        fixtureSource: flow5Fixture.fixtureSource,
        overlapRetries: flow5Fixture.overlapRetries,
        managerCinemasEndpoint200: true,
        managerReportsOverview200: true,
        staffCheckIn200: true,
        duplicateCheckInConflict409: true,
      };
    }

    summary.httpTelemetry = {
      totalBrowserApiResponses,
      rateLimit429Count: totalRateLimit429Count,
      authRefreshRequests: totalAuthRefreshRequests,
    };
    summary.status = 'ALL_5_FLOWS_PASS';
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    const diagnostics = await collectFailureDiagnostics(activeBrowserCtx);
    summary.httpTelemetry = {
      totalBrowserApiResponses,
      rateLimit429Count: totalRateLimit429Count,
      authRefreshRequests: totalAuthRefreshRequests,
    };
    const failureSummary = buildPartialFailureSummary({
      summary,
      error: err,
      currentFlow,
      currentStage,
      lastApiCall,
      partialFlowData: typeof activePartialFlowData === 'function' ? activePartialFlowData() : null,
      diagnostics,
    });
    console.log(JSON.stringify(failureSummary, null, 2));
    throw err;
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
