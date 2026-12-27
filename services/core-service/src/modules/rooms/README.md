# Rooms Module (`TV2`)

Quản lý **Phòng chiếu (`rooms`)** thuộc từng rạp (`cinemas`), cấu hình `screenType`, `supportedFormats` (`2D`, `3D`, `IMAX`) và `layoutVersion`.

## Endpoints (theo runtime hiện tại)

- Public Read (đã mount tại `app.js` qua `createPublicRoomsRouter`):
  - `GET /api/v1/cinemas/:cinemaId/rooms`
- Admin CRUD (factory `createAdminRoomsRouter` trong `rooms.routes.js`, nhận guards `authenticate`/`authorize('ADMIN')` từ Auth module; chưa mount trực tiếp trong `app.js`):
  - `POST /api/v1/admin/cinemas/:cinemaId/rooms`
  - `PATCH /api/v1/admin/rooms/:roomId`

## Concurrency & Invariants

- **Format invariant:** `supportedFormats` không rỗng, không trùng lặp và luôn phải chứa `screenType` (kiểm tra ở cả Zod, service và DB `CHECK` constraint `ck_rooms_supported_formats`).
- **Tương thích TV3 (`showtimes`):** Giữ `UNIQUE (id, cinema_id)` (`uq_rooms_id_cinema`) làm composite FK cho `showtimes`; chặn chuyển phòng sang `INACTIVE` hoặc bỏ format đang có suất chiếu (`409 ROOM_IN_USE` / `409 ROOM_FORMAT_IN_USE`).
- **Locking order:** `cinema_clusters -> cinemas -> rooms`.

## Tests

- Unit: `src/modules/rooms/rooms.test.js`
- Route/OpenAPI & PG17 Concurrency: `tests/tv2-cinema-room-seat.routes.test.js`, `tests/tv2-cinema-room-seat.api.db.test.js`
