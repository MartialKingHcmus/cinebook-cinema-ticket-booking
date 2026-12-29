# Notification Service

Notification tiếp nhận yêu cầu gửi email từ Core, lưu công việc trong `notification_db` và giao cho SMTP worker. Core có thể hoàn tất đặt vé ngay cả khi SMTP tạm ngừng. ACK xác nhận yêu cầu đã vào hàng đợi. Trạng thái `SENT` xác nhận SMTP đã nhận thư.

## Chạy local

Dùng Node.js 22 trở lên và PostgreSQL 17. Từ gốc repo chạy `npm ci`, chuẩn bị database theo [hướng dẫn](../../docs/database/README.md) và đặt `NOTIFICATION_DATABASE_URL` cho đúng tài khoản runtime. Đặt `WEB_ORIGIN` trùng origin của SPA. `NOTIFICATION_PORT` mặc định 3003. Chạy `npm start -w @cinebook/notification-service`.

- Kiểm tra `GET /health`, `GET /ready`, `GET /docs` và `GET /openapi.json`. Chạy `npm run openapi:check -w @cinebook/notification-service`.
- Bản `edc804c` cần bên ghép runtime truyền router nội bộ và khởi động worker. Xem [#73](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/73). Readiness chỉ kiểm tra DB. Để nghiệm thu gửi thư, kiểm tra thêm hàng đợi, lần gửi và inbox Mailpit.
- Trong Compose, Mailpit nhận thư ở `mailpit:1025` và mở inbox trên máy host tại `http://localhost:8025`. Dùng dữ liệu demo và SMTP cô lập khi test.

## API, worker và lưu trữ

| API khi router được gắn              | Scope Ed25519        | Hành vi                                                            |
| ------------------------------------ | -------------------- | ------------------------------------------------------------------ |
| `POST /internal/notifications/email` | `notifications:send` | Kiểm tra template, payload và `Idempotency-Key` trước khi xếp hàng |
| `GET /internal/notifications/{id}`   | `notifications:read` | Tra cứu trạng thái bằng ID                                         |

Core gửi `X-Request-Id` và token dịch vụ có audience `notification-service`. Dùng khóa riêng cho mã hóa payload và fingerprint, giữ phiên bản khóa còn được hàng đợi sử dụng. Không ghi token, email, đường dẫn xác thực hoặc mã QR vào log.

`notification_templates` chứa [mẫu thư](src/modules/templates/README.md). `notification_messages` lưu công việc và trạng thái. `notification_attempts` lưu từng lần thử. Xem [cơ chế hàng đợi và lưu giữ dữ liệu](src/modules/notifications/README.md). Không truy vấn DB Core hoặc Payment.

## Kiểm thử

Đặt `NOTIFICATION_TEST_DATABASE_URL` trỏ DB riêng `cinebook_notification_test` theo [quy trình test](../../docs/database/test-infrastructure.md). Chạy `npm test -w @cinebook/notification-service -- --maxWorkers=3`. Để kiểm tra qua SMTP thật trên máy local, chạy Mailpit cô lập, đặt `TV5_ISOLATED_MAILPIT=1` cùng `MAILPIT_SMTP_PORT` và `MAILPIT_HTTP_PORT` tương ứng. Kiểm tra năm template, ACK khi gửi lại và các ca SMTP lỗi.

## Triển khai thư hoàn tiền

Chạy migration Notification rồi chạy lại seed tham chiếu `01_tv5_notification_templates.js` để có đủ năm mẫu. Cập nhật Notification và worker trước khi bật Core mới. Chạy migration Core và áp dụng ACL cho `refund_email_outbox`. Cần ít nhất một Core bật `ENABLE_TV4_BOOKINGS` và `ENABLE_CORE_BOOKING_SWEEPER` để phục hồi thư chưa có ACK, kể cả yêu cầu do tiến trình chỉ bật admin ghi nhận. Theo dõi số dòng FAILED và PENDING quá hạn, không ghi nội dung thư vào log. Dừng tạo việc mới và xử lý hết hàng chờ trước khi rollback. Giữ migration Notification nếu đã có lịch sử gửi tham chiếu mẫu mới.
