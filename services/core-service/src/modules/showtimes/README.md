# Showtimes Module (TV3) — Migration C11

## Phạm vi hiện có

- Migration C11 đã tích hợp vào `services/core-service/src/db/migrations/202612140011_create_showtimes.js` sau chain C01–C10 của TV1/TV2/TV3 và provisioning `infra/postgres/core/010_btree_gist.sql`.
- Bảng `showtimes` theo `docs/database/tv3-erd.md` và Database Design Baseline v1:
  - PK `pk_showtimes (id)`
  - 4 FK `ON DELETE RESTRICT ON UPDATE NO ACTION`: `fk_showtimes_movie`, `fk_showtimes_cinema`, FK ghép `fk_showtimes_room_cinema (room_id, cinema_id) -> rooms(id, cinema_id)`, `fk_showtimes_created_by`
  - CHECK thời gian & sức chứa: `ck_showtimes_time_finite`, `ck_showtimes_end_after_start`, `ck_showtimes_occupied_after_end`, `ck_showtimes_buffer_mvp` (`buffer_minutes = 15`), `ck_showtimes_buffer_consistent`, `ck_showtimes_sellable_seat_count`
  - CHECK enum: `ck_showtimes_format` (`2D`, `3D`, `IMAX`), `ck_showtimes_status` (`draft`, `on_sale`, `started`, `completed`, không có DB default)
  - GiST exclusion: `ex_showtimes_room_occupied` trên `(room_id WITH =, tstzrange(start_at, occupied_until_at, '[)') WITH &&)`
  - `up()` xác minh `btree_gist` đã tồn tại và nằm trên `search_path`; `down()` chỉ `DROP TABLE showtimes`, không gỡ `btree_gist`.

## Kiểm thử PostgreSQL 17

Sử dụng `CORE_TEST_DATABASE_URL` và helper dùng chung `tests/support/postgres-test-database.js` theo `docs/database/test-infrastructure.md` (không yêu cầu Docker trên local nếu đã có PostgreSQL 17 loopback):

```powershell
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/showtimes.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```

Bộ test kiểm chứng full chain C01–C11 `up → down → up` (`ERD-T13`), `btree_gist` unavailable trên `search_path` cách ly, các FK thật tới C01/C06/C07/C09 (`ERD-T04`, `T05`, `T09`, `T10`), toàn bộ CHECK (`ERD-T06`), GiST exclusion (`ERD-T07`) và tranh chấp 2 transaction đồng thời (`ERD-T08`).
