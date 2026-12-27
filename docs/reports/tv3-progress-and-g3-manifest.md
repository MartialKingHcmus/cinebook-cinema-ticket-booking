# TV3 — Báo cáo tiến độ & G3 Showcase Manifest (theo Kế hoạch bổ sung TV1–TV5)

## TV3 — Lê Hoàng Nam (Movie, Genre, Showtime)

- **Đầu việc đã hoàn thành:**
  1. **Đồng bộ `develop @ 49fe998` & kiểm chứng G0/G1 MVP:**
     - Xác nhận toàn bộ CRUD Movie/Genre, Movie Discovery, autocomplete, bộ lọc lịch chiếu VN (`+07:00`), publish `draft → on_sale`, lifecycle sync, quyền Manager theo cluster và chống overlap GiST (`tstzrange &&`, PR #76).
     - Xác nhận seed `05_tv3_movie_genre.js` + `06_tv3_showtime.js` (6 suất `on_sale`, 1 `draft`, 1 `completed`) khớp 100% inventory `07_tv4_showtime_seats.js` của TV4 qua test PG17 thực tế (`17/17 PASS`).
     - Bổ sung helper `fetchManagerCinemas` & `fetchManagerRooms` trong `apps/web/src/features/showtimes/showtimes.api.js` (export qua `index.js`) khớp contract role-scoped `GET /api/v1/manager/cinemas` và `GET /api/v1/manager/cinemas/:cinemaId/rooms` mà TV1 vừa mở ở PR #84, giữ nguyên invariant fail-closed của `ShowtimesManagerPage`.
     - Đồng bộ tài liệu ERD (`docs/database/tv3-erd.md`), benchmark DB-PERF-01 (`docs/reports/tv3-performance-benchmark.md`) và README 3 module (`movies`, `genres`, `showtimes`) theo trạng thái `develop @ 49fe998` (đã mount protected routers PR #73/#84, đã merge GiST `Q7e` PR #76, minh chứng $O(1)$ không N+1).
  2. **EXT-05 — Autocannon Movie/Showtime HTTP Benchmark (`autocannon@9.0.0` cố định):**
     - Xây dựng script tái hiện `services/core-service/scripts/tv3-http-benchmark.mjs` ghim cố định `autocannon@9.0.0` (không sửa `app.js`, không tắt rate limit mặc định `120 req/min`, không thêm dependency vào lockfile chung).
     - **Chế độ Isolated (`--mode=isolated`):** warm-up `5s` + **3 lượt × 15s × 3 mức tải (`c = 1, 10, 30`)** trên dataset tổng hợp 2,000 phim / 12,000 suất (PostgreSQL 17.12 cô lập) cho 5 endpoint công khai TV3 → **0% lỗi** trên cả 45 lượt đo (`p50`: `2–80 ms`, `p90`: `4–131 ms`, `p97_5`: `6–188 ms`, `p99`: `9–232 ms`).
     - **Chế độ Docker Compose (`--mode=compose-ratelimit`):** đo độ trễ thực tế dưới ngưỡng rate limit (`50/50` HTTP `200` cho `movies_list` `p50=5 ms / p97_5=12 ms / p99=14 ms` và `50/50` HTTP `200` cho `showtimes_list` `p50=5 ms / p97_5=11 ms / p99=35 ms`) và xác nhận **chính xác ngưỡng `120 req/min`** trên cửa sổ 60s sạch (`#1..#120` trả `200 OK`, `#121..#130` trả `429 RATE_LIMITED`, `0` lỗi `5xx`).
  3. **Kịch bản Playwright E2E TV3 (`e2e/tv3-movie-showtime.spec.js`):**
     - Tách rõ **5 kịch bản độc lập** (3 public read-only + 2 manager tái chạy được nhiều lần trên cùng DB bằng ngày tương lai riêng mỗi lượt & định vị chính xác từng dòng `<tr>` vừa tạo): (1) tìm phim + URL sync, (2) autocomplete bàn phím, (3) lọc lịch chiếu + handoff SeatMap, (4) Manager tạo draft mới + kiểm tra từ chối trùng lịch `409 SHOWTIME_OVERLAP`, và (5) Manager tạo draft mới + mở bán đúng dòng đó (`draft → on_sale`) qua `ConfirmDialog`.

- **PR / commit / develop base:**
  - Develop base: `49fe998` (PR #83/#84 đã merge).
  - Nhánh 1 (G0/G1 MVP sync + Manager API helpers + Docs): `docs/tv3-g0-mvp-sync-and-manager-client` (`bfeee11`).
  - Nhánh 2 (EXT-05 Autocannon + Playwright E2E spec + §9 report): `perf/tv3-ext05-autocannon-and-e2e`.

- **Test thực tế / CI và kết quả (ghi riêng SKIP/NOT RUN):**
  - **Core Service PG17 DB Regression (trên `49fe998`, PG 17.12):** `83/83 PASS` (`movie-genre.api.db.test.js` 7/7, `showtimes.db.test.js` 36/36, `showtimes.api.db.test.js` 7/7, `showtimes-locking.db.test.js` 30/30, `tv1-targeted-rbac-scope.db.test.js` 3/3).
  - **Seed TV3↔TV4 Parity DB Tests (PG 17.12):** `17/17 PASS` (`tv3-showtimes-seed.db.test.js` 5/5, `tv4-showtime-seats-seed.db.test.js` 12/12).
  - **Core Service TV3 Unit / Route / OpenAPI Tests:** `60/60 PASS` (`genres.test.js` 11, `movies.test.js` 14, `showtimes.test.js` 16, `showtimes.routes.test.js` 3, `catalog-openapi.test.js` 16).
  - **Web Workspace Tests:** `231/231 PASS` (29 test files, bao gồm test mới kiểm chứng `fetchManagerCinemas` / `fetchManagerRooms`).
  - **Static Gates:** `prettier`, `eslint`, `docs:build`, `docs:check`, `openapi:check`, `npm run build -w @cinebook/web` → đều `PASS` (exit 0).
  - **EXT-05 Autocannon HTTP Benchmark (`autocannon@9.0.0`):** Isolated `45/45` runs `PASS` (0% lỗi; giữ nguyên tên `p50`/`p90`/`p97_5`/`p99`; `showtimes_by_movie @ c=30` có `p99 = 232 ms` trên baseline chưa áp 6 candidate index); Docker Compose under-cap `100/100` HTTP `200` (`p50 = 5 ms`, `p97_5 = 11–12 ms`) và exact rate-limit boundary `120 × 200 OK` + `#121..#130 = 429 RATE_LIMITED` (`0` × `5xx`).
  - **NOT RUN:**
    - `e2e/tv3-movie-showtime.spec.js` — **NOT RUN** (chờ TV1 hoàn tất UI.8 root router publication và thiết lập Playwright harness dùng chung ở G4).
    - G3 Showcase Dataset / Poster / Landing Page — **DEFERRED** theo §1 & §6 (chỉ triển khai sau khi Tech Lead nghiệm thu G1 Local Demo).

- **Evidence / tài liệu:**
  - `docs/reports/tv3-performance-benchmark.md` (DB-PERF-01 EXPLAIN ANALYZE 21 truy vấn + N+1 $O(1)$ proof + xác nhận PR #76 GiST).
  - `docs/reports/tv3-ext05-http-benchmark.md` + `docs/reports/benchmarks/tv3-ext05-http-results.json` + `docs/reports/benchmarks/tv3-ext05-compose-ratelimit.json`.
  - `e2e/tv3-movie-showtime.spec.js`.
  - `docs/database/tv3-erd.md`, `services/core-service/src/modules/{movies,genres,showtimes}/README.md`.

- **Contract cần phối hợp:**
  - **Với TV1:**
    1. Khi mount `/manager/showtimes` ở UI.8 publication, có thể nối trực tiếp `fetchManagerCinemas` / `fetchManagerRooms` đã export từ `apps/web/src/features/showtimes/index.js` vào props `listManagerCinemas` / `listManagerRooms`.
    2. Chốt tiêu chí percentile chính thức cho mục tiêu `< 200 ms` (báo cáo EXT-05 đã cung cấp đủ `p50`, `p90`, `p97.5 ≥ p95`, `p99`) và quyết định có mở PR migration 6 candidate index DB-PERF-01 hay giữ baseline.
    3. Tích hợp `e2e/tv3-movie-showtime.spec.js` khi dựng Playwright harness chung ở G4.
  - **Với TV4:** giữ nguyên UUID và cấu trúc `06_tv3_showtime.js` để không ảnh hưởng `07_tv4_showtime_seats.js`; dùng cùng phương pháp `1/10/30` connections × 3 lượt × 15s + warm-up cho EXT-05 SeatMap (`< 100 ms`).

- **Blocker thực tế:**
  - Không có blocker kỹ thuật ở G0/G1/EXT-05. Thực thi thực tế `tv3-movie-showtime.spec.js` phụ thuộc mốc TV1 hoàn tất UI.8 publication & Playwright harness chung; dữ liệu Showcase phụ thuộc mốc nghiệm thu G1 Local Demo.

- **Công việc tiếp theo:**
  - Mở PR cho 2 nhánh sau khi rà soát, hỗ trợ TV1 trong buổi Local Demo G1, và triển khai G3 Showcase Dataset + poster/banner sau khi G1 được nghiệm thu.

- **Trạng thái:** `IN PROGRESS / HOLD MERGE` đối với PR #89 theo chỉ đạo TV1 (đã hoàn thiện toàn bộ review tĩnh về `autocannon@9.0.0`, exact source commit SHA, tiêu chí acceptance kết hợp `2xx`/error rate + latency, tách biệt Isolated vs Docker Compose, ngưỡng `120 → 121`, và tách/chuẩn hóa tái chạy cho 5 kịch bản Playwright; giữ PR mở chờ hoàn thành Functional MVP + Local Demo để chạy thực tế trên final integration harness).

---

## Phụ lục A — Ma trận kịch bản Playwright E2E TV3 (`e2e/tv3-movie-showtime.spec.js`)

| #   | Kịch bản                                                                                                                                            | Nhóm    | Điều kiện chạy & khả năng tái lập                                                                                                                                                                                                                                                                                                    | Trạng thái hiện tại | Phân loại khi chạy trong harness G4                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- | --------------------------------------------------- |
| 1   | Lọc phim theo trạng thái & thể loại + giữ URL khi reload                                                                                            | Public  | Chỉ đọc trên seed `05_tv3_movie_genre.js` (`E2E_BASE_URL`)                                                                                                                                                                                                                                                                           | `NOT RUN`           | `PASS` (bắt buộc)                                   |
| 2   | Autocomplete tìm phim (`>= 2` ký tự) bằng bàn phím → `/movies/:movieId`                                                                             | Public  | Chỉ đọc trên seed `05_tv3_movie_genre.js` (`E2E_BASE_URL`)                                                                                                                                                                                                                                                                           | `NOT RUN`           | `PASS` (bắt buộc)                                   |
| 3   | Lọc lịch chiếu theo ngày VN (`2027-06-15`) & định dạng `IMAX` → handoff `/seats`                                                                    | Public  | Chỉ đọc trên seed `06_tv3_showtime.js` (`E2E_BASE_URL`)                                                                                                                                                                                                                                                                              | `NOT RUN`           | `PASS` (bắt buộc)                                   |
| 4   | Manager tạo suất draft mới trên ngày trống đã xác minh + kiểm tra từ chối overlap `HTTP 409 SHOWTIME_OVERLAP`                                       | Manager | Cần `E2E_MANAGER_EMAIL` & `E2E_MANAGER_PASSWORD`; chọn phim theo UUID seed (`10000000-...-000000000001`), dò động ngày VN tương lai trống (`GET /api/v1/manager/showtimes?date=...` trả `0` suất), xác minh HTTP `201` + `showtimeId`, sau đó assert cả HTTP `409` (`error.code = SHOWTIME_OVERLAP`, có `requestId`) lẫn cảnh báo UI | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |
| 5   | Manager tạo suất draft mới trên ngày trống đã xác minh + publish đúng `showtimeId` (`draft → on_sale`) qua `ConfirmDialog` → `/showtimes/:id/seats` | Manager | Cần `E2E_MANAGER_EMAIL` & `E2E_MANAGER_PASSWORD`; dò động ngày trống riêng (`0` suất), lưu `createdShowtimeId` từ HTTP `201`, mở bán đúng `createdShowtimeId` (assert HTTP `200` trả `id = createdShowtimeId`, `status = on_sale`) và xác minh chính xác `a[href="/showtimes/<id>/seats"]` (không dùng `.first()`)                   | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |

---

## Phụ lục — G3 Showcase Data & Media Manifest (Chuẩn bị trước, hoãn triển khai tới sau G1 Local Demo)

> Theo §1 & §6 của kế hoạch nhóm, mục này **chưa viết seed hay đổi UI production** ở giai đoạn G0/G1; chỉ chuẩn hóa danh mục để triển khai nhanh ngay khi qua mốc Local Demo.

| Hạng mục Showcase                       | Quy chuẩn kỹ thuật TV3                                                                                                                                                                                                               | Ghi chú phối hợp                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Seed tier tách biệt**                 | Giữ nguyên `05_tv3_movie_genre.js` & `06_tv3_showtime.js` cho test/CI; bổ sung dữ liệu Showcase ở tier riêng (ví dụ `showcase` seed tier do TV1 quản lý).                                                                            | Không đổi UUID hiện hữu để bảo toàn `07_tv4_showtime_seats.js` và toàn bộ regression tests.                                             |
| **Danh mục phim Showcase**              | 12–16 phim (`now_showing` + `coming_soon`) có đủ `title`, `slug`, `synopsis`, `director`, `cast_names`, `age_rating` (`P`/`K`/`T13`/`T16`/`T18`), `release_date`, liên kết 1–3 thể loại/phim.                                        | Đảm bảo đủ dữ liệu test phân trang (≥ 2 trang ở `pageSize=12`), autocomplete, lọc trạng thái/thể loại.                                  |
| **Poster & Banner có bản quyền hợp lệ** | Dùng ảnh tự tạo (SVG/WebP cục bộ tối ưu dung lượng, tỷ lệ chuẩn `2:3` cho poster `320×480` / `600×900`, `16:9` cho banner) hoặc nguồn có giấy phép công khai rõ ràng; phục vụ qua URL hợp lệ (`http(s)://`) theo `movies.schema.js`. | Áp dụng `loading="lazy"`, `width`/`height` tường minh để tránh CLS, tổng dung lượng tải trang phù hợp tiêu chí Lighthouse Desktop ≥ 80. |
| **Lịch chiếu Showcase**                 | Tối thiểu 20–30 suất `on_sale` rải đều 3–5 ngày tương lai (giờ VN `+07:00`), đủ 2D/3D/IMAX trên các rạp/phòng Showcase của TV2, cộng 2–3 suất `draft` cho Manager demo publish.                                                      | Phối hợp TV2 (phòng/bảng giá hiệu lực) và TV4 (khởi tạo `showtime_seats` tương ứng).                                                    |
| **Landing Page Integration**            | Landing Page của TV1 lấy dữ liệu trực tiếp từ API thật `GET /api/v1/movies` và `GET /api/v1/showtimes` (không hardcode dữ liệu giả ở FE).                                                                                            | Giữ nguyên public API contract hiện tại.                                                                                                |
