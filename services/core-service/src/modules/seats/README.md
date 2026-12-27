# Seats Module (`TV2`)

Quản lý **Sơ đồ ghế vật lý (`seats`)** và loại ghế (`seat_types`: `NORMAL`, `VIP`, `COUPLE`) theo từng phòng chiếu. Không lưu trạng thái giữ/đặt theo suất (thuộc TV4 `showtime_seats`).

## Endpoints (theo runtime hiện tại)

- Public Read (đã mount tại `app.js` qua `createPublicSeatsRouter`):
  - `GET /api/v1/rooms/:roomId/seats` (chạy trong `REPEATABLE READ READ ONLY` snapshot, sắp xếp `display_order ASC, seat_number ASC, id ASC`)
- Admin Batch Replace (factory `createAdminSeatsRouter` trong `seats.routes.js`, nhận guards `authenticate`/`authorize('ADMIN')` từ Auth module; chưa mount trực tiếp trong `app.js`):
  - `PUT /api/v1/admin/rooms/:roomId/seats`

## Concurrency & Invariants

- **Ràng buộc ghế đôi (`COUPLE`):** Mọi ghế `COUPLE` phải có `seatGroupId` gồm đúng 2 ghế liền kề cùng hàng (`rowLabel` / `positionY`, `|positionX1 - positionX2| === 1`), cùng trạng thái vật lý `ACTIVE`/`INACTIVE`; ghế `NORMAL`/`VIP` bắt buộc `seatGroupId = null` (`422 INVALID_COUPLE_GROUP`).
- **Bảo vệ tham chiếu `C12` (`showtime_seats`):** Không xóa hoặc thay đổi ghế vật lý đang được tham chiếu bởi `showtime_seats` (`409 SEAT_IN_USE`); tăng `rooms.layout_version` nguyên tử trong cùng transaction khi cập nhật thành công.
- **Tọa độ & mã ghế:** Chặn vượt biên `totalRows`/`totalCols` (`422 VALIDATION_ERROR`) và trùng `seatCode`/`(rowLabel, seatNumber)`/`(positionX, positionY)` (`409 SEAT_CODE_CONFLICT`).

## Tests

- Unit: `src/modules/seats/seats.test.js`
- Route/OpenAPI & PG17 Concurrency/Snapshot: `tests/tv2-cinema-room-seat.routes.test.js`, `tests/tv2-cinema-room-seat.api.db.test.js`
