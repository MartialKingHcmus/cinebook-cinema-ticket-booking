# TV3 — Báo cáo Benchmark HTTP Autocannon (EXT-05: Movie & Showtime Catalog)

- **Chủ trì:** TV3 — Lê Hoàng Nam (Movie, Genre, Showtime).
- **Ngày đo:** 27/12/2026 (Isolated: `2026-12-27T04:05:12Z`; Docker Compose verification: `2026-12-27T05:28:46Z`).
- **Source Commit SHA tại thời điểm đo (`environment.sourceCommitSha`):**
  - Chế độ A — Isolated Harness (45 lượt đo): `49fe998a5a2f713e479481f1c4ff802189b5488f` (`sourceTreeDirty: true`). **Exact source delta lúc đo:** chỉ gồm file script benchmark mới chưa commit (`services/core-service/scripts/tv3-http-benchmark.mjs`); **0 dòng thay đổi** trong toàn bộ production code `services/core-service/src/` (và 0 dòng thay đổi trong `movies`/`genres`/`showtimes` giữa `49fe998` và `327a75e`).
  - Chế độ B — Docker Compose (`underCapComposeLatency` + `exactRateLimitBoundary`): `cc28a9164624911ddedbe5682a7bbf23620c22e3` (`sourceTreeDirty: true`, đã merge `develop` baseline `63f907e3bde02c2618b45a6011cacd2df6627354`). **Exact source delta lúc đo:** chỉ sửa cục bộ `services/core-service/scripts/tv3-http-benchmark.mjs` (pin `autocannon@9.0.0`, thêm `waitForFreshRateLimitWindow` và kiểm ngưỡng `120 → 121`); **0 dòng thay đổi** trong `services/core-service/src/` hay `compose.yaml`.
  - **Kế hoạch Clean-Source Benchmark ở Extension Acceptance (G4):** Các lần chạy sau bằng `tv3-http-benchmark.mjs` tự động ghi `sourceCommitSha` (`git rev-parse HEAD`) và `sourceTreeDirty`. Tại cổng nghiệm thu EXT-05 (sau khi hoàn tất Functional MVP & Local Demo), TV3 sẽ chạy lại lượt xác nhận trên clean working tree (`sourceTreeDirty: false`) tại commit chốt trước khi merge.
- **Baseline `develop` của nhánh PR:** `327a75e` (đã gồm PR #75 DB-PERF-01, PR #76 GiST `Q7e`, PR #77, #78, #83, #84, #85, #86, #87, #88, #91, #93).
- **Phiên bản công cụ cố định:** `autocannon@9.0.0` (Node.js `v24.12.0`).
- **Tiêu chí đạt hiệu năng (Composite Performance Acceptance Gate):** Một mức tải chỉ được đánh dấu `PASS` khi **đồng thời** thỏa mãn cả hai điều kiện:
  1. `allRunsSuccessful === true`: mọi lượt đo đều có `status2xx > 0`, `statusNon2xx === 0`, `errors === 0`, `timeouts === 0`, `errorRate === 0%` (không chấp nhận tình huống latency thấp nhưng trả `429`/`5xx`/rỗng); **VÀ**
  2. Phân vị độ trễ dưới ngưỡng mục tiêu `< 200 ms` (`passesAcceptanceAtP97_5` / `passesAcceptanceAtP99`).
- **Trạng thái:** `LOCAL VERIFIED` (đo thực tế bằng `autocannon@9.0.0`, tách bạch hoàn toàn chế độ cô lập và chế độ Docker Compose; không dùng thời gian `EXPLAIN ANALYZE` thay thế cho HTTP latency).
- **Raw JSON minh chứng:**
  - [tv3-ext05-http-results.json](benchmarks/tv3-ext05-http-results.json) (45 lượt đo tải cô lập trên 5 endpoint, 2,000 phim / 12,000 suất)
  - [tv3-ext05-compose-ratelimit.json](benchmarks/tv3-ext05-compose-ratelimit.json) (đo độ trễ dưới ngưỡng rate limit + kiểm chứng chính xác ngưỡng `120 → 121` trên Docker Compose thật)
- **Script tái hiện:** `services/core-service/scripts/tv3-http-benchmark.mjs`

---

## 1. Môi trường, Công cụ & Phân tách hai chế độ đo

| Thông số               | Chế độ A — Isolated Harness (`--mode=isolated`)                                                                                                                                                                    | Chế độ B — Docker Compose (`--mode=compose-ratelimit`)                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS / CPU / RAM**     | `win32 10.0.19045 (x64)` — Intel Core i5-9400F @ 2.90 GHz (6 cores) — 15.9 GB RAM                                                                                                                                  | Cùng máy local                                                                                                                                                        |
| **Runtime & Tool**     | Node.js `v24.12.0` + **`autocannon@9.0.0`** (cố định phiên bản trong script)                                                                                                                                       | Node.js `v24.12.0` + **`autocannon@9.0.0`**                                                                                                                           |
| **Target Server**      | Express harness cô lập `127.0.0.1:0` gắn đúng 3 public routers TV3 + `helmet`/`cors`/`compression`/`requestId`/`errorMiddleware` (không gắn `express-rate-limit` để đo được tải `c=1/10/30` mà không sửa `app.js`) | Container `cinebook-core-service-1` (`http://127.0.0.1:3001`) chạy `app.js` mặc định có đầy đủ `rateLimit({ windowMs: 60_000, limit: 120 })`                          |
| **Database & Dataset** | PostgreSQL `17.12` cô lập (`cinebook_core_test`), schema riêng `C01`–`C11`, **2,000 movies / 13 genres / 4,000 `movie_genres` / 12,000 `showtimes`**, `VACUUM ANALYZE`, `poolMax=10`                               | Container `cinebook-core-db-1` (`core_db`, PG `17.12`) với demo seeds `01`–`06` (10 phim public, 8 thể loại, 6 suất `on_sale`)                                        |
| **Mục đích đo**        | Đánh giá độ trễ & thông lượng truy vấn TV3 ở tải lớn (`c = 1, 10, 30`, 3 lượt × 15s + warm-up 5s)                                                                                                                  | (1) Đo độ trễ thực tế end-to-end qua Docker Compose khi ở dưới ngưỡng `120 req/min` (100% `200 OK`); (2) Xác nhận chính xác ngưỡng `120 → 121` trả `429 RATE_LIMITED` |

> **Lưu ý về tên các percentile:** Toàn bộ bảng bên dưới giữ nguyên tên phân vị do `autocannon@9.0.0 --json` xuất trực tiếp từ HDR histogram: **`p50`**, **`p90`**, **`p97_5`**, **`p99`** (`autocannon --json` không xuất khóa `p95` riêng biệt; không đổi tên hay quy đổi `p97_5` thành `p95`).

---

## 2. Kết quả Chế độ A — Isolated Harness (`--mode=isolated`, 2,000 phim / 12,000 suất, Baseline `C09`–`C11`)

Tất cả 5 endpoint đều qua bước preflight HTTP `200` với dữ liệu thực từ PostgreSQL 17.12 và đạt **`allRunsSuccessful = true`** trên cả 45 lượt đo (`status2xx > 0` ở mọi lượt, `0` phản hồi `non-2xx`, `0` lỗi kết nối, `0` timeout, Error Rate = `0.000%`). Giá trị trong bảng là **trung vị (median) của 3 lượt đo × 15 giây**.

| Endpoint                                                                                                            | Preflight (trả về / tổng) |  `c` | Tổng `200 OK` (3 lượt) | Median Req/s | Median Avg (ms) | Median `p50` (ms) | Median `p90` (ms) | Median `p97_5` (ms) | Median `p99` (ms) | Error Rate | Acceptance Gate (`2xx > 0`, `0% err` & `< 200 ms`) |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---: | ---------------------: | -----------: | --------------: | ----------------: | ----------------: | ------------------: | ----------------: | ---------: | -------------------------------------------------- |
| **`movies_list`**<br>`GET /api/v1/movies?status=now_showing&page=1&pageSize=12&sort=releaseDate&order=desc`         | 12 / 350                  |  `1` |                  6,516 |        142.5 |            6.51 |                 6 |                 9 |                  15 |                24 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `10` |                 23,163 |        546.3 |           17.75 |                16 |                26 |                  37 |                49 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `30` |                 20,776 |        493.9 |           59.89 |                54 |                88 |                 116 |               141 |         0% | `PASS` (`p97_5` & `p99`)                           |
| **`movies_by_genre`**<br>`GET /api/v1/movies?status=now_showing&genreId=<uuid>&page=1&pageSize=12`                  | 12 / 59                   |  `1` |                  5,566 |        127.8 |            7.30 |                 7 |                 9 |                  12 |                17 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `10` |                 19,241 |        458.3 |           21.14 |                17 |                35 |                  58 |                81 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `30` |                 16,694 |        376.7 |           78.79 |                74 |               111 |                 160 |               186 |         0% | `PASS` (`p97_5` & `p99`)                           |
| **`movies_suggestions`**<br>`GET /api/v1/movies/suggestions?q=Cyber&limit=8`                                        | 8 / 8                     |  `1` |                 13,917 |        317.0 |            2.66 |                 2 |                 4 |                   6 |                 9 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `10` |                 47,366 |      1,014.6 |            9.33 |                 8 |                16 |                  24 |                30 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `30` |                 52,727 |      1,158.1 |           25.31 |                22 |                40 |                  54 |                66 |         0% | `PASS` (`p97_5` & `p99`)                           |
| **`showtimes_list`**<br>`GET /api/v1/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20`                     | 20 / 96                   |  `1` |                  4,441 |         97.1 |            9.69 |                 8 |                13 |                  21 |                35 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `10` |                 16,611 |        361.9 |           27.04 |                24 |                41 |                  59 |                67 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `30` |                 15,190 |        331.3 |           89.20 |                80 |               131 |                 168 |               198 |         0% | `PASS` (`p97_5` & `p99`)                           |
| **`showtimes_by_movie`**<br>`GET /api/v1/movies/:movieId/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20` | 10 / 10                   |  `1` |                  4,409 |         98.5 |            9.57 |                 9 |                13 |                  18 |                27 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `10` |                 15,654 |        331.5 |           29.66 |                27 |                43 |                  54 |                69 |         0% | `PASS` (`p97_5` & `p99`)                           |
|                                                                                                                     |                           | `30` |                 16,570 |        342.9 |           86.44 |                79 |               123 |                 188 |           **232** |         0% | `PASS` ở `p97_5`; `FAIL` ở `p99` (`232 ms`)        |

---

## 3. Kết quả Chế độ B — Docker Compose thật (`--mode=compose-ratelimit`, `http://127.0.0.1:3001`)

Chạy trực tiếp vào container `core-service` + `core-db` với cấu hình bảo mật mặc định (`rateLimit({ windowMs: 60_000, limit: 120 })`, không chỉnh `app.js`):

### 3.1. Độ trễ HTTP thực tế dưới ngưỡng rate limit (`100` request trong 1 cửa sổ 60s → 100% HTTP `200`)

| Endpoint (Docker Compose)                                                 | Tải (`autocannon@9.0.0`) | HTTP `200` / Tổng | Avg (ms) | `p50` (ms) | `p90` (ms) | `p97_5` (ms) | `p99` (ms) | Max (ms) | Error Rate | Acceptance Gate (`50/50 200` & `< 200 ms`) |
| ------------------------------------------------------------------------- | ------------------------ | ----------------: | -------: | ---------: | ---------: | -----------: | ---------: | -------: | ---------: | ------------------------------------------ |
| `GET /api/v1/movies?status=now_showing&page=1&pageSize=12`                | `c=1, -a 50`             |           50 / 50 |     5.62 |          5 |          7 |           12 |         14 |       14 |         0% | `PASS` (`p97_5` & `p99`)                   |
| `GET /api/v1/showtimes?date=2027-06-15&status=on_sale&page=1&pageSize=20` | `c=1, -a 50`             |           50 / 50 |     5.44 |          5 |          6 |           11 |         35 |       35 |         0% | `PASS` (`p97_5` & `p99`)                   |

### 3.2. Kiểm chứng chính xác ngưỡng Rate Limit (`120 req/min`)

Sau khi đợi sang cửa sổ 60s mới hoàn toàn sạch (`waitForFreshRateLimitWindow`), script gửi tuần tự **130 request** tới `GET /api/v1/movies?status=now_showing&page=1&pageSize=12`:

| Chỉ số kiểm chứng                   | Giá trị thực tế                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| Tổng số request gửi                 | `130`                                                                                          |
| Số request `200 OK`                 | **`120`** (từ request `#1` đến `#120`)                                                         |
| Request đầu tiên bị chặn `429`      | **`#121`** (`error.code = "RATE_LIMITED"`, `retry-after: 60`)                                  |
| Tổng số request `429`               | **`10`** (từ `#121` đến `#130`)                                                                |
| Số lỗi `5xx` / lỗi khác             | **`0`**                                                                                        |
| Header mẫu `req_1`                  | `status=200`, `ratelimit="120-in-1min"; r=119; t=60`                                           |
| Header mẫu `req_120`                | `status=200`, `ratelimit="120-in-1min"; r=0; t=60`                                             |
| Header mẫu `req_121`                | `status=429`, `ratelimit="120-in-1min"; r=0; t=60`, `retry-after=60`, `errorCode=RATE_LIMITED` |
| Kết luận (`exactThresholdVerified`) | **`true`**                                                                                     |

---

## 4. Phân tích Bottleneck & Đối chiếu với `DB-PERF-01`

1. **Tải thực tế & tải trung bình:**
   - Trên Docker Compose thật dưới ngưỡng rate limit (`c=1`), độ trễ `movies_list` và `showtimes_list` chỉ **`5 ms` (`p50`) / `11–12 ms` (`p97_5`) / `14–35 ms` (`p99`)**.
   - Trên Isolated Harness dữ liệu lớn (2,000 phim / 12,000 suất) ở `c=1` và `c=10` (`331–1,014 req/s`), cả 5 endpoint đều đạt `p50 = 2–27 ms`, `p97_5 = 6–59 ms`, `p99 = 9–81 ms`.
2. **Điểm nghẽn ở cực tải (`showtimes_by_movie @ c=30`, `p99 = 232 ms`):**
   - Hai nguyên nhân trực tiếp: (a) **hàng đợi connection pool** (`30` kết nối đồng thời chia sẻ `poolMax = 10`), và (b) **baseline `C09`–`C11` thực hiện `Seq Scan` trên 12,000 dòng `showtimes`** cho truy vấn `Q4_showtimes_by_movie` (`1.44–1.48 ms`/SQL trong `DB-PERF-01`).
   - Theo [tv3-performance-benchmark.md](tv3-performance-benchmark.md), nếu TV1 và nhóm duyệt áp migration 6 chỉ mục đề xuất (đặc biệt `idx_showtimes_movie_start_id` và `idx_showtimes_status_start_id`), thời gian DB của `Q4` giảm **9.9×–15.8×** (`1.441 → 0.145 ms`, giảm 84.7% buffers). Chưa tự mở migration trong PR này.
3. **Không tồn tại N+1 dưới tải HTTP thực:**
   - `movies_list` (`pageSize=12`) và `movies_by_genre` giữ `458–546 req/s` ở `c=10` (hằng số 3 SQL $O(1)$ / request).
   - `movies_suggestions` đạt **`1,158 req/s`** ở `c=30` (`p99 = 66 ms`, 1 SQL).

---

## 5. Cách tái hiện (`autocannon@9.0.0` cố định)

### 5.1. Chế độ A — Isolated Harness (PostgreSQL 17 local)

```powershell
$env:CORE_TEST_DATABASE_URL = 'postgresql://core:<local-password>@127.0.0.1:5433/cinebook_core_test'

node services/core-service/scripts/tv3-http-benchmark.mjs `
  --mode=isolated `
  --connections=1,10,30 `
  --duration=15 `
  --runs=3 `
  --warmup=5 `
  --out=docs/reports/benchmarks/tv3-ext05-http-results.json

Remove-Item Env:CORE_TEST_DATABASE_URL
```

### 5.2. Chế độ B — Docker Compose (under-cap latency + exact `120 → 121` rate-limit threshold)

```powershell
node services/core-service/scripts/tv3-http-benchmark.mjs `
  --mode=compose-ratelimit `
  --base-url=http://127.0.0.1:3001 `
  --out=docs/reports/benchmarks/tv3-ext05-compose-ratelimit.json
```
