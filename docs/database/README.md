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
- Dùng UUID cho entity trao đổi qua API; DB snake_case, UTC `timestamptz`, tiền VND integer. Đặt `NOT NULL`, unique, FK, check và GiST exclusion constraint cho bất biến dữ liệu, kết hợp các index hiệu năng truy vấn (`DB-PERF-01`).
- Dùng transaction cho thay đổi nhiều bảng trong một database; không giữ transaction qua HTTP giữa service. Sự kiện/idempotency cần unique constraint tương ứng.
- Seed demo phải cố định, không dùng dữ liệu cá nhân thật và có thể chạy từ database trống sau migration. Owner viết seed theo thứ tự của baseline và kiểm chứng trên database thử.

## Khởi tạo PostgreSQL local

Chạy tại gốc repository trên môi trường demo riêng. [Compose](../../compose.yaml) dùng một tác vụ ngắn hạn `db-governed-init` trước khi các API khởi động. [Bootstrap](../../infra/postgres/governance/compose-bootstrap.js) chuẩn bị role, chạy migration bằng migrator, nạp dữ liệu tham chiếu rồi áp dụng và kiểm tra quyền. Các service dùng `cb_core_app`, `cb_payment_app` và `cb_notification_app` để phục vụ request.

```bash
npm ci
npm run seed:init
docker compose up --build -d
docker compose ps -a
```

Kết quả mong đợi là `db-governed-init` thoát với mã `0` và ba API trả `200` tại `/ready`. Nếu init trả mã khác, dừng trước bước seed. Kiểm tra đúng project, volume và cấu hình trong môi trường riêng. Không in thông tin kết nối, chạy `migrate:latest` trong container ứng dụng hay xóa volume để thử lại.

### Chọn một bộ dữ liệu cho DB demo mới

| Mục đích                                | Cách thực hiện                                                                                                                                                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Demo đầy đủ, có dữ liệu báo cáo Manager | Giữ `ENABLE_COMPOSE_AUTO_DEMO_SEED=false`. Sau khi hệ thống sẵn sàng, dừng thao tác đặt vé, chạy `npm run seed:run` rồi `npm run seed:check` từ gốc repo. Xem [điều kiện và phạm vi dữ liệu](../../scripts/manager-demo.md).             |
| Chỉ nạp fixture Core 01–08              | Trước lần `up` đầu tiên, đặt `ENABLE_COMPOSE_AUTO_DEMO_SEED=true` trong `.env` local. Bootstrap dùng `CORE_SEED_DEMO_PASSWORD` do `seed:init` tạo. Sau khi init thành công, đặt lại cờ về `false` trước lần tạo lại container tiếp theo. |
| Chỉ cần schema và dữ liệu tham chiếu    | Giữ cờ auto seed tắt và bỏ qua lệnh tạo dữ liệu Manager.                                                                                                                                                                                 |

Không chạy lại seed cơ sở trên database đã mở rộng phòng hoặc có giao dịch cần giữ. [Showcase](../../services/core-service/src/db/seeds-showcase/README.md) chỉ dành cho môi trường thử nghiệm tách biệt.

### Migration ngoài Compose

Chỉ dùng trên database đã được provision đúng [chính sách quản trị](database-governance-and-security.md). Trong phiên migrator riêng của từng dịch vụ, cấp đúng biến kết nối và chạy lệnh tương ứng từ gốc repository.

| Dịch vụ      | Biến dành cho migrator                | Lệnh                                                         |
| ------------ | ------------------------------------- | ------------------------------------------------------------ |
| Core         | `CORE_MIGRATION_DATABASE_URL`         | `npm run migrate:governed -w @cinebook/core-service`         |
| Payment      | `PAYMENT_MIGRATION_DATABASE_URL`      | `npm run migrate:governed -w @cinebook/payment-service`      |
| Notification | `NOTIFICATION_MIGRATION_DATABASE_URL` | `npm run migrate:governed -w @cinebook/notification-service` |

Không cấp biến migrator cho ứng dụng. Trên môi trường dùng chung, chỉ TV1 hoặc job được duyệt thực hiện migration. Xem [governance runner](../../infra/postgres/governance/README.md) để kiểm tra điều kiện kết nối và quyền.

## Test database infrastructure

Ba suite PostgreSQL dùng URL riêng, PostgreSQL 17, loopback và schema riêng theo suite. Xem [hướng dẫn test database](test-infrastructure.md) để tạo database local không cần Docker, kiểm tra an toàn và hiểu phạm vi CI.

## TV1 Auth DB Foundation

C01 tạo users và roles. C02 tạo user_roles, refresh_token_families và hai bảng token xác minh/đặt lại mật khẩu. C03 tạo refresh_tokens. C05 chạy sau C04 của TV2 và tham chiếu cinema_clusters. Slot và schema theo [ERD Auth](tv1-auth-erd.md) và [thứ tự Core](system-erd-and-order.md).

**Core 01 và 03.** Seed 01 tạo bốn role cố định. Với `NODE_ENV=development` hoặc `test`, đặt `CORE_SEED_DEMO_PASSWORD` qua môi trường riêng rồi chạy seed. TV1 dùng bcrypt cost 12 và mỗi tài khoản có salt riêng. Seed 01 tạo admin và customer, seed 02 của TV2 tạo hai cụm HCM/HN, seed 03 gán manager/staff vào HCM. HN là cụm ngoài phạm vi của hai tài khoản này. Admin ID khớp `createdBy` trong ví dụ TV3. Customer ID/email khớp fixture tài khoản TV1. Seed 04/05 của TV2/TV3 chạy theo thứ tự hiện tại. Khi phát hiện UUID/email xung đột, seed rollback transaction và báo lỗi. Production seed TV1 chỉ tạo role, gồm cả khi biến demo password được cấp nhầm.

**Mật khẩu demo.** Chỉ nạp tài khoản demo trong môi trường `development` hoặc `test` cô lập. Dùng `CORE_SEED_DEMO_PASSWORD` dài ít nhất 12 ký tự và tối đa 72 byte UTF-8. Không ghi mật khẩu vào Git, ví dụ lệnh hoặc log. Với Compose, truyền qua tác vụ init như hướng dẫn ở trên.

**Provisioning trước C11.** Compose Core dùng [bootstrap SQL](../../infra/postgres/core/010_btree_gist.sql) khi khởi tạo volume trống. Với volume đã tồn tại hoặc PostgreSQL riêng, DBA chạy cùng file trên Core DB qua kênh đã được cấp quyền. Ví dụ chạy trên database thử riêng.

```bash
psql --dbname=cinebook_core_test --set=ON_ERROR_STOP=1 --file=infra/postgres/core/010_btree_gist.sql
```

TV3 xác nhận `pg_extension` có `btree_gist` và schema extension nằm trong search path của migration trước khi thêm GiST exclusion. Extension do DBA provision, rollback C11 chỉ gỡ đối tượng của C11. TV4 nối migration sau C11 theo ERD. [PostgreSQL 17 btree_gist](https://www.postgresql.org/docs/17/btree-gist.html)

**Database đã migrate.** Knex áp dụng các slot còn thiếu trong một batch mới khi các migration trước đã chạy, giữ nguyên ledger cũ. C05 vẫn có C04 làm bảng đích. Khi cần rollback, rollback C11 và các migration phụ thuộc trước. Các migration này đã được kiểm thử cả trên schema sạch lẫn database đã migrate.

**Kiểm thử PostgreSQL.** CORE_TEST_DATABASE_URL phải trỏ PostgreSQL 17 qua loopback, database cinebook_core_test và schema public không có bảng. CI provision btree_gist trên Core test DB trước preflight. TV1/TV2/TV3 tạo schema riêng có prefix ngẫu nhiên, chạy migration/seed trong schema đó rồi cleanup. Máy không dùng Docker có thể dùng PostgreSQL 17 local; không dùng URL runtime làm fallback. Hướng dẫn đầy đủ nằm trong [test-infrastructure.md](test-infrastructure.md).

```bash
npm run test -w @cinebook/core-service -- tests/tv1-auth-db.test.js
```

### Notification N04

Sau N03, `202612230001_add_notification_retention_metadata.js` bổ sung bốn cột và trigger bảo vệ metadata trên `notification_messages`, không thêm bảng hoặc cấp quyền. Xem [thiết kế](tv5-payment-notification-erd.md) và [ADR-0001](../adr/0001-notification-pii-retention.md).

Dừng enqueue và worker trước khi đổi schema. Cả hai chiều khóa bảng trong transaction và yêu cầu bảng message trống. Nếu có dòng cũ, đối soát fingerprint và mốc terminal theo [ADR-0001](../adr/0001-notification-pii-retention.md) trước khi thao tác; không xóa dữ liệu để vượt kiểm tra. Khi rollback, chờ xử lý xong attempt và dùng runtime tương thích. Rollback không khôi phục PII đã che.
