# TV03 · Kiểm thử Movie, Genre và Showtimes C11

## Phạm vi hiện có

- **C09/C10 (đang nằm trong `src/db/migrations/`):** `movies`, `genres`, `movie_genres` kèm seed `05_tv3_movie_genre.js`.
- **C11 chuẩn bị sẵn (`src/modules/showtimes/migrations/202612140011_create_showtimes.js`):** bảng `showtimes` với FK ghép `(room_id, cinema_id) -> rooms(id, cinema_id)`, CHECK thời gian/buffer 15 phút/sức chứa `sellable_seat_count`, và GiST exclusion `ex_showtimes_room_occupied`. Chưa đưa vào `src/db/migrations/` để không làm hỏng `knex migrate:latest` khi TV1 C01 (`users` + `btree_gist`) và TV2 C06/C07 (`cinemas`, `rooms`) chưa merge vào `develop`.
- **Movie & Genre API:**
  - 4 route Public (`GET /api/v1/movies`, `GET /api/v1/movies/suggestions`, `GET /api/v1/movies/:movieId`, `GET /api/v1/genres`) đã nối vào `src/app.js` và `src/shared/openapi.js` (cần TV1 review vì là file chung).
  - 8 route Admin (`GET/POST/PATCH/DELETE /api/v1/admin/movies*`, `POST/PATCH/DELETE /api/v1/admin/genres*`) đã triển khai đầy đủ qua `createAdminMoviesRouter` / `createAdminGenresRouter` yêu cầu middleware `authenticate`/`authorize` của TV1; không mount mock auth ở production `app.js`.

## Chạy từ thư mục gốc

### 1. Unit tests + route tests (không cần Docker)

```powershell
npm run test -w @cinebook/core-service
npm run test:coverage -w @cinebook/core-service
npm run openapi:check -w @cinebook/core-service
```

### 2. Full PostgreSQL 17 tests (C09/C10 + C11 + 12 endpoint Movie/Genre)

Cần Node.js 22+, dependency đã cài và Docker đang chạy Linux containers. Trong PowerShell:

```powershell
$env:TV3_DB_TEST = '1'
npm run test -w @cinebook/core-service
npm run test:coverage -w @cinebook/core-service
Remove-Item Env:TV3_DB_TEST
```

CI tự bật các bộ test DB. Mỗi suite dùng container PostgreSQL 17 Alpine mới, mật khẩu ngẫu nhiên, cổng loopback động và tmpfs, không đụng `CORE_DATABASE_URL`, tự xóa khi dừng.

- `tests/movie-genre.db.test.js`: `ERD-T01`, `ERD-T02`, `ERD-T03`, `ERD-T13` cho C09/C10 và seed idempotent.
- `tests/showtimes.db.test.js`: `ERD-T04`, `ERD-T05`, `ERD-T06`, `ERD-T07`, `ERD-T08` (2 transaction đồng thời), `ERD-T09`, `ERD-T10`, `ERD-T13` và guard thiếu `btree_gist`.
- `tests/movie-genre.api.db.test.js`: tích hợp Supertest + PostgreSQL 17 cho toàn bộ 12 operation Movie/Genre (4 Public + 8 Admin qua auth stub chỉ dùng trong test), gồm kiểm thử guard `MOVIE_IN_USE` với bảng `showtimes` C11 thật.

## Chạy Knex thủ công (chỉ C09/C10 trên DB local trống)

Chỉ dùng Core DB local trống, cách ly, với `CORE_DATABASE_URL` trỏ đúng sandbox:

```powershell
npm run migrate:latest -w @cinebook/core-service
npm run seed:run -w @cinebook/core-service -- --specific=05_tv3_movie_genre.js
```
