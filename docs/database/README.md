# Thiết kế và vận hành Cơ sở dữ liệu

Ba cơ sở dữ liệu **PostgreSQL 17** hoàn toàn độc lập: `core_db` (**25 migrations** — Core Service; TV1 điều phối bảng TV1–TV4 và báo cáo TV5), `payment_db` (**7 migrations** — Payment Service; TV5), và `notification_db` (**8 migrations** — Notification Service; TV5). Mỗi service chỉ kết nối tới database của riêng mình, không có khóa ngoại xuyên database.

- **Thiết kế tổng thể:** [Database Design Baseline v1](system-erd-and-order.md).
- **Quản trị quyền & kiểm thử bảo mật DB (`GOV.1` / `GOV.2`):** [infra/postgres/governance/README.md](../../infra/postgres/governance/README.md) và [database-governance-and-security.md](database-governance-and-security.md).
- **Triển khai Cloud (`RC.6`):** 3 DB chạy trên **Neon PostgreSQL 17** (`singapore`) với kết nối bắt buộc **TLS `verify-full`**.

## Thiết kế theo module

- [ERD tổng, dependency và seed order](system-erd-and-order.md).
- Core: [TV1 Auth](tv1-auth-erd.md), [TV2 Cinema/Layout/Pricing](tv2-erd.md), [TV3 Movie/Showtime](tv3-erd.md) và [TV4 Booking/Ticket](tv4-booking-erd.md).
- [TV5 Payment và Notification](tv5-payment-notification-erd.md).

- [Quản trị database và AI](database-governance-and-security.md) mô tả quyền PostgreSQL, quyền developer theo bảng và cách ly AI.

## Migration và seed

- Mỗi owner tạo migration timestamp cho bảng của mình trong `src/db/migrations` của đúng service; mỗi migration có `up` và `down`. FK tới bảng của module khác đặt sau migration tạo bảng đích. Không sửa migration đã merge.
- Dùng UUID cho entity trao đổi qua API; DB snake_case, UTC `timestamptz`, tiền VND integer. Đặt `NOT NULL`, unique, FK và check constraint cho bất biến có thể đảm bảo tại DB. Baseline chỉ yêu cầu index bảo đảm correctness. Index truy vấn đánh giá theo [DB-PERF-01](../implementation-backlog.md#database-performance-optimization-db-perf-01).
- Dùng transaction cho thay đổi nhiều bảng trong một database; không giữ transaction qua HTTP giữa service. Sự kiện/idempotency cần unique constraint tương ứng.
- Seed demo phải cố định, không dùng dữ liệu cá nhân thật và có thể chạy từ database trống sau migration. Owner viết seed theo thứ tự của baseline và kiểm chứng trên database thử.

## Lệnh local

Sao chép `.env.example` thành `.env`, rồi `docker compose up -d core-db payment-db notification-db`. Với môi trường Node local, nạp biến trong `.env` (Node 22 hỗ trợ `--env-file`) hoặc chạy migration trong container sau `docker compose up --build -d`:

```bash
docker compose exec core-service npm run migrate:latest -w @cinebook/core-service
docker compose exec payment-service npm run migrate:latest -w @cinebook/payment-service
docker compose exec notification-service npm run migrate:latest -w @cinebook/notification-service
```

Seed tương ứng bằng `npm run seed:run -w @cinebook/<service>` sau khi owner thêm seed. Compose hiện tại tự chạy migration khi khởi động, chỉ dùng cho môi trường local cách ly. Môi trường dùng chung cần runner riêng và test quyền theo policy trước khi cấp quyền truy cập. Để reset **chỉ dữ liệu local**: `docker compose down -v` rồi `docker compose up --build -d`; lệnh này xóa cả ba volume dữ liệu, không dùng trên môi trường chia sẻ. Thay đổi schema qua migration mới, cập nhật ERD/contract/test và yêu cầu owner liên quan review.

## Test database infrastructure

Ba suite PostgreSQL dùng URL riêng, PostgreSQL 17, loopback và schema riêng theo suite. Xem [hướng dẫn test database](test-infrastructure.md) để tạo database local không cần Docker, kiểm tra an toàn và hiểu phạm vi CI.

## TV1 Auth DB Foundation

C01 tạo users và roles. C02 tạo user_roles, refresh_token_families và hai bảng token xác minh/đặt lại mật khẩu. C03 tạo refresh_tokens. C05 chạy sau C04 của TV2 và tham chiếu cinema_clusters. Slot và schema theo [ERD Auth](tv1-auth-erd.md) và [thứ tự Core](system-erd-and-order.md).

**Core 01 và 03.** Seed 01 tạo bốn role cố định. Với `NODE_ENV=development` hoặc `test`, đặt `CORE_SEED_DEMO_PASSWORD` qua môi trường riêng rồi chạy seed. TV1 dùng bcrypt cost 12 và mỗi tài khoản có salt riêng. Seed 01 tạo admin và customer, seed 02 của TV2 tạo hai cụm HCM/HN, seed 03 gán manager/staff vào HCM. HN là cụm ngoài phạm vi của hai tài khoản này. Admin ID khớp `createdBy` trong ví dụ TV3. Customer ID/email khớp fixture tài khoản TV1. Seed 04/05 của TV2/TV3 chạy theo thứ tự hiện tại. Khi phát hiện UUID/email xung đột, seed rollback transaction và báo lỗi. Production seed TV1 chỉ tạo role, gồm cả khi biến demo password được cấp nhầm.

**Truyền password demo khi chạy Compose.** Seed demo chỉ tạo tài khoản trong development/test; password phải dài ít nhất 12 ký tự và không quá 72 byte UTF-8. Nạp CORE_SEED_DEMO_PASSWORD từ local secret store hoặc môi trường shell, không hardcode vào Compose, .env.example hay repository. Compose local dùng NODE_ENV=development. Lệnh dưới đây kiểm tra biến và truyền tường minh vào container Core Service. Production chỉ tạo role, không tạo demo account kể cả khi password bị cấp nhầm.

```powershell
if ([string]::IsNullOrWhiteSpace($env:CORE_SEED_DEMO_PASSWORD)) { throw 'Load CORE_SEED_DEMO_PASSWORD from your local secret store first.' }
docker compose exec -e "CORE_SEED_DEMO_PASSWORD=$env:CORE_SEED_DEMO_PASSWORD" core-service npm run seed:run -w @cinebook/core-service
```

**Provisioning trước C11.** Compose Core dùng [bootstrap SQL](../../infra/postgres/core/010_btree_gist.sql) khi khởi tạo volume trống. Với volume đã tồn tại hoặc PostgreSQL riêng, DBA chạy cùng file trên Core DB qua kênh đã được cấp quyền. Ví dụ chạy trên database thử riêng.

```bash
psql --dbname=cinebook_core_test --set=ON_ERROR_STOP=1 --file=infra/postgres/core/010_btree_gist.sql
```

TV3 xác nhận `pg_extension` có `btree_gist` và schema extension nằm trong search path của migration trước khi thêm GiST exclusion. Extension do DBA provision, rollback C11 chỉ gỡ đối tượng của C11. TV4 nối migration sau C11 theo ERD. [PostgreSQL 17 btree_gist](https://www.postgresql.org/docs/17/btree-gist.html)

**Database đã migrate.** Knex áp dụng các slot TV1 còn thiếu trong một batch mới khi C04/C06–C10 đã chạy, giữ nguyên ledger cũ. C05 vẫn có C04 làm bảng đích. Khi cần rollback sau này, rollback C11 và các migration phụ thuộc trước. Nếu đã chạy migration Auth thử từ nhánh Foundation cũ, kiểm schema và ledger để có phương án chuyển đổi đã review trước khi áp batch mới. Các migration này được test với schema sạch và trạng thái TV2/TV3 đã migrate.

**Kiểm thử PostgreSQL.** CORE_TEST_DATABASE_URL phải trỏ PostgreSQL 17 qua loopback, database cinebook_core_test và schema public không có bảng. CI provision btree_gist trên Core test DB trước preflight. TV1/TV2/TV3 tạo schema riêng có prefix ngẫu nhiên, chạy migration/seed trong schema đó rồi cleanup. Máy không dùng Docker có thể dùng PostgreSQL 17 local; không dùng URL runtime làm fallback. Hướng dẫn đầy đủ nằm trong [test-infrastructure.md](test-infrastructure.md).

```bash
npm run test -w @cinebook/core-service -- tests/tv1-auth-db.test.js
```

### Notification N04

Sau N03, `202612230001_add_notification_retention_metadata.js` bổ sung bốn cột và trigger bảo vệ metadata trên `notification_messages`, không thêm bảng hoặc cấp quyền. Xem [thiết kế](tv5-payment-notification-erd.md) và [ADR-0001](../adr/0001-notification-pii-retention.md).

Dừng enqueue và worker trước khi đổi schema. Cả hai chiều khóa bảng trong transaction và yêu cầu bảng message trống. Nếu có dòng cũ, dừng để TV1 và TV5 đối soát fingerprint và mốc terminal theo ADR. Không xóa dữ liệu để vượt kiểm tra. Khi rollback, chờ xử lý xong attempt, dùng runtime tương thích và cần kế hoạch bảo toàn dữ liệu được TV1 duyệt nếu bảng có dữ liệu. Rollback không khôi phục PII đã che.
