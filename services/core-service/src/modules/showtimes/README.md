# Showtimes Module (TV3)

## Chức năng

Quản lý lịch chiếu (`showtimes`), lọc lịch chiếu công khai theo phim/rạp/ngày Việt Nam (`Asia/Ho_Chi_Minh`)/khung giờ nửa mở/định dạng (`2D`, `3D`, `IMAX`), kiểm tra xung đột phòng chiếu có buffer 15 phút và mở bán (`draft -> on_sale`) với kiểm tra phòng, định dạng, layout ghế `ACTIVE`, bảng giá hiệu lực và sức chứa `sellable_seat_count`.

## Endpoints (`/api/v1`)

| Method  | Path                                     | Quyền                     | Mô tả                                                                           |
| ------- | ---------------------------------------- | ------------------------- | ------------------------------------------------------------------------------- |
| `GET`   | `/showtimes`                             | Public                    | Lọc lịch chiếu công khai theo phim, rạp, ngày và định dạng                      |
| `GET`   | `/movies/:movieId/showtimes`             | Public                    | Lịch chiếu công khai theo phim                                                  |
| `GET`   | `/cinemas/:cinemaId/showtimes`           | Public                    | Lịch chiếu công khai theo rạp                                                   |
| `GET`   | `/showtimes/:showtimeId`                 | Public                    | Chi tiết suất chiếu công khai                                                   |
| `GET`   | `/manager/showtimes`                     | Manager (cluster) / Admin | Danh sách suất chiếu trong cụm được phân công (`runtime-assembly.js`)           |
| `POST`  | `/manager/showtimes`                     | Manager (cluster) / Admin | Tạo suất chiếu kèm chống trùng lịch GiST `tstzrange &&` (`runtime-assembly.js`) |
| `GET`   | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Chi tiết suất chiếu cho Manager/Admin                                           |
| `PATCH` | `/manager/showtimes/:showtimeId`         | Manager (cluster) / Admin | Cập nhật suất chiếu kèm `bookingReferenceAdapter` kiểm tra tham chiếu đặt vé    |
| `POST`  | `/manager/showtimes/:showtimeId/publish` | Manager (cluster) / Admin | Mở bán (`draft -> on_sale`), khởi tạo `showtime_seats` qua `seatSetAdapter`     |

Endpoint hỗ trợ chọn rạp/phòng cho Manager UI: `GET /api/v1/manager/cinemas` và `GET /api/v1/manager/cinemas/:cinemaId/rooms`.

## Hiệu năng, tối ưu GiST & Không N+1

- `listShowtimes` thực hiện hằng số **2 truy vấn SQL ($O(1)$, 0 N+1 theo `pageSize`)**: (1) `COUNT(*)`, (2) 1 truy vấn JOIN trực tiếp `showtimes` + `movies` + `cinemas` (+ `rooms` nếu cần).
- `findOverlappingShowtime` dùng toán tử `tstzrange(start_at, occupied_until_at, '[)') && tstzrange(?, ?, '[)')` để tận dụng trực tiếp chỉ mục GiST `ex_showtimes_room_occupied` của `C11` (**nhanh hơn 31.5×, giảm 98.1% shared buffers** so với điều kiện vô hướng).
- Seed `06_tv3_showtime.js` tạo 6 suất `on_sale`, 1 suất `draft` và 1 suất `completed`, đồng bộ với `07_tv4_showtime_seats.js`.
- Xem đầy đủ `EXPLAIN (ANALYZE, BUFFERS)` tại `docs/reports/tv3-performance-benchmark.md`.

## Bảng dữ liệu và protocol khóa

Thứ tự khóa thống nhất toàn cục: `movies → cinema_clusters → cinemas → rooms → showtimes → showtime_seats → seat_holds → bookings → tickets`. Nhiều ID cùng lớp tăng dần; khóa cả source/target khi chuyển movie/room/cinema.

- Prefix Movie/cluster/cinema dùng `FOR SHARE`, phòng và suất dùng `FOR UPDATE`. Sau khi chờ khóa, đọc lại status/duration, hierarchy/scope, format và layout; kiểm tra quan hệ cinema–cluster/room–cinema sau khi khóa.
- Khi lock set thay đổi, rollback toàn transaction rồi thử lại tối đa 3 lần từ Movie. Hết retry trả `503 DEPENDENCY_UNAVAILABLE`.
- Phòng được giữ trong suốt publish và adapter initialization. Các pricing rule được chọn giữ `FOR SHARE`, ổn định tối đa 3 lần nếu thay đổi trong lúc chờ khóa, và đối chiếu lại `clock_timestamp() < start_at` trước khi ghi trạng thái.
- Ghi trạng thái mở bán bằng guarded update (`WHERE id = ? AND status = 'draft' AND clock_timestamp() < start_at` kèm `NOT EXISTS` kiểm các `pricing_rules` đã chọn vẫn `ACTIVE` và `clock_timestamp() < valid_to`).
- `seat-reservations` khóa `movies (FOR SHARE) → rooms (FOR SHARE) → showtimes (FOR SHARE)` trước `showtime_seats (FOR UPDATE) → seat_holds (FOR UPDATE)`, cùng chiều với `showtimes` nên không tạo lock inversion.

## Integration adapters

Hai adapter được inject qua `createShowtimesService` trong `services/core-service/src/shared/runtime-assembly.js`:

- `bookingReferenceAdapter.hasShowtimeReferences(trx, showtimeId)`: kiểm tham chiếu đặt vé/giữ ghế trước `PATCH`. Thiếu adapter trả `503 DEPENDENCY_UNAVAILABLE`.
- `seatSetAdapter.initializeShowtimeSeats(trx, { showtime, activeSeats })`: khởi tạo snapshot `showtime_seats` và trả `sellableSeatCount` trong cùng transaction. Thiếu adapter trả `503`.
- `publishShowtime` kiểm tra invariant sức chứa: `sellableSeatCount` phải bằng chính xác số ghế `ACTIVE` đủ điều kiện bán (`activeSeats.length`, gồm cả các vị trí vật lý của ghế `COUPLE`; ghế `INACTIVE` được khởi tạo `BLOCKED`). Nếu lệch trả `409 SHOWTIME_NOT_SELLABLE` và rollback.
- Lặp lại `publish` trên suất `on_sale` hợp lệ là no-op, giữ nguyên snapshot cũ.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- src/modules/showtimes/showtimes.test.js tests/showtimes.routes.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/showtimes.db.test.js tests/showtimes.api.db.test.js tests/showtimes-locking.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
