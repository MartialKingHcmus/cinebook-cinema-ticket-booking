# TV3 — Báo cáo Benchmark HTTP Autocannon (EXT-05: Movie & Showtime Catalog)

- **Chủ trì:** TV3 — Lê Hoàng Nam (Movie, Genre, Showtime).
- **Ngày đo:** 27/12/2026 (`2026-12-27T04:05:12Z`).
- **Baseline `develop`:** `49fe998` (đã bao gồm PR #75 DB-PERF-01, PR #76 GiST `Q7e`, PR #78 seed TV4, PR #83 TV2 benchmark, PR #84 TV1 runtime).
- **Trạng thái:** `LOCAL VERIFIED` (đo thực tế bằng `autocannon` trên PostgreSQL 17.12 cô lập, kèm raw JSON và lệnh tái hiện; không dùng thời gian `EXPLAIN ANALYZE` thay thế cho HTTP latency).
- **Raw JSON minh chứng:**
  - [tv3-ext05-http-results.json](benchmarks/tv3-ext05-http-results.json) (45 lượt đo tải cô lập trên 5 endpoint)
  - [tv3-ext05-compose-ratelimit.json](benchmarks/tv3-ext05-compose-ratelimit.json) (kiểm chứng rate limit mặc định trên Docker Compose)
- **Script tái hiện:** `services/core-service/scripts/tv3-http-benchmark.mjs`

---

## 1. Môi trường, Dataset & Điều kiện đo

| Thông số                             | Giá trị thực tế                                                                                                                                                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS / CPU / RAM**                   | `win32 10.0.19045 (x64)` — Intel Core i5-9400F @ 2.90 GHz (6 cores) — 15.9 GB RAM                                                                                                                                                                     |
| **Runtime**                          | Node.js `v24.12.0` + `autocannon` (chạy qua `npx --yes autocannon -j`, không sửa lockfile chung)                                                                                                                                                      |
| **Database**                         | PostgreSQL `17.12` (Docker Alpine container cô lập, loopback `127.0.0.1:5433/cinebook_core_test`)                                                                                                                                                     |
| **Schema & Index**                   | Baseline migration `C01`–`C11` (chưa áp 6 candidate index của DB-PERF-01; đã gồm tối ưu GiST `Q7e` PR #76), `VACUUM ANALYZE` trước khi đo                                                                                                             |
| **PG Connection Pool**               | `pool: { min: 2, max: 10 }` (tương đương cấu hình Core Service)                                                                                                                                                                                       |
| **Dataset tổng hợp**                 | 3 clusters, 6 cinemas, 24 rooms, 13 genres, **2,000 movies** (350 `now_showing`, 450 `coming_soon`, 1,200 `hidden`), **4,000 `movie_genres`**, **12,000 `showtimes`** (trải 125 ngày)                                                                 |
| **Phương pháp đo**                   | Chạy đơn độc (chỉ 1 tác vụ tải nặng tại một thời điểm); mỗi endpoint warm-up **5s @ `c=5`** → đo **3 lượt độc lập × 15s** cho mỗi mức tải **`c = 1`, `c = 10`, `c = 30`**; báo cáo **trung vị (median)** giữa 3 lượt                                  |
| **Lưu ý phân vị (`p95` vs `p97.5`)** | Histogram mặc định của `autocannon --json` xuất các mốc `p50`, `p90`, `p97_5`, `p99` (không có khóa `p95` riêng). Vì `p90 ≤ p95 ≤ p97.5 ≤ p99`, cột **`p97.5` là cận trên chặt của `p95`** — đạt `p97.5 < 200 ms` đồng nghĩa chắc chắn `p95 < 200 ms` |

### Xử lý ràng buộc Rate Limit mặc định (`app.js`)

- `services/core-service/src/app.js` (thuộc sở hữu TV1) áp dụng mặc định `rateLimit({ windowMs: 60_000, limit: 120 })`.
- Tuân thủ kế hoạch nhóm (§4.3: _"không test production, không tắt bảo mật mặc định chỉ để tăng số đo"_), TV3 **không sửa `app.js`** và tách rõ 2 phép kiểm chứng:
  1. **Kiểm chứng bảo mật mặc định trên Docker Compose (`--mode=compose-ratelimit`):** bắn burst `c=10`, `d=5s` vào `http://127.0.0.1:3001/api/v1/movies` → hệ thống trả `2,189` phản hồi `429 RATE_LIMITED`, **`0` lỗi `5xx`**, **`0` socket error/timeout** (`rateLimitEnforcedCleanly: true`).
  2. **Đo thông lượng & độ trễ thực tế (`--mode=isolated`):** script dựng Express harness cô lập trên `127.0.0.1:0` gắn đúng 3 public routers production của TV3 (`createPublicGenresRouter`, `createPublicMoviesRouter`, `createPublicShowtimesRouter`) cùng đủ middleware nền (`helmet`, `cors`, `compression`, `createRequestIdMiddleware`, `createErrorMiddleware`) nối thẳng vào schema PostgreSQL 17 cô lập.

---

## 2. Bảng kết quả tổng hợp (Trung vị 3 lượt đo × 15 giây, Baseline `C09`–`C11`)

Tất cả 5 endpoint đều qua bước preflight HTTP `200` với dữ liệu thực từ PostgreSQL 17 và đạt **Error Rate = `0.000%`** trên cả 45 lượt đo (0 lỗi `non-2xx`, 0 lỗi kết nối, 0 timeout).

| Endpoint                                                                                                            | Preflight (trả về / tổng) | Mức tải (`c`) | Median Req/s | Median Avg (ms) | Median p50 (ms) | Median p90 (ms) | Median p97.5 (ms) _(≥ p95)_ | Median p99 (ms) | Error Rate | Mục tiêu `< 200 ms` (p97.5)        |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------: | -----------: | --------------: | --------------: | --------------: | --------------------------: | --------------: | ---------: | ---------------------------------- |
| **`movies_list`**<br>`GET /api/v1/movies?status=now_showing&page=1&pageSize=12&sort=releaseDate&order=desc`         | 12 / 350                  |           `1` |        142.5 |            6.51 |               6 |               9 |                      **15** |              24 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `10` |        546.3 |           17.75 |              16 |              26 |                      **37** |              49 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `30` |        493.9 |           59.89 |              54 |              88 |                     **116** |             141 |         0% | **PASS**                           |
| **`movies_by_genre`**<br>`GET /api/v1/movies?status=now_showing&genreId=<uuid>&page=1&pageSize=12`                  | 12 / 59                   |           `1` |        127.8 |            7.30 |               7 |               9 |                      **12** |              17 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `10` |        458.3 |           21.14 |              17 |              35 |                      **58** |              81 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `30` |        376.7 |           78.79 |              74 |             111 |                     **160** |             186 |         0% | **PASS**                           |
| **`movies_suggestions`**<br>`GET /api/v1/movies/suggestions?q=Cyber&limit=8`                                        | 8 / 8                     |           `1` |        317.0 |            2.66 |               2 |               4 |                       **6** |               9 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `10` |      1,014.6 |            9.33 |               8 |              16 |                      **24** |              30 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `30` |      1,158.1 |           25.31 |              22 |              40 |                      **54** |              66 |         0% | **PASS**                           |
| **`showtimes_list`**<br>`GET /api/v1/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20`                     | 20 / 96                   |           `1` |         97.1 |            9.69 |               8 |              13 |                      **21** |              35 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `10` |        361.9 |           27.04 |              24 |              41 |                      **59** |              67 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `30` |        331.3 |           89.20 |              80 |             131 |                     **168** |             198 |         0% | **PASS**                           |
| **`showtimes_by_movie`**<br>`GET /api/v1/movies/:movieId/showtimes?date=<vnDate>&status=on_sale&page=1&pageSize=20` | 10 / 10                   |           `1` |         98.5 |            9.57 |               9 |              13 |                      **18** |              27 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `10` |        331.5 |           29.66 |              27 |              43 |                      **54** |              69 |         0% | **PASS**                           |
|                                                                                                                     |                           |          `30` |        342.9 |           86.44 |              79 |             123 |                     **188** |         **232** |         0% | **PASS** _(p99 > 200 ms — xem §3)_ |

---

## 3. Phân tích Bottleneck & Đối chiếu với `DB-PERF-01`

1. **Mục tiêu API list `< 200 ms`:**
   - Ở tải đơn (`c=1`) và tải trung bình (`c=10`, đạt `331–1,014 req/s`), toàn bộ 5 endpoint đều đạt **p50 = `2–27 ms`**, **p97.5 = `6–59 ms`**, **p99 = `9–81 ms`** — thấp hơn ngưỡng `200 ms` từ **2.5× đến 20×**.
   - Ở tải cao (`c=30` trên máy 6 core với `poolMax = 10`), cả 5 endpoint đều giữ **p97.5 (≥ p95) dưới `200 ms`** (`54–188 ms`) và `0%` lỗi; riêng `movies_list`, `movies_by_genre`, `movies_suggestions`, `showtimes_list` đạt `< 200 ms` cả ở mốc `p99` (`66–198 ms`).
2. **Điểm nghẽn thực tế duy nhất ở cực tải (`showtimes_by_movie @ c=30`, `p99 = 232 ms`):**
   - Nguyên nhân trực tiếp gồm 2 yếu tố: (a) **hàng đợi connection pool** (`30` kết nối HTTP đồng thời chia sẻ `10` kết nối PG17), và (b) **baseline `C09`–`C11` vẫn thực hiện `Seq Scan` trên 12,000 dòng `showtimes`** cho truy vấn `Q4_showtimes_by_movie` (1.44–1.48 ms/truy vấn × 2 truy vấn count + list trong `DB-PERF-01`, chiếm ~3 ms CPU DB/request).
   - Theo [tv3-performance-benchmark.md](tv3-performance-benchmark.md), nếu TV1 và nhóm duyệt áp migration 6 chỉ mục đề xuất (đặc biệt `idx_showtimes_movie_start_id` và `idx_showtimes_status_start_id`), thời gian DB của `Q4` giảm **9.9×–15.8×** (`1.441 → 0.145 ms`, giảm 84.7% buffers). Chưa tự mở migration trong PR này; tiếp tục phối hợp TV1 DBA theo quy trình.
3. **Không tồn tại N+1 dưới tải HTTP thực:**
   - `movies_list` (`pageSize=12`) và `movies_by_genre` giữ tốc độ `458–546 req/s` ở `c=10` (chỉ 3 SQL $O(1)$ / request).
   - `movies_suggestions` đạt **`1,158 req/s`** ở `c=30` (`p99 = 66 ms`, 1 SQL).

---

## 4. Cách tái hiện

### 4.1. Đo tải EXT-05 cô lập (PostgreSQL 17 local)

```powershell
# Đảm bảo Docker core-db chạy trên 127.0.0.1:5433 và đã có database cinebook_core_test (extension btree_gist)
$env:CORE_TEST_DATABASE_URL = 'postgresql://core:<local-password>@127.0.0.1:5433/cinebook_core_test'

# Baseline (C01..C11 hiện hành trên develop)
node services/core-service/scripts/tv3-http-benchmark.mjs `
  --mode=isolated `
  --connections=1,10,30 `
  --duration=15 `
  --runs=3 `
  --warmup=5 `
  --out=docs/reports/benchmarks/tv3-ext05-http-results.json

# Tùy chọn: so sánh khi bật 6 chỉ mục đề xuất DB-PERF-01 trong schema cô lập
node services/core-service/scripts/tv3-http-benchmark.mjs `
  --mode=isolated --with-candidate-indexes `
  --connections=1,10,30 --duration=15 --runs=3 --warmup=5 `
  --out=docs/reports/benchmarks/tv3-ext05-http-indexed-results.json

Remove-Item Env:CORE_TEST_DATABASE_URL
```

### 4.2. Kiểm chứng rate limit mặc định (`120 req/min`) trên Docker Compose

```powershell
node services/core-service/scripts/tv3-http-benchmark.mjs `
  --mode=compose-ratelimit `
  --base-url=http://127.0.0.1:3001 `
  --out=docs/reports/benchmarks/tv3-ext05-compose-ratelimit.json
```
