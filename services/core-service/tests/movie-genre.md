# TV03 · Kiểm thử Movie và Genre

C09 tạo `movies`, `genres`. C10 tạo `movie_genres` với khóa chính ghép và hai FK RESTRICT. Tham chiếu [ERD TV3 §4 và §10](../../../docs/database/tv3-erd.md) và [thứ tự migration Core](../../../docs/database/system-erd-and-order.md).

## Chạy test PostgreSQL

Cần Node.js 22+, dependency đã cài và một PostgreSQL 17 local cách ly. Docker không bắt buộc. Trong PowerShell, đặt CORE_TEST_DATABASE_URL trỏ tới database cinebook_core_test trên loopback; schema public phải không có bảng. TV1/TV2/TV3 mỗi suite tạo schema tạm riêng và tự cleanup.

Trước khi chạy lần đầu trên database `cinebook_core_test` mới tạo, provision extension `btree_gist` bằng quyền local DBA của PostgreSQL local (helper dùng chung kiểm tra `btree_gist` trên `search_path`; không chạy trên shared/runtime database):

```powershell
psql -h 127.0.0.1 -p 5432 -U <local_dba_user> -d cinebook_core_test -v ON_ERROR_STOP=1 -f infra/postgres/core/010_btree_gist.sql
```

```powershell
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/movie-genre.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```

Không đưa URL thật vào shell history, log hoặc repository. Khi thiếu URL ở local, suite PostgreSQL được skip; trong CI, thiếu URL làm preflight thất bại trước khi chạy test. Không đặt CI thủ công để bỏ qua chính sách này. TV2 và TV3 test harness dùng schema riêng trong Core test database, không tự tạo Docker container. Chi tiết ba database, preflight và handoff xem docs/database/test-infrastructure.md.

- ERD-T01/T02 kiểm UUID, trường bắt buộc, default, thời lượng, trạng thái, slug và tên thể loại chuẩn hóa. Cho phép phim trùng tên.
- ERD-T03 kiểm cặp phim–thể loại, FK, chặn xóa và rollback khi gán lỗi.
- ERD-T13 kiểm up → seed → down C10/C09 → up → seed, chạy seed lặp và xung đột UUID.

## Migration scope của bộ test

Bộ test TV3 tiếp tục dùng CORE_TEST_DATABASE_URL và chỉ chạy C09/C10 cùng seed TV3 trong schema tạm. Không chạy Knex CLI hoặc seed thủ công trong quy trình test này; thao tác migration thủ công thuộc quy trình vận hành riêng và không được trỏ vào shared/runtime database.

Seed Core 05 gồm 8 thể loại, 12 phim (6 đang chiếu, 4 sắp chiếu, 2 ẩn) và 22 liên kết với UUID và slug cố định. Khi chạy lại, seed giữ bản ghi đã có cùng ID và slug và bổ sung liên kết còn thiếu; nếu ID trùng nhưng slug khác, slug đã thuộc ID khác hoặc tên thể loại chuẩn hóa bị trùng thì giao dịch được rollback. Không dùng seed này trên production.

## Kết quả local ngày 14/12/2026

Trên nhánh TV03 từ `87dd90c`, PostgreSQL 17 Alpine và Node.js 24.12.0, Core đạt 38/38 test, gồm 30 test TV03. Coverage dòng toàn Core đạt 84,41% khi bật `TV3_DB_TEST=1`. Knex CLI chạy 2 migration trên DB trống và chạy seed 2 lần, kết quả có 12 phim, 8 thể loại và 22 liên kết. Đây là kết quả local trước review, chưa phải kết quả CI hoặc kiểm tra ACL trên môi trường chung.

## Trước khi merge

TV1 và owner liên quan cần review thứ tự timestamp C09/C10, D-01/D-02/D-07 và quyền trên DB chung. Service sẽ kiểm tra điều kiện công khai phim, URL, phần tử cast và cập nhật updated_at. Chưa thay đổi DTO, API hoặc triển khai C11.
