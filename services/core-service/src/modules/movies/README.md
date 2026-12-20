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
- Đọc tham chiếu từ `showtimes` (C11) trên `search_path` hiện hành để thực thi guard `MOVIE_IN_USE` khi đổi `durationMinutes`/`slug`, ẩn phim còn suất tương lai hoặc xóa phim.

## Kiểm thử

```powershell
# Unit tests
npm run test -w @cinebook/core-service -- src/modules/movies/movies.test.js

# Integration tests với PostgreSQL 17 (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/movie-genre.api.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```

## Ranh giới tích hợp PR #16 và phối hợp TV2

C11, showtimes DB tests và README đã merge qua #18. PR #16 chỉ triển khai Movie/Genre API và test catalog. Tám admin operations chưa mount, chờ Auth/RBAC runtime của TV1. catalog-http.js giữ phạm vi hiện có; AppError, validation, pagination, response helpers và error mapping sẽ đồng bộ với M06. JSON sai cú pháp được map thành INVALID_REQUEST tại app.js.

Đề xuất sau cần TV2/TV1 review trước khi tích hợp Showtime API. PR #16 không triển khai create/publish.

- Nếu cần khóa hierarchy, lấy cinema_clusters → cinemas → rooms → showtimes; nhiều hàng cùng lớp theo ID tăng dần. Không lấy khóa cinema/cluster sau khi đã giữ room lock.
- Create/publish giữ room lock rồi đọc lại hierarchy, trạng thái, format, layout và pricing sau khi chờ khóa. TV2 giữ cùng room locks trước khi đổi hierarchy. Publish khóa tiếp showtimes theo docs/06 §6.3.
- Nếu tập hierarchy/room thay đổi, rollback và thử lại hữu hạn theo thứ tự chuẩn. Không tiếp tục bằng dữ liệu đọc trước khóa.
- Regression test PostgreSQL phải khởi chạy request thứ hai và xác nhận đã tới bước tranh khóa trước khi nhả transaction thứ nhất; kiểm cả hai thứ tự và trạng thái cuối.
- Cần thống nhất riêng vị trí movie lock giữa catalog mutation và Showtime API tương lai. Test MOVIE_IN_USE hiện tại kiểm guard C11, chưa chứng minh an toàn toàn bộ luồng tạo/publish đồng thời.

Đề xuất được gửi TV2/TV1 tại PR #17, chưa được coi là quyết định đã duyệt.
