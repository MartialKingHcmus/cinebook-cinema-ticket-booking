# Database foundation

Ba PostgreSQL 17 database độc lập: `core_db` (Core Service; TV1 điều phối bảng TV1–TV4 và báo cáo TV5), `payment_db` (Payment Service; TV5), `notification_db` (Notification Service; TV5). Mỗi service chỉ dùng URL DB của mình, không có FK xuyên database. ERD và owner từng bảng vẫn phải được cả nhóm review theo tài liệu 09.

## Thiết kế theo module

- [ERD tổng và migration/seed order](system-erd-and-order.md): TV1 tổng hợp Core/Payment/Notification, owner, vòng FK TV4 và dependency; **Proposed**, mỗi owner phải xác nhận bảng mình.
- [ERD TV2](tv2-erd.md) và [ERD TV4](tv4-booking-erd.md): Draft của owner tương ứng; là nguồn chi tiết cho bảng trong ERD tổng.

- [ERD TV3 – phim, thể loại và suất chiếu](tv3-erd.md): bản Draft có bảng/cột/PK/FK, ràng buộc, index và thứ tự migration; cần TV1/TV2/TV4 review trước triển khai. Tài liệu không thay ERD tổng hoặc API contract được duyệt.

## Migration và seed

- Mỗi owner tạo migration timestamp cho bảng của mình trong `src/db/migrations` của đúng service; mỗi migration có `up` và `down`. FK tới bảng của module khác đặt sau migration tạo bảng đích. Không sửa migration đã merge.
- Dùng UUID cho entity trao đổi qua API; DB snake_case, UTC `timestamptz`, tiền VND integer. Đặt `NOT NULL`, unique, FK và check constraint cho bất biến có thể đảm bảo tại DB. Chỉ tạo index phục vụ truy vấn đã xác định; đo bằng `EXPLAIN ANALYZE` trước khi tối ưu.
- Dùng transaction cho thay đổi nhiều bảng trong một database; không giữ transaction qua HTTP giữa service. Sự kiện/idempotency cần unique constraint tương ứng.
- Seed demo phải cố định, không dùng dữ liệu cá nhân thật và có thể chạy từ database trống sau migration. Chưa có seed nghiệp vụ vì ERD/contract chưa được review.

## Lệnh local

Sao chép `.env.example` thành `.env`, rồi `docker compose up -d core-db payment-db notification-db`. Với môi trường Node local, nạp biến trong `.env` (Node 22 hỗ trợ `--env-file`) hoặc chạy migration trong container sau `docker compose up --build -d`:

```bash
docker compose exec core-service npm run migrate:latest -w @cinebook/core-service
docker compose exec payment-service npm run migrate:latest -w @cinebook/payment-service
docker compose exec notification-service npm run migrate:latest -w @cinebook/notification-service
```

Seed tương ứng bằng `npm run seed:run -w @cinebook/<service>` sau khi owner thêm seed. Container tự chạy migration khi khởi động. Để reset **chỉ dữ liệu local**: `docker compose down -v` rồi `docker compose up --build -d`; lệnh này xóa cả ba volume dữ liệu, không dùng trên môi trường chia sẻ. Thay đổi schema qua migration mới, cập nhật ERD/contract/test và yêu cầu owner liên quan review.
