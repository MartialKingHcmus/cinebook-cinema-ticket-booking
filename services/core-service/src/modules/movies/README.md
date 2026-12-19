# Movies Module (TV3)

## Chức năng

Quản lý catalog phim (`movies`, `movie_genres`), tìm kiếm literal theo tên phim, gợi ý autocomplete, lọc theo trạng thái/thể loại, phân trang/sắp xếp theo allowlist và CRUD quản trị cho Admin.

## Endpoints (`/api/v1`)

| Method   | Path                     | Quyền  | Trạng thái tích hợp                                                                                |
| -------- | ------------------------ | ------ | -------------------------------------------------------------------------------------------------- |
| `GET`    | `/movies`                | Public | Đã nối trong `app.js` và `shared/openapi.js`                                                       |
| `GET`    | `/movies/suggestions`    | Public | Đã nối trong `app.js` và `shared/openapi.js`                                                       |
| `GET`    | `/movies/:movieId`       | Public | Đã nối trong `app.js` và `shared/openapi.js`                                                       |
| `GET`    | `/admin/movies`          | Admin  | Sẵn sàng qua `createAdminMoviesRouter({ database, authenticate, authorize })` chờ TV1 Auth runtime |
| `POST`   | `/admin/movies`          | Admin  | Sẵn sàng qua `createAdminMoviesRouter`                                                             |
| `GET`    | `/admin/movies/:movieId` | Admin  | Sẵn sàng qua `createAdminMoviesRouter`                                                             |
| `PATCH`  | `/admin/movies/:movieId` | Admin  | Sẵn sàng qua `createAdminMoviesRouter`                                                             |
| `DELETE` | `/admin/movies/:movieId` | Admin  | Sẵn sàng qua `createAdminMoviesRouter`                                                             |

## Bảng dữ liệu

- `movies` (C09)
- `genres` (C09)
- `movie_genres` (C10, FK `ON DELETE RESTRICT`)
- Đọc tham chiếu từ `showtimes` (C11, khi bảng tồn tại) để thực thi guard `MOVIE_IN_USE` khi đổi `durationMinutes`/`slug`, ẩn phim còn suất tương lai hoặc xóa phim.

## Kiểm thử

```powershell
# Unit tests
npm run test -w @cinebook/core-service -- src/modules/movies/movies.test.js

# Integration tests với PostgreSQL 17 (cần Docker)
$env:TV3_DB_TEST = '1'
npm run test -w @cinebook/core-service -- tests/movie-genre.api.test.js
Remove-Item Env:TV3_DB_TEST
```
