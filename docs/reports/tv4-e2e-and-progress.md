# TV4 — Playwright E2E Readiness & Tiến độ Giai đoạn Hoàn thiện

- **Owner:** TV4 — Trương Lê Vũ Hoàng (`tlvhoang06`)
- **Base nhánh `develop`:** `5932990` (đã gồm PR #114, #115, #116, #117, #118)
- **Tài liệu đối chiếu:** `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/api-contracts/tv4-ext04-seat-availability-ws.md`, `docs/reports/tv4-evidence-and-flux.md`, `docs/deploy/cloud-cd-runbook.md`
- **File kịch bản E2E:** `e2e/tv4-booking-checkin.spec.js` (8 kịch bản) và `e2e/responsive.spec.js` (13 kịch bản)

> **Cập nhật thực thi:** Cả bộ `e2e/tv4-booking-checkin.spec.js` (**8/8 PASS**) và `e2e/responsive.spec.js` (**13/13 PASS**) đã được chạy thực tế trên local Docker Compose stack qua Nginx reverse proxy (`http://localhost:5173`) có bật EXT-04 WebSocket (`ENABLE_TV4_SEAT_AVAILABILITY_WS=true`, `VITE_SEAT_AVAILABILITY_WS_ENABLED=true`).

---

## 1. Ma trận kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js`)

| #   | Kịch bản                                                                                                                    | Vai trò          | Thời gian | Cô lập / dọn dữ liệu                                                                         | Trạng thái trên `5932990` |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------- | -------------------------------------------------------------------------------------------- | ------------------------- |
| 1   | `BLOCKED` (`Ngưng bán`) disabled, chọn `COUPLE` nguyên cặp (`C01–C02`), `SeatPovPreview` đóng bằng `Escape`, hold/release   | Guest            | `3.1s`    | UI release + fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`          | **`PASS`**                |
| 2   | Two-browser concurrency / race condition (`409` khi browser B giữ trùng ghế browser A)                                      | Guest (2 ctx)    | `4.9s`    | Chỉ 1 holder hợp lệ; release hold trong `finally` & xác nhận ghế về `AVAILABLE`              | **`PASS`**                |
| 3   | EXT-04 WebSocket qua Nginx proxy (`HOLD_CREATED`/`HOLD_RELEASED`, không lộ PII) & cô lập chéo suất chiếu                    | Guest (3 ctx)    | `10.2s`   | Bật cả 2 cờ WS; assert 0 frame `primary` rò sang `secondary` & 0 cross-ref HTTP requests     | **`PASS`**                |
| 4   | Guest end-to-end: Hold → Checkout → Mock `SUCCEEDED` → `/bookings` → `/tickets/:code` (`403/404` & QR thật) → Hủy/hoàn tiền | Guest (2 ctx)    | `21.4s`   | Không gửi `Authorization`; email duy nhất; hủy/hoàn tiền trong test & `finally`              | **`PASS`**                |
| 5   | Guest Mock Payment `FAILED` trả ghế về `AVAILABLE` và giữ trạng thái lỗi khi tra cứu `/bookings` (không có vé)              | Guest            | `16.9s`   | Không gửi `Authorization`; poll xác nhận ghế về `AVAILABLE`; fallback release hold           | **`PASS`**                |
| 6   | Customer `/account/bookings` (`Lịch sử đặt vé`) & hủy/hoàn tiền từ `/bookings/:bookingCode`                                 | Customer         | `13.1s`   | Pre-flight API login; hủy/hoàn tiền trong `finally` nếu còn mở                               | **`PASS`**                |
| 7   | Staff `/staff/check-ins` (`200`) + check-in trùng (`409`) + `/staff/showtimes/:id/attendees`                                | Mgr/Cust/Staff   | `13.8s`   | Tái sử dụng suất `on_sale` đang mở khung `[now-10m, now+60m]` khi các phòng 2D bị trùng lịch | **`PASS`**                |
| 8   | Scoped PII-masked table trên `/manager/bookings` và `/admin/bookings` (`<h1>Điều phối đơn đặt vé</h1>`, không lộ QR)        | Manager (+Admin) | `4.7s`    | Kiểm tra HTTP `200` `GET /manager/bookings` và `0` phần tử `ticket-qr-token`                 | **`PASS`**                |

**Đồng bộ selector trong nhánh này (không làm yếu assertion):**

1. `seatButtonLocator()` hỗ trợ cả ghế đơn và ghế đôi thống nhất (`Ghế C01–C02, Đôi, ...`).
2. Test #4 cập nhật nhãn tra cứu `'Người đặt'` và `'Email'` (`exact: true`) sau khi PR #117 bỏ hậu tố `(đã che)`.
3. `loginViaUi()` dùng `#login-password` để tránh đụng strict-mode với nút `"Hiện mật khẩu"`.
4. Test #7 tái sử dụng suất `on_sale` đang mở khung check-in nếu toàn bộ phòng 2D bị trùng khung giờ với dữ liệu seed (tương tự Flow 5 `a2a5d3a`).
5. Test #8 cập nhật heading từ `'Quản lý đơn đặt vé'` sang `'Điều phối đơn đặt vé'` theo `ManagerBookingsPage.jsx:664`.

---

## 2. Kết quả `e2e/responsive.spec.js` & Ảnh chụp 3 Viewport

- **`e2e/responsive.spec.js`:** **13/13 PASS (`25.1s`)** (góc nhìn ghế 16:9 xoay ngang, biểu đồ báo cáo `360`/`768`, soát vé & danh sách khách `360×640` → `1440×900`, camera QR không cắt khung).
- **15 ảnh chụp responsive TV4 (lưu ngoài Git tại thư mục artifact):** `seatmap`, `booking-lookup`, `ticket-detail`, `staff-checkin`, `manager-bookings` × `1440×900` / `768×1024` / `390×844` — **15/15 PASS, `overflowPx = 0`**.

---

## 3. Chính sách cô lập dữ liệu & dọn dẹp (Fixture Isolation & Cleanup Policy)

> Kịch bản `e2e/tv4-booking-checkin.spec.js` **chỉ chạy trên database ephemeral cô lập** (Docker Compose / CI run riêng), **tuyệt đối không** chạy lên shared dev hoặc production.

| Thực thể / dữ liệu                  | Kịch bản tạo | Cơ chế dọn dẹp & lý do                                                                                                                                             |
| ----------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Active `seat_holds`                 | #1, #2, #3   | Giải phóng chủ động qua UI hoặc fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`, poll xác nhận ghế về `AVAILABLE`.                          |
| `CONFIRMED` booking (chưa check-in) | #4, #6, #7\* | Hủy/hoàn tiền qua UI hoặc fallback `POST /bookings/:bookingCode/cancel` trong `finally` để trả ghế về `AVAILABLE`; dòng audit giữ bất biến theo governance.        |
| `PAYMENT_FAILED` guest booking      | #5           | Ghế tự giải phóng về `AVAILABLE`. Dòng đơn lỗi giữ bất biến (không hard-delete qua API runtime), dùng email giả có hậu tố duy nhất `qa-tv4-fail-<tag>`.            |
| Suất gần giờ & vé đã `CHECKED_IN`   | #7           | Không thể xóa cứng qua API runtime (bảo toàn lịch sử check-in/tài chính). Khi chạy lặp, kịch bản ưu tiên tái sử dụng suất `on_sale` hợp lệ đang mở khung check-in. |

_\*Ở kịch bản #7, `finally` chỉ gọi cancel/refund khi test dừng trước lúc check-in thành công._

---

## 4. Hợp đồng biến môi trường khi chạy harness TV1 / Local

| Biến môi trường                            | Mặc định / Hành vi                                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `E2E_BASE_URL` / `WEB_BASE_URL`            | `http://localhost:5173` (origin frontend / Nginx proxy)                                                                    |
| `E2E_API_BASE_URL` / `CORE_API_BASE_URL`   | `http://localhost:3001` (tự chuẩn hóa `/api/v1`)                                                                           |
| `VITE_API_BASE_URL` / `VITE_WS_BASE_URL`   | `VITE_API_BASE_URL=http://localhost:3001/api/v1`, `VITE_WS_BASE_URL=http://localhost:5173` (khi chạy Docker Compose local) |
| `ENABLE_TV4_SEAT_AVAILABILITY_WS`          | `true`/`1` — cờ bật WebSocket phía Core (cần `ENABLE_TV4_SEAT_RESERVATIONS=true`)                                          |
| `VITE_SEAT_AVAILABILITY_WS_ENABLED`        | `true`/`1` — cờ bật WebSocket phía Web (**cần bật cả hai cờ** để chạy kịch bản #3)                                         |
| `E2E_{CUSTOMER,STAFF,MANAGER,ADMIN}_EMAIL` | Truyền qua env; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email (không hardcode mật khẩu)              |

---

## 5. Sổ cái bàn giao TV4 (MVP + Extensions + Cloud CD)

| Hạng mục                         | PR / Branch                                      | Trạng thái                         |
| -------------------------------- | ------------------------------------------------ | ---------------------------------- |
| EXT-05 SeatMap Benchmark         | PR #98 (`feat/tv4-ext05-seatmap-benchmark`)      | **MERGED** (`a2b3b5a`)             |
| EXT-03 Seat POV Preview          | PR #97 (`feat/tv4-ext03-seat-pov`)               | **MERGED** (`3ef735e`)             |
| EXT-04 WS Availability           | PR #94 (`feat/tv4-ext04-ws-seat-availability`)   | **MERGED** (`578b615`)             |
| Playwright E2E TV4 & Docs        | PR #102 (`test/tv4-playwright-e2e-and-progress`) | **MERGED** (`7477850`)             |
| E2E Race/Login/Isolation Fixes   | PR #110 (`fix/tv4-e2e-race-login-isolation`)     | **MERGED** (`9a183da`)             |
| Cloud CD Pipeline & Worker Proxy | PR #115 (`chore/tv4-cloud-cd-pipeline`)          | **MERGED** (`f0aed36`)             |
| Direct PDF, Couple Seat & Polish | PR #117 (`fix/tv4-ticket-print-and-couple-seat`) | **MERGED** (`c2b6bff`)             |
| Final E2E, Coverage & Evidence   | Branch `docs/tv4-final-evidence-and-e2e`         | **READY FOR REVIEW** (tất cả PASS) |

---

## 6. Báo cáo Tiến độ TV4 (Tổng kết)

```markdown
## TV4 — Trương Lê Vũ Hoàng

- Đầu việc đã hoàn thành:
  - Hoàn tất toàn bộ backend/frontend MVP (#23, #37, #38, #39, #61–#65), demo seed (#78), DB-PERF-01 (#82), các mở rộng EXT-03/04/05 (#94, #97, #98), E2E harness (#102, #110), Cloud CD pipeline (#115) và hoàn thiện vé PDF/QR/ghế đôi (#117).
  - Triển khai & kiểm chứng Cloud Demo (Cloudflare Worker + Render 3 services + Neon PG17 + Brevo SMTP port 2525 gửi thật 3 email MVP `VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR`).
  - Đồng bộ selector trong `e2e/tv4-booking-checkin.spec.js` theo UI mới (`5932990`), chạy xác nhận toàn bộ E2E + EXT-04 WS + responsive + chụp 15 ảnh 3 viewport + đo coverage V8 thực tế cho Web & Core.
- PR / commit / develop base:
  - Base: `origin/develop @ 5932990` (sau PR #118).
  - Branch hiện tại: `docs/tv4-final-evidence-and-e2e`.
- Test thực tế & kết quả:
  - `e2e/tv4-booking-checkin.spec.js` (Nginx proxy + EXT-04 WS): **8/8 PASS** (`1.5m`).
  - `e2e/responsive.spec.js`: **13/13 PASS** (`25.1s`).
  - Ảnh chụp responsive 3 viewport (5 màn hình TV4 × `1440×900` / `768×1024` / `390×844`): **15/15 PASS**, `0px` overflow.
  - `@cinebook/core-service` coverage (PG17 cô lập `cinebook-pg17-tv4-test`): **83/90 passed (7 skipped ngoài TV4), 789/814 tests passed**, **82.53% Lines** (`seat-reservations` 88.62%, `bookings` 84.99%, `booking-tickets` 93.84%, `admin-bookings` 92.02%).
  - `@cinebook/web` coverage: **62/63 passed (616/618 tests)** dưới V8 instrumentation, **74.83% Lines** (`booking` 81.02%, `booking-lookup` 82.73%, `tickets` 72.00%, `staff-check-in` 73.01%, `admin-bookings` 61.54%); 2 test lazy-route timeout `1000ms` trong `shell-router.test.jsx` dưới V8 đã pass **32/32** khi chạy độc lập cùng `public-bootstrap.test.jsx` (`48.74s`).
- Evidence / tài liệu: `e2e/tv4-booking-checkin.spec.js`, `docs/reports/tv4-evidence-and-flux.md`, `docs/reports/tv4-e2e-and-progress.md`, 15 PNG ngoài Git để nộp báo cáo.
- Blocker / Việc chờ ngoài TV4: Nhóm merge `develop → main` trước khi chuyển Render sang `main` và kích hoạt CD tự động; owner repo (`MartialKingHcmus`) tùy chọn tạo Environment `cloud-demo` cho environment-scoped secrets; TV1 xử lý trusted proxy/rate limiting production.
- Trạng thái: READY FOR FINAL REVIEW
```
