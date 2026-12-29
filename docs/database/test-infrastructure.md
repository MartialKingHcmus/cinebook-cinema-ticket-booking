# PostgreSQL Test Infrastructure

Tài liệu này quy định cách chạy integration tests trên các database PostgreSQL 17 dành riêng cho kiểm thử. Chúng không được dùng làm runtime database và không được kết nối tới shared dev/production.

## Database và URL

| Owner / suite    | Environment variable                         | Database bắt buộc                     | Phạm vi hiện có                                |
| ---------------- | -------------------------------------------- | ------------------------------------- | ---------------------------------------------- |
| TV1 + TV2 + TV3  | CORE_TEST_DATABASE_URL                       | cinebook_core_test                    | C01–C10 cùng seed TV1/TV2/TV3 theo từng suite  |
| TV5 Payment      | PAYMENT_TEST_DATABASE_URL                    | cinebook_payment_test                 | Chạy khi test của PR #8 đã vào nhánh tích hợp  |
| TV5 Notification | NOTIFICATION_TEST_DATABASE_URL               | cinebook_notification_test            | Chạy khi test của PR #11 đã vào nhánh tích hợp |
| TV4              | Cấu hình Core test đã thống nhất khi có test | Core database phù hợp migration chain | Chờ migration C11–C16 và full-chain test       |

Mỗi URL phải dùng giao thức PostgreSQL, host loopback, port tường minh, username/password riêng và đúng tên database. Không có query string hoặc fragment. Test harness xác minh PostgreSQL major 17, tên database thực tế, schema public không có bảng; Core còn yêu cầu extension btree_gist. Giá trị URL/password không được in ra log.

Không dùng CORE_DATABASE_URL, PAYMENT_DATABASE_URL, NOTIFICATION_DATABASE_URL làm fallback. Test chỉ tạo/đọc/xóa schema có prefix riêng do chính suite tạo. Không chạy test với credential shared hoặc production.

## Chạy local không cần Docker

Cần một PostgreSQL 17 local, Node.js 22+ và dependency đã cài. Tạo ba database test rỗng trên cùng một PostgreSQL instance loopback; cả ba URL có thể dùng cùng host và port, chỉ khác tên database. Dùng credential local ngẫu nhiên, không commit hoặc ghi vào tài liệu/log. Không dùng database do ứng dụng local đang sử dụng.

Tạo extension trên Core test database bằng quyền local DBA của PostgreSQL local (không dùng shared database):

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
```

Nạp URL qua secret store hoặc biến môi trường trong terminal riêng. Ví dụ PowerShell dưới đây dùng placeholder; thay bằng credential test local của bạn:

```powershell
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
$env:PAYMENT_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_payment_test'
$env:NOTIFICATION_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_notification_test'
npm run test:db:validate
npm run test
npm run test:coverage
```

Với chỉ Core DB suites, chỉ cần CORE_TEST_DATABASE_URL; TV1/TV2/TV3 sẽ chạy trong schema riêng. Khi thiếu Core URL trên local, các suite PostgreSQL này được skip có chủ đích; unit tests vẫn chạy. Khi CI=true, suite không được skip và sẽ fail-fast nếu thiếu URL. Không đặt CI thủ công để ép chế độ CI. Preflight npm run test:db:validate yêu cầu đủ cả ba URL và phù hợp để kiểm tra trước khi chạy toàn bộ tích hợp.

Khi hoàn tất:

```powershell
Remove-Item Env:CORE_TEST_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:PAYMENT_TEST_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:NOTIFICATION_TEST_DATABASE_URL -ErrorAction SilentlyContinue
```

## CI

Workflow chạy ba service postgres:17-alpine riêng biệt, mỗi service có database, user, password fixture giả và port host động. Health check dùng TCP loopback. Core được provision btree_gist. Bước preflight xác thực cả ba URL trước khi test chạy; URL và password không được in ra log.

CI gọi npm run test:coverage một lần thay vì gọi cả npm run test và npm run test:coverage. Các test suite, coverage gate Core 60%, báo cáo coverage, build/lint/OpenAPI/docs, Compose smoke và audit vẫn chạy theo workflow. Không có bằng chứng CI PASS cho tới khi GitHub Actions hoàn tất trên SHA cụ thể.

## Cách ly schema và cleanup

Mỗi suite TV1, TV2 và TV3 tạo schema ngẫu nhiên với prefix riêng trong cinebook_core_test; Knex đặt schema đó lên đầu search path. Migration, seed, constraint test và transaction chỉ tác động schema này. Cleanup đóng connection pool rồi drop đúng schema do helper tạo. Schema public được xác minh không có bảng trước khi chạy.

Payment và Notification giữ database riêng cho từng service; test của owner dùng transaction/schema harness trong PR tương ứng. Owner cần review đúng env name, database name, PostgreSQL 17 preflight, fail-fast behavior và cleanup trước khi tích hợp.

## Trạng thái test và handoff

- **TV1:** test Auth migration scope C01–C10 và seed 01 → 02 → 03 trên Core PostgreSQL 17. Giới hạn migration ở C10 vẫn được giữ; đây không phải full chain C01–C16.
- **TV2:** test migration/seed hiện có trên schema cô lập trong Core test database.
- **TV3:** test C09/C10 và seed hiện có trên schema cô lập trong Core test database.
- **TV4:** chưa có full-chain C01–C16 PostgreSQL integration suite trong phạm vi nhánh hiện tại; TV4 owner tạo/review suite khi migration chain sẵn sàng.
- **TV5 Payment/Notification:** test hiện có trong PR #8/#11, chưa nằm trong nhánh này cho tới khi được tích hợp. TV5 review chính sách URL, version DB, schema/transaction isolation và cleanup. Preflight CI vẫn tạo và xác thực hai database riêng từ đầu.
- **DB-GOV-01 và DB-SEC-01:** vẫn Todo/NOT RUN. CI database isolation không chứng minh ACL/security governance đã hoàn tất.

Không thay đổi business assertions, migration hay seed để đáp ứng hạ tầng test. Mọi lỗi khi chạy phải báo theo suite/SQLSTATE mà không in URL hoặc password.
