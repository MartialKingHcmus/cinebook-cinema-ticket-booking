# Hàng đợi thông báo (`notification-service` · TV5)

Module đã được gắn vào runtime của Notification Service, quản lý API xếp hàng (`/internal/notifications/email`), tra cứu trạng thái (`/internal/notifications/{id}`), mã hóa payload AES-256-GCM và worker gửi email qua **2 transport** (`EMAIL_TRANSPORT=smtp` cho Mailpit/Brevo SMTP `2525` hoặc `EMAIL_TRANSPORT=brevo-https` qua `brevo-https-transport.js`). Tuân thủ chính sách lưu giữ PII ở [ADR-0001](../../../../../docs/adr/0001-notification-pii-retention.md).

- `WEB_ORIGIN` chỉ nhận origin HTTP(S) với cổng tùy chọn và tối đa một dấu `/` cuối. Cấu hình, queue và lớp gửi mail cùng chuẩn hóa về `URL.origin`. Đường dẫn, thông tin đăng nhập, query và fragment trong cấu hình đều bị từ chối trước khi chuẩn hóa. Link Auth phải cùng origin khi tạo job mới và khi gửi.
- Chỉ gọi enqueueEmail sau xác thực. Ghi notification_messages và trả ACK sau commit. Replay so fingerprint bằng phiên bản ban đầu trước khi xét hạn mới. Khi mất khóa lịch sử trả 503.
- Giả định thử nghiệm để TV1 duyệt: AES-256-GCM, nonce ngẫu nhiên 12 byte và tag 16 byte, khóa 32 byte độc lập với khóa HMAC. Format 1 sắp key object theo thứ tự ổn định và giữ thứ tự mảng. Truyền hai key ring từ cấu hình riêng, không lưu khóa vào DB.
- createEmailWorker trả hàm xử lý một job. Truyền hàm gửi SMTP của #35 với transport có timeout. Hạn của lời gọi không bảo đảm hủy được email đã đến SMTP. Khi mất ACK có thể gửi lại. Cần giám sát các attempt hết lease, không hứa gửi đúng một lần.
- Giới hạn MVP đề xuất theo R46-F04 là tối đa 5 lần thử (4 khoảng chờ) và 24 giờ kể từ khi vào queue. Kiểm tra lại hạn job, hạn Auth và lease ngay trước SMTP. Truyền đầy đủ tham số worker vào `sendTemplateEmail`, kể cả `deadlineMs`, `clock` và `signal`. SMTP 5xx kết thúc ngay, 4xx và timeout chỉ thử lại trong ngân sách. Lịch dọn mỗi giờ là đề xuất, chưa bật. Chờ TV1 xác nhận timeout, lease và backoff.
- Mỗi lần xử lý ghi notification_attempts. Chỉ attempt hiện hành cập nhật trạng thái. Xóa ciphertext và phiên bản khóa payload khi SENT hoặc FAILED. Ngưỡng 168/720 giờ tính từ terminal_at, không xóa template hoặc dữ liệu Core.
- `tests/retention-reference.js` chỉ mô phỏng dọn dữ liệu bằng DML trong schema kiểm thử cô lập. Không import vào ứng dụng. Theo ADR-0001, khi TV1 hoàn tất GOV.4, adapter production chỉ được gọi routine đã duyệt bằng login bảo trì riêng có quyền EXECUTE. DB tự xác định cutoff và giới hạn batch. Không cấp quyền đọc, sửa hoặc xóa trực tiếp cho login này, không cấp DELETE cho cb_notification_app. Chưa có adapter production.
- Trong test ở ngưỡng 720 giờ, replay giữ `FOR SHARE` đến commit nên purge dùng `FOR UPDATE SKIP LOCKED` bỏ qua dòng. Nếu purge xóa trước, replay chờ giao dịch đó rồi kiểm tra lại điều kiện enqueue khi không còn dòng. Unique key xử lý hai yêu cầu tạo mới cùng lúc. Routine GOV.4 cần giữ hành vi tương đương và kiểm thử lại dưới đúng ACL.
- Chạy `npm test -w @cinebook/notification-service` với PostgreSQL 17 test cô lập theo CI. Các ca queue dùng transaction rollback của notification-migrations.test.js.

## Worker SMTP trong tiến trình Notification

TV1 quản lý createDbClient(), transport, keyring, lịch chạy và shutdown. createSmtpWorker nhận các dependency đó, kiểm tra phiên bản khóa đang dùng trong queue rồi trả hàm xử lý một job. Cấp khóa mới cho worker trước khi chuyển phiên bản enqueue và giữ khóa cũ đến khi xử lý hết queue.
