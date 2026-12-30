# Genres Module (TV3)

## Chức năng

Quản lý danh mục thể loại phim (`genres`), cung cấp danh sách phân trang công khai cho khách hàng và CRUD quản trị cho Admin.

## Endpoints (`/api/v1`)

| Method   | Path                     | Quyền  | Mô tả                                                                     |
| -------- | ------------------------ | ------ | ------------------------------------------------------------------------- |
| `GET`    | `/genres`                | Public | Danh sách thể loại phân trang công khai (`app.js`, `shared/openapi.js`)   |
| `POST`   | `/admin/genres`          | Admin  | Tạo thể loại mới (`runtime-assembly.js`, `enableTv3Protected`)            |
| `PATCH`  | `/admin/genres/:genreId` | Admin  | Cập nhật thể loại (`runtime-assembly.js`, `enableTv3Protected`)           |
| `DELETE` | `/admin/genres/:genreId` | Admin  | Xóa thể loại có kiểm tra ràng buộc `GENRE_IN_USE` (`runtime-assembly.js`) |

## Hiệu năng & Không N+1

- `GET /api/v1/genres` thực hiện đúng **2 truy vấn $O(1)$** (count + paginated list, 0 N+1 theo `pageSize`).
- Xem chi tiết `EXPLAIN (ANALYZE, BUFFERS)` trên PostgreSQL 17 tại `docs/reports/tv3-performance-benchmark.md`.

## Bảng dữ liệu

- `genres` (C09)
- `movie_genres` (C10, FK `ON DELETE RESTRICT`)

## Kiểm thử

```powershell
# Unit tests
npm run test -w @cinebook/core-service -- src/modules/genres/genres.test.js

# Integration tests với PostgreSQL 17 (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/movie-genre.api.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
