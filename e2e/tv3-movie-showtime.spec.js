/**
 * TV3 Playwright E2E Scenarios — Movie Discovery, Autocomplete, Showtime Filtering & Manager Lifecycle
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.3) for integration
 * into TV1's shared Playwright harness on Docker Compose (G4).
 *
 * Repeatability & isolation design:
 *   - Public scenarios (3 tests) are strictly read-only against governed demo seeds 01..07.
 *   - Manager scenarios (2 separate tests: Create+Overlap and Create+Publish) each allocate a
 *     distinct, fresh future Vietnam calendar date (year 2030+, derived from E2E_RUN_SEED or
 *     Date.now()) so repeated runs on the same database never exhaust seeded draft fixtures,
 *     never collide with earlier runs, and always target the exact newly created table row.
 *   - Manager tests skip explicitly with a clear reason only when E2E_MANAGER_EMAIL /
 *     E2E_MANAGER_PASSWORD are not supplied, so reports cleanly distinguish PASS vs SKIPPED.
 *
 * Prerequisites when executed in TV1's final integration harness:
 *   - E2E_BASE_URL (default: http://localhost:5173) with UI.8 public & manager routes mounted
 *   - Docker Compose fullstack running with governed demo seeds 01..07
 *   - E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD supplied via test env (never hardcode secrets)
 *   - Optional E2E_RUN_SEED (positive integer) for deterministic future slot derivation
 */
import { expect, test } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';
const MANAGER_EMAIL = process.env.E2E_MANAGER_EMAIL || '';
const MANAGER_PASSWORD = process.env.E2E_MANAGER_PASSWORD || '';

const DEMO_MOVIE_TITLE = 'Chuyến tàu cuối cùng';
const DEMO_CINEMA_NAME = 'Cinebook Nguyễn Trãi';

/**
 * Generates a unique future Vietnam calendar date (YYYY-MM-DD in 2030..2034) per run and
 * scenario offset so repeated executions on the same DB never collide or mutate seeded showtimes.
 * All demo pricing rules (04_tv2_pricing_combo.js) have valid_to = null (open-ended), so future
 * dates remain sellable for publish verification.
 */
function buildUniqueFutureVnDate(scenarioOffsetDays) {
  const rawSeed = Number(process.env.E2E_RUN_SEED);
  const seedBase =
    Number.isInteger(rawSeed) && rawSeed > 0 ? rawSeed : Math.floor(Date.now() / 1000);
  const dayOffset = (seedBase % 1400) + scenarioOffsetDays;
  const baseUtcMs = Date.UTC(2030, 0, 1);
  return new Date(baseUtcMs + dayOffset * 86_400_000).toISOString().slice(0, 10);
}

async function loginAsManager(page) {
  await page.goto(`${BASE_URL}/login`);
  await page.getByLabel(/Email/i).fill(MANAGER_EMAIL);
  await page.getByLabel(/Mật khẩu/i).fill(MANAGER_PASSWORD);
  await page.getByRole('button', { name: /Đăng nhập/i }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function createFreshDraftShowtime(page, { vnDate, startTime = '14:00', format = '2D' }) {
  const movieSelect = page.getByLabel('Phim');
  const cinemaSelect = page.getByLabel('Rạp chiếu');
  const roomSelect = page.getByLabel('Phòng chiếu');

  await expect(cinemaSelect).toBeEnabled();
  await movieSelect.selectOption({ label: DEMO_MOVIE_TITLE });
  await cinemaSelect.selectOption({ label: DEMO_CINEMA_NAME });
  await expect(roomSelect).toBeEnabled();

  // Pick the first active room belonging to the scoped manager cinema
  const firstRoomValue = await roomSelect
    .locator('option:not([value=""])')
    .first()
    .getAttribute('value');
  expect(firstRoomValue).toBeTruthy();
  await roomSelect.selectOption(firstRoomValue);

  await page.getByLabel('Định dạng').selectOption(format);
  await page.getByLabel('Giờ bắt đầu (UTC+7)').fill(`${vnDate}T${startTime}`);
  await page.getByRole('button', { name: 'Tạo suất nháp' }).click();

  return { roomValue: firstRoomValue };
}

test.describe('TV3 Public — Movie Discovery, Autocomplete & Showtime Filtering', () => {
  test('filters movies by status and genre with URL synchronization preserved across reload', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/movies`);

    await expect(page.getByRole('heading', { level: 1, name: 'Khám phá phim' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: DEMO_MOVIE_TITLE })).toBeVisible();

    await page.getByRole('button', { name: 'Sắp chiếu' }).click();
    await expect(page).toHaveURL(/status=coming_soon/);
    await expect(page.getByRole('heading', { level: 3, name: 'Lá thư không tên' })).toBeVisible();

    const genreSelect = page.getByLabel('Thể loại');
    await genreSelect.selectOption({ label: 'Tâm lý' });
    await expect(page).toHaveURL(/genreId=/);

    await page.reload();
    await expect(page.getByRole('button', { name: 'Sắp chiếu' })).toHaveAttribute(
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
    await page.getByLabel('Định dạng').selectOption('IMAX');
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

  test('creates a fresh draft showtime on an isolated future date and rejects an overlapping room slot (409 SHOWTIME_OVERLAP)', async ({
    page,
  }) => {
    const uniqueDate = buildUniqueFutureVnDate(0);

    await loginAsManager(page);
    await page.goto(`${BASE_URL}/manager/showtimes`);
    await expect(page.getByRole('heading', { name: /Quản lý suất chiếu/i })).toBeVisible();

    // 1. Create fresh draft at 14:00 (120m movie + 15m buffer -> occupies 14:00..16:15 VN)
    const { roomValue } = await createFreshDraftShowtime(page, {
      vnDate: uniqueDate,
      startTime: '14:00',
      format: '2D',
    });
    await expect(page.getByText('Đã tạo suất chiếu nháp.')).toBeVisible();

    // Filter table to that exact unique date and assert the specific newly created draft row exists
    await page.getByLabel('Lọc theo ngày').fill(uniqueDate);
    const createdRow = page
      .locator('tbody tr')
      .filter({ hasText: DEMO_MOVIE_TITLE })
      .filter({ hasText: 'Nháp (Draft)' })
      .first();
    await expect(createdRow).toBeVisible();

    // 2. Attempt an overlapping draft in the exact same room at 14:30 -> must reject with SHOWTIME_OVERLAP
    await page.getByLabel('Phim').selectOption({ label: DEMO_MOVIE_TITLE });
    await page.getByLabel('Rạp chiếu').selectOption({ label: DEMO_CINEMA_NAME });
    await page.getByLabel('Phòng chiếu').selectOption(roomValue);
    await page.getByLabel('Định dạng').selectOption('2D');
    await page.getByLabel('Giờ bắt đầu (UTC+7)').fill(`${uniqueDate}T14:30`);
    await page.getByRole('button', { name: 'Tạo suất nháp' }).click();

    await expect(
      page.getByText('Phòng chiếu đã có lịch trùng (gồm 15 phút buffer dọn phòng).'),
    ).toBeVisible();
  });

  test('creates a fresh draft showtime and publishes that exact row (draft -> on_sale) via ConfirmDialog', async ({
    page,
  }) => {
    const uniqueDate = buildUniqueFutureVnDate(10);

    await loginAsManager(page);
    await page.goto(`${BASE_URL}/manager/showtimes`);
    await expect(page.getByRole('heading', { name: /Quản lý suất chiếu/i })).toBeVisible();

    // 1. Create a fresh dedicated draft so repeated runs never exhaust seeded drafts
    await createFreshDraftShowtime(page, {
      vnDate: uniqueDate,
      startTime: '18:30',
      format: '2D',
    });
    await expect(page.getByText('Đã tạo suất chiếu nháp.')).toBeVisible();

    // 2. Narrow table to that exact date and target the specific newly created draft row
    await page.getByLabel('Lọc theo ngày').fill(uniqueDate);
    const targetRow = page
      .locator('tbody tr')
      .filter({ hasText: DEMO_MOVIE_TITLE })
      .filter({ hasText: 'Nháp (Draft)' })
      .first();
    await expect(targetRow).toBeVisible();

    await targetRow.getByRole('button', { name: 'Mở bán' }).click();
    const confirmButton = page.getByRole('button', { name: 'Xác nhận mở bán' });
    await expect(confirmButton).toBeVisible();
    await confirmButton.click();

    await expect(page.getByText('Đã mở bán suất chiếu thành công.')).toBeVisible();

    // 3. Verify that exact row transitioned to on_sale and is bookable in public discovery
    const publishedRow = page
      .locator('tbody tr')
      .filter({ hasText: DEMO_MOVIE_TITLE })
      .filter({ hasText: 'Đang mở bán' })
      .first();
    await expect(publishedRow).toBeVisible();

    await page.goto(`${BASE_URL}/showtimes?date=${uniqueDate}`);
    await expect(page.locator('a[href*="/showtimes/"][href$="/seats"]').first()).toBeVisible();
  });
});
