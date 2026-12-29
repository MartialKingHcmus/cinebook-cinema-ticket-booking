# TV4 — Playwright E2E Readiness & Tiến độ Giai đoạn Hoàn thiện

- **Owner:** TV4 — Trương Lê Vũ Hoàng (`tlvhoang06`)
- **PR #120 base (`origin/develop` sau PR #125):** `5a1cfd1` (đã gồm fix shared Flow 5 của TV1 từ PR #125)
- **Baseline lịch sử:** `5932990` (`593299075cf09e8d29db1f501efcb28139f76871`, sau PR #118) và `cbe3f99` (`cbe3f999b2555df9ff06d8edcbafac807f5c078c`, sau PR #119)
- **Tài liệu đối chiếu:** `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/api-contracts/tv4-ext04-seat-availability-ws.md`, `docs/reports/tv4-evidence-and-flux.md`, `docs/deploy/cloud-cd-runbook.md`
- **File kịch bản E2E:** `e2e/tv4-booking-checkin.spec.js` (**9 kịch bản**, đã tách riêng `/manager/bookings` và `/admin/bookings`) và `e2e/responsive.spec.js` (**13 kịch bản**)

> **Phân biệt rõ bằng chứng local vs CI:** Toàn bộ lượt chạy `e2e/tv4-booking-checkin.spec.js` (**9/9 PASS** trên stack Compose cô lập sạch `cinebook-tv4-iso` có bật EXT-04 WS), `e2e/responsive.spec.js` (**13/13 PASS**) và 15 ảnh chụp viewport là **bằng chứng độc lập chạy tại local** bởi tác giả — **không** phải bằng chứng GitHub Actions CI chạy standalone spec TV4. Shared **Flow 5** trên `develop` từng **FAIL ở CI run `52441155228`** và đã được **TV1 sửa tại PR #125 (`5a1cfd1`)** — **PR #120 không chỉnh sửa shared runner và không claim ownership của PR #125**.

---

## 1. Ma trận kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js` — 9 kịch bản)

Lệnh chạy trên stack cô lập sạch `cinebook-tv4-iso` (`E2E_BASE_URL=http://localhost:5183`, `E2E_API_BASE_URL=http://localhost:3011`, `ENABLE_TV4_SEAT_AVAILABILITY_WS=true`, `VITE_SEAT_AVAILABILITY_WS_ENABLED=true`, `VITE_WS_BASE_URL=http://localhost:5183`, truyền đủ `E2E_{CUSTOMER,STAFF,MANAGER,ADMIN}_*`): `npx playwright test e2e/tv4-booking-checkin.spec.js` → **`9 passed (1.1m)`**, `TV4_ISO_EXIT=0`.

| #   | Kịch bản                                                                                                                    | Vai trò  | Thời gian | Cô lập / dọn dữ liệu                                                                                         | Kết quả local (`cinebook-tv4-iso`) |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| 1   | `BLOCKED` (`Ngưng bán`) disabled, chọn `COUPLE` nguyên cặp (`C01–C02`), `SeatPovPreview` đóng bằng `Escape`, hold/release   | Guest    | `2.5s`    | UI release + fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`                          | **`PASS`**                         |
| 2   | Two-browser concurrency / race condition (`409` khi browser B giữ trùng ghế browser A)                                      | Guest×2  | `3.6s`    | Chỉ 1 holder hợp lệ; release hold trong `finally` & xác nhận ghế về `AVAILABLE`                              | **`PASS`**                         |
| 3   | EXT-04 WebSocket qua Nginx proxy (`HOLD_CREATED`/`HOLD_RELEASED`, không lộ PII) & cô lập chéo suất chiếu                    | Guest×3  | `5.6s`    | Bật cả 2 cờ WS; assert 0 frame `primary` rò sang `secondary` & 0 cross-ref HTTP requests                     | **`PASS`**                         |
| 4   | Guest end-to-end: Hold → Checkout → Mock `SUCCEEDED` → `/bookings` → `/tickets/:code` (`403/404` & QR thật) → Hủy/hoàn tiền | Guest×2  | `13.6s`   | Không gửi `Authorization`; email duy nhất; hủy/hoàn tiền trong test & `finally`                              | **`PASS`**                         |
| 5   | Guest Mock Payment `FAILED` trả ghế về `AVAILABLE` và giữ trạng thái lỗi khi tra cứu `/bookings` (không có vé)              | Guest    | `9.4s`    | Không gửi `Authorization`; poll xác nhận ghế về `AVAILABLE`; fallback release hold                           | **`PASS`**                         |
| 6   | Customer `/account/bookings` (`Lịch sử đặt vé`) & hủy/hoàn tiền từ `/bookings/:bookingCode`                                 | Customer | `11.1s`   | Pre-flight API login; hủy/hoàn tiền trong `finally` nếu còn mở                                               | **`PASS`**                         |
| 7   | Staff `/staff/check-ins` (`200`) + check-in trùng (`409`) + `/staff/showtimes/:id/attendees`                                | Mgr/C/St | `14.6s`   | Phim ngắn nhất (`durationMinutes` tăng dần), chỉ retry `409 SHOWTIME_OVERLAP`, fallback check buffer+ghế đơn | **`PASS`**                         |
| 8   | Scoped PII-masked table trên `/manager/bookings` (`<h1>Điều phối đơn đặt vé</h1>`, `0` `ticket-qr-token`)                   | Manager  | `2.2s`    | `test.skip` nếu thiếu `E2E_MANAGER_*`; kiểm tra HTTP `200` `GET /manager/bookings`                           | **`PASS`**                         |
| 9   | PII-masked table trên `/admin/bookings` (`<h1>Điều phối đơn đặt vé</h1>`, `0` `ticket-qr-token`)                            | Admin    | `2.4s`    | **Tách riêng:** `test.skip` rõ ràng nếu thiếu `E2E_ADMIN_*` (không gộp chung im lặng với Manager)            | **`PASS`**                         |

**Các cải tiến fixture & selector trong PR #120 (không sửa business contract, không làm yếu assertion):**

1. `seatButtonLocator()` hỗ trợ cả ghế đơn và ghế đôi thống nhất (`Ghế C01–C02, Đôi, ...`).
2. Test #4 cập nhật nhãn tra cứu `'Người đặt'` và `'Email'` (`exact: true`) sau khi PR #117 bỏ hậu tố `(đã che)`.
3. `loginViaUi()` dùng `#login-password` để tránh đụng strict-mode với nút `"Hiện mật khẩu"`.
4. **Test #7 (hardened sau review TV1):**
   - Sắp xếp phim `now_showing` theo `durationMinutes` tăng dần (`Pororo`, `67` phút) để tạo suất trong khung `60m` không đụng suất `07:00Z` trên DB sạch.
   - **Chỉ** retry HTTP `409` khi `error.code === 'SHOWTIME_OVERLAP'`; các lỗi `409` khác fail rõ ngay lập tức.
   - Fallback bắt buộc kiểm tra thời gian còn lại nằm trong `[10m, 60m]` (đủ buffer cho hold `7m` + checkout + mock payment trước khi đóng bán tại `startAt`, và trong cửa sổ check-in `60m`), ưu tiên suất còn nhiều thời gian nhất, **và** gọi `chooseSafeNonOrphanSeat(candidateSeats)` để xác nhận có ghế đơn `AVAILABLE` hợp lệ trước khi chọn; không có candidate đạt yêu cầu sẽ ném `[FIXTURE_ISOLATION_FAILURE]` kèm lý do chi tiết từng candidate.
   - Đã kiểm chứng cả **negative/fail-closed** trên DB bẩn cũ `cinebook` (`24` lần `409 SHOWTIME_OVERLAP`, các suất `07:00Z` bị từ chối rõ ngoài khung `[10m, 60m]`) và **positive `9/9 PASS`** trên DB cô lập sạch `cinebook-tv4-iso`.
   - Giữ nguyên assertion check-in lần đầu `HTTP 200` và duplicate verify `HTTP 409`.
5. **Tách Test #8 (Manager) và Test #9 (Admin):** Hiển thị `SKIPPED` rõ ràng khi thiếu `E2E_ADMIN_*`.
6. Cập nhật heading `'Quản lý đơn đặt vé'` → `'Điều phối đơn đặt vé'` theo `ManagerBookingsPage.jsx:664`.

---

## 2. Kết quả `e2e/responsive.spec.js` & Ảnh chụp 3 Viewport (baseline `5932990`, local)

- **`e2e/responsive.spec.js`:** `npx playwright test e2e/responsive.spec.js` → **`13 passed (25.1s)`**, `RESP_EXIT=0` (góc nhìn ghế 16:9 xoay ngang, biểu đồ báo cáo `360`/`768`, soát vé & danh sách khách `360×640` → `1440×900`, camera QR không cắt khung).
- **15 ảnh chụp responsive TV4 (lưu ngoài Git tại thư mục artifact):** `seatmap`, `booking-lookup`, `ticket-detail`, `staff-checkin`, `manager-bookings` × `1440×900` / `768×1024` / `390×844` — **15/15 PASS, `overflowPx = 0`**.

---

## 3. Chính sách cô lập dữ liệu & dọn dẹp (Fixture Isolation & Cleanup Policy)

> Kịch bản `e2e/tv4-booking-checkin.spec.js` **chỉ chạy trên database ephemeral cô lập** (Docker Compose / CI run riêng), **tuyệt đối không** chạy lên shared dev hoặc production.

| Thực thể / dữ liệu                  | Kịch bản tạo | Cơ chế dọn dẹp & lý do                                                                                                                                      |
| ----------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active `seat_holds`                 | #1, #2, #3   | Giải phóng chủ động qua UI hoặc fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`, poll xác nhận ghế về `AVAILABLE`.                   |
| `CONFIRMED` booking (chưa check-in) | #4, #6, #7\* | Hủy/hoàn tiền qua UI hoặc fallback `POST /bookings/:bookingCode/cancel` trong `finally` để trả ghế về `AVAILABLE`; dòng audit giữ bất biến theo governance. |
| `PAYMENT_FAILED` guest booking      | #5           | Ghế tự giải phóng về `AVAILABLE`. Dòng đơn lỗi giữ bất biến (không hard-delete qua API runtime), dùng email giả có hậu tố duy nhất `qa-tv4-fail-<tag>`.     |
| Suất gần giờ & vé đã `CHECKED_IN`   | #7           | Không thể xóa cứng qua API runtime (bảo toàn lịch sử check-in/tài chính). Khi chạy lặp hết slot trống sẽ báo rõ `[FIXTURE_ISOLATION_FAILURE]`.              |

_\*Ở kịch bản #7, `finally` chỉ gọi cancel/refund khi test dừng trước lúc check-in thành công._

---

## 4. Hợp đồng biến môi trường khi chạy harness TV1 / Local

| Biến môi trường                            | Mặc định / Hành vi                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `E2E_BASE_URL` / `WEB_BASE_URL`            | `http://localhost:5173` (hoặc `http://localhost:5183` khi chạy stack cô lập riêng)                                       |
| `E2E_API_BASE_URL` / `CORE_API_BASE_URL`   | `http://localhost:3001` (hoặc `http://localhost:3011`, tự chuẩn hóa `/api/v1`)                                           |
| `VITE_API_BASE_URL` / `VITE_WS_BASE_URL`   | `VITE_API_BASE_URL=<api-origin>/api/v1`, `VITE_WS_BASE_URL=<web-origin>` (khi chạy Docker Compose local)                 |
| `ENABLE_TV4_SEAT_AVAILABILITY_WS`          | `true`/`1` — cờ bật WebSocket phía Core (cần `ENABLE_TV4_SEAT_RESERVATIONS=true`)                                        |
| `VITE_SEAT_AVAILABILITY_WS_ENABLED`        | `true`/`1` — cờ bật WebSocket phía Web (**cần bật cả hai cờ** để chạy kịch bản #3)                                       |
| `E2E_{CUSTOMER,STAFF,MANAGER,ADMIN}_EMAIL` | Truyền qua env; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email; thiếu `E2E_ADMIN_*` sẽ `SKIPPED` #9 |

---

## 5. Sổ cái bàn giao TV4 (MVP + Extensions + Cloud CD)

| Hạng mục                         | PR / Branch                                      | Trạng thái                                      |
| -------------------------------- | ------------------------------------------------ | ----------------------------------------------- |
| EXT-05 SeatMap Benchmark         | PR #98 (`feat/tv4-ext05-seatmap-benchmark`)      | **MERGED** (`a2b3b5a`)                          |
| EXT-03 Seat POV Preview          | PR #97 (`feat/tv4-ext03-seat-pov`)               | **MERGED** (`3ef735e`)                          |
| EXT-04 WS Availability           | PR #94 (`feat/tv4-ext04-ws-seat-availability`)   | **MERGED** (`578b615`)                          |
| Playwright E2E TV4 & Docs        | PR #102 (`test/tv4-playwright-e2e-and-progress`) | **MERGED** (`7477850`)                          |
| E2E Race/Login/Isolation Fixes   | PR #110 (`fix/tv4-e2e-race-login-isolation`)     | **MERGED** (`9a183da`)                          |
| Cloud CD Pipeline & Worker Proxy | PR #115 (`chore/tv4-cloud-cd-pipeline`)          | **MERGED** (`f0aed36`)                          |
| Direct PDF, Couple Seat & Polish | PR #117 (`fix/tv4-ticket-print-and-couple-seat`) | **MERGED** (`c2b6bff`)                          |
| Final E2E, Coverage & Evidence   | PR #120 (`docs/tv4-final-evidence-and-e2e`)      | **IN REVIEW** (xử lý findings `0a9e21b` → HEAD) |

---

## 6. Báo cáo Tiến độ TV4 (Tổng kết)

```markdown
## TV4 — Trương Lê Vũ Hoàng

- Đầu việc đã hoàn thành:
  - Hoàn tất MVP (#23, #37, #38, #39, #61–#65), demo seed (#78), SQL benchmark DB-PERF-01 (#82, Q1_seat_map = 0.206 ms SQL), EXT-03/04/05 (#94, #97, #98), E2E harness (#102, #110), Cloud CD pipeline (#115) và hoàn thiện vé PDF/QR/ghế đôi (#117).
  - Xử lý toàn bộ findings TV1 trên PR #120: siết fixture Test 7 (chỉ retry `409 SHOWTIME_OVERLAP`, chọn phim ngắn nhất, kiểm tra buffer `[10m, 60m]` + `chooseSafeNonOrphanSeat`), tách Test 8 (Manager) và Test 9 (Admin có `test.skip`), bổ sung đo coverage V8 local cho cả Core, Payment, Notification và Web, cập nhật chính xác nguồn/SHA/lệnh/output và giới hạn bằng chứng Cloud/Flow 5/SQL benchmark.
- PR / commit / develop base:
  - PR #120 base: `origin/develop @ 5a1cfd1` (sau PR #125 của TV1 fix shared Flow 5).
  - Baseline lịch sử: `5932990` (sau PR #118) và `cbe3f99` (sau PR #119).
  - Branch: `docs/tv4-final-evidence-and-e2e` (`f8c92aa` → `0a9e21b` → `dbe1251` → `214c696` → HEAD cập nhật docs).
- Coverage & CI chính thức trên HEAD `214c696` (PR merge ref `fc8851938298d43213c4dfa2430ab854eacd64a7`):
  - CI run [`52466274514`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274514) / artifact [`coverage-reports` (`18120534137`)](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274514/artifacts/18120534137): Core **82.43%** (`85/90`, `5` skipped), Payment **94.52%** (`22/22`), Notification **91.56%** (`18/18`), Web **74.86%** (**`63/63`, `619/619` PASS**) — tất cả vượt ngưỡng `>= 60%` Lines.
  - Compose run [`52466274532`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274532) / artifact [`18121383541`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274532/artifacts/18121383541): **`ALL_5_FLOWS_PASS`**, `fixtureSource: "dedicated_room"`, `overlapRetries: 0`, `staffCheckIn200: true`, `duplicateCheckInConflict409: true` (nhờ PR #125 của TV1).
- Test thực tế (local standalone, giữ riêng — KHÔNG thay thế CI):
  - `e2e/tv4-booking-checkin.spec.js` (stack sạch `cinebook-tv4-iso` `5183`/`3011`, EXT-04 WS bật): **9/9 PASS** (`1.1m`, `TV4_ISO_EXIT=0`).
  - `e2e/tv4-booking-checkin.spec.js` (negative check trên DB bẩn cũ `cinebook`): Test 7 fail rõ `[FIXTURE_ISOLATION_FAILURE]` (`24` `SHOWTIME_OVERLAP`, suất `07:00Z` ngoài `[10m, 60m]`).
  - `e2e/responsive.spec.js` (`5932990`): **13/13 PASS** (`25.1s`).
  - 15 ảnh chụp responsive TV4 (`5932990`, lưu ngoài Git): **15/15 PASS**, `0px` overflow.
  - Coverage V8 local (giữ riêng đối chiếu với CI): Core **82.53%** (`83/90`, `7` skipped ngoài TV4), Payment **94.52%** (`22/22`), Notification **91.56%** (`18/18`), Web **74.83%** (`62/63`, `616/618` dưới V8; rerun độc lập `public-bootstrap` + `shell-router` **32/32 PASS**).
  - Cloud E2E (`e1a5d03`): **22/23 PASS** (case còn lại: `GET /api/v1/auth/google/capabilities` trả `404` do Google OIDC tắt). Brevo SMTP port `2525` ghi nhận `SENT` phía provider cho 3 email MVP (`VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR`; chưa xác minh độc lập inbox receipt hay HTTPS adapter PR #112).
- Lưu ý còn mở: Shared Flow 5 từng FAIL tại `52441155228` đã được TV1 sửa tại PR #125 (`5a1cfd1`, PR #120 không claim ownership); đồng nhất mô tả §2.10/§2.11 (`tv4-booking-api.md`) và rà soát `403`/`404` (`booking-tickets/service.js:80-85`) tách PR riêng; merge `develop → main` & Environment `cloud-demo` chờ owner repo.
- Trạng thái: READY FOR FINAL APPROVAL
```
