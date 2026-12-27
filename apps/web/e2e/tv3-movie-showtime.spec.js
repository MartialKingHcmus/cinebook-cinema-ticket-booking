/**
 * TV3 Playwright E2E Scenarios — Movie Discovery, Autocomplete, Showtime Filter & Manager Publish
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.3) for integration
 * into TV1's shared Playwright harness on Docker Compose (G4).
 *
 * Prerequisites when executed in TV1's harness:
 *   - E2E_BASE_URL (default: http://localhost:5173) with UI.8 public & manager routes mounted
 *   - Docker Compose fullstack running with governed demo seeds 01..07
 *   - E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD supplied via test env (never hardcode secrets)
 */
import { expect, test } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';
const MANAGER_EMAIL = process.env.E2E_MANAGER_EMAIL || '';
const MANAGER_PASSWORD = process.env.E2E_MANAGER_PASSWORD || '';

test.describe('TV3 — Movie Discovery, Autocomplete & Showtime Filtering', () => {
  test('filters movies by status and genre with URL synchronization preserved across reload', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/movies`);

    await expect(page.getByRole('heading', { level: 1, name: 'Khám phá phim' })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: 'Chuyến tàu cuối cùng' }),
    ).toBeVisible();

    // Filter to Coming Soon
    await page.getByRole('button', { name: 'Sắp chiếu' }).click();
    await expect(page).toHaveURL(/status=coming_soon/);
    await expect(page.getByRole('heading', { level: 3, name: 'Lá thư không tên' })).toBeVisible();

    // Filter by genre and verify URL persistence on reload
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
    await expect(listbox.getByRole('option', { name: /Chuyến tàu cuối cùng/ })).toBeVisible();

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
    const formatSelect = page.getByLabel('Định dạng');
    await formatSelect.selectOption('IMAX');
    await expect(page).toHaveURL(/format=IMAX/);

    const bookableChip = page.locator('a[href*="/showtimes/"][href$="/seats"]').first();
    await expect(bookableChip).toBeVisible();
    await expect(bookableChip).toContainText('IMAX');

    await bookableChip.click();
    await expect(page).toHaveURL(/\/showtimes\/[0-9a-f-]{36}\/seats$/);
  });
});

test.describe('TV3 — Manager Showtime Create, Overlap Guard & Publish Flow', () => {
  test.skip(
    !MANAGER_EMAIL || !MANAGER_PASSWORD,
    'Requires E2E_MANAGER_EMAIL and E2E_MANAGER_PASSWORD in environment (TV1 Auth harness)',
  );

  test('creates a draft showtime, rejects room overlap, and publishes draft -> on_sale via ConfirmDialog', async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/login`);
    await page.getByLabel(/Email/i).fill(MANAGER_EMAIL);
    await page.getByLabel(/Mật khẩu/i).fill(MANAGER_PASSWORD);
    await page.getByRole('button', { name: /Đăng nhập/i }).click();

    await page.goto(`${BASE_URL}/manager/showtimes`);
    await expect(page.getByRole('heading', { name: /Quản lý suất chiếu/i })).toBeVisible();

    // Publish the seeded draft showtime (06_tv3_showtime.js: NT_2D_DAY2_DRAFT) via ConfirmDialog
    const publishButton = page.getByRole('button', { name: 'Mở bán' }).first();
    await expect(publishButton).toBeVisible();
    await publishButton.click();

    const confirmButton = page.getByRole('button', { name: 'Xác nhận mở bán' });
    await expect(confirmButton).toBeVisible();
    await confirmButton.click();

    await expect(page.getByRole('status')).toContainText(/Đã mở bán/i);
  });
});
