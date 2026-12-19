# Showtimes Module (TV3) — Trạng thái chuẩn bị C11

## Phạm vi hiện có

- File migration C11 chuẩn bị sẵn tại `migrations/202612140011_create_showtimes.js`.
- Chưa chuyển vào `src/db/migrations/` để không làm hỏng `npm run migrate:latest -w @cinebook/core-service` trước khi các migration tiền điều kiện được merge vào `develop`:
  - TV1 C01: bảng `users(id)`
  - TV2 C06: bảng `cinemas(id)`
  - TV2 C07: bảng `rooms(id, cinema_id)` kèm `UNIQUE (id, cinema_id)` theo D-06
  - TV1 Core DB provisioning: `CREATE EXTENSION IF NOT EXISTS btree_gist;`

## Bảng dữ liệu và ràng buộc C11

- Bảng `showtimes` với các khóa và ràng buộc theo `docs/database/tv3-erd.md`:
  - PK `pk_showtimes (id)`
  - FK `fk_showtimes_movie`, `fk_showtimes_cinema`, `fk_showtimes_room_cinema (room_id, cinema_id) -> rooms(id, cinema_id)`, `fk_showtimes_created_by` — toàn bộ `ON DELETE RESTRICT ON UPDATE NO ACTION`
  - CHECK thời gian & sức chứa: `ck_showtimes_time_finite`, `ck_showtimes_end_after_start`, `ck_showtimes_occupied_after_end`, `ck_showtimes_buffer_mvp` (`buffer_minutes = 15`), `ck_showtimes_buffer_consistent`, `ck_showtimes_sellable_seat_count`
  - CHECK enum: `ck_showtimes_format` (`2D`, `3D`, `IMAX`), `ck_showtimes_status` (`draft`, `on_sale`, `started`, `completed`, không có DB default)
  - Exclusion constraint GiST: `ex_showtimes_room_occupied` trên `(room_id WITH =, tstzrange(start_at, occupied_until_at, '[)') WITH &&)` áp cho toàn bảng MVP
  - `down()` chỉ `DROP TABLE showtimes`, không gỡ extension `btree_gist`

## Kiểm thử PostgreSQL 17

Chạy từ thư mục gốc (yêu cầu Docker đang chạy Linux containers):

```powershell
$env:TV3_DB_TEST = '1'
npm run test -w @cinebook/core-service -- tests/showtimes.db.test.js
Remove-Item Env:TV3_DB_TEST
```

Bộ test kiểm chứng `ERD-T04`, `ERD-T05`, `ERD-T06`, `ERD-T07`, `ERD-T08` (tranh chấp 2 transaction đồng thời), `ERD-T09`, `ERD-T10`, `ERD-T13` và lỗi báo thiếu `btree_gist` trên container PostgreSQL 17 cô lập.

## Bước tiếp theo khi tích hợp

Sau khi TV1 merge C01 + provisioning `btree_gist` và TV2 merge C06/C07:

1. Di chuyển `202612140011_create_showtimes.js` vào `src/db/migrations/` (điều chỉnh timestamp theo điều phối TV1 nếu cần).
2. Chạy `npm run migrate:latest -w @cinebook/core-service` trên DB trống và kiểm up/down/up.
3. Triển khai API & service Showtimes (`T3-02`) sau khi TV1 có runtime `authenticate`/`authorize`/`scopeToCinema` và TV2/TV4 chốt adapter phòng/giá/ghế.
