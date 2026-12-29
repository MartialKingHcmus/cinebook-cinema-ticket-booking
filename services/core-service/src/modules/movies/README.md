# Movies Module (TV3)

## Chức năng

Quản lý catalog phim (`movies`, `movie_genres`), tìm kiếm literal theo tên phim, gợi ý autocomplete, lọc theo trạng thái/thể loại, phân trang/sắp xếp theo allowlist và CRUD quản trị cho Admin.

## Endpoints (`/api/v1`)

| Method   | Path                     | Quyền  | Trạng thái tích hợp                                                                  |
| -------- | ------------------------ | ------ | ------------------------------------------------------------------------------------ |
| `GET`    | `/movies`                | Public | Đã nối trong `app.js` và `shared/openapi.js`                                         |
| `GET`    | `/movies/suggestions`    | Public | Đã nối trong `app.js` và `shared/openapi.js`                                         |
| `GET`    | `/movies/:movieId`       | Public | Đã nối trong `app.js` và `shared/openapi.js`                                         |
| `GET`    | `/admin/movies`          | Admin  | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC Admin, PR #73/#84) |
| `POST`   | `/admin/movies`          | Admin  | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC Admin, PR #73/#84) |
| `GET`    | `/admin/movies/:movieId` | Admin  | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC Admin, PR #73/#84) |
| `PATCH`  | `/admin/movies/:movieId` | Admin  | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC Admin, PR #73/#84) |
| `DELETE` | `/admin/movies/:movieId` | Admin  | Đã nối qua `runtime-assembly.js` (`enableTv3Protected`, Auth/RBAC Admin, PR #73/#84) |

## Hiệu năng & Không N+1

- `listMovies` thực hiện hằng số **3 truy vấn SQL ($O(1)$, 0 N+1 theo `pageSize`)**: (1) `COUNT(*)`, (2) paginated `movies`, (3) 1 batch `WHERE movie_genres.movie_id IN (...)` rồi ghép thể loại trong bộ nhớ.
- `suggestMovies` thực hiện đúng **1 truy vấn SQL** có `LIMIT` chặn cứng (`≤ 10`).
- Xem bằng chứng `EXPLAIN (ANALYZE, BUFFERS)` trên PostgreSQL 17 tại `docs/reports/tv3-performance-benchmark.md`.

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

Đề xuất sau cần TV1/TV2/TV4 xác nhận tại #16/#17/#22 trước khi tích hợp Showtime API. PR #16 không triển khai create/publish hoặc thay đổi trạng thái nghiệp vụ.

- Thứ tự đề xuất là movies → cinema_clusters → cinemas → rooms → showtimes → showtime_seats → seat_holds → bookings → tickets. Các ID cùng lớp tăng dần. Khóa cả source/target khi thay đổi movie, room hoặc hierarchy. Không lấy khóa lớp trước sau khi đã giữ khóa lớp sau.
- patchMovie/deleteMovie giữ movie row lock rồi đọc tham chiếu trong cùng transaction. Showtime create/publish phải lấy cùng movie lock trước hierarchy, đọc lại duration/status và các điều kiện liên quan sau khi chờ khóa, sau đó mới tính thời gian/chấp nhận publish.
- Create/publish đọc lại hierarchy, scope, trạng thái, supportedFormats, layout và pricing dưới khóa tương ứng. Không dùng dữ liệu peek trước khóa làm dữ liệu quyết định.
- Khi source/target thay đổi so với peek, rollback toàn transaction và thử lại hữu hạn từ lớp đầu. Không bổ sung room/movie lock ngược thứ tự sau showtime lock. Khi tạo/sửa suất, movie tồn tại nhưng hidden có được phép tạo draft hay không vẫn theo contract; publish bắt buộc movie public.
- Regression thuộc PR #22 cần kiểm cả hai thứ tự movie mutation vs create/publish và hierarchy/layout mutation. Xác định chính xác blocker PID, waiter PID và quan hệ pg_blocking_pids(waiter). Mọi barrier/request/transaction phải được thu hồi trong finally kể cả readiness/query/assertion thất bại.
- Danh sách lock paths của Seat Reservations #23 cần TV4 đối chiếu trước khi coi protocol là đã được duyệt. Test guard MOVIE_IN_USE của PR #16 không thay thế regression xuyên module tại #22.

Policy Movie hiện tại để Hoàng xác nhận: duration/slug mutation bị chặn khi có bất kỳ showtime tham chiếu; hidden bị chặn khi còn draft/on_sale tương lai; DELETE chỉ cho movie hidden không còn liên kết thể loại hoặc showtime, kể cả completed vẫn giữ lịch sử. Không cascade booking, seat holds, vé hoặc tự hủy/refund.

## OpenAPI errors

Generic errors từ shared errorResponseSchema dùng cho 401/403/413/429/500/503, cho phép details vắng mặt theo middleware nền. INVALID_REQUEST dùng CatalogValidationErrorResponse với details bắt buộc, mỗi phần tử strict path/issue. Domain errors 404/409/422 giữ CatalogErrorResponse của TV3, gồm details array.

Catalog validation schema là schema wire cục bộ, không có runtime middleware. Khi TV1 tích hợp M06.1 vào develop sẽ đồng bộ với validation export dùng chung. Không thay error handling tổng thể, catalog-http.js, suggestions meta.limit hoặc response DELETE 204 không có body.

Các registrar public/admin đều khai báo 429/500/503; POST/PATCH thêm 413. 503 là infrastructure failure được TV3 contract cho phép, không khẳng định mọi lỗi DB hiện được runtime phân loại thành 503. tests/catalog-openapi.test.js kiểm declarations, schema và actual JSON/413/500 responses.
