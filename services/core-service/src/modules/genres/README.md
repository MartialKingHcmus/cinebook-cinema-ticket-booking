# Genres Module (TV3)

## Chức năng

Quản lý danh mục thể loại phim (`genres`), cung cấp danh sách phân trang công khai cho khách hàng và CRUD quản trị cho Admin.

## Endpoints (`/api/v1`)

| Method   | Path                     | Quyền  | Trạng thái tích hợp                                                                                |
| -------- | ------------------------ | ------ | -------------------------------------------------------------------------------------------------- |
| `GET`    | `/genres`                | Public | Đã nối trong `app.js` và `shared/openapi.js`                                                       |
| `POST`   | `/admin/genres`          | Admin  | Sẵn sàng qua `createAdminGenresRouter({ database, authenticate, authorize })` chờ TV1 Auth runtime |
| `PATCH`  | `/admin/genres/:genreId` | Admin  | Sẵn sàng qua `createAdminGenresRouter`                                                             |
| `DELETE` | `/admin/genres/:genreId` | Admin  | Sẵn sàng qua `createAdminGenresRouter`                                                             |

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
