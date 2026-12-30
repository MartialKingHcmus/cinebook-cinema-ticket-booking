# Hàng đợi thông báo (`notification-service` · TV5)

Module nhận yêu cầu gửi thư tại `/internal/notifications/email`, cho phép tra cứu trạng thái tại `/internal/notifications/{id}` và mã hóa payload bằng AES-256-GCM. Xem [router](notifications.routes.js) và [quy tắc lưu giữ PII](../../../../../docs/adr/0001-notification-pii-retention.md).

[Worker](worker.service.js) gửi thư theo `EMAIL_TRANSPORT`:

- `smtp` dùng [SMTP runtime](smtp-runtime.js). Với Compose mặc định, Mailpit nhận SMTP tại `mailpit:1025`. Mở `http://localhost:8025` để xem thư thử. Brevo SMTP có thể dùng cổng `2525` với cấu hình riêng.
- `brevo-https` dùng [Brevo HTTPS](brevo-https-transport.js). Trạng thái `SENT` xác nhận nhà cung cấp đã nhận yêu cầu. Muốn xác nhận thư đã đến hộp thư, cần kiểm tra phía nhận.

## Chuẩn hóa origin và tính idempotent

- `WEB_ORIGIN` chỉ chấp nhận origin HTTP(S) hợp lệ (không path, thông tin đăng nhập, query hay fragment). Cấu hình, queue và lớp gửi mail cùng chuẩn hóa về `URL.origin`; link xác thực/đặt lại mật khẩu phải cùng origin khi xếp hàng và khi gửi.
- API `enqueueEmail` chỉ ghi `notification_messages` sau xác thực và trả ACK sau khi commit. Replay đối chiếu fingerprint bằng phiên bản ban đầu trước khi xét hạn mới; nếu thiếu khóa lịch sử trả `503`.

## Mã hóa payload và xoay khóa

- Payload email được mã hóa bằng **AES-256-GCM** (nonce ngẫu nhiên 12 byte, tag 16 byte, khóa 32 byte độc lập với khóa HMAC).
- Dạng serialize phiên bản 1 sắp key object theo thứ tự ổn định và giữ nguyên thứ tự mảng.
- Hệ thống hỗ trợ key ring đa phiên bản qua biến môi trường: cấp khóa mới cho worker trước khi chuyển phiên bản enqueue và giữ khóa cũ đến khi xử lý hết các job dùng phiên bản đó. Không lưu khóa vào DB.

## Worker, thử lại và lưu giữ dữ liệu

- `createEmailWorker` / `createSmtpWorker` xử lý từng job kèm lease, deadline, `clock` và `AbortSignal`. Ngữ nghĩa giao nhận là **`at-least-once`**: lỗi tạm thời (SMTP 4xx, timeout, mất kết nối) được thử lại trong giới hạn tối đa **5 lần thử** (4 khoảng chờ) và **24 giờ** kể từ khi vào queue; lỗi SMTP 5xx kết thúc ngay.
- Mỗi lần xử lý ghi một bản ghi `notification_attempts`; chỉ attempt hiện hành được phép cập nhật trạng thái công việc.
- Khi job đạt trạng thái kết thúc (`SENT` hoặc `FAILED`), ciphertext và phiên bản khóa payload được xóa khỏi hàng đợi. Ngưỡng lưu giữ `168` / `720` giờ tính từ `terminal_at` theo [ADR-0001](../../../../../docs/adr/0001-notification-pii-retention.md).
- Khi `FOR SHARE` giữ khóa cho replay ở ngưỡng lưu giữ, thao tác dọn dùng `FOR UPDATE SKIP LOCKED` để bỏ qua dòng đang xử lý mà không gây xung đột.

## Kiểm thử

Đặt `NOTIFICATION_TEST_DATABASE_URL` trỏ PostgreSQL 17 loopback sạch (`cinebook_notification_test`):

```bash
npm test -w @cinebook/notification-service
```

File `tests/retention-reference.js` chỉ phục vụ kiểm thử cô lập trong schema tạm, không được import vào mã nguồn runtime.
