/**
 * TV2 Playwright E2E Scenarios — Admin Cinema/Cluster/Room CRUD, Seat Layout Save & SEAT_IN_USE Guard,
 * Pricing Rules CRUD + Live Quote, and Combo INACTIVE Filter + Reactivation.
 *
 * Prepared per CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md (§4.2) for integration
 * into TV1's shared Playwright harness / accepted B43 runner on Docker Compose (G4).
 * Do NOT create a separate standalone runner; plug this spec into TV1's shared harness.
 *
 * Repeatability, isolation & cleanup verification design (TV2-01, TV2-03, TV2-04, TV2-05):
 *   - Separates frontend web origin (`E2E_BASE_URL`, default `http://localhost:5173`) from
 *     Core API origin (`E2E_API_BASE_URL`, default `http://localhost:3001`) — never assumes
 *     the frontend origin proxies `/api/v1`.
 *   - Every mutating scenario verifies cleanup authentication (`requireAdminApiToken`) BEFORE
 *     creating any mutating fixtures, generates a unique run suffix (timestamp + random hex),
 *     and verifies public catalog visibility using `q` filter + full pagination (`meta.totalPages`).
 *   - Cleanup (`cleanupEntityStatus`) asserts HTTP 200 and persisted `status === 'INACTIVE'`,
 *     never silently swallows network or HTTP errors, logs exact uncleaned `fixtureId`s, and
 *     explicitly separates `[SCENARIO_FAILURE]` vs `[CLEANUP_FAILURE]` in thrown errors/evidence.
 *   - Negative Seat Layout protection (`409 SEAT_IN_USE`) targets the governed demo room
 *     `40000000-0000-4000-8000-000000000001` (`02_tv2_cinema_room_seat.js`), which has
 *     published showtimes and `showtime_seats` from seeds `06`/`07` — ensuring booking history
 *     is never mutated.
 *   - All admin scenarios skip explicitly with a clear reason when `E2E_ADMIN_EMAIL` or
 *     `E2E_ADMIN_PASSWORD` is not supplied (never hardcode secrets in test source).
 *
 * Prerequisites when executed in TV1's shared Playwright harness:
 *   - E2E_BASE_URL (default: http://localhost:5173) with UI.8 admin routes mounted
 *   - E2E_API_BASE_URL (default: http://localhost:3001) pointing to Core Service API origin
 *   - Docker Compose fullstack running with governed PostgreSQL 17 ACL + demo seeds 01..07
 *   - E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD supplied via test env
 */
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const API_BASE_URL = (
  process.env.E2E_API_BASE_URL ||
  process.env.CORE_API_BASE_URL ||
  'http://localhost:3001'
).replace(/\/$/, '');
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || '';

// Deterministic demo fixture values from 02_tv2_cinema_room_seat.js
const DEMO_CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const DEMO_USED_ROOM_ID = '40000000-0000-4000-8000-000000000001';
const DEMO_USED_ROOM_NAME = 'Phòng 01 - IMAX';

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

/**
 * Verifies Admin API authentication BEFORE creating any mutating fixtures (TV2-05)
 * so cleanup credentials are guaranteed valid and never silently skipped.
 */
async function requireAdminApiToken(request) {
  const res = await request.post(`${API_BASE_URL}/api/v1/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  if (res.status() !== 200) {
    throw new Error(
      `[CLEANUP_AUTH_FAILURE] Pre-flight admin login failed (HTTP ${res.status()}) at ${API_BASE_URL}/api/v1/auth/login`,
    );
  }
  const body = await res.json();
  const token = body?.data?.accessToken;
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error(
      '[CLEANUP_AUTH_FAILURE] Pre-flight admin login response missing data.accessToken',
    );
  }
  return token;
}

/**
 * Searches a public paginated list endpoint on `API_BASE_URL` using optional `q` filter and
 * iterates through all pages (`meta.totalPages`) so assertions never assume page 1 placement.
 */
async function findPublicItemById(request, endpointPath, targetId, { query = '' } = {}) {
  let pageNum = 1;
  let totalPages = 1;
  while (pageNum <= totalPages) {
    const qs = new URLSearchParams({ page: String(pageNum), pageSize: '50' });
    if (query) qs.set('q', query);
    const res = await request.get(`${API_BASE_URL}${endpointPath}?${qs.toString()}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    const items = Array.isArray(body?.data) ? body.data : [];
    const found = items.find((item) => item.id === targetId);
    if (found) return found;
    totalPages = Math.max(1, Number(body?.meta?.totalPages ?? 1));
    pageNum += 1;
  }
  return null;
}

/**
 * Deactivates a created E2E fixture via authenticated PATCH and verifies HTTP 200 + persisted
 * `status === 'INACTIVE'` (TV2-05). Never swallows HTTP or network errors and always records
 * the exact `fixtureId` on failure.
 */
async function cleanupEntityStatus(request, adminToken, { entityType, fixtureId, patchPath }) {
  if (!adminToken) {
    throw new Error(
      `[CLEANUP_FAILURE] Missing adminToken while cleaning ${entityType} (id=${fixtureId}) at ${patchPath}`,
    );
  }
  let res;
  try {
    res = await request.patch(`${API_BASE_URL}${patchPath}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { status: 'INACTIVE' },
    });
  } catch (err) {
    throw new Error(
      `[CLEANUP_FAILURE] Network error cleaning ${entityType} (id=${fixtureId}) at ${patchPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (res.status() !== 200) {
    const bodyText = await res.text().catch(() => '<unreadable body>');
    throw new Error(
      `[CLEANUP_FAILURE] HTTP ${res.status()} cleaning ${entityType} (id=${fixtureId}) at ${patchPath}: ${bodyText}`,
    );
  }
  const payload = await res.json();
  const persistedStatus = payload?.data?.status;
  if (persistedStatus !== 'INACTIVE') {
    throw new Error(
      `[CLEANUP_FAILURE] Expected persisted status=INACTIVE for ${entityType} (id=${fixtureId}) at ${patchPath}, got ${String(persistedStatus)}`,
    );
  }
}

/**
 * Runs all registered cleanup tasks, collects every failure with exact fixture IDs, and
 * throws an error that clearly separates `[SCENARIO_FAILURE]` vs `[CLEANUP_FAILURE]`.
 */
async function finalizeWithVerifiedCleanup(scenarioError, cleanupTasks) {
  const cleanupErrors = [];
  for (const task of cleanupTasks) {
    try {
      await task();
    } catch (err) {
      cleanupErrors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (scenarioError && cleanupErrors.length > 0) {
    const scenarioMsg =
      scenarioError instanceof Error ? scenarioError.message : String(scenarioError);
    throw new Error(
      `[SCENARIO_FAILURE] ${scenarioMsg}\n[CLEANUP_FAILURE] ${cleanupErrors.join(' | ')}`,
    );
  }
  if (cleanupErrors.length > 0) {
    throw new Error(`[CLEANUP_FAILURE] ${cleanupErrors.join(' | ')}`);
  }
  if (scenarioError) {
    throw scenarioError;
  }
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
    const adminToken = await requireAdminApiToken(request);
    let createdClusterId = null;
    let createdCinemaId = null;
    let scenarioError = null;

    try {
      await loginAsAdmin(page);
      await page.goto(`${BASE_URL}/admin/cinemas`);

      const tag = uniqueTag();
      const clusterCode = `E2E-${tag.toUpperCase()}`.slice(0, 32);
      const clusterName = `Cụm E2E ${tag}`;
      const cinemaName = `Rạp E2E ${tag}`;

      // Create cluster
      await page.getByRole('tab', { name: 'Cụm rạp' }).click();
      await page.getByRole('button', { name: 'Thêm cụm rạp' }).click();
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
      createdClusterId = createdCluster.id;
      expect(createdCluster.code).toBe(clusterCode);

      // Create cinema under the new cluster
      await page.getByRole('tab', { name: 'Rạp chiếu' }).click();
      await page.getByRole('button', { name: 'Thêm rạp chiếu' }).click();
      await page
        .getByRole('dialog')
        .getByLabel('Cụm rạp', { exact: true })
        .selectOption(createdCluster.id);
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
      createdCinemaId = createdCinema.id;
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

      // Verify public GET /api/v1/cinemas excludes INACTIVE cinema (filtered + paginated)
      const publicBefore = await findPublicItemById(request, '/api/v1/cinemas', createdCinema.id, {
        query: tag,
      });
      expect(publicBefore).toBeNull();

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

      // Verify public GET /api/v1/cinemas includes reactivated cinema (filtered + paginated)
      const publicAfter = await findPublicItemById(request, '/api/v1/cinemas', createdCinema.id, {
        query: tag,
      });
      expect(publicAfter?.id).toBe(createdCinema.id);
    } catch (err) {
      scenarioError = err;
    }

    const cleanupTasks = [];
    if (createdCinemaId) {
      cleanupTasks.push(() =>
        cleanupEntityStatus(request, adminToken, {
          entityType: 'cinema',
          fixtureId: createdCinemaId,
          patchPath: `/api/v1/admin/cinemas/${createdCinemaId}`,
        }),
      );
    }
    if (createdClusterId) {
      cleanupTasks.push(() =>
        cleanupEntityStatus(request, adminToken, {
          entityType: 'cinema_cluster',
          fixtureId: createdClusterId,
          patchPath: `/api/v1/admin/cinema-clusters/${createdClusterId}`,
        }),
      );
    }
    await finalizeWithVerifiedCleanup(scenarioError, cleanupTasks);
  });

  test('2. Admin Room creation and valid Seat Layout save under governed DB ACL', async ({
    page,
    request,
  }) => {
    const adminToken = await requireAdminApiToken(request);
    let createdRoomId = null;
    let scenarioError = null;

    try {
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
      createdRoomId = createdRoom.id;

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
    } catch (err) {
      scenarioError = err;
    }

    const cleanupTasks = [];
    if (createdRoomId) {
      cleanupTasks.push(() =>
        cleanupEntityStatus(request, adminToken, {
          entityType: 'room',
          fixtureId: createdRoomId,
          patchPath: `/api/v1/admin/rooms/${createdRoomId}`,
        }),
      );
    }
    await finalizeWithVerifiedCleanup(scenarioError, cleanupTasks);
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

  test('4. Admin Pricing Rules create/deactivate CRUD and server-side live Quote verification', async ({
    page,
    request,
  }) => {
    const adminToken = await requireAdminApiToken(request);
    let createdRuleId = null;
    let scenarioError = null;

    try {
      await loginAsAdmin(page);
      await page.goto(`${BASE_URL}/admin/pricing`);

      const tag = uniqueTag();
      const ruleName = `Quy tắc E2E ${tag}`;

      // Create a low-priority rule that does not override seeded cinema rules.
      await expect(page.getByRole('region', { name: 'Danh sách quy tắc giá' })).toBeVisible();
      await page.getByRole('button', { name: 'Thêm quy tắc' }).click();
      const createDialog = page.getByRole('dialog', { name: 'Thêm quy tắc giá' });
      await createDialog.getByLabel('Tên quy tắc').fill(ruleName);
      await createDialog.getByLabel('Phạm vi').selectOption('GLOBAL');
      await createDialog.getByLabel('Loại ghế').selectOption('NORMAL');
      await createDialog.getByLabel('Định dạng', { exact: true }).selectOption('2D');
      await createDialog.getByLabel('Giá mỗi ghế (VND)').fill('89000');

      const [createRuleRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/api/v1/admin/pricing-rules'),
        ),
        createDialog.getByRole('button', { name: 'Thêm quy tắc' }).click(),
      ]);
      expect(createRuleRes.status()).toBe(201);
      const createdRule = (await createRuleRes.json()).data;
      createdRuleId = createdRule.id;
      await page.getByLabel('Tìm quy tắc').fill(ruleName);
      await page.getByRole('button', { name: 'Tìm theo tên quy tắc' }).click();
      await expect(page.getByText(ruleName, { exact: true })).toBeVisible();

      // Deactivate the created rule via ConfirmDialog (PATCH -> INACTIVE)
      const ruleRow = page.locator('tr', { hasText: ruleName });
      await ruleRow.getByRole('button', { name: 'Tắt quy tắc' }).click();
      const dialog = page.getByRole('dialog');
      const [deactivateRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'PATCH' &&
            new URL(res.url()).pathname.endsWith(`/api/v1/admin/pricing-rules/${createdRule.id}`),
        ),
        dialog.getByRole('button', { name: 'Tắt quy tắc' }).click(),
      ]);
      expect(deactivateRes.status()).toBe(200);
      expect((await deactivateRes.json()).data?.status).toBe('INACTIVE');
      createdRuleId = null;

      // Verify live server-side quote calculation on seeded cinema
      await page.getByRole('button', { name: 'Tra giá áp dụng' }).click();
      const quoteDrawer = page.getByRole('dialog', { name: 'Tra giá áp dụng' });
      await quoteDrawer.getByLabel('Rạp chiếu').selectOption(DEMO_CINEMA_ID);
      const [quoteRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/api/v1/pricing/quote'),
        ),
        quoteDrawer.getByRole('button', { name: 'Xem giá' }).click(),
      ]);
      expect(quoteRes.status()).toBe(200);
      const quoteData = (await quoteRes.json()).data;
      expect(quoteData.cinemaId).toBe(DEMO_CINEMA_ID);
      expect(quoteData.pricesBySeatType?.NORMAL?.priceVnd).toBeGreaterThan(0);
      expect(quoteData.pricesBySeatType?.COUPLE?.groupPriceVnd).toBe(
        quoteData.pricesBySeatType?.COUPLE?.priceVnd * 2,
      );
    } catch (err) {
      scenarioError = err;
    }

    const cleanupTasks = [];
    if (createdRuleId) {
      cleanupTasks.push(() =>
        cleanupEntityStatus(request, adminToken, {
          entityType: 'pricing_rule',
          fixtureId: createdRuleId,
          patchPath: `/api/v1/admin/pricing-rules/${createdRuleId}`,
        }),
      );
    }
    await finalizeWithVerifiedCleanup(scenarioError, cleanupTasks);
  });

  test('5. Admin Combo CRUD + INACTIVE filter and reactivation via /admin/combos', async ({
    page,
    request,
  }) => {
    const adminToken = await requireAdminApiToken(request);
    let createdComboId = null;
    let scenarioError = null;

    try {
      await loginAsAdmin(page);
      await page.goto(`${BASE_URL}/admin/combos`);

      const tag = uniqueTag();
      const comboName = `Combo E2E ${tag}`;

      // Create a combo with 2 distinct items via the Create Drawer
      await page.getByRole('button', { name: '+ Tạo combo' }).click();
      await page.getByLabel('Tên combo').fill(comboName);
      await page.getByLabel('Giá bán (VND)').fill('79000');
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
      createdComboId = createdCombo.id;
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

      // Public /api/v1/combos must exclude INACTIVE combo (filtered + paginated)
      const publicBefore = await findPublicItemById(request, '/api/v1/combos', createdCombo.id, {
        query: tag,
      });
      expect(publicBefore).toBeNull();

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

      // Public /api/v1/combos must include reactivated combo again (filtered + paginated)
      const publicAfter = await findPublicItemById(request, '/api/v1/combos', createdCombo.id, {
        query: tag,
      });
      expect(publicAfter?.id).toBe(createdCombo.id);
    } catch (err) {
      scenarioError = err;
    }

    const cleanupTasks = [];
    if (createdComboId) {
      cleanupTasks.push(() =>
        cleanupEntityStatus(request, adminToken, {
          entityType: 'combo',
          fixtureId: createdComboId,
          patchPath: `/api/v1/admin/combos/${createdComboId}`,
        }),
      );
    }
    await finalizeWithVerifiedCleanup(scenarioError, cleanupTasks);
  });
});
