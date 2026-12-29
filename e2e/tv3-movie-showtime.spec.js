/**
 * TV3 Playwright E2E Scenarios — Movie Discovery, Autocomplete, Showtime Filtering & Manager Lifecycle
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.3) for integration
 * into TV1's shared Playwright harness on Docker Compose (G4).
 *
 * Repeatability & isolation design:
 *   - Public scenarios (3 tests) are strictly read-only against governed demo seeds 01..07.
 *   - Manager scenarios (2 separate tests: Create+Overlap and Create+Publish) select seeded
 *     movie by deterministic UUID (avoiding label/duration format coupling), dynamically probe
 *     GET /api/v1/manager/showtimes?date=<candidate> until a completely empty future VN date
 *     (0 existing rows) is confirmed, capture the exact created `showtimeId` from HTTP 201,
 *     assert HTTP 409 + `error.code === 'SHOWTIME_OVERLAP'` on overlap, and verify the exact
 *     `/showtimes/<showtimeId>/seats` link after HTTP 200 publish (never relying on `.first()`).
 *   - Manager tests skip explicitly with a clear reason only when E2E_MANAGER_EMAIL /
 *     E2E_MANAGER_PASSWORD are not supplied, so reports cleanly distinguish PASS vs SKIPPED.
 *
 * Prerequisites when executed in TV1's final integration harness:
 *   - E2E_BASE_URL (default: http://localhost:5173) with UI.8 public & manager routes mounted
 *   - Docker Compose fullstack running with governed demo seeds 01..07
 *   - E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD supplied via test env (never hardcode secrets)
 *   - Optional E2E_RUN_SEED (positive integer) to steer initial future date probe start
 */
import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';
const MANAGER_EMAIL = process.env.E2E_MANAGER_EMAIL || '';
const MANAGER_PASSWORD = process.env.E2E_MANAGER_PASSWORD || '';

// Deterministic demo fixture values from 05_tv3_movie_genre.js & 02_tv2_cinema_cluster_room.js
const DEMO_MOVIE_ID = '10000000-0000-4000-8000-000000000001';
const DEMO_MOVIE_TITLE = 'Chuyến tàu cuối cùng';
const DEMO_CINEMA_NAME = 'Cinebook Nguyễn Trãi';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatFutureVnDateFromDayIndex(dayIndex) {
  const baseUtcMs = Date.UTC(2031, 0, 1);
  return new Date(baseUtcMs + dayIndex * 86_400_000).toISOString().slice(0, 10);
}

function getInitialCandidateDayIndex(scenarioOffsetDays) {
  const rawSeed = Number(process.env.E2E_RUN_SEED);
  if (Number.isInteger(rawSeed) && rawSeed > 0) {
    return (rawSeed % 18_000) + scenarioOffsetDays;
  }
  return randomInt(0, 18_000) + scenarioOffsetDays;
}

/**
 * Probes candidate future Vietnam dates (2031+) through the live Manager showtimes filter
 * (`GET /api/v1/manager/showtimes?date=...`) until a date with 0 existing showtimes is confirmed.
 * This prevents collisions even when repeated runs share the same database or the same E2E_RUN_SEED.
 * All demo pricing rules (04_tv2_pricing_combo.js) have valid_to = null (open-ended).
 */
async function findEmptyFutureVnDate(page, { scenarioOffsetDays = 0, maxAttempts = 25 } = {}) {
  const dateFilter = page.getByLabel('Lọc theo ngày');
  const startIndex = getInitialCandidateDayIndex(scenarioOffsetDays);

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidateDate = formatFutureVnDateFromDayIndex(startIndex + attempt);
    const [listResponse] = await Promise.all([
      page.waitForResponse((res) => {
        if (res.request().method() !== 'GET') return false;
        const parsed = new URL(res.url());
        return (
          parsed.pathname.endsWith('/api/v1/manager/showtimes') &&
          parsed.searchParams.get('date') === candidateDate
        );
      }),
      dateFilter.fill(candidateDate),
    ]);

    expect(listResponse.status()).toBe(200);
    const payload = await listResponse.json();
    const existingItems = Array.isArray(payload?.data) ? payload.data : [];
    if (existingItems.length === 0) {
      return candidateDate;
    }
  }

  throw new Error(
    `Could not find an empty future VN date after ${maxAttempts} probes starting from day index ${startIndex}`,
  );
}

async function loginAsManager(page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await page.fill('#login-email', MANAGER_EMAIL);
  await page.fill('#login-password', MANAGER_PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function openCreateShowtimeDialog(page) {
  const existingDialog = page.locator('dialog[open]').first();
  if ((await existingDialog.count()) === 0) {
    await page.getByRole('button', { name: 'Thêm suất chiếu', exact: true }).click();
    await expect(existingDialog).toBeVisible();
  }
  return existingDialog;
}

async function fillShowtimeForm(page, { vnDate, startTime, format = '2D', roomValue = null }) {
  const dialog = await openCreateShowtimeDialog(page);
  const movieSelect = dialog.getByLabel('Phim', { exact: true });
  const cinemaSelect = dialog.getByLabel('Rạp chiếu', { exact: true });
  const roomSelect = dialog.getByLabel('Phòng chiếu', { exact: true });

  await expect(cinemaSelect).toBeEnabled();
  await expect(movieSelect.locator(`option[value="${DEMO_MOVIE_ID}"]`)).toHaveCount(1);
  await movieSelect.selectOption(DEMO_MOVIE_ID);
  await cinemaSelect.selectOption({ label: DEMO_CINEMA_NAME });
  await expect(roomSelect).toBeEnabled();

  const resolvedRoomValue =
    roomValue ?? (await roomSelect.locator('option:not([value=""])').first().getAttribute('value'));
  expect(resolvedRoomValue).toBeTruthy();
  await roomSelect.selectOption(resolvedRoomValue);

  await dialog.getByLabel('Định dạng', { exact: true }).selectOption(format);
  await dialog.getByLabel('Giờ bắt đầu (UTC+7)').fill(`${vnDate}T${startTime}`);

  return { roomValue: resolvedRoomValue };
}

async function submitCreateShowtimeAndCaptureResponse(page) {
  const dialog = page.locator('dialog[open]').first();
  const [response] = await Promise.all([
    page.waitForResponse((res) => {
      if (res.request().method() !== 'POST') return false;
      return new URL(res.url()).pathname.endsWith('/api/v1/manager/showtimes');
    }),
    dialog.getByRole('button', { name: 'Tạo suất nháp', exact: true }).click(),
  ]);
  const body = await response.json().catch(() => null);
  return { status: response.status(), body };
}

async function switchToListView(page) {
  const listBtn = page.getByRole('button', { name: 'Danh sách', exact: true });
  await listBtn.click();
  await expect(listBtn).toHaveAttribute('aria-pressed', 'true');
}

test.describe('TV3 Public — Movie Discovery, Autocomplete & Showtime Filtering', () => {
  test('filters movies by status and genre with URL synchronization preserved across reload', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/movies`, { waitUntil: 'networkidle' });

    await expect(page.getByRole('heading', { level: 1, name: 'Chọn phim cho bạn.' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: DEMO_MOVIE_TITLE })).toBeVisible();

    await page.getByRole('button', { name: 'Sắp chiếu', exact: true }).click();
    await expect(page).toHaveURL(/status=coming_soon/);
    await expect(page.getByRole('heading', { level: 3, name: 'Lá thư không tên' })).toBeVisible();

    await page.locator('summary[aria-label="Thể loại"]').click();
    await page.getByRole('button', { name: 'Tâm lý', exact: true }).click();
    await expect(page).toHaveURL(/genreId=/);

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByRole('button', { name: 'Sắp chiếu', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('heading', { level: 3, name: 'Lá thư không tên' })).toBeVisible();
  });

  test('supports movie search autocomplete (>= 2 chars) via keyboard navigation to Movie Detail', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/movies`);

    const searchInput = page.getByRole('combobox', { name: 'Tìm kiếm phim' });
    await searchInput.fill('C');
    await expect(page.getByRole('listbox', { name: 'Gợi ý phim' })).toHaveCount(0);

    await searchInput.fill('Chuyến');
    const listbox = page.getByRole('listbox', { name: 'Gợi ý phim' });
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option', { name: new RegExp(DEMO_MOVIE_TITLE) })).toBeVisible();

    await searchInput.press('ArrowDown');
    await searchInput.press('Enter');

    await expect(page).toHaveURL(/\/movies\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Chuyến tàu');
  });

  test('filters showtimes by Vietnam date and format and links bookable chips to SeatMap', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/showtimes?date=2027-06-15`);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByLabel('Định dạng', { exact: true }).selectOption('IMAX');
    await expect(page).toHaveURL(/format=IMAX/);

    const bookableChip = page.locator('a[href*="/showtimes/"][href$="/seats"]').first();
    await expect(bookableChip).toBeVisible();
    await expect(bookableChip).toContainText('IMAX');

    await bookableChip.click();
    await expect(page).toHaveURL(/\/showtimes\/[0-9a-f-]{36}\/seats$/);
  });
});

test.describe('TV3 Manager — Fresh Draft Create, Overlap Rejection & Targeted Publish', () => {
  test.skip(
    !MANAGER_EMAIL || !MANAGER_PASSWORD,
    'SKIPPED: Requires E2E_MANAGER_EMAIL and E2E_MANAGER_PASSWORD in environment (TV1 final integration harness)',
  );

  test('creates a fresh draft showtime on a verified-empty future date and rejects an overlapping room slot (HTTP 409 SHOWTIME_OVERLAP)', async ({
    page,
  }) => {
    await loginAsManager(page);
    await page.goto(`${BASE_URL}/manager/showtimes`);
    await expect(page.getByRole('heading', { name: /Quản lý suất chiếu/i })).toBeVisible();

    // 1. Dynamically verify a future date with 0 existing showtimes so repeated runs never collide
    const emptyDate = await findEmptyFutureVnDate(page, { scenarioOffsetDays: 0 });

    // 2. Create fresh draft at 14:00 (120m movie + 15m buffer -> occupies 14:00..16:15 VN)
    const { roomValue } = await fillShowtimeForm(page, {
      vnDate: emptyDate,
      startTime: '14:00',
      format: '2D',
    });
    const createResult = await submitCreateShowtimeAndCaptureResponse(page);
    expect(createResult.status).toBe(201);
    const createdShowtime = createResult.body?.data;
    expect(createdShowtime?.id).toMatch(UUID_REGEX);
    expect(createdShowtime?.status).toBe('draft');
    expect(createdShowtime?.movieId).toBe(DEMO_MOVIE_ID);
    expect(createdShowtime?.roomId).toBe(roomValue);

    await expect(page.getByText('Đã tạo suất chiếu nháp.')).toBeVisible();

    // Switch to List view; because `emptyDate` had 0 prior showtimes, this table must contain strictly 1 row
    await switchToListView(page);
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText(DEMO_MOVIE_TITLE);
    await expect(rows.nth(0)).toContainText('Nháp (Draft)');

    // 3. Attempt an overlapping draft in the exact same room at 14:30 -> must reject with HTTP 409 SHOWTIME_OVERLAP
    await fillShowtimeForm(page, {
      vnDate: emptyDate,
      startTime: '14:30',
      format: '2D',
      roomValue,
    });
    const overlapResult = await submitCreateShowtimeAndCaptureResponse(page);
    expect(overlapResult.status).toBe(409);
    expect(overlapResult.body?.error?.code).toBe('SHOWTIME_OVERLAP');
    expect(overlapResult.body?.error?.requestId).toBeTruthy();

    const openDialog = page.locator('dialog[open]').first();
    await expect(
      openDialog.getByText('Phòng chiếu đã có lịch trùng (gồm 15 phút buffer dọn phòng).'),
    ).toBeVisible();
    await openDialog.getByRole('button', { name: 'Hủy', exact: true }).click();
    await expect(rows).toHaveCount(1);
  });

  test('creates a fresh draft showtime, publishes that exact showtimeId (draft -> on_sale), and verifies its exact public SeatMap link', async ({
    page,
    browser,
  }) => {
    await loginAsManager(page);
    await page.goto(`${BASE_URL}/manager/showtimes`);
    await expect(page.getByRole('heading', { name: /Quản lý suất chiếu/i })).toBeVisible();

    // 1. Dynamically verify a separate empty future date so repeated runs never exhaust or collide
    const emptyDate = await findEmptyFutureVnDate(page, { scenarioOffsetDays: 30 });

    // 2. Create fresh draft and capture its exact showtimeId from HTTP 201 response
    await fillShowtimeForm(page, {
      vnDate: emptyDate,
      startTime: '18:30',
      format: '2D',
    });
    const createResult = await submitCreateShowtimeAndCaptureResponse(page);
    expect(createResult.status).toBe(201);
    const createdShowtimeId = createResult.body?.data?.id;
    expect(createdShowtimeId).toMatch(UUID_REGEX);
    expect(createResult.body?.data?.status).toBe('draft');

    await expect(page.getByText('Đã tạo suất chiếu nháp.')).toBeVisible();

    // 3. Switch to List view; table filtered on `emptyDate` must contain strictly 1 row (our created draft)
    await switchToListView(page);
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText(DEMO_MOVIE_TITLE);
    await expect(rows.nth(0)).toContainText('Nháp (Draft)');

    // 4. Publish that exact showtimeId via ConfirmDialog and assert HTTP 200 payload matches `createdShowtimeId`
    await rows.nth(0).getByRole('button', { name: 'Mở bán' }).click();
    const confirmButton = page.getByRole('button', { name: 'Xác nhận mở bán' });
    await expect(confirmButton).toBeVisible();

    const [publishResponse] = await Promise.all([
      page.waitForResponse((res) => {
        if (res.request().method() !== 'POST') return false;
        return new URL(res.url()).pathname.endsWith(
          `/api/v1/manager/showtimes/${createdShowtimeId}/publish`,
        );
      }),
      confirmButton.click(),
    ]);
    expect(publishResponse.status()).toBe(200);
    const publishBody = await publishResponse.json();
    expect(publishBody?.data?.id).toBe(createdShowtimeId);
    expect(publishBody?.data?.status).toBe('on_sale');

    await expect(page.getByText('Đã mở bán suất chiếu thành công.')).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText('Đang mở bán');

    // 5. Verify exact public discovery chip pointing to `/showtimes/${createdShowtimeId}/seats`
    // Use an anonymous guest context because Manager role is routed to /manager/reports on customer routes
    const guestContext = await browser.newContext();
    try {
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`${BASE_URL}/showtimes?date=${emptyDate}`);
      const exactSeatMapChip = guestPage.locator(`a[href="/showtimes/${createdShowtimeId}/seats"]`);
      await expect(exactSeatMapChip).toBeVisible();

      await exactSeatMapChip.click();
      await expect(guestPage).toHaveURL(new RegExp(`/showtimes/${createdShowtimeId}/seats$`));
    } finally {
      await guestContext.close();
    }
  });
});
