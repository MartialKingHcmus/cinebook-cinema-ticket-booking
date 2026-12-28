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
        if (path.endsWith('/auth/refresh')) {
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
