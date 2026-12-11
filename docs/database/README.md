# Database foundation

Ba PostgreSQL 17 database độc lập: `core_db` (Core Service; TV1 điều phối bảng TV1–TV4 và báo cáo TV5), `payment_db` (Payment Service; TV5), `notification_db` (Notification Service; TV5). Mỗi service chỉ dùng URL DB của mình, không có FK xuyên database. TV1 đã chọn [Database Design Baseline v1](system-erd-and-order.md). Owner/consumer review, trạng thái triển khai và kiểm thử PostgreSQL có cổng riêng.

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
