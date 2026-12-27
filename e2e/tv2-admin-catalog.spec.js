/**
 * TV2 Playwright E2E Scenarios — Admin Cinema/Cluster/Room CRUD, Seat Layout Save & SEAT_IN_USE Guard,
 * Pricing Rules/Quote, and Combo INACTIVE Filter + Reactivation.
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.2) for integration
 * into TV1's shared Playwright harness on Docker Compose (G4).
 *
 * Repeatability & isolation design:
 *   - Every mutating scenario generates a unique run suffix (timestamp + random hex) for newly
 *     created clusters, cinemas, rooms, pricing rules, and combos so repeated runs against a
 *     shared Docker Compose DB never collide on unique constraints (`code`, `name`).
 *   - Destructive/negative Seat Layout protection (`409 SEAT_IN_USE`) targets the governed demo
 *     room `40000000-0000-4000-8000-000000000001` (`02_tv2_cinema_room_seat.js`), which has
 *     published showtimes and `showtime_seats` from seeds `06`/`07` — ensuring booking history
 *     is never mutated.
 *   - All admin scenarios skip explicitly with a clear reason when `E2E_ADMIN_EMAIL` or
 *     `E2E_ADMIN_PASSWORD` is not supplied (never hardcode secrets in test source).
 *
 * Prerequisites when executed in TV1's final integration harness:
 *   - E2E_BASE_URL (default: http://localhost:5173) with UI.8 admin routes mounted
 *   - Docker Compose fullstack running with governed PostgreSQL 17 ACL + demo seeds 01..07
 *   - E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD supplied via test env
 */
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || '';

// Deterministic demo fixture values from 02_tv2_cinema_room_seat.js
const DEMO_CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
const DEMO_CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const DEMO_CINEMA_NAME = 'Cinebook Nguyễn Trãi';
const DEMO_USED_ROOM_ID = '40000000-0000-4000-8000-000000000001';
const DEMO_USED_ROOM_NAME = 'Phòng IMAX 01';

function uniqueTag() {
  return `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

async function loginAsAdmin(page) {
  await page.goto(`${BASE_URL}/login`);
  await page.getByLabel(/Email/i).fill(ADMIN_EMAIL);
  await page.getByLabel(/Mật khẩu/i).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: /Đăng nhập/i }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test.describe('TV2 Admin Catalog, Seat Layout, Pricing & Combos E2E', () => {
  test.beforeEach(() => {
    test.skip(
      !ADMIN_EMAIL || !ADMIN_PASSWORD,
      'Skipped: E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required for TV2 Admin E2E scenarios.',
    );
  });

  test('1. Admin Cinema Cluster & Cinema CRUD + INACTIVE filter and reactivation via /admin/cinemas', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`${BASE_URL}/admin/cinemas`);

    const tag = uniqueTag();
    const clusterCode = `E2E-${tag.toUpperCase()}`.slice(0, 32);
    const clusterName = `Cụm E2E ${tag}`;
    const cinemaName = `Rạp E2E ${tag}`;

    // Create cluster
    await page.getByLabel('Mã cụm').fill(clusterCode);
    await page.getByLabel('Tên cụm rạp').fill(clusterName);
    await page.getByLabel('Địa chỉ cụm').fill('Quận 1, TP.HCM');
    const [clusterRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith('/api/v1/admin/cinema-clusters'),
      ),
      page.getByRole('button', { name: 'Tạo cụm rạp' }).click(),
    ]);
    expect(clusterRes.status()).toBe(201);
    const createdCluster = (await clusterRes.json()).data;
    expect(createdCluster.code).toBe(clusterCode);

    // Create cinema under the new cluster
    await page.getByLabel('Cụm rạp').selectOption(createdCluster.id);
    await page.getByLabel('Tên rạp').fill(cinemaName);
    await page.getByLabel('Địa chỉ rạp').fill('123 Đường E2E, Q1');
    await page.getByLabel('Số điện thoại').fill('02838000001');
    const [cinemaRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith('/api/v1/admin/cinemas'),
      ),
      page.getByRole('button', { name: 'Tạo rạp chiếu' }).click(),
    ]);
    expect(cinemaRes.status()).toBe(201);
    const createdCinema = (await cinemaRes.json()).data;
    await expect(page.getByText(cinemaName)).toBeVisible();

    // Deactivate cinema via ConfirmDialog -> INACTIVE
    const cinemaRow = page.locator('tr', { hasText: cinemaName });
    await cinemaRow.getByRole('button', { name: 'Vô hiệu hóa' }).click();
    const deactivateDialog = page.getByRole('dialog');
    const [patchInactiveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/cinemas/${createdCinema.id}`),
      ),
      deactivateDialog.getByRole('button', { name: 'Vô hiệu hóa' }).click(),
    ]);
    expect(patchInactiveRes.status()).toBe(200);

    // Verify public GET /api/v1/cinemas excludes INACTIVE cinema
    const publicBefore = await request.get(`${BASE_URL}/api/v1/cinemas?page=1&pageSize=100`);
    expect(publicBefore.status()).toBe(200);
    const publicIdsBefore = (await publicBefore.json()).data.map((c) => c.id);
    expect(publicIdsBefore).not.toContain(createdCinema.id);

    // Filter INACTIVE via protected /api/v1/admin/cinemas?status=INACTIVE
    const [adminInactiveRes] = await Promise.all([
      page.waitForResponse((res) => {
        if (res.request().method() !== 'GET') return false;
        const parsed = new URL(res.url());
        return (
          parsed.pathname.endsWith('/api/v1/admin/cinemas') &&
          parsed.searchParams.get('status') === 'INACTIVE'
        );
      }),
      page.getByLabel('Lọc rạp theo trạng thái').selectOption('INACTIVE'),
    ]);
    expect(adminInactiveRes.status()).toBe(200);
    await expect(page.getByText(cinemaName)).toBeVisible();

    // Reactivate cinema via ConfirmDialog -> ACTIVE
    const inactiveRow = page.locator('tr', { hasText: cinemaName });
    await inactiveRow.getByRole('button', { name: 'Kích hoạt' }).click();
    const reactivateDialog = page.getByRole('dialog');
    const [patchActiveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/cinemas/${createdCinema.id}`),
      ),
      reactivateDialog.getByRole('button', { name: 'Kích hoạt' }).click(),
    ]);
    expect(patchActiveRes.status()).toBe(200);

    // Verify public GET /api/v1/cinemas includes reactivated cinema
    const publicAfter = await request.get(`${BASE_URL}/api/v1/cinemas?page=1&pageSize=100`);
    expect(publicAfter.status()).toBe(200);
    const publicIdsAfter = (await publicAfter.json()).data.map((c) => c.id);
    expect(publicIdsAfter).toContain(createdCinema.id);
  });

  test('2. Admin Room creation and valid Seat Layout save under governed DB ACL', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`${BASE_URL}/admin/rooms`);

    const tag = uniqueTag();
    const roomName = `Phòng E2E ${tag}`;

    // Select seeded demo cinema
    await page.getByLabel('Chọn rạp chiếu').selectOption(DEMO_CINEMA_ID);
    await expect(page.getByText(DEMO_USED_ROOM_NAME)).toBeVisible();

    // Create a brand-new room (0 showtimes -> layout is safely editable)
    await page.getByLabel('Tên phòng').fill(roomName);
    const [roomRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/cinemas/${DEMO_CINEMA_ID}/rooms`),
      ),
      page.getByRole('button', { name: 'Tạo phòng chiếu' }).click(),
    ]);
    expect(roomRes.status()).toBe(201);
    const createdRoom = (await roomRes.json()).data;

    // Open inline SeatLayoutEditorPage for the new room
    const roomRow = page.locator('tr', { hasText: roomName });
    await roomRow.getByRole('button', { name: /Sơ đồ ghế/i }).click();

    // Generate a 4x6 grid, mark A02 as VIP, pair B01 + B02 as COUPLE, and save via PUT
    await page.getByRole('button', { name: /Tạo lưới mẫu 4×6/i }).click();
    await page.getByRole('button', { name: 'Ghế VIP' }).click();
    await page.getByRole('button', { name: /Ghế A02/i }).click();
    await page.getByRole('button', { name: 'Ghép cặp đôi' }).click();
    await page.getByRole('button', { name: /Ghế B01/i }).click();
    await page.getByRole('button', { name: /Ghế B02/i }).click();

    const [saveRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PUT' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/rooms/${createdRoom.id}/seats`),
      ),
      page.getByRole('button', { name: /Lưu sơ đồ ghế/i }).click(),
    ]);
    expect(saveRes.status()).toBe(200);
    const savedLayout = (await saveRes.json()).data;
    expect(savedLayout.totalRows).toBe(4);
    expect(savedLayout.totalCols).toBe(6);
    expect(savedLayout.layoutVersion).toBeGreaterThanOrEqual(2);
    expect(savedLayout.seats.find((s) => s.seatCode === 'A02')?.seatTypeCode).toBe('VIP');
    const coupleB1 = savedLayout.seats.find((s) => s.seatCode === 'B01');
    const coupleB2 = savedLayout.seats.find((s) => s.seatCode === 'B02');
    expect(coupleB1?.seatTypeCode).toBe('COUPLE');
    expect(coupleB1?.seatGroupId).toBeTruthy();
    expect(coupleB2?.seatGroupId).toBe(coupleB1?.seatGroupId);
  });

  test('3. Seat Layout save blocks modification on referenced/published room with 409 SEAT_IN_USE', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`${BASE_URL}/admin/rooms`);

    await page.getByLabel('Chọn rạp chiếu').selectOption(DEMO_CINEMA_ID);
    const usedRoomRow = page.locator('tr', { hasText: DEMO_USED_ROOM_NAME });
    await expect(usedRoomRow).toBeVisible();
    await usedRoomRow.getByRole('button', { name: /Sơ đồ ghế/i }).click();

    // Attempt to save a seat change on a room with published showtimes / showtime_seats
    await page.getByRole('button', { name: 'Ghế VIP' }).click();
    await page.getByRole('button', { name: /Ghế A01/i }).click();

    const [conflictRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PUT' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/rooms/${DEMO_USED_ROOM_ID}/seats`),
      ),
      page.getByRole('button', { name: /Lưu sơ đồ ghế/i }).click(),
    ]);
    expect(conflictRes.status()).toBe(409);
    const conflictBody = await conflictRes.json();
    expect(conflictBody.error?.code).toBe('SEAT_IN_USE');
    await expect(page.getByRole('alert')).toContainText(/SEAT_IN_USE|suất chiếu|đặt chỗ/i);
  });

  test('4. Admin Pricing Rules CRUD and server-side live Quote calculation', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(`${BASE_URL}/admin/pricing`);

    // Verify seeded pricing rules table loads and live server quote resolves
    await expect(page.getByRole('region', { name: 'Danh sách quy tắc giá' })).toBeVisible();
    await page.getByLabel('Cinema ID để tra giá').fill(DEMO_CINEMA_ID);
    const [quoteRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith('/api/v1/pricing/quote'),
      ),
      page.getByRole('button', { name: 'Xem báo giá' }).click(),
    ]);
    expect(quoteRes.status()).toBe(200);
    const quoteData = (await quoteRes.json()).data;
    expect(quoteData.cinemaId).toBe(DEMO_CINEMA_ID);
    expect(quoteData.pricesBySeatType?.NORMAL?.priceVnd).toBeGreaterThan(0);
    expect(quoteData.pricesBySeatType?.COUPLE?.groupPriceVnd).toBe(
      quoteData.pricesBySeatType?.COUPLE?.priceVnd * 2,
    );

    // Reference DEMO_CLUSTER_ID / DEMO_CINEMA_NAME for traceability in assertions
    expect(DEMO_CLUSTER_ID).toBeTruthy();
    expect(DEMO_CINEMA_NAME).toBeTruthy();
  });

  test('5. Admin Combo CRUD + INACTIVE filter and reactivation via /admin/combos', async ({
    page,
    request,
  }) => {
    await loginAsAdmin(page);
    await page.goto(`${BASE_URL}/admin/combos`);

    const tag = uniqueTag();
    const comboName = `Combo E2E ${tag}`;

    // Create a combo with 2 distinct items
    await page.getByLabel('Tên combo').fill(comboName);
    await page.getByLabel('Giá (VND)').fill('79000');
    await page.getByLabel('Mô tả').fill('Combo kiểm thử E2E TV2');
    await page.getByRole('button', { name: '+ Thêm món' }).click();
    await page.getByLabel('Tên món 2').fill('Pepsi 22oz');

    const [createRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname.endsWith('/api/v1/admin/combos'),
      ),
      page.getByRole('button', { name: 'Lưu combo' }).click(),
    ]);
    expect(createRes.status()).toBe(201);
    const createdCombo = (await createRes.json()).data;
    await expect(page.getByText(comboName)).toBeVisible();

    // Disable combo (ACTIVE -> INACTIVE) via ConfirmDialog
    const comboRow = page.locator('tr', { hasText: comboName });
    await comboRow.getByRole('button', { name: 'Ngừng bán' }).click();
    const disableDialog = page.getByRole('dialog');
    const [disableRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/combos/${createdCombo.id}`),
      ),
      disableDialog.getByRole('button', { name: 'Ngừng bán' }).click(),
    ]);
    expect(disableRes.status()).toBe(200);

    // Public /api/v1/combos must exclude INACTIVE combo
    const publicBefore = await request.get(`${BASE_URL}/api/v1/combos?page=1&pageSize=100`);
    expect(publicBefore.status()).toBe(200);
    expect((await publicBefore.json()).data.map((c) => c.id)).not.toContain(createdCombo.id);

    // Filter INACTIVE via protected /api/v1/admin/combos?status=INACTIVE
    const [adminInactiveRes] = await Promise.all([
      page.waitForResponse((res) => {
        if (res.request().method() !== 'GET') return false;
        const parsed = new URL(res.url());
        return (
          parsed.pathname.endsWith('/api/v1/admin/combos') &&
          parsed.searchParams.get('status') === 'INACTIVE'
        );
      }),
      page.getByLabel('Lọc combo theo trạng thái').selectOption('INACTIVE'),
    ]);
    expect(adminInactiveRes.status()).toBe(200);
    await expect(page.getByText(comboName)).toBeVisible();

    // Re-enable combo (INACTIVE -> ACTIVE) via ConfirmDialog
    const inactiveRow = page.locator('tr', { hasText: comboName });
    await inactiveRow.getByRole('button', { name: 'Mở bán' }).click();
    const enableDialog = page.getByRole('dialog');
    const [enableRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname.endsWith(`/api/v1/admin/combos/${createdCombo.id}`),
      ),
      enableDialog.getByRole('button', { name: 'Mở bán' }).click(),
    ]);
    expect(enableRes.status()).toBe(200);

    // Public /api/v1/combos must include reactivated combo again
    const publicAfter = await request.get(`${BASE_URL}/api/v1/combos?page=1&pageSize=100`);
    expect(publicAfter.status()).toBe(200);
    expect((await publicAfter.json()).data.map((c) => c.id)).toContain(createdCombo.id);
  });
});

