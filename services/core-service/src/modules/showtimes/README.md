# Showtimes Module (TV3)

## Chức năng

Quản lý lịch chiếu (`showtimes`), lọc lịch chiếu công khai theo phim/rạp/ngày Việt Nam (`Asia/Ho_Chi_Minh`)/khung giờ nửa mở/định dạng (`2D`, `3D`, `IMAX`), kiểm tra xung đột phòng chiếu có buffer 15 phút và mở bán (`draft -> on_sale`) với kiểm tra phòng, định dạng, layout ghế `ACTIVE`, bảng giá hiệu lực và sức chứa `sellable_seat_count`.

## Endpoints (`/api/v1`)

| Method  | Path                                     | Quyền                     | Trạng thái tích hợp                                                                   |
| ------- | ---------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| `GET`   | `/showtimes`                             | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                          |
| `GET`   | `/movies/:movieId/showtimes`             | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                          |
| `GET`   | `/cinemas/:cinemaId/showtimes`           | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                          |
| `GET`   | `/showtimes/:showtimeId`                 | Public                    | Đã nối trong `app.js` và `shared/openapi.js`                                          |
| `GET`   | `/manager/showtimes`                     | Manager (cluster) / Admin | Sẵn sàng qua `createManagerShowtimesRouter` chờ TV1 Auth/RBAC/`scopeToCinema` runtime |
| `POST`  | `/manager/showtimes`                     | Manager (cluster) / Admin | Sẵn sàng qua `createManagerShowtimesRouter`                                           |
| `GET`   | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Sẵn sàng qua `createManagerShowtimesRouter`                                           |
| `PATCH` | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Sẵn sàng qua `createManagerShowtimesRouter`                                           |
| `POST`  | `/manager/showtimes/:showtimeId/publish` | Manager (cluster) / Admin | Sẵn sàng qua `createManagerShowtimesRouter`                                           |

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
- Production TV4 adapter sẽ được nối ở bước wiring runtime sau khi PR #22 và PR #23 cùng merge. Fixture adapter trong test ghi C12 thật để xác minh atomic rollback, capacity invariant và idempotency. Không triển khai Booking/Seat Hold API thay TV4.
- Năm manager routes vẫn chưa mount, chờ TV1 Auth/RBAC và integration gate. Chỉ public Movie/Genre/Cinema/Room/Seat/Showtime routers được bảo toàn khi merge.
- Lifecycle sync dùng giờ PostgreSQL, không mở endpoint ghi status tùy ý.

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
