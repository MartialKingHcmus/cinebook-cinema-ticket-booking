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

## Bảng dữ liệu & thứ tự khóa

- Bảng sở hữu: `showtimes` (migration C11 `202612140011_create_showtimes.js`, yêu cầu `btree_gist` từ TV1 provisioning `infra/postgres/core/010_btree_gist.sql`).
- Đọc bảng liên module trên `search_path`: `movies` (C09), `cinema_clusters` (C04), `cinemas` (C06), `rooms` & `pricing_rules` (C07), `seats` & `seat_types` (C08).
- Thứ tự khóa khi ghi (`docs/06 §6.3`): `rooms (id ASC) -> showtimes (FOR UPDATE) -> seatSetAdapter`.
- Điểm nối TV4 (tiêm qua constructor `createShowtimesService`):
  - `bookingReferenceAdapter.hasShowtimeReferences(trx, showtimeId)` cho guard `SHOWTIME_LOCKED` khi `PATCH`.
  - `seatSetAdapter.initializeShowtimeSeats(trx, { showtime, activeSeats })` cho khởi tạo `showtime_seats` và chốt `sellable_seat_count` trong cùng transaction `publish`.
- Lifecycle `started`/`completed` (`O-07`): cung cấp hàm server idempotent `syncLifecycle({ now })` / `syncShowtimeLifecycle(db, { now })` theo đồng hồ PostgreSQL, không mở endpoint PATCH status từ client.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- src/modules/showtimes/showtimes.test.js tests/showtimes.routes.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/showtimes.db.test.js tests/showtimes.api.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
