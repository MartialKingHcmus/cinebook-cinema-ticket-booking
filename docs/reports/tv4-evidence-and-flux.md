# TV4 — Bằng chứng Bảo vệ Đồ án & Kiến trúc Luồng Dữ liệu Flux

- **Owner:** TV4 — Trương Lê Vũ Hoàng (`tlvhoang06`)
- **PR #120 base (`origin/develop` sau PR #125):** `5a1cfd1` (đã gồm fix shared Flow 5 của TV1 từ PR #125)
- **Baseline lịch sử:** `5932990` (`593299075cf09e8d29db1f501efcb28139f76871`, sau PR #118) và `cbe3f99` (`cbe3f999b2555df9ff06d8edcbafac807f5c078c`, sau PR #119)
- **Chuỗi commit PR #120:** `f8c92aa` → `0a9e21b` → `dbe1251` → `214c696` (merge `5a1cfd1`, CI 4/4 PASS) → commit cập nhật bảng coverage CI & base docs
- **Tài liệu đối chiếu:** `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`, `docs/04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`, `docs/deploy/cloud-cd-runbook.md`, `docs/reports/tv4-ext05-http-benchmark.md`
- **Mục tiêu:** Tập hợp sơ đồ Flux thực tế của luồng đặt vé TV4, bảng phân loại quản lý state theo `docs/08`, sổ cái PR đầy đủ, số liệu coverage/E2E/responsive thực tế (tách bạch rõ bằng chứng **local standalone** và **CI**), bằng chứng triển khai Cloud & CD và danh mục kiểm chứng bảo mật/concurrency phục vụ bảo vệ đồ án.

---

## 1. Kiến trúc Flux / Unidirectional Data Flow của phân hệ Đặt vé (`apps/web/src/features/booking/`)

Toàn bộ state tạm thời của luồng giữ ghế → checkout nằm **thuần trong bộ nhớ React** (`BookingProvider` dùng `useReducer` — tuyệt đối không lưu `holdToken`, `accessToken`, `qrToken` hay `selectedSeatIds` vào `localStorage`/`sessionStorage`).

```mermaid
flowchart TD
    UI["SeatMapPage / CheckoutPage"] -->|"dispatch(action)"| REDUCER["bookingReducer (booking-context.js)"]
    REDUCER -->|"nextState"| CTX["BookingContext.Provider (in-memory)"]
    CTX -->|"useBooking()"| UI
    UI -->|"useQuery / useMutation"| TQ["TanStack Query (Server State)"]
    TQ -->|"GET /seats, POST /seat-holds, POST /bookings"| API["Core Service API (Server-Authoritative)"]
    WS["EXT-04 WebSocket (/ws/seat-availability)"] -->|"HOLD_CREATED / HOLD_RELEASED (no PII)"| TQ
    API -->|"ETag/304, 409 PRICE_CHANGED, Hold DTO"| TQ
    TQ -->|"HOLD_CREATED / HOLD_CLEARED / invalidateQueries"| REDUCER
    URL["URL Params (:showtimeId, ?page, ?status)"] -->|"useParams / useSearchParams"| UI
```

### Các action thực tế trong `bookingReducer` (`apps/web/src/features/booking/booking-context.js`)

| Action type           | Tác động lên state                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `INIT_SHOWTIME`       | Reset về `initialState` khi chuyển sang suất chiếu khác (`state.showtimeId !== action.showtimeId`)      |
| `SET_SELECTED_SEATS`  | Cập nhật `selectedSeatIds`, xóa `holdIdempotencyKey` và `holdRequestFingerprint`, tùy chọn ghi `notice` |
| `HOLD_CREATED`        | Lưu `activeHold`, đồng bộ `selectedSeatIds`, reset cả hold và checkout idempotency keys                 |
| `HOLD_CLEARED`        | Xóa `activeHold` và `comboQuantities`, giữ/bỏ `selectedSeatIds` tùy `keepSelection`, reset toàn bộ keys |
| `SET_COMBO_QUANTITY`  | Cập nhật số lượng combo (xóa key nếu `<= 0`), reset `checkoutIdempotencyKey`                            |
| `ENSURE_HOLD_KEY`     | Tạo hoặc tái sử dụng UUIDv4 `Idempotency-Key` theo `holdRequestFingerprint`                             |
| `ROTATE_HOLD_KEY`     | Hủy key cũ khi đổi ý định thao tác giữ ghế                                                              |
| `ENSURE_CHECKOUT_KEY` | Tạo hoặc tái sử dụng UUIDv4 `Idempotency-Key` theo `checkoutRequestFingerprint`                         |
| `ROTATE_CHECKOUT_KEY` | Hủy key cũ khi cần retry checkout mới (ví dụ sau khi người dùng xác nhận giá mới `409 PRICE_CHANGED`)   |
| `SET_NOTICE`          | Hiển thị thông báo ngữ cảnh (hết hạn giữ ghế, ghế chuyển sang `BLOCKED`, v.v.)                          |
| `RESET`               | Đưa toàn bộ booking context về `initialState`                                                           |

### Ma trận phân loại State theo `docs/08`

| Loại state                 | Công cụ sử dụng                             | Ví dụ cụ thể trong TV4                                                                                                 |
| -------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Server State**           | TanStack Query (`useQuery` / `useMutation`) | `bookingQueryKeys.showtimeSeats(showtimeId)`, `bookingQueryKeys.activeCombos()`, `bookingLookupQueryKeys.detail(code)` |
| **Cross-component State**  | React Context + `useReducer`                | `BookingProvider` (`activeHold`, `selectedSeatIds`, `comboQuantities`, `hold/checkoutIdempotencyKey`)                  |
| **Shareable Filter / Nav** | React Router URL Params / Query             | `:showtimeId`, `:bookingCode`, `:ticketCode`, `?page`, `?status` trên `MyBookingsPage` / `ManagerBookingsPage`         |
| **Local UI State**         | `useState` cục bộ                           | Trạng thái mở `<Dialog>` góc nhìn 3D (`SeatPovPreview`), góc nhìn hover ghế, hộp thoại xác nhận hủy/check-in           |

---

## 2. Sổ cái Pull Request thuộc phạm vi TV4 (base `origin/develop @ cbe3f99`)

| PR   | Nhánh / Nội dung                                                                             | Trạng thái trên `develop` | Ghi chú chính                                                                                      |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------- |
| #23  | Seat Reservations API (`GET /seats`, `POST /seat-holds`, `DELETE /holds`)                    | **Merged** (`e938441`)    | Guest bootstrap vs ETag/304, atomic `COUPLE`, advisory locks, 7m hold TTL                          |
| #37  | Booking Lookup, Customer History, Ticket QR & Staff Check-in (`T4-04`)                       | **Merged** (`07b3e0b`)    | Masking PII, cluster scope, `checkInTicketAtomically`                                              |
| #38  | Bookings Checkout, Pricing, Webhook HMAC, Refund & Sweeper (`T4-02/03`)                      | **Merged** (`404f829`)    | Server-authoritative pricing, `409 PRICE_CHANGED`, immutable email snapshot                        |
| #39  | Manager Scoped Queries & Admin Operational Cancel (`T4-05`)                                  | **Merged** (`e3b4e06`)    | `REPEATABLE READ READ ONLY`, shared `refundService`                                                |
| #61  | Frontend SeatMap, 3D POV Preview & Checkout (`booking/`)                                     | **Merged** (`39d85a0`)    | Shared UI v1.0, `<Dialog>` POV, `CURRENT_HOLD`/`BLOCKED`, refresh reconcile                        |
| #62  | Frontend Booking Lookup (`booking-lookup/`)                                                  | **Merged** (`3e0230c`)    | Tra cứu công khai, guest access, cancel flow                                                       |
| #63  | Frontend Customer History & Ticket Detail (`tickets/`)                                       | **Merged** (`96e5df7`)    | Token `--ticket-*` / `--qr-*`, phân trang URL                                                      |
| #64  | Frontend Staff Check-in & Attendees (`staff-check-in/`)                                      | **Merged** (`5f81d16`)    | Cluster scope, xác nhận check-in qua `ConfirmDialog`                                               |
| #65  | Frontend Manager & Admin Bookings (`admin-bookings/`)                                        | **Merged** (`727bd27`)    | Lọc vận hành, operational cancel, responsive table                                                 |
| #78  | Seed `showtime_seats` cho 6 suất demo `on_sale` (`feat/tv4-showtime-seats-demo-seed`)        | **Merged** (`5d073e1`)    | Idempotent seed, không ghi đè ghế đã giữ/đặt                                                       |
| #82  | Benchmark `DB-PERF-01` trên PostgreSQL 17.12 (`docs/tv4-performance-benchmark-and-evidence`) | **Merged** (`b6cc809`)    | SQL `Q1_seat_map = 0.206 ms` (`EXPLAIN ANALYZE`, không phải HTTP SLA), 8 indexes, rollback `34→26` |
| #94  | EXT-04 WebSocket Seat Availability (`feat/tv4-ext04-ws-seat-availability`)                   | **Merged** (`578b615`)    | `HOLD_CREATED`/`HOLD_RELEASED` không lộ PII, cô lập suất chiếu, fallback polling 5s                |
| #97  | EXT-03 Seat POV Preview (`feat/tv4-ext03-seat-pov`)                                          | **Merged** (`3ef735e`)    | Mô phỏng phối cảnh 3D từ tọa độ sơ đồ ghế, đóng bằng `Escape`                                      |
| #98  | EXT-05 HTTP SeatMap Benchmark (`feat/tv4-ext05-seatmap-benchmark`)                           | **Merged** (`a2b3b5a`)    | Script benchmark HTTP đầu-cuối & raw JSON evidence                                                 |
| #102 | Playwright E2E TV4 & Tiến độ (`test/tv4-playwright-e2e-and-progress`)                        | **Merged** (`7477850`)    | 8 kịch bản E2E `e2e/tv4-booking-checkin.spec.js` (nay tách thành 9 kịch bản ở PR #120)             |
| #110 | Sửa race/login/isolation cho E2E TV4 (`fix/tv4-e2e-race-login-isolation`)                    | **Merged** (`9a183da`)    | UUIDv4/guest cookie, deterministic `loginViaUi`, cô lập khung giờ phòng Test #7                    |
| #115 | Cloud CD Pipeline & Cloudflare Worker Proxy (`chore/tv4-cloud-cd-pipeline`)                  | **Merged** (`f0aed36`)    | GitHub Actions CD, proxy `/share/movies/*` SSR, `redactPathname()`, global lock `cloud-demo`       |
| #117 | Direct PDF 1.4, Unified Couple Seat & UI Polish (`fix/tv4-ticket-print-and-couple-seat`)     | **Merged** (`c2b6bff`)    | `ticket-pdf.js`, `print:hidden`, ghép ghế đôi `C01–C02`, gỡ `(đã che)` & tinh gọn vé/auth          |

**Các PR tích hợp giao diện/responsive/E2E của nhóm làm baseline:** PR #114 (`23a3948`), PR #116 (`2d9c718` — `feat/refactor-ui`), PR #118 (`5932990` — `fix/tv1-frontend-responsive`), PR #119 (`cbe3f99` — `chore/tv3-final-e2e-and-docs`).

---

## 3. Bằng chứng kiểm thử Local Standalone (KHÔNG phải bằng chứng CI chạy standalone spec)

> **Phân biệt rõ phạm vi bằng chứng:** Các lượt chạy Playwright (`tv4-booking-checkin.spec.js`, `responsive.spec.js`), 15 ảnh chụp viewport và các bảng coverage local bên dưới là **bằng chứng độc lập tác giả chạy trên máy local**, **không** thay thế hay khẳng định rằng GitHub Actions CI chạy standalone spec TV4 hoặc responsive spec. Artifact `coverage-reports` chính thức của CI nằm trên run CI xanh của HEAD PR #120 sau khi push.

### 3.1 Playwright E2E Standalone qua Nginx Proxy (bật EXT-04 WS)

| Bộ kịch bản                                                            | SHA / Môi trường                                                                                                                                                | Lệnh chạy                                                                                           | Kết quả / Output                                                                                                                                                                               |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/tv4-booking-checkin.spec.js`                                      | Working tree sửa review trên base `0a9e21b` (`cbe3f99` + `f8c92aa`), stack Compose cô lập sạch `cinebook-tv4-iso` (`5183`/`3011`, auto demo seed, WS flags bật) | `npx playwright test e2e/tv4-booking-checkin.spec.js` (runner ngoài repo `@playwright/test@1.66.1`) | **`9 passed (1.1m)`**, `TV4_ISO_EXIT=0` — gồm Test #7 tạo suất phim ngắn nhất (`Pororo`, `67` phút) pass `200`/`409` (`14.6s`), Test #8 Manager (`2.2s`) và Test #9 Admin (`2.4s`) tách riêng. |
| `e2e/tv4-booking-checkin.spec.js` (kiểm chứng fail-closed trên DB bẩn) | DB `cinebook` cũ (`5173`/`3001`) nơi cả 4 phòng 2D bị chiếm `[03:00Z–05:53Z]` và suất kế tiếp ở `07:00Z`                                                        | `npx playwright test e2e/tv4-booking-checkin.spec.js`                                               | **`7 passed, 1 failed`** (`TV4_EXIT=1`) — Test #7 fail rõ `[FIXTURE_ISOLATION_FAILURE]` sau `24` lần `409 SHOWTIME_OVERLAP` và từ chối các suất `07:00Z` ngoài khung `[10m, 60m]`.             |
| `e2e/responsive.spec.js`                                               | Baseline `5932990` + spec đồng bộ trên local Compose (`5173`/`3001`)                                                                                            | `npx playwright test e2e/responsive.spec.js`                                                        | **`13 passed (25.1s)`**, `RESP_EXIT=0` — POV 16:9 xoay ngang, biểu đồ báo cáo `360`/`768`, soát vé & danh sách khách `360×640` → `1440×900` không tràn ngang.                                  |

> **Ghi chú về shared Flow 5 trên `develop`:** Kịch bản dùng chung **Flow 5** từng **FAIL tại CI run `52441155228`**. Sau đó **PR #125 (`5a1cfd1`, TV1)** đã sửa shared Flow 5 runner; **PR #120 không chỉnh sửa shared runner và không claim ownership của PR #125**. Kết quả Compose `ALL_5_FLOWS_PASS` trên `214c696` ([run `52466274532`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274532)) đến từ bản fix của PR #125.

### 3.2 Ảnh chụp Responsive 3 Viewport (15 ảnh — lưu ngoài Git để nộp báo cáo)

Kiểm chứng trên **baseline `5932990`** bằng script standalone `capture-tv4-responsive.mjs` (5 màn hình TV4 × 3 viewport `1440×900` / `768×1024` / `390×844`, dữ liệu seed/demo local `CBKHY8N7RCHRJ` / `TKTCRT12TJ`):

| Màn hình          | Route                          | Desktop (`1440×900`) | Tablet (`768×1024`) | Mobile (`390×844`) |
| ----------------- | ------------------------------ | -------------------- | ------------------- | ------------------ |
| Sơ đồ ghế & POV   | `/showtimes/:showtimeId/seats` | `0px` overflow       | `0px` overflow      | `0px` overflow     |
| Tra cứu đơn       | `/bookings/:bookingCode`       | `0px` overflow       | `0px` overflow      | `0px` overflow     |
| Vé điện tử & QR   | `/tickets/:ticketCode`         | `0px` overflow       | `0px` overflow      | `0px` overflow     |
| Soát vé nhân viên | `/staff/check-ins`             | `0px` overflow       | `0px` overflow      | `0px` overflow     |
| Điều phối đơn     | `/manager/bookings`            | `0px` overflow       | `0px` overflow      | `0px` overflow     |

- **Kết luận:** **15/15 PNG PASS (`overflowPx = 0`)**. Ảnh chụp chứa token QR demo local nên **không commit vào repository**.
- **Ghi nhận thẩm mỹ khi soi trực quan 5 ảnh mẫu:** Giao diện sáng/tối đồng nhất, mã QR thật quét được, ghế đôi hiển thị nguyên cặp `G01–G02`..`G07–G08`, ảnh phim mờ ở nền vé rõ nét. Trên màn `1440×900` của trang sơ đồ ghế, thanh Floating Hover Sidebar bên trái chạm nhẹ viền ngoài của khung thẻ sơ đồ ghế nhưng không che cột nhãn hàng `A`–`G`.

### 3.3 Test Coverage (Tách riêng Local V8 & GitHub Actions CI, đối chiếu ngưỡng `>= 60%` Lines mỗi service)

#### A. Bảng Coverage CI chính thức trên HEAD `214c696` (PR merge ref `fc8851938298d43213c4dfa2430ab854eacd64a7`)

- **CI workflow run:** [`52466274514`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274514) (`checks` job `162306932482` — `4m 10s`, `GOV.1` `30s`, `GOV.2` `21s`)
- **Artifact `coverage-reports`:** [run `52466274514` / artifact `18120534137`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274514/artifacts/18120534137)
- **Compose 5-Flow CI run:** [`52466274532`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274532) (`job 162306931909` — **`ALL_5_FLOWS_PASS`**, `fixtureSource: "dedicated_room"`, `overlapRetries: 0`, `staffCheckIn200: true`, `duplicateCheckInConflict409: true`, `rateLimit429Count: 0`; artifact [`18121383541`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52466274532/artifacts/18121383541))

| Service / Package (CI)               | Files / Tests                                                    |  Stmts | Branches |  Funcs | Lines (`>= 60%`) | Trạng thái |
| ------------------------------------ | ---------------------------------------------------------------- | -----: | -------: | -----: | ---------------: | :--------: |
| **`@cinebook/core-service`**         | `85 passed \| 5 skipped (90)` / `791 passed \| 23 skipped (814)` | 81.27% |   70.82% | 88.91% |       **82.43%** |  **PASS**  |
| **`@cinebook/payment-service`**      | `22 passed (22)` / `167 passed (167)` (`8.10s`)                  | 93.91% |   88.66% | 94.51% |       **94.52%** |  **PASS**  |
| **`@cinebook/notification-service`** | `18 passed (18)` / `185 passed (185)` (`5.66s`)                  | 90.29% |   86.55% | 89.24% |       **91.56%** |  **PASS**  |
| **`@cinebook/web`**                  | **`63 passed (63)` / `619 passed (619)`** (`50.93s`)             | 73.01% |   69.96% | 71.91% |       **74.86%** |  **PASS**  |

#### B. Bảng Coverage Local Standalone (V8 `coverage-summary.json`, giữ riêng để đối chiếu với CI)

> **Lưu ý về nguồn số liệu:** Bảng dưới đây là **kết quả đo V8 độc lập tại local** trên container PostgreSQL 17 cô lập `cinebook-pg17-tv4-test` (`127.0.0.1:55432`) cho Core (baseline `5932990`), Payment/Notification (`0a9e21b`) và Web (`5932990`). Giữ riêng hoàn toàn với bảng CI bên trên (ví dụ Web CI `619/619` `74.86%` khác Web local `616/618` `74.83%`).

#### Tổng hợp theo từng service / package (đối chiếu ngưỡng `lines >= 60%`)

| Service / Package                    | Lệnh chạy                                                                                                                                 | Files / Tests                                                                          |  Stmts | Branches |  Funcs |           Lines (`>= 60%`) | Trạng thái |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -----: | -------: | -----: | -------------------------: | :--------: |
| **`@cinebook/core-service`**         | `npx --workspace @cinebook/core-service vitest run --coverage --maxWorkers=1 --testTimeout=30000 --coverage.reportOnFailure=true`         | `83 passed \| 7 skipped (90)` / `789 passed \| 25 skipped (814)` (`345.45s`, exit `0`) | 81.37% |   70.91% | 88.97% | **82.53%** (`6,915/8,378`) |  **PASS**  |
| **`@cinebook/payment-service`**      | `npx --workspace @cinebook/payment-service vitest run --coverage --maxWorkers=1 --testTimeout=30000 --coverage.reportOnFailure=true`      | `22 passed (22)` / `167 passed (167)` (`42.96s`, exit `0`)                             | 93.91% |   88.66% | 94.51% |     **94.52%** (`811/858`) |  **PASS**  |
| **`@cinebook/notification-service`** | `npx --workspace @cinebook/notification-service vitest run --coverage --maxWorkers=1 --testTimeout=30000 --coverage.reportOnFailure=true` | `18 passed (18)` / `185 passed (185)` (`39.30s`, exit `0`)                             | 90.29% |   86.55% | 89.24% |     **91.56%** (`673/735`) |  **PASS**  |
| **`@cinebook/web`**                  | `npx --workspace @cinebook/web vitest run --coverage --maxWorkers=1 --testTimeout=30000 --coverage.reportOnFailure=true`                  | `62 passed \| 1 failed (63)` / `616 passed \| 2 failed (618)` (`238.47s`)\*            | 72.99% |   69.98% | 71.83% | **74.83%** (`6,552/8,755`) | **PASS**\* |

_\*Khi bật V8 instrumentation trên Windows jsdom, 2 assertion `findByRole` trong `src/app/shell-router.test.jsx` chạm ngưỡng chờ mặc định `1000ms` do lazy route import chậm. Rerun độc lập không V8 (`npx --workspace @cinebook/web vitest run src/app/public-bootstrap.test.jsx src/app/shell-router.test.jsx --maxWorkers=1 --testTimeout=30000`) đạt **`2 passed (2)`, `32 passed (32)`, `48.74s`, exit `0`**._

#### Chi tiết các module TV4 trong `@cinebook/core-service`

7 file `skipped` trong lượt chạy Core đều ngoài phạm vi TV4 (`ext02-oidc-*.db.test.js`, `ext02-phase5-invariants-and-m4.db.test.js`, `ext02-cr06-sql-proposal.db.test.js`, `reports-performance.test.js`, `reports-payment-http.test.js`).

| Module TV4 (`services/core-service/`) |  Stmts | Branches |   Funcs |      Lines | Dòng phủ    |
| ------------------------------------- | -----: | -------: | ------: | ---------: | ----------- |
| `src/modules/seat-reservations/`      | 86.50% |   78.72% |  95.53% | **88.62%** | `942/1,063` |
| ↳ `availability-events.js` (EXT-04)   | 85.50% |   75.00% | 100.00% | **89.06%** | `57/64`     |
| ↳ `availability-ws.js` (EXT-04)       | 81.29% |   68.39% |  84.09% | **83.45%** | `227/272`   |
| `src/modules/bookings/`               | 83.05% |   74.17% |  91.18% | **84.99%** | `957/1,126` |
| `src/modules/booking-tickets/`        | 92.87% |   77.20% | 100.00% | **93.84%** | `396/422`   |
| `src/modules/admin-bookings/`         | 90.80% |   77.27% |  97.50% | **92.02%** | `150/163`   |

#### Chi tiết các feature TV4 trong `@cinebook/web`

| Feature TV4 (`apps/web/`)      |  Stmts | Branches |  Funcs |      Lines | Dòng phủ    |
| ------------------------------ | -----: | -------: | -----: | ---------: | ----------- |
| `src/features/booking/`        | 79.31% |   70.64% | 81.67% | **81.02%** | `939/1,159` |
| `src/features/booking-lookup/` | 81.90% |   66.42% | 82.14% | **82.73%** | `91/110`    |
| `src/features/tickets/`\*      | 71.84% |   71.61% | 76.81% | **72.00%** | `823/1,143` |
| `src/features/staff-check-in/` | 69.93% |   64.14% | 64.71% | **73.01%** | `487/667`   |
| `src/features/admin-bookings/` | 57.14% |   57.64% | 50.91% | **61.54%** | `200/325`   |

_\*Trong `tickets/`, bộ sinh mã QR thật `qr-code.js` đạt **96.27% Lines**; `ticket-pdf.js` đạt `19.55%` do xuất binary PDF 1.4 trên jsdom chưa có assertion luồng render byte đầy đủ._

---

## 4. Triển khai Cloud Demo & Continuous Deployment (PR #115)

- **Kiến trúc Cloud Demo (không lưu bí mật trong repo/báo cáo):**
  - **Frontend + Same-origin Proxy:** Cloudflare Worker `cinebook-web` (`https://cinebook-web.cinebook-hoang.workers.dev`), phục vụ Static Assets SPA và proxy `/api/*`, `/ws/*`, `/health`, `/ready`, `/docs`, `/docs/*`, `/openapi.json`, `/share/movies/*` (bảo toàn SSR) sang Render với `redirect: 'manual'`, `duplex: 'half'`, fail-closed JSON `502` và `redactPathname()`.
  - **Backend Services:** 3 dịch vụ trên Render (Singapore Free): `cinebook-core`, `cinebook-payment`, `cinebook-notification` (profile `cloud-demo` + Mock Payment).
  - **Database:** Neon PostgreSQL 17 (`cinebook-cloud`, Singapore), đã đồng bộ schema (`Core 23/0`, `Payment 5/0`, `Notification 5/0`, 34 bảng, ACL chuẩn).
  - **Email SMTP (trạng thái backend/provider):** Brevo SMTP cổng `2525` ghi nhận `notification_messages.status = 'SENT'` ở attempt 1 (`1.2–1.6s`) cho cả **3 loại email thuộc phạm vi MVP** do TV1 chốt: `VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR`.
    - **Giới hạn bằng chứng:** `SENT` chỉ xác nhận trạng thái bàn giao từ **backend/provider SMTP**; chưa có kiểm chứng độc lập xác nhận **email đã vào Inbox** (không rơi Spam/bounce) và **không** khẳng định **Brevo HTTPS adapter (PR #112)** đã chạy PASS trên cloud.
    - Không bổ sung template email hủy/hoàn tiền ngoài phạm vi MVP.
- **Kiểm chứng Cloud E2E trước đó (`e1a5d03`):** Đạt **`22/23 PASS`** trên môi trường cloud thật.
  - **1 kịch bản còn lại (không phải PASS):** `GET /api/v1/auth/google/capabilities` trả **`404 NOT_FOUND`** do cờ Google OIDC (`EXT-02`) đang tắt trên `cloud-demo` (router `/api/v1/auth/google` không mount khi flag tắt).
- **Pipeline CD (`PR #115`, `.github/workflows/deploy-cloud.yml`):** Đã xử lý đầy đủ findings `CD-01`..`CD-11` (`VITE_API_BASE_URL=/api/v1`, kiểm chứng provenance commit SHA, deploy backend trước frontend, kiểm soát nhánh/SHA thủ công, polling bản mới thực sự live, proxy SSR `/share/movies/*`, quét secret không in giá trị khớp, và global concurrency lock `deploy-cloud-demo` với `cancel-in-progress: false`).
- **Lưu ý đồng bộ phát hành:** Các dịch vụ Render vẫn giữ ở nhánh `develop` cho tới khi nhóm merge `develop → main`. GitHub Actions secrets đã cấu hình ở cấp repository; việc tách Environment `cloud-demo` do owner repo (`MartialKingHcmus`) thực hiện khi cần.

---

## 5. Danh sách kiểm chứng Bảo mật, Concurrency & Độ tin cậy

- **Chống đặt trùng / race giữ ghế:** Thứ tự khóa thống nhất `movies (FOR SHARE) → rooms (FOR SHARE) → showtimes (FOR SHARE) → showtime_seats (FOR UPDATE, sorted) → seat_holds (FOR UPDATE) → bookings (FOR UPDATE)`, kết hợp PostgreSQL advisory locks cho quota giữ ghế guest/customer và `uq_seat_holds_user_showtime_active`.
- **Ghế đôi nguyên tử (`COUPLE`):** Giao diện gộp cặp ghế đôi thành 1 nút thống nhất (`C01–C02`), backend kiểm tra và khóa cả cặp trong cùng transaction, từ chối ghế lẻ mồ côi (`422`).
- **Chống double check-in:** `checkInTicketAtomically` khóa và chuyển trạng thái nguyên tử trên `tickets` (`CHECKED_IN`), trả `409 TICKET_ALREADY_USED` kèm metadata lần check-in trước; phía UI khóa controls khi request đang chờ và hủy kết quả decode ảnh QR cũ nếu người dùng đổi suất/mã QR.
- **Tính giá server-authoritative:** Checkout đọc lại giá ghế (gồm `COUPLE`) và combo từ TV2; lệch tổng so với `acceptedTotalVnd` trả `409 PRICE_CHANGED`; tổng `<= 0` trả `422 CHECKOUT_TOTAL_ZERO`.
- **Bảo vệ PII, QR & Bí mật:** Không lưu `accessToken`, `holdToken` hay `qrToken` trong persistent storage; DB chỉ lưu `qr_token_hash` SHA-256; immutable snapshot `BOOKING_TICKETS_EMAIL_SNAPSHOT` không chứa raw QR; mask PII trên API tra cứu công khai; frame WebSocket EXT-04 không mang PII và cô lập chéo suất chiếu; `redactPathname()` trong Cloudflare Worker không ghi log token/path nhạy cảm; màn hình `/manager/bookings` và `/admin/bookings` không render `ticket-qr-token`.
- **Fail-closed RBAC & S2S:** Header `Authorization` không xác thực trả `401`; Manager/Staff truy cập ngoài cụm rạp trả `403` (theo `booking-tickets/service.js:80-85`); nút hủy vận hành trên `admin-bookings` kiểm tra chặt `hasAdminRole(user)` (đã test pass với missing user, missing `roles`, legacy string role, empty array); Webhook yêu cầu raw JSON body + chữ ký HMAC hợp lệ trong cửa sổ `±300s`.
- **Tài liệu Benchmark SQL `DB-PERF-01` (PR #82):** Trên PostgreSQL 17.12, truy vấn **SQL** rút gọn `Q1_seat_map` (`showtime_seats JOIN seats JOIN seat_types`) đạt `0.206 ms` (`EXPLAIN ANALYZE`, cả 8 candidate indexes được planner sử dụng, rollback `34 → 26` PASS). **Con số `0.206 ms` là thời gian truy vấn SQL đơn lẻ, KHÔNG phải SLA hay latency HTTP của endpoint SeatMap** (latency HTTP đầu-cuối xem riêng tại [tv4-ext05-http-benchmark.md](tv4-ext05-http-benchmark.md)).

---

## 6. Ranh giới trạng thái còn mở (Ngoài phạm vi PR #120)

- **Đồng nhất mô tả phân quyền §2.10/§2.11 (`docs/api-contracts/tv4-booking-api.md`) và rà soát mã lỗi `403`/`404` ngoài cụm rạp (`booking-tickets/service.js:80-85`):** Tách PR contract/backend riêng (không sửa business contract trong PR #120).
- **GOV-D06 PII retention routine:** Đang tắt theo quyết định governance cho tới khi TV1/TV4/TV5 triển khai ở PR governance riêng.
- **Shared Flow 5 CI fixture:** Từng FAIL tại run `52441155228`, đã được TV1 sửa tại **PR #125 (`5a1cfd1`)** và xác nhận `ALL_5_FLOWS_PASS` trên Compose run `52466274532` (PR #120 không claim ownership của PR #125).
- **Phát hành CD lên `main` & Environment `cloud-demo`:** Chờ owner repo (`MartialKingHcmus`) merge `develop → main` và bật Environment protection nếu muốn giới hạn secret theo environment.
- **Trusted proxy & rate limiting production:** TV1 đã nhận xử lý theo quyết định phạm vi MVP.
