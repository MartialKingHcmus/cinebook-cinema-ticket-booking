# TV3 — Báo cáo tiến độ & G3 Showcase Manifest (theo Kế hoạch bổ sung TV1–TV5)

## TV3 — Lê Hoàng Nam (Movie, Genre, Showtime)

- **Cập nhật cuối:** 29/12/2026 (nhánh `chore/tv3-final-e2e-and-docs` / PR #119 trên base `develop @ 5932990`)
- **Trạng thái phạm vi TV3:** `TV3 SCOPE READY / PENDING PR #119 CI & SHARED FIXTURE BLOCKER` — Toàn bộ đầu việc trong phạm vi module TV3 (MVP, Showtime Lifecycle Worker, EXT-05 Autocannon, DB-PERF-01 indexes, G3 Showcase UI/media, sửa hiển thị alert lỗi trong modal kèm regression unit test và bộ Playwright E2E riêng của TV3 `5/5 PASS` cục bộ) đã hoàn thiện; **chưa hoàn tất toàn hệ thống** do vẫn còn blocker tích hợp ở shared Compose 5-flow CI trên `develop @ 5932990` và PR #119 cần đạt CI 4/4 PASS trên exact HEAD mới.

- **Đầu việc đã hoàn thành & đã merge vào `develop`:**
  1. **G0/G1 MVP & Đồng bộ quyền/dữ liệu (`PR #88`, `PR #76`):**
     - Hoàn thiện CRUD Movie/Genre, Movie Discovery, autocomplete bàn phím, bộ lọc lịch chiếu theo ngày Việt Nam (`+07:00`), publish `draft → on_sale`, kiểm soát quyền Manager theo cluster và constraint GiST chống overlap (`tstzrange &&`, PR #76).
     - Đồng bộ seed `05_tv3_movie_genre.js` + `06_tv3_showtime.js` khớp 100% inventory `07_tv4_showtime_seats.js` của TV4 (`17/17 PASS` trên PG17).
     - Xuất helper `fetchManagerCinemas` & `fetchManagerRooms` trong `apps/web/src/features/showtimes/showtimes.api.js` (nối vào `GET /api/v1/manager/cinemas` và `GET /api/v1/manager/cinemas/:cinemaId/rooms`), giữ nguyên cơ chế fail-closed của `ShowtimesManagerPage`.
  2. **Showtime Lifecycle Runtime Worker (`PR #99`):**
     - Bổ sung worker định kỳ `ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER` (`CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS=15000`) trong `core-service` để tự động đồng bộ trạng thái suất chiếu (`on_sale → completed` / đóng bán sát giờ) theo đúng business rules hiện hành.
  3. **EXT-05 — Autocannon Movie/Showtime HTTP Benchmark (`PR #89`, `autocannon@9.0.0` cố định):**
     - Script tái hiện `services/core-service/scripts/tv3-http-benchmark.mjs` không sửa `app.js`, không tắt rate limit `120 req/min`, không thêm dependency vào lockfile chung.
     - **Chế độ Isolated (`--mode=isolated`):** warm-up `5s` + **3 lượt × 15s × 3 mức tải (`c = 1, 10, 30`)** trên 2,000 phim / 12,000 suất (PostgreSQL 17.12) → **45/45 lượt PASS**, 0% lỗi (`p50`: `2–80 ms`, `p90`: `4–131 ms`, `p97_5`: `6–188 ms`, `p99`: `9–232 ms`).
     - **Chế độ Docker Compose (`--mode=compose-ratelimit`):** `100/100` HTTP `200` (`p50 = 5 ms`, `p97_5 = 11–12 ms`) và xác nhận chính xác biên rate limit `#1..#120 = 200 OK`, `#121..#130 = 429 RATE_LIMITED`, `0` lỗi `5xx`.
  4. **DB-PERF-01 Production Indexes (`PR #109`):**
     - 6 composite/partial index cho truy vấn catalog & lịch chiếu đã được áp dụng chính thức qua migration `202612280001_tv1_db_perf_01_catalog_showtime_indexes.js`.
  5. **G3 Showcase UI, Backdrop Media & Consoles (`PR #101`, `PR #114`):**
     - Bổ sung cột `movies.backdrop_url` qua migration `202612280002_add_movie_backdrops.js` (cập nhật contract `tv3-api-contract.md`, schema, DB tests và GOV.2 PG17 gate).
     - Bổ sung dữ liệu demo UI phong phú trong `08_tv3_ui_demo_catalogue.js` (giữ nguyên toàn bộ UUID `05_tv3_movie_genre.js` và `06_tv3_showtime.js` để không phá parity TV4).
     - Refactor toàn diện giao diện Cinebook (Landing Page lấy API thật, Movie Discovery, Timeline/List `ShowtimesManagerPage` + `ShowtimeFormDialog`, Manager/Admin/Staff consoles) với initial cold-load `/` JS bundle dưới ngân sách 250 KB gzip (`230,606 B`).
  6. **Hoàn thiện Playwright E2E TV3 & sửa UX modal lỗi (`chore/tv3-final-e2e-and-docs` / PR #119):**
     - Đồng bộ `e2e/tv3-movie-showtime.spec.js` với UI đã refactor (custom `Select`, `#login-email`/`#login-password`, modal `Thêm suất chiếu` + toggle `Danh sách`, giữ xác minh HTTP `201`/`409`/`200` và kiểm tra public SeatMap link theo đúng `createdShowtimeId` bằng ngữ cảnh guest ẩn danh sau khi Manager mở bán).
     - Sửa UX hiển thị lỗi trong `ShowtimeFormDialog.jsx` & `ShowtimesManagerPage.jsx`: render `role="alert"` trực tiếp bên trong `<dialog>` khi gặp lỗi tạo/sửa suất (ví dụ `409 SHOWTIME_OVERLAP`) và ẩn alert trùng ngoài modal.
     - Bổ sung regression unit test trong `apps/web/src/features/showtimes/ShowtimesManagerPage.test.jsx` (`8/8 PASS`) xác nhận `role="alert"` nằm trong `<dialog open>` và chỉ xuất hiện đúng 1 lần trên toàn trang, đồng thời giữ case tạo mới / cập nhật thành công và đóng modal.

- **PR / commit / develop base:**
  - Develop base hiện tại: `5932990` (merge PR #118 `[TV5][WEB] Improve responsive layouts and optimize staff check-in flow`; trước đó đã merge các PR `#76`, `#88`, `#89`, `#99`, `#101`, `#109`, `#114`, `#116`).
  - Nhánh PR #119 của TV3: `chore/tv3-final-e2e-and-docs` (runtime UI + E2E chốt từ commit `e79ef7c`; commit xử lý review TV1 bổ sung regression unit tests, tách rõ evidence/blocker và rebuild `docs-site`, không đổi API contract hay overlap business rule).

- **Test thực tế / CI và kết quả (tách riêng Evidence cục bộ TV3 khỏi Shared CI):**
  1. **Evidence phạm vi riêng TV3 (do tác giả TV3 chạy cục bộ — không thay thế shared 5-flow CI):**
     - **Playwright TV3 E2E (`e2e/tv3-movie-showtime.spec.js`, tách biệt với shared 5-flow CI):**
       - **SHA / phạm vi:** nhánh `chore/tv3-final-e2e-and-docs` tại commit `e79ef7c` (base `develop @ 5932990`; commit xử lý review chỉ thêm unit test & sửa tài liệu, không đổi runtime/E2E).
       - **Môi trường & lệnh chạy:** Docker Compose stack cục bộ `cinebook-tv3-e2e` (governed PG17 + demo seeds `01..08`, Chrome, `E2E_BASE_URL=http://localhost:5173`, `E2E_MANAGER_EMAIL=manager@example.test`, `E2E_MANAGER_PASSWORD=<demo-env>`):
         `npx playwright test e2e/tv3-movie-showtime.spec.js --project=chromium` (2 lượt liên tiếp trên cùng DB).
       - **Output thực tế:** Lượt 1 `5 passed (13.0s)`, Lượt 2 `5 passed (12.0s)` — 3 Public + 2 Manager, `0 skipped`, `0 failed`.
     - **Web Unit Tests (PR #119 review fix trên base `5932990` + `e79ef7c`):**
       - Lệnh: `npm test -w @cinebook/web -- src/features/showtimes/ShowtimesManagerPage.test.jsx` → `8/8 PASS` (xác minh `role="alert"` nằm trong `<dialog open>`, chỉ xuất hiện 1 lần duy nhất, ẩn alert trùng ngoài modal, và tạo/sửa thành công đóng modal).
       - Lệnh: `npm test -w @cinebook/web -- --maxWorkers=2` → `63/63` test files, `619/619 PASS` (`0 failed`, `0 skipped`).
     - **Static & Build Gates trên nhánh PR #119 (`chore/tv3-final-e2e-and-docs`):**
       - Lệnh: `npm run format:check`, `npm run lint`, `npm run docs:build`, `npm run docs:check`, `npm run build -w @cinebook/web` → đều `PASS` (exit 0).
     - **Core Service PG17 DB Regression & Seed Parity (PR #88 / PR #114):** `83/83 PASS` + `17/17 PASS` seed parity + `60/60 PASS` unit/OpenAPI tests.
     - **EXT-05 Autocannon HTTP Benchmark (`autocannon@9.0.0`, PR #89):** Isolated `45/45` runs `PASS`; Compose under-cap `100/100` HTTP `200` + exact boundary `120 × 200 OK` / `#121..#130 = 429 RATE_LIMITED`.
  2. **Shared CI & Compose 5-Flow Integration Status (GitHub Actions — tách biệt với evidence cục bộ TV3):**
     - **PR #114** (`[TV3][TV4][TV5][UI] Refactor Cinebook Tet UI, Manager/Admin consoles, Staff 2-step check-in and backdrop media`, HEAD `2fada93`, merge commit `23a3948`):
       - `CI / checks` (run [`52323369600`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52323369600)): `PASS`
       - `Compose 5-Flow Playwright, SSR & CSR/SSR Verification` (run [`52323369444`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52323369444)): `PASS`
       - _(Ghi chú: kết quả PASS này gắn với PR #114 HEAD `2fada93`, không phải `develop @ 5932990`.)_
     - **`develop @ 5932990`** (merge PR #118 `[TV5][WEB] Improve responsive layouts and optimize staff check-in flow`):
       - Shared `Compose 5-Flow Playwright, SSR & CSR/SSR Verification` trên push `develop @ 5932990` (run [`52441155228`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52441155228)): **FAIL** — lỗi `SHOWTIME_OVERLAP` ở fixture **Flow 5**; **Flow 3 & Flow 4: `NOT_RUN`**.
     - **PR #119 (`chore/tv3-final-e2e-and-docs`):** `PENDING` — cần CI 4/4 PASS trên exact HEAD mới sau khi push commit cập nhật regression unit test & evidence.

- **Evidence / tài liệu đã đồng bộ:**
  - `e2e/tv3-movie-showtime.spec.js`
  - `apps/web/src/features/showtimes/ShowtimesManagerPage.test.jsx`
  - `docs/database/tv3-erd.md` (đồng bộ `movies.backdrop_url`, 6 index `DB-PERF-01` PR #109, Showtime lifecycle worker PR #99, seed `08_tv3_ui_demo_catalogue.js`)
  - `docs/api-contracts/tv3-api-contract.md` (đã có `backdropUrl` trong `MovieSummary`, `MovieSuggestion`, `MovieCreate`)
  - `docs/reports/tv3-performance-benchmark.md` (bổ sung ghi nhận áp dụng PR #109 & PR #114)
  - `docs/reports/tv3-ext05-http-benchmark.md` + `docs/reports/benchmarks/tv3-ext05-http-results.json` + `docs/reports/benchmarks/tv3-ext05-compose-ratelimit.json`
  - `docs/reports/tv3-progress-and-g3-manifest.md` (tài liệu này) và `docs-site/index.html`

- **Blocker thực tế:**
  - **Trong phạm vi nội bộ module TV3 (unit & E2E TV3 cục bộ):** không còn blocker mã nguồn TV3 sau khi đưa lỗi API vào modal, bổ sung regression unit test và đồng bộ bộ E2E riêng của TV3 (`5/5 PASS` cục bộ).
  - **Blocker tích hợp dùng chung còn tồn tại (toàn hệ thống / shared CI):** trên `develop @ 5932990` (merge PR #118), shared workflow `Compose 5-Flow Playwright, SSR & CSR/SSR Verification` (run [`52441155228`](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52441155228)) đang **FAIL** do lỗi `SHOWTIME_OVERLAP` ở fixture **Flow 5**, kéo theo **Flow 3 và Flow 4 ở trạng thái `NOT_RUN`**. Lỗi fixture chung này cần xử lý bằng một PR riêng (không sửa API contract hay business rule chống overlap trong PR #119). PR #119 chưa được approve và chỉ hoàn tất khi đạt CI 4/4 PASS trên exact HEAD mới.

---

## Phụ lục A — Ma trận kịch bản Playwright E2E TV3 (`e2e/tv3-movie-showtime.spec.js`)

> **Lưu ý tách biệt evidence:** Các kết quả bên dưới là lượt chạy cục bộ riêng cho bộ test TV3 (do tác giả TV3 thực thi trên commit `e79ef7c`, base `develop @ 5932990`, stack Docker Compose `cinebook-tv3-e2e`), **tách biệt hoàn toàn** với shared `Compose 5-Flow` CI trên `develop @ 5932990` (run `52441155228` đang FAIL fixture Flow 5, Flow 3/4 `NOT_RUN`).

| #   | Kịch bản                                                                                                                                            | Nhóm    | Điều kiện chạy & khả năng tái lập                                                                                                                                                                                                                                                                                                                            | Kết quả chạy cục bộ TV3 (29/12/2026, `e79ef7c`) |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 1   | Lọc phim theo trạng thái (`Sắp chiếu`) & thể loại (`Tâm lý`) + giữ URL khi reload                                                                   | Public  | Chỉ đọc trên seed `05_tv3_movie_genre.js` (`E2E_BASE_URL=http://localhost:5173`)                                                                                                                                                                                                                                                                             | `PASS` (3.9s / 3.3s)                            |
| 2   | Autocomplete tìm phim (`>= 2` ký tự) bằng bàn phím → `/movies/:movieId`                                                                             | Public  | Chỉ đọc trên seed `05_tv3_movie_genre.js` (`E2E_BASE_URL=http://localhost:5173`)                                                                                                                                                                                                                                                                             | `PASS` (1.3s / 1.1s)                            |
| 3   | Lọc lịch chiếu theo ngày VN (`2027-06-15`) & định dạng `IMAX` → handoff `/seats`                                                                    | Public  | Chỉ đọc trên seed `06_tv3_showtime.js` (`E2E_BASE_URL=http://localhost:5173`)                                                                                                                                                                                                                                                                                | `PASS` (771ms / 752ms)                          |
| 4   | Manager tạo suất draft mới trên ngày trống đã xác minh + kiểm tra từ chối overlap `HTTP 409 SHOWTIME_OVERLAP`                                       | Manager | Cần `E2E_MANAGER_EMAIL` & `E2E_MANAGER_PASSWORD`; dò động ngày VN tương lai trống (`GET /api/v1/manager/showtimes?date=...` trả `0` suất), xác minh HTTP `201` + `showtimeId`, sau đó assert HTTP `409` (`error.code = SHOWTIME_OVERLAP`, có `requestId`) và thông báo lỗi hiển thị trực tiếp trong `<dialog>`                                               | `PASS` (2.6s / 2.6s)                            |
| 5   | Manager tạo suất draft mới trên ngày trống đã xác minh + publish đúng `showtimeId` (`draft → on_sale`) qua `ConfirmDialog` → `/showtimes/:id/seats` | Manager | Cần `E2E_MANAGER_EMAIL` & `E2E_MANAGER_PASSWORD`; dò động ngày trống riêng (`0` suất), lưu `createdShowtimeId` từ HTTP `201`, mở bán đúng `createdShowtimeId` (HTTP `200`, `status = on_sale`) và mở `browser.newContext()` ẩn danh xác minh chính xác `a[href="/showtimes/<id>/seats"]` (Manager trên route khách sẽ được điều hướng về `/manager/reports`) | `PASS` (3.3s / 3.2s)                            |

---

## Phụ lục B — G3 Showcase Data & Media Manifest (Đã triển khai)

| Hạng mục Showcase                    | Trạng thái & triển khai thực tế                                                                                                                                                                  | Ghi chú phối hợp                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Seed bổ sung tách file**           | `08_tv3_ui_demo_catalogue.js` (PR #101 / #114) bổ sung phim/lịch chiếu demo phong phú mà vẫn giữ nguyên 100% UUID `05_tv3_movie_genre.js` & `06_tv3_showtime.js`.                                | Bảo toàn parity với `07_tv4_showtime_seats.js` và toàn bộ regression tests.                                                                                                                         |
| **Backdrop & Poster media**          | Migration `202612280002_add_movie_backdrops.js` (PR #114) thêm cột `movies.backdrop_url`; hỗ trợ qua public/admin Movie API & OpenAPI (`tv3-api-contract.md`).                                   | Dùng `loading="lazy"`, kích thước tường minh tránh CLS; initial `/` JS gzip `230.6 KB` (< 250 KB).                                                                                                  |
| **Landing Page & Showtimes Console** | Landing Page đọc dữ liệu thật từ `GET /api/v1/movies` và `GET /api/v1/showtimes`; `ShowtimesManagerPage` hỗ trợ xem Timeline dạng lịch theo phòng & Danh sách, lọc trạng thái và modal tạo suất. | Đã PASS CI trên PR #114 HEAD `2fada93` (CI `52323369600`, Compose `52323369444`); trên `develop @ 5932990` (PR #118), shared Compose run `52441155228` đang FAIL fixture Flow 5 (Flow 3/4 NOT_RUN). |
