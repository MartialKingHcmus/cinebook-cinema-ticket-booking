# Cinebook Notification Service

Notification Service tiếp nhận yêu cầu gửi email nghiệp vụ từ Core, mã hóa payload bằng **AES-256-GCM**, xếp hàng trong `notification_db` (**8 migrations** trên mốc **RC.6**) và xử lý bất đồng bộ qua worker. Core hoàn tất luồng nghiệp vụ ngay cả khi nhà cung cấp email tạm gián đoạn.

> Ngữ nghĩa giao nhận là **`at-least-once`**: trạng thái `SENT` xác nhận transport/nhà cung cấp đã chấp nhận yêu cầu (`accepted`), không đồng nghĩa chắc chắn thư đã vào inbox người nhận.

## Khởi động và kiểm tra

Yêu cầu **Node.js 22+** và **PostgreSQL 17**. Chạy từ **thư mục gốc repository**:

1. `npm ci` và chuẩn bị `notification_db` theo [quy định database](../../docs/database/README.md).
2. Cấp `NOTIFICATION_DATABASE_URL` (tài khoản runtime), `WEB_ORIGIN` (origin SPA), keyring mã hóa payload và cấu hình transport. `NOTIFICATION_PORT` mặc định `3003`.
3. Chạy `npm start -w @cinebook/notification-service` (hoặc `npm run dev:notification`).
4. Kiểm tra: `GET /health`, `GET /ready`, `GET /docs`, `GET /openapi.json` và `npm run openapi:check -w @cinebook/notification-service`.
5. Trong Docker Compose local, **Mailpit** nhận thư tại `mailpit:1025` và mở hộp thư tại `http://localhost:8025`.

## Transport gửi email (`EMAIL_TRANSPORT`)

| Giá trị                 | Mục đích & Cấu hình chính                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`smtp`** _(mặc định)_ | Dùng cho **Mailpit local** hoặc **Brevo SMTP port `2525`** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, tùy chọn `SMTP_USER`/`SMTP_PASS`).                                                 |
| **`brevo-https`**       | Gọi trực tiếp `POST https://api.brevo.com/v3/smtp/email` bằng `fetch` sẵn có của Node 22 (`BREVO_API_KEY`, `BREVO_SENDER_NAME`), vượt giới hạn chặn port `25/465/587` trên Render Free. |

## API nội bộ

| Endpoint                             | Scope Ed25519        | Hành vi                                                                                   |
| ------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------- |
| `POST /internal/notifications/email` | `notifications:send` | Xác minh template, payload, `WEB_ORIGIN` và `Idempotency-Key` rồi lưu mã hóa vào hàng đợi |
| `GET /internal/notifications/{id}`   | `notifications:read` | Tra cứu trạng thái giao nhận theo ID                                                      |

Log tuyệt đối không ghi token, địa chỉ người nhận, đường dẫn đặt lại mật khẩu, API key hoặc mã QR.

## Cơ sở dữ liệu (`8` migrations) và `7` mẫu email

Thư mục [src/db/migrations](src/db/migrations) gồm **3 bảng** qua 8 migration (`202612140001..0003`, `202612230001`, `202612260002`, `202612290001`, `202612300001..0002`):

- `notification_templates` — **7 mẫu thư**: `VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR` (kèm QR PNG + PDF vé), `BOOKING_CANCELLED`, `LATE_PAYMENT_REFUNDED`, `REFUND_REJECTED`, `CANCELLATION_RECEIVED`.
- `notification_messages` — công việc trong hàng đợi, payload mã hóa AES-256-GCM và retention metadata.
- `notification_attempts` — lịch sử từng lần thử gửi.

Xem chi tiết cơ chế hàng đợi ở [src/modules/notifications/README.md](src/modules/notifications/README.md) và chi tiết 7 mẫu thư ở [src/modules/templates/README.md](src/modules/templates/README.md).

## Thứ tự triển khai khi bổ sung mẫu thư (`ADR-0005`)

Triển khai `notification-service` mới, chạy migration rồi chạy lại seed tham chiếu `01_tv5_notification_templates.js` để có đủ **7 mẫu thư** trước khi bật `core-service` & `payment-service` mới. Cần ít nhất một instance Core bật `ENABLE_TV4_BOOKINGS` và `ENABLE_CORE_BOOKING_SWEEPER` để phục hồi thư chưa có ACK trong `refund_email_outbox`. Không xóa migration Notification nếu đã có lịch sử gửi tham chiếu mẫu mới.

## Kiểm thử

Đặt `NOTIFICATION_TEST_DATABASE_URL` trỏ PostgreSQL 17 loopback sạch (`cinebook_notification_test`) theo [docs/database/test-infrastructure.md](../../docs/database/test-infrastructure.md):

```bash
npm test -w @cinebook/notification-service -- --maxWorkers=3
npm run test:coverage -w @cinebook/notification-service
```

Để thử SMTP thật qua Mailpit cô lập, đặt `TV5_ISOLATED_MAILPIT=1` kèm `MAILPIT_SMTP_PORT` và `MAILPIT_HTTP_PORT`.
