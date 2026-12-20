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

C11 thuộc TV3, giữ nguyên migration đã merge. Nhánh này tích hợp PR #16 (Movie/Genre) và develop 7ebe449 sau PR #17/C01–C16 để regression dùng service/repository thật của TV2/TV3. PR #16 vẫn là dependency chưa merge riêng vào develop.

Protocol triển khai trong revision này để TV1 final review: movies → cinema_clusters → cinemas → rooms → showtimes → showtime_seats → seat_holds → bookings → tickets. Nhiều ID cùng lớp tăng dần; khóa cả source/target khi chuyển movie/room/cinema. Đây là implementation đề xuất, chưa tự coi là formal approval của các consumer.

- Prefix Movie/cluster/cinema dùng FOR SHARE, phòng và suất dùng FOR UPDATE. SHARE chặn thay đổi trạng thái/duration/hierarchy nhưng tương thích FK KEY SHARE và các request Showtime cùng đọc movie/hierarchy. TV2 mutation tiếp tục dùng khóa UPDATE hiện có; không sửa source TV2 trong revision này.
- Chỉ dùng Movie đã thực sự khóa, không nhận row được insert sau lúc truy vấn lock bị thiếu. Sau khi chờ khóa, đọc lại status/duration, hierarchy/scope, format và layout. Kiểm tra quan hệ cinema–cluster/room–cinema sau khi khóa. PATCH/publish kiểm lại movie_id/cinema_id/room_id sau showtime lock.
- Khi lock set thay đổi, rollback toàn transaction rồi thử lại tối đa 3 lần từ Movie. Không lấy thêm room/movie lock sau showtime. Hết retry trả 503 DEPENDENCY_UNAVAILABLE, không commit mutation dở dang.
- Phòng được giữ trong suốt publish và adapter initialization. Các pricing rule được chọn giữ FOR SHARE, kiểm lại hiệu lực tại thời điểm publish cuối.
- Đồng hồ dùng clock_timestamp(), đọc sau khi lấy khóa và kiểm lại trước khi chuyển on_sale. Không dùng thời điểm bắt đầu transaction để quyết định mở bán sau lock wait.
- Đối chiếu source #23 tại 8178718: Seat Reservations đi từ room/showtime tới showtime_seats/hold, không lấy ngược movie/hierarchy locks sau đó. Chưa tuyên bố toàn bộ API Booking đã tích hợp hoặc được formal approve.

## Integration adapters và runtime readiness

Hai adapter bắt buộc được inject qua createShowtimesService khi thực hiện mutation liên quan.

- bookingReferenceAdapter.hasShowtimeReferences(trx, showtimeId) kiểm tham chiếu TV4 trước PATCH. Thiếu adapter trả 503 DEPENDENCY_UNAVAILABLE, không mặc định false.
- seatSetAdapter.initializeShowtimeSeats(trx, {showtime, activeSeats}) phải tạo snapshot TV4 và trả sellableSeatCount trong chính transaction đó. Thiếu adapter trả 503, không mặc định chỉ trả số ghế.
- Create draft chưa cần hai adapter. PATCH cần reference adapter; lần publish đầu cần seat initializer. Repeat publish on_sale hợp lệ là no-op, giữ snapshot cũ và không gọi initializer lại.
- Production TV4 adapter chưa được cung cấp trong PR này. Fixture adapter trong test ghi C12 thật để xác minh atomic rollback, count và idempotency. Không triển khai Booking/Seat Hold API thay TV4.
- Năm manager routes vẫn chưa mount, chờ TV1 Auth/RBAC và integration gate. Chỉ public Movie/Genre/Cinema/Room/Seat/Showtime routers được bảo toàn khi merge.
- Lifecycle sync dùng giờ PostgreSQL, không mở endpoint ghi status tùy ý.

## Regression và giới hạn xác nhận

tests/showtimes-locking.db.test.js dùng migration C01–C16 thật, catalog service và Cinema/Seat services thật. Kiểm cả hai thứ tự Movie mutation–create/publish, hierarchy–create và layout–publish; đồng thời kiểm move–publish, concurrent moves, retry hữu hạn, scope sau hierarchy change, adapter rollback/idempotency và time boundary.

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
