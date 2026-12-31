# Movies Module (TV3)

## Chức năng

Quản lý catalog phim (`movies`, `movie_genres`), tìm kiếm literal theo tên phim, gợi ý autocomplete, lọc theo trạng thái/thể loại, phân trang/sắp xếp theo allowlist và CRUD quản trị cho Admin.

## Endpoints (`/api/v1`)

| Method   | Path                     | Quyền  | Mô tả                                                                 |
| -------- | ------------------------ | ------ | --------------------------------------------------------------------- |
| `GET`    | `/movies`                | Public | Danh sách phim phân trang, tìm kiếm và lọc (`app.js`, `openapi.js`)   |
| `GET`    | `/movies/suggestions`    | Public | Gợi ý autocomplete tên phim (giới hạn `≤ 10` kết quả)                 |
| `GET`    | `/movies/:movieId`       | Public | Chi tiết phim công khai                                               |
| `GET`    | `/admin/movies`          | Admin  | Danh sách phim quản trị (`runtime-assembly.js`, `enableTv3Protected`) |
| `POST`   | `/admin/movies`          | Admin  | Tạo phim mới (`runtime-assembly.js`, `enableTv3Protected`)            |
| `GET`    | `/admin/movies/:movieId` | Admin  | Chi tiết phim quản trị (`runtime-assembly.js`, `enableTv3Protected`)  |
| `PATCH`  | `/admin/movies/:movieId` | Admin  | Cập nhật phim kèm guard `MOVIE_IN_USE` (`runtime-assembly.js`)        |
| `DELETE` | `/admin/movies/:movieId` | Admin  | Xóa phim `hidden` chưa phát sinh tham chiếu (`runtime-assembly.js`)   |

## Hiệu năng & Không N+1

- `listMovies` thực hiện hằng số **3 truy vấn SQL ($O(1)$, 0 N+1 theo `pageSize`)**: (1) `COUNT(*)`, (2) paginated `movies`, (3) 1 batch `WHERE movie_genres.movie_id IN (...)` rồi ghép thể loại trong bộ nhớ.
- `suggestMovies` thực hiện đúng **1 truy vấn SQL** có `LIMIT` chặn cứng (`≤ 10`).
- Xem `EXPLAIN (ANALYZE, BUFFERS)` trên PostgreSQL 17 tại `docs/reports/tv3-performance-benchmark.md`.

## Bảng dữ liệu

- `movies` (C09)
- `genres` (C09)
- `movie_genres` (C10, FK `ON DELETE RESTRICT`)
- Đọc tham chiếu từ `showtimes` (C11) trên `search_path` hiện hành để thực thi guard `MOVIE_IN_USE` khi đổi `durationMinutes`/`slug`, ẩn phim còn suất tương lai hoặc xóa phim.

## Thứ tự khóa và chính sách bảo vệ dữ liệu

- **Thứ tự khóa thống nhất:** `movies → cinema_clusters → cinemas → rooms → showtimes → showtime_seats → seat_holds → bookings → tickets`. Nhiều ID cùng lớp được khóa theo thứ tự tăng dần; khóa cả source/target khi đổi movie, room hoặc hierarchy.
- `patchMovie`/`deleteMovie` giữ movie row lock rồi đọc tham chiếu trong cùng transaction. Showtime create/publish lấy cùng movie lock trước hierarchy, đọc lại duration/status và các điều kiện liên quan sau khi chờ khóa.
- Khi source/target thay đổi so với lần đọc trước khóa, transaction rollback toàn bộ và thử lại hữu hạn từ lớp đầu.
- **Chính sách bảo vệ dữ liệu (`MOVIE_IN_USE`):** chặn đổi `durationMinutes`/`slug` khi có bất kỳ suất chiếu nào tham chiếu; chặn chuyển `hidden` khi còn suất `draft`/`on_sale` tương lai; chỉ cho phép `DELETE` phim đang `hidden` không còn liên kết thể loại hoặc suất chiếu (không cascade bookings, holds hoặc vé).

## OpenAPI errors

- Generic errors từ shared `errorResponseSchema` dùng cho `401`/`403`/`413`/`429`/`500`/`503`.
- `INVALID_REQUEST` dùng `CatalogValidationErrorResponse` với `details` bắt buộc (`path`/`issue`).
- Domain errors `404`/`409`/`422` dùng `CatalogErrorResponse` kèm mảng `details`.
- Các route `POST`/`PATCH` khai báo thêm `413`; `DELETE` trả `204` không có body.

## Kiểm thử

```powershell
# Unit tests
npm run test -w @cinebook/core-service -- src/modules/movies/movies.test.js

# Integration & OpenAPI tests với PostgreSQL 17 (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/movie-genre.api.db.test.js tests/catalog-openapi.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
