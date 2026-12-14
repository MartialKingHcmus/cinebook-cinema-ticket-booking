# TV03 · Kiểm thử Movie và Genre

C09 tạo `movies`, `genres`. C10 tạo `movie_genres` với khóa chính ghép và hai FK RESTRICT. Tham chiếu [ERD TV3 §4 và §10](../../../docs/database/tv3-erd.md) và [thứ tự migration Core](../../../docs/database/system-erd-and-order.md).

## Chạy từ thư mục gốc

Cần Node.js 22+, dependency đã cài và Docker đang chạy Linux containers. Trong PowerShell:

```powershell
$env:TV3_DB_TEST = '1'
npm run test -w @cinebook/core-service -- tests/movie-genre.db.test.js
npm run test:coverage -w @cinebook/core-service
Remove-Item Env:TV3_DB_TEST
```

CI tự bật bộ test. Khi chạy local thiếu cờ trên, Vitest bỏ qua bộ test DB. Mỗi lần chạy dùng một container PostgreSQL 17 mới, mật khẩu ngẫu nhiên, cổng loopback động và dữ liệu trong tmpfs. Test không dùng `CORE_DATABASE_URL`. Container tự xóa khi dừng.

- ERD-T01/T02 kiểm UUID, trường bắt buộc, default, thời lượng, trạng thái, slug và tên thể loại chuẩn hóa. Cho phép phim trùng tên.
- ERD-T03 kiểm cặp phim–thể loại, FK, chặn xóa và rollback khi gán lỗi.
- ERD-T13 kiểm up → seed → down C10/C09 → up → seed, chạy seed lặp và xung đột UUID.

## Chạy Knex thủ công

Chỉ dùng Core DB local trống, cách ly, với `CORE_DATABASE_URL` trỏ đúng sandbox. Lệnh đầu chạy mọi migration Core đang có trên nhánh. Lệnh sau chỉ chạy seed TV03.

```powershell
npm run migrate:latest -w @cinebook/core-service
npm run seed:run -w @cinebook/core-service -- --specific=05_tv3_movie_genre.js
```

Seed Core 05 có 8 thể loại, 12 phim (6 đang chiếu, 4 sắp chiếu, 2 ẩn) và 22 liên kết. UUID và slug cố định. Khi chạy lại, giữ bản ghi đã có cùng ID và slug, bổ sung liên kết còn thiếu. ID trùng nhưng slug khác, slug đã thuộc ID khác hoặc tên thể loại chuẩn hóa bị trùng sẽ làm rollback giao dịch. Không dùng seed này trên production.

## Kết quả local ngày 14/12/2026

Trên nhánh TV03 từ `87dd90c`, PostgreSQL 17 Alpine và Node.js 24.12.0, Core đạt 38/38 test, gồm 30 test TV03. Coverage dòng toàn Core đạt 84,41% khi bật `TV3_DB_TEST=1`. Knex CLI chạy 2 migration trên DB trống và chạy seed 2 lần, kết quả có 12 phim, 8 thể loại và 22 liên kết. Đây là kết quả local trước review, chưa phải kết quả CI hoặc kiểm tra ACL trên môi trường chung.

## Trước khi merge

TV1 và owner liên quan cần review thứ tự timestamp C09/C10, D-01/D-02/D-07 và quyền trên DB chung. Service sẽ kiểm tra điều kiện công khai phim, URL, phần tử cast và cập nhật updated_at. Chưa thay đổi DTO, API hoặc triển khai C11.
