# TV4 — Báo cáo Benchmark HTTP Autocannon (EXT-05: SeatMap & Controlled Write Concurrency)

- **Chủ trì:** TV4 — Trần Lê Vũ Hoàng (Booking, SeatMap, Checkout, Ticket, Check-in).
- **Ngày đo:** 27/12/2026 (`2026-12-27T09:34:58.721Z`).
- **Source Commit SHA tại thời điểm đo (`environment.sourceCommitSha`):** `60099e51f83d32075aaeec0ca16b4daaa9654385` (`sourceTreeDirty: false` — clean working tree).
- **Baseline nhánh `develop`:** `327a75e` (đã gồm PR #87 `orphan-seats`, PR #88, PR #91, PR #93).
- **Phiên bản công cụ cố định:** `autocannon@9.0.0` (Node.js `v24.6.0`).
- **Tiêu chí đạt hiệu năng (Composite Performance Acceptance Gate):** Một mức tải chỉ được đánh dấu `PASS` khi **đồng thời** thỏa mãn cả hai điều kiện:
  1. `allRunsSuccessful === true`: mọi lượt đo đều có `expectedStatusCount > 0`, `unexpectedStatusCount === 0`, `errors === 0`, `timeouts === 0`, `maxErrorRatePct === 0%` (kiểm tra riêng `200 OK` cho bootstrap/cookie full và `304 Not Modified` cho conditional ETag — không để tình huống latency thấp nhưng trả sai mã trạng thái hoặc `429`/`5xx`); **VÀ**
  2. Phân vị độ trễ dưới ngưỡng mục tiêu **`< 100 ms`** (`passesAcceptanceAtP97_5` / `passesAcceptanceAtP99`).
  > Ghi chú công cụ: `autocannon@9.0.0` xuất chính xác các khóa histogram `p50`, `p90`, `p97_5`, `p99` (không xuất `p95`). Báo cáo ghi đúng giá trị thực từ JSON gốc, không nội suy `p95`.
- **Trạng thái:**
  - Chế độ cô lập (`--mode=isolated`): **`LOCAL VERIFIED`** trên PostgreSQL `17.12` (27 lượt đọc Autocannon + 3 bài ghi đồng thời `W1`–`W3`, **62,222** phản hồi HTTP đạt 0% lỗi).
  - Chế độ Docker Compose (`--mode=compose-ratelimit`): **`NOT RUN`** ở lượt local này (chưa bật full Compose stack trên máy đo).
- **Phân biệt với `DB-PERF-01`:** Báo cáo này đo **HTTP latency đầu-cuối** (Express + `helmet`/`cors`/`cookieParser`/`compression`/`requestId` + `getSeatMapData` + TV2 `pricingService.quoteSeatPrices` snapshot transaction + SHA-256 `ETag` + JSON serialization), **không** dùng thời gian `EXPLAIN ANALYZE` SQL đơn lẻ (`0.206 ms` trong [tv4-performance-benchmark.md](../tv4-performance-benchmark.md)) thay thế cho HTTP latency.
- **Raw JSON minh chứng:** [tv4-ext05-http-results.json](benchmarks/tv4-ext05-http-results.json)
- **Script tái hiện:** `services/core-service/scripts/tv4-http-benchmark.mjs`
- **Unit test cho bộ đo:** `services/core-service/tests/tv4-http-benchmark.test.js` (`5/5 PASS`)

---

## 1. Môi trường, Dataset & Điều kiện Cache

| Thông số                   | Giá trị thực tế (`--mode=isolated`)                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS / CPU / RAM**         | `win32 10.0.26300 (x64)` — `12th Gen Intel(R) Core(TM) i5-12450H` (12 logical cores) — `15.7 GB` RAM                                                             |
| **Database**               | `PostgreSQL 17.12 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit` (container tạm cô lập loopback `127.0.0.1:55439`, tự xóa sau khi đo)  |
| **Node.js / Pool**         | `v24.6.0`, Knex pool `min=2, max=10` (`pgPoolMax = 10`), `candidateIndexesApplied = false` (chạy trên schema baseline `C01`–`C16` chưa áp 8 index đề xuất)       |
| **Scale dữ liệu**          | `1` cluster, `2` cinemas, `4` rooms (`10×16` = **`160` ghế/phòng**, `640` `seats`), `80` `on_sale` showtimes (**`12,800` `showtime_seats`**)                     |
| **Trạng thái suất đo đọc** | `160` ghế: **`120` `AVAILABLE`**, **`20` `BOOKED`** (1 `CONFIRMED` booking), **`18` `HELD`** (1 `ACTIVE` hold TTL 7 phút), **`2` `BLOCKED`** (`INACTIVE` vật lý) |
| **Warm-up / Repeats**      | `5s` warm-up (`c=5`) trước mỗi kịch bản; `3` lượt đo độc lập × `15s` cho mỗi mức tải `c=1, 10, 30`                                                               |
| **Rate limit note**        | Harness cô lập mount trực tiếp router sản xuất `seat-reservations` + TV2 `pricingService` mà **không** sửa `app.js` hay hạ ngưỡng `120 req/min` mặc định         |

> **Ghi chú kỹ thuật về TTL 7 phút trong phép đo dài:** Tổng thời gian chạy 1 kịch bản (`5s` warm-up + `9 × 15s` = ~`2m25s`) ngắn hơn nhiều so với TTL hold 7 phút. Tuy nhiên tổng cả 3 kịch bản kéo dài ~`8 phút`, nên ở lần chạy thử trước đó hold mẫu đã hết hạn ngay giữa `seatmap_etag_304` (đổi ETag và trả `200` thay vì `304`, bị Composite Acceptance Gate bắt ở `err=100%`). Do đó bản script chính thức (`60099e5`) refresh hold `ACTIVE` mẫu về đúng `created_at = now`, `expires_at = now + 7 phút` (giữ nguyên ràng buộc `chk_seat_holds_ttl`) và lấy lại ETag tươi ngay trước từng kịch bản đọc.

### Preflight xác minh trước khi đo

| Kiểm tra                          | Kết quả                                                 |
| --------------------------------- | ------------------------------------------------------- |
| `seatCount` (bootstrap `200`)     | `160` ghế                                               |
| `bootstrapCacheControl`           | `private, no-store` (kèm `Set-Cookie: cbk_guest_sid=…`) |
| `cookieCacheControl`              | `private, no-cache`                                     |
| `etagPresent` / `etag304Verified` | `true` / `true` (body rỗng cho HTTP `304`)              |

---

## 2. Kết quả đo đọc HTTP `GET /api/v1/showtimes/:showtimeId/seats` (`< 100 ms` target)

### 2.1. `seatmap_guest_bootstrap_200` (`private, no-store`, không cookie, expected `200`)

| Mức tải | Tổng req hợp lệ | Median req/s | Median avg (ms) | Median p50 (ms) | Median p90 (ms) | Median p97.5 (ms) | Median p99 (ms) | Max err (%) | Kết luận (`< 100 ms`)        |
| ------- | --------------: | -----------: | --------------: | --------------: | --------------: | ----------------: | --------------: | ----------: | ---------------------------- |
| `c=1`   |           1,921 |         41.9 |           23.44 |              22 |              29 |                35 |              39 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=10`  |           8,219 |        182.0 |           54.62 |              54 |              65 |                72 |              78 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=30`  |          10,518 |        228.8 |          130.35 |             136 |             165 |               188 |             198 |          0% | **`FAIL`** (pool queuing)    |

### 2.2. `seatmap_cookie_full_200` (`private, no-cache`, guest cookie hợp lệ, expected `200`)

| Mức tải | Tổng req hợp lệ | Median req/s | Median avg (ms) | Median p50 (ms) | Median p90 (ms) | Median p97.5 (ms) | Median p99 (ms) | Max err (%) | Kết luận (`< 100 ms`)        |
| ------- | --------------: | -----------: | --------------: | --------------: | --------------: | ----------------: | --------------: | ----------: | ---------------------------- |
| `c=1`   |           1,802 |         39.4 |           24.91 |              26 |              30 |                36 |              42 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=10`  |           8,680 |        196.7 |           50.57 |              49 |              62 |                70 |              79 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=30`  |           8,066 |        177.6 |          167.96 |             167 |             191 |               203 |             258 |          0% | **`FAIL`** (pool queuing)    |

### 2.3. `seatmap_etag_304` (`private, no-cache`, guest cookie + `If-None-Match`, expected `304`)

| Mức tải | Tổng req hợp lệ | Median req/s | Median avg (ms) | Median p50 (ms) | Median p90 (ms) | Median p97.5 (ms) | Median p99 (ms) | Max err (%) | Kết luận (`< 100 ms`)        |
| ------- | --------------: | -----------: | --------------: | --------------: | --------------: | ----------------: | --------------: | ----------: | ---------------------------- |
| `c=1`   |           1,953 |         42.9 |           22.81 |              22 |              29 |                34 |              40 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=10`  |           9,516 |        214.7 |           46.21 |              45 |              56 |                62 |              66 |          0% | **`PASS`** (`p97_5` & `p99`) |
| `c=30`  |          11,547 |        207.3 |          143.84 |             141 |             165 |               178 |             199 |          0% | **`FAIL`** (pool queuing)    |

---

## 3. Kết quả kiểm tra ghi đồng thời có kiểm soát (`POST /seat-holds` trên `writeShowtimeId`)

Tất cả mục tiêu ghi được đặt ở mép hàng (`A01`, cặp mép `B–F`, `G01`) để không kích hoạt lỗi ghế lẻ `422 ORPHAN_SEAT_NOT_ALLOWED`, không gọi Payment hay dịch vụ ngoài:

| Kịch bản                     | Mô tả                                                                    | Số req | Phân bố HTTP status | Kiểm chứng DB / Idempotency | Wall (ms) | p50 (ms) | p95 (ms) | Max (ms) | Kết quả    |
| ---------------------------- | ------------------------------------------------------------------------ | -----: | ------------------- | --------------------------- | --------: | -------: | -------: | -------: | ---------- |
| `W1_same_seat_contention`    | 20 user khác nhau giữ cùng 1 ghế `A01` đồng thời                         |     20 | `201: 1`, `409: 19` | `dbActiveHoldsForSeat = 1`  |    699.16 |   450.07 |   646.77 |   670.54 | **`PASS`** |
| `W2_disjoint_parallel_holds` | 10 user khác nhau giữ 10 cặp ghế mép không giao nhau (hàng `B`–`F`)      |     10 | `201: 10`           | `dbActiveHoldsCreated = 10` |    338.36 |   190.26 |   337.35 |   337.35 | **`PASS`** |
| `W3_idempotent_retry_burst`  | 1 user gửi lặp 10 request đồng thời với cùng `Idempotency-Key` cho `G01` |     10 | `201: 1`, `200: 9`  | `uniqueHoldIdsCount = 1`    |    187.00 |   133.62 |   185.91 |   185.91 | **`PASS`** |

---

## 4. Phân tích Bottleneck & Ranh giới Kết luận

1. **Ở mức tải thực tế và trung bình (`c=1`, `c=10`):**
   - Cả 3 kịch bản đọc sơ đồ ghế `160` ghế đều **`PASS` ngưỡng `< 100 ms`** ở cả `p97.5` (`34–72 ms`) và `p99` (`39–79 ms`) với **0% lỗi**.
   - Conditional `ETag` (`304`) giảm băng thông payload về 0 byte và nâng throughput ở `c=10` lên **`214.7 req/s`** (`p99 = 66 ms`, nhanh hơn `~16%` so với full `200` cookie `79 ms`).
2. **Vì sao `c=30` vượt `100 ms` (`178–203 ms` `p97.5`, `198–258 ms` `p99`, vẫn 0% lỗi)?**
   - **Hàng đợi connection pool (`pgPoolMax = 10`):** 30 kết nối đồng thời phải xếp hàng chờ 10 connection PG (xấp xỉ 3 sóng xử lý tuần tự: `~50 ms × 3 ≈ 150 ms`), khớp sát với `p50 = 136–167 ms` thực tế.
   - **Số lượt round-trip DB mỗi request `GET /seats`:** Mỗi yêu cầu (kể cả `304`) vẫn phải gọi `getSeatMapData(showtimeId)` và mở transaction `readSnapshot` của TV2 `pricingService.quoteSeatPrices(...)` để tính giá/ETag chính xác theo server. Trên môi trường Windows Docker Desktop TCP loopback (`host → container`), các round-trip này cộng dồn tạo baseline `~22–26 ms` tại `c=1` dù SQL thuần trong `DB-PERF-01` chỉ tốn `~0.2 ms`.
   - **Chưa tự thêm index hoặc sửa production code trong PR này:** Kết quả trên xác nhận TV4 SeatMap không có lỗi logic/concurrency, và nếu cần đẩy ngưỡng `c=30` dưới `100 ms` trong tương lai có thể cân nhắc tăng `pgPoolMax` hợp lý trên Linux production + cache pricing rule/ETag ngắn hạn có invalidation rõ ràng (qua ADR/PR riêng).

---

## 5. Cách tái hiện (`autocannon@9.0.0` cố định)

### 5.1. Unit test cho harness (không cần DB/Docker)

```powershell
npm test -w @cinebook/core-service -- --maxWorkers=2 tests/tv4-http-benchmark.test.js
```

### 5.2. Chế độ A — Isolated Harness (PostgreSQL 17 loopback)

```powershell
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:55439/cinebook_core_test'

node services/core-service/scripts/tv4-http-benchmark.mjs `
  --mode=isolated `
  --connections=1,10,30 `
  --duration=15 `
  --runs=3 `
  --warmup=5 `
  --out=docs/reports/benchmarks/tv4-ext05-http-results.json

Remove-Item Env:CORE_TEST_DATABASE_URL
```

### 5.3. Chế độ B — Docker Compose (`NOT RUN` trong lượt local này)

```powershell
node services/core-service/scripts/tv4-http-benchmark.mjs `
  --mode=compose-ratelimit `
  --base-url=http://127.0.0.1:3001 `
  --out=docs/reports/benchmarks/tv4-ext05-compose-ratelimit.json
```
