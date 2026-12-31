import { expect, test } from '@playwright/test';

const webOrigin = process.env.E2E_BASE_URL || 'http://localhost:5173';
const apiOrigin = process.env.E2E_API_BASE_URL || 'http://localhost:3001';
const id = '11111111-1111-4111-8111-111111111111';

test.describe('Responsive - góc nhìn từ ghế', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true });

  test('cho vuốt, đặt lại và giữ khung 16:9 khi xoay ngang', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Kịch bản vuốt dùng cảm ứng mô phỏng qua CDP.');
    const response = await request.get(apiOrigin + '/api/v1/showtimes?pageSize=20');
    expect(response.ok()).toBeTruthy();
    const { data } = await response.json();
    const showtime = data.find((item) => item.isBookable);
    expect(showtime, 'Cần một suất đang mở bán từ dữ liệu demo.').toBeTruthy();

    await page.goto(webOrigin + '/showtimes/' + showtime.id + '/seats');
    const trigger = page.getByRole('button', { name: 'Phóng to mô phỏng góc nhìn từ ghế' });
    await trigger.tap();
    const scene = page.getByTestId('pov-modal-viewport');
    const dialog = page.getByRole('dialog');
    await expect(scene).toBeVisible();
    const portrait = await scene.boundingBox();
    expect(portrait.width).toBeGreaterThanOrEqual(350);

    const touch = await page.context().newCDPSession(page);
    const point = (ratio) => ({
      x: Math.round(portrait.x + portrait.width * ratio),
      y: Math.round(portrait.y + portrait.height / 2),
    });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.7)] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(0.3)] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(scene).not.toHaveAttribute('data-look-x', '0');
    await dialog.getByRole('button', { name: 'Đặt lại góc nhìn' }).tap();
    await expect(scene).toHaveAttribute('data-look-x', '0');

    await page.setViewportSize({ width: 640, height: 360 });
    await expect
      .poll(async () => {
        const { width, height } = await scene.boundingBox();
        return Math.abs(width / height - 16 / 9);
      })
      .toBeLessThan(0.01);
    for (const name of ['Đóng', 'Đặt lại góc nhìn']) {
      await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({
        ratio: 1,
      });
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test.describe('Responsive - báo cáo quản trị', () => {
  for (const width of [360, 768]) {
    test('giữ biểu đồ trong viewport ' + width, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      const row = {
        id,
        label: 'Rạp chiếu phim điện ảnh trung tâm '.repeat(5).trim(),
        sold: 1000,
        revenueVnd: 1234567890,
        occupancyPercent: 98.54,
      };
      await page.route('**/api/v1/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        const headers = {
          'access-control-allow-origin': new URL(webOrigin).origin,
          'access-control-allow-credentials': 'true',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers':
            route.request().headers()['access-control-request-headers'] || 'authorization',
        };
        if (route.request().method() === 'OPTIONS') {
          return route.fulfill({ status: 204, headers });
        }
        let data = [];
        if (['/api/v1/auth/session', '/api/v1/auth/refresh'].includes(path)) {
          data = {
            accessToken: 'responsive-fixture',
            tokenType: 'Bearer',
            expiresIn: 900,
            user: {
              id,
              email: 'responsive-admin@example.test',
              fullName: 'Quản trị thử nghiệm',
              status: 'ACTIVE',
              roles: ['admin'],
            },
          };
        } else if (path.endsWith('/reports/overview')) {
          data = {
            metadata: {
              coreReadAt: '2026-12-01T00:00:00Z',
              paymentConsistency: 'eventual',
              timeZone: 'Asia/Ho_Chi_Minh',
              revenueTime: 'occurredAt',
              attendanceTime: 'startAt',
            },
            totals: row,
            byCinema: [row],
            byMovie: [row],
            daily: [],
          };
        }
        return route.fulfill({ headers, json: { data, meta: { requestId: id } } });
      });
      await page.goto(webOrigin + '/admin/reports');
      await expect(page.locator('.recharts-pie-sector').first()).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
    });
  }
});

test.describe('Responsive - soát vé & danh sách khách', () => {
  const showtimeA = '22222222-2222-4222-8222-222222222222';
  const showtimeB = '33333333-3333-4333-8333-333333333333';

  async function mockStaffApi(page) {
    const corsHeaders = (route) => ({
      'access-control-allow-origin': new URL(webOrigin).origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers':
        route.request().headers()['access-control-request-headers'] ||
        'authorization, content-type',
    });

    await page.route('**/api/v1/**', (route) => {
      const headers = corsHeaders(route);
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers });
      }
      const url = new URL(route.request().url());
      const path = url.pathname;
      let body = null;
      try {
        body = route.request().postDataJSON?.() || null;
      } catch {
        body = null;
      }

      if (['/api/v1/auth/session', '/api/v1/auth/refresh'].includes(path)) {
        return route.fulfill({
          headers,
          json: {
            data: {
              accessToken: 'staff-responsive-fixture',
              tokenType: 'Bearer',
              expiresIn: 900,
              user: {
                id,
                email: 'staff-responsive@example.test',
                fullName: 'Nhân viên thử nghiệm',
                status: 'ACTIVE',
                roles: ['staff'],
              },
            },
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/showtimes')) {
        const now = Date.now();
        const items = [showtimeA, showtimeB].map((stId, idx) => ({
          id: stId,
          movieId: `movie-${idx + 1}`,
          cinemaId: 'cinema-1',
          roomId: `room-${idx + 1}`,
          format: idx === 0 ? 'IMAX' : '2D',
          startAt: new Date(now + (idx === 0 ? 15 : 95) * 60_000).toISOString(),
          endAt: new Date(now + (idx === 0 ? 135 : 215) * 60_000).toISOString(),
          status: 'on_sale',
        }));
        return route.fulfill({
          headers,
          json: {
            data: url.searchParams.get('status') === 'started' ? [] : items,
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/movies')) {
        return route.fulfill({
          headers,
          json: {
            data: [
              { id: 'movie-1', title: 'Wildwood', posterUrl: null, ageRating: 'T13' },
              {
                id: 'movie-2',
                title: 'Chuyến Tàu Mùa Xuân Đặc Biệt',
                posterUrl: null,
                ageRating: 'P',
              },
            ],
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/cinemas')) {
        return route.fulfill({
          headers,
          json: {
            data: [{ id: 'cinema-1', name: 'Cinebook Central' }],
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/rooms')) {
        return route.fulfill({
          headers,
          json: {
            data: [
              { id: 'room-1', name: 'Phòng 03' },
              { id: 'room-2', name: 'Phòng 05' },
            ],
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/staff/check-ins/verify')) {
        if (body?.qrToken === 'qr-wrong') {
          if (body?.showtimeId === showtimeA) {
            return route.fulfill({
              headers,
              json: {
                data: {
                  eligible: false,
                  status: 'WRONG_SHOWTIME',
                  reasonCode: 'TICKET_WRONG_SHOWTIME',
                  targetShowtimeId: showtimeB,
                  showtimeStartAt: new Date(Date.now() + 95 * 60_000).toISOString(),
                  ticketCode: 'TKWRONG123',
                  bookingCode: 'CBKWRONG1',
                  seatCode: 'E2',
                  customerName: 'Trần Đúng Suất',
                },
                meta: { requestId: id },
              },
            });
          }
          return route.fulfill({
            headers,
            json: {
              data: {
                eligible: true,
                status: 'PENDING_CONFIRMATION',
                ticketCode: 'TKWRONG123',
                bookingCode: 'CBKWRONG1',
                seatCode: 'E2',
                customerName: 'Trần Đúng Suất',
                showtimeId: showtimeB,
                showtimeStartAt: new Date(Date.now() + 95 * 60_000).toISOString(),
                showtimeEndAt: new Date(Date.now() + 215 * 60_000).toISOString(),
              },
              meta: { requestId: id },
            },
          });
        }
        return route.fulfill({
          headers,
          json: {
            data: {
              eligible: true,
              status: 'PENDING_CONFIRMATION',
              ticketCode: 'TKVALID001',
              bookingCode: 'CBKVALID1',
              seatCode: 'F05',
              customerName: 'Nguyễn Văn A',
              showtimeId: body?.showtimeId || showtimeA,
              showtimeStartAt: new Date(Date.now() + 15 * 60_000).toISOString(),
              showtimeEndAt: new Date(Date.now() + 135 * 60_000).toISOString(),
            },
            meta: { requestId: id },
          },
        });
      }

      if (path.endsWith('/attendees')) {
        return route.fulfill({
          headers,
          json: {
            data: [
              {
                ticketCode: 'TKATTEND001',
                bookingCode: 'CBKATTEND1',
                bookingStatus: 'CONFIRMED',
                ticketStatus: 'VALID',
                seatCode: 'F05',
                seatType: 'VIP',
                customerName: 'Nguyễn Văn An Khang Thịnh Vượng',
                checkedInAt: null,
              },
              {
                ticketCode: 'TKATTEND002',
                bookingCode: 'CBKATTEND2',
                bookingStatus: 'CONFIRMED',
                ticketStatus: 'CHECKED_IN',
                seatCode: 'G06',
                seatType: 'STANDARD',
                customerName: 'Lê Thị Bình',
                checkedInAt: new Date().toISOString(),
              },
            ],
            meta: { page: 1, pageSize: 20, totalItems: 2, totalPages: 1, requestId: id },
          },
        });
      }

      return route.fulfill({ headers, json: { data: [], meta: { requestId: id } } });
    });
  }

  for (const vp of [
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
    { width: 640, height: 360 },
    { width: 844, height: 390 },
  ]) {
    test(`không tràn ngang ở ${vp.width}×${vp.height} (soát vé & khách)`, async ({ page }) => {
      await page.setViewportSize(vp);
      await mockStaffApi(page);

      await page.goto(`${webOrigin}/staff/check-ins?showtimeId=${showtimeA}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Soát vé' })).toBeVisible();
      const overflowCheckIn = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(overflowCheckIn).toBe(true);

      await page.goto(`${webOrigin}/staff/showtimes/${showtimeA}/attendees`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Khách tham dự suất chiếu' }),
      ).toBeVisible();
      await expect(page.getByText('TKATTEND001')).toBeVisible();
      const overflowAttendees = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(overflowAttendees).toBe(true);
    });
  }

  test('hộp chọn suất có chiều cao danh sách đủ dùng ở 360×640, camera không cắt khung ngắm và đổi suất đúng giữ kết quả xác minh', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await mockStaffApi(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => new MediaStream(),
        },
      });
    });

    await page.goto(`${webOrigin}/staff/check-ins?showtimeId=${showtimeA}`);
    await page.getByRole('button', { name: 'Đổi suất' }).click();
    const list = page.getByRole('listbox', { name: 'Danh sách suất chiếu' });
    await expect(list).toBeVisible();
    const scrollAreaHeight = await list.evaluate(
      (el) => el.parentElement.getBoundingClientRect().height,
    );
    expect(scrollAreaHeight).toBeGreaterThanOrEqual(260);
    await page.getByRole('button', { name: 'Đóng chọn suất chiếu' }).click();

    // Camera reticle must fit cleanly inside viewport container
    await page.getByRole('button', { name: 'Quét mã QR' }).click();
    const viewport = page.locator('.tv4-qr-viewport');
    const reticle = page.locator('.tv4-qr-reticle');
    await expect(reticle).toBeVisible();
    const vBox = await viewport.boundingBox();
    const rBox = await reticle.boundingBox();
    expect(rBox.width).toBeLessThanOrEqual(vBox.width);
    expect(rBox.height).toBeLessThanOrEqual(vBox.height);
    await page.getByRole('button', { name: 'Đóng', exact: true }).click();

    // Wrong showtime redirect must preserve & display re-verified ticket
    await page.getByLabel('Mã QR vé').fill('qr-wrong');
    await page.getByRole('button', { name: 'Kiểm tra vé' }).click();
    await expect(page.getByText('Vé không thuộc suất chiếu này')).toBeVisible();
    await page.getByRole('button', { name: 'Chuyển sang suất chiếu hợp lệ' }).click();
    await expect(page.getByText('Trần Đúng Suất')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Xác nhận vào rạp' })).toBeVisible();
  });
});
