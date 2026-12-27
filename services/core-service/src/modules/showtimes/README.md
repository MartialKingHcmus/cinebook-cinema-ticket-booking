# Showtimes Module (TV3)

## Chức năng

Quản lý lịch chiếu (`showtimes`), lọc lịch chiếu công khai theo phim/rạp/ngày Việt Nam (`Asia/Ho_Chi_Minh`)/khung giờ nửa mở/định dạng (`2D`, `3D`, `IMAX`), kiểm tra xung đột phòng chiếu có buffer 15 phút và mở bán (`draft -> on_sale`) với kiểm tra phòng, định dạng, layout ghế `ACTIVE`, bảng giá hiệu lực và sức chứa `sellable_seat_count`.

## Endpoints (`/api/v1`)

| Method  | Path                                     | Quyền                     | Trạng thái tích hợp                                                                                      |
| ------- | ---------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`   | `/showtimes`                             | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                                             |
| `GET`   | `/movies/:movieId/showtimes`             | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                                             |
| `GET`   | `/cinemas/:cinemaId/showtimes`           | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                                             |
| `GET`   | `/showtimes/:showtimeId`                 | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                                             |
| `GET`   | `/manager/showtimes`                     | Manager (cluster) / Admin | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC + `scopeToCinema`, PR #73/#84)         |
| `POST`  | `/manager/showtimes`                     | Manager (cluster) / Admin | Đã nối qua `runtime-assembly.js` (chống overlap GiST `tstzrange &&` PR #76, Auth/RBAC + cluster scope)   |
| `GET`   | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC + `scopeToCinema`, PR #73/#84)         |
| `PATCH` | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Đã nối qua `runtime-assembly.js` (kèm `bookingReferenceAdapter` đọc `bookings`/`seat_holds`, PR #73/#84) |
| `POST`  | `/manager/showtimes/:showtimeId/publish` | Manager (cluster) / Admin | Đã nối qua `runtime-assembly.js` (kèm `seatSetAdapter` của TV4 khởi tạo `showtime_seats`, PR #73/#84)    |

> **Endpoint hỗ trợ chọn rạp/phòng cho Manager UI:** TV1 đã mount `GET /api/v1/manager/cinemas` và `GET /api/v1/manager/cinemas/:cinemaId/rooms` trong `runtime-assembly.js` (PR #84); client FE TV3 cung cấp `fetchManagerCinemas` / `fetchManagerRooms` tương ứng.

## Hiệu năng, Tối ưu GiST & Không N+1

- `listShowtimes` thực hiện hằng số **2 truy vấn SQL ($O(1)$, 0 N+1 theo `pageSize`)**: (1) `COUNT(*)`, (2) 1 truy vấn JOIN trực tiếp `showtimes` + `movies` + `cinemas` (+ `rooms` nếu cần).
- `findOverlappingShowtime` đã chuyển sang toán tử `tstzrange(start_at, occupied_until_at, '[)') && tstzrange(?, ?, '[)')` (PR #76, `edc804c`) để tận dụng trực tiếp chỉ mục GiST `ex_showtimes_room_occupied` của `C11` (**nhanh hơn 31.5×, giảm 98.1% shared buffers** so với điều kiện vô hướng trước đó).
- Seed `06_tv3_showtime.js` tạo 6 suất `on_sale`, 1 suất `draft` và 1 suất `completed`, đồng bộ trực tiếp với `07_tv4_showtime_seats.js` (PR #78/#84).
- Xem đầy đủ `EXPLAIN (ANALYZE, BUFFERS)` tại `docs/reports/tv3-performance-benchmark.md`.

## Bảng dữ liệu và protocol khóa

C11 thuộc TV3, giữ nguyên migration đã merge. PR #22 đồng bộ `develop` (`e938441`, đã gồm PR #17 TV2, PR #24 M06.1, PR #16 Movie/Genre, PR #27 GOV.1, PR #25 Pricing & Combo, PR #30 M06.2, PR #36 GOV.2, PR #23 Seat Reservations và các PR UI/docs) để regression dùng service/repository thật của TV2/TV3/TV4 trên schema C01–C16.

Protocol khóa đã thống nhất với TV1, TV2 và TV4: `movies → cinema_clusters → cinemas → rooms → showtimes → showtime_seats → seat_holds → bookings → tickets`. Nhiều ID cùng lớp tăng dần; khóa cả source/target khi chuyển movie/room/cinema.

- Prefix Movie/cluster/cinema dùng `FOR SHARE`, phòng và suất dùng `FOR UPDATE`. `SHARE` chặn thay đổi trạng thái/duration/hierarchy nhưng tương thích FK `KEY SHARE` và các request Showtime cùng đọc movie/hierarchy.
- Chỉ dùng Movie đã thực sự khóa, không nhận row được insert sau lúc truy vấn lock bị thiếu. Sau khi chờ khóa, đọc lại status/duration, hierarchy/scope, format và layout. Kiểm tra quan hệ cinema–cluster/room–cinema sau khi khóa. PATCH/publish kiểm lại `movie_id`/`cinema_id`/`room_id` sau showtime lock.
- Khi lock set thay đổi, rollback toàn transaction rồi thử lại tối đa 3 lần từ Movie. Không lấy thêm room/movie lock sau showtime. Hết retry trả `503 DEPENDENCY_UNAVAILABLE`, không commit mutation dở dang.
- Phòng được giữ trong suốt publish và adapter initialization. Các pricing rule được chọn giữ `FOR SHARE`, ổn định tối đa 3 lần kiểm tra nếu rule chọn thay đổi trong lúc chờ khóa, và đối chiếu lại `clock_timestamp() < start_at` trước khi ghi trạng thái.
- Ghi trạng thái mở bán bằng guarded update (`WHERE id = ? AND status = 'draft' AND clock_timestamp() < start_at` kèm `NOT EXISTS` kiểm các `pricing_rules` đã chọn vẫn `ACTIVE` và `clock_timestamp() < valid_to`) để bảo đảm không chuyển `on_sale` khi đã chạm/quá `start_at` hoặc `valid_to` sau lock wait. Không dùng thời điểm bắt đầu transaction.
- Ranh giới với Seat Reservations (TV4 PR #23): Seat Reservations khóa `movies (FOR SHARE) -> rooms (FOR SHARE) -> showtimes (FOR SHARE)` trước `showtime_seats (FOR UPDATE) -> seat_holds (FOR UPDATE)`, cùng chiều với TV3 và không tạo lock inversion.

## Integration adapters và runtime readiness

Hai adapter bắt buộc được inject qua `createShowtimesService` khi thực hiện mutation liên quan.

- `bookingReferenceAdapter.hasShowtimeReferences(trx, showtimeId)` kiểm tham chiếu TV4 trước PATCH. Thiếu adapter trả `503 DEPENDENCY_UNAVAILABLE`, không mặc định `false`.
- `seatSetAdapter.initializeShowtimeSeats(trx, { showtime, activeSeats })` tạo snapshot TV4 và trả `sellableSeatCount` trong chính transaction đó. Thiếu adapter trả `503`, không mặc định chỉ trả số ghế.
- `publishShowtime` kiểm tra invariant sức chứa: `sellableSeatCount` phải bằng chính xác số ghế `ACTIVE` đủ điều kiện bán (`activeSeats.length`, gồm cả các vị trí vật lý của ghế `COUPLE`; ghế `INACTIVE` được khởi tạo `BLOCKED`). Nếu lệch sẽ trả `409 SHOWTIME_NOT_SELLABLE` và rollback toàn bộ transaction.
- Create draft chưa cần hai adapter. PATCH cần reference adapter; lần publish đầu cần seat initializer. Repeat publish `on_sale` hợp lệ là no-op, giữ snapshot cũ và không gọi initializer lại.
- Production TV4 adapter (`seatSetAdapter` & `bookingReferenceAdapter`) và 5 manager routes đã được TV1 nối chính thức trong `services/core-service/src/shared/runtime-assembly.js` (PR #73/#84). Fixture adapter trong test vẫn ghi C12 thật để xác minh atomic rollback, capacity invariant và idempotency độc lập.
- Lifecycle sync dùng giờ PostgreSQL (`clock_timestamp()`), không mở endpoint ghi status tùy ý.
- **Runtime Lifecycle Worker (`showtimes.lifecycle-worker.js`):**
  - `createShowtimeLifecycleWorker({ database, logger })` gọi `syncShowtimeLifecycle(database)` để tự động đồng bộ `on_sale → started` (`start_at <= now < end_at`) và `on_sale|started → completed` (`end_at <= now`), giữ nguyên `draft`.
  - Được nối vào `services/core-service/src/shared/runtime-assembly.js` (`attachCoreShowtimeLifecycleWorker` dùng `createPollingWorkerLoop` với `maxBurstIterations: 1`, `isBusyResult: () => false` và cleanup hook dừng sạch trước `db.destroy`) và khởi chạy trong `services/core-service/src/server.js` (`start({ immediate: true })`) khi `ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER=true` (mặc định `false` trong `.env.example`, bật `true` trong `scripts/generate-local-env.mjs` và truyền qua `compose.yaml`; chu kỳ mặc định `CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS=30000`).

## Regression và giới hạn xác nhận

`tests/showtimes-locking.db.test.js` dùng migration C01–C16 thật, catalog service và Cinema/Seat services thật. Kiểm cả hai thứ tự Movie mutation–create/publish, hierarchy–create và layout–publish; đồng thời kiểm move–publish, concurrent moves, retry hữu hạn, scope sau hierarchy change, adapter rollback/capacity invariant, pricing `FOR SHARE` wait và guarded `clock_timestamp() < start_at` boundary.

tests/support/showtimes-race.js chỉ là helper test. Mỗi transaction/request được track ngay khi bắt đầu, readiness cạnh tranh cả task failure. Xác minh đúng blocker PID và waiter PID qua pg_blocking_pids(waiter), không dùng sleep để suy ra đã tranh khóa. finally giải phóng tất cả gates và đợi mọi task settle; có fault injection cho assertion/query failure. Không tăng pool limit hoặc timeout để che lỗi.

OpenAPI tách generic ErrorResponse (details optional) và ShowtimeValidationErrorResponse (details strict path/issue). Đủ 429/500/503 cho chín operations và 413 cho POST/PATCH; body JSON sai trả INVALID_REQUEST qua middleware hiện có.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- src/modules/showtimes/showtimes.test.js tests/showtimes.routes.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/showtimes.db.test.js tests/showtimes.api.db.test.js tests/showtimes-locking.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
