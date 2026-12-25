# Hàng đợi thông báo TV5

Nhánh độc lập dựa trên N04 (#41). Chưa mount API, cấu hình khóa, cấp quyền dọn dữ liệu hoặc chạy scheduler. Cần TV1/TV4 xác nhận M02, service token và tham số vận hành. Đối chiếu ADR-0001 trước khi tích hợp.

- `WEB_ORIGIN` chỉ nhận origin HTTP(S) với cổng tùy chọn và tối đa một dấu `/` cuối. Cấu hình, queue và lớp gửi mail cùng chuẩn hóa về `URL.origin`. Đường dẫn, thông tin đăng nhập, query và fragment trong cấu hình đều bị từ chối trước khi chuẩn hóa. Link Auth phải cùng origin khi tạo job mới và khi gửi.
- Chỉ gọi enqueueEmail sau xác thực. Ghi notification_messages và trả ACK sau commit. Replay so fingerprint bằng phiên bản ban đầu trước khi xét hạn mới. Khi mất khóa lịch sử trả 503.
- Giả định thử nghiệm để TV1 duyệt: AES-256-GCM, nonce ngẫu nhiên 12 byte và tag 16 byte, khóa 32 byte độc lập với khóa HMAC. Format 1 sắp key object theo thứ tự ổn định và giữ thứ tự mảng. Truyền hai key ring từ cấu hình riêng, không lưu khóa vào DB.
- createEmailWorker trả hàm xử lý một job. Truyền hàm gửi SMTP của #35 với transport có timeout. Hạn của lời gọi không bảo đảm hủy được email đã đến SMTP. Khi mất ACK có thể gửi lại. Cần giám sát các attempt hết lease, không hứa gửi đúng một lần.
- Giới hạn MVP đề xuất theo R46-F04 là tối đa 5 lần thử (4 khoảng chờ) và 24 giờ kể từ khi vào queue. Kiểm tra lại hạn job, hạn Auth và lease ngay trước SMTP. Truyền đầy đủ tham số worker vào `sendTemplateEmail`, kể cả `deadlineMs`, `clock` và `signal`. SMTP 5xx kết thúc ngay, 4xx và timeout chỉ thử lại trong ngân sách. Lịch dọn mỗi giờ là đề xuất, chưa bật. Chờ TV1 xác nhận timeout, lease và backoff.
- Mỗi lần xử lý ghi notification_attempts. Chỉ attempt hiện hành cập nhật trạng thái. Xóa ciphertext và phiên bản khóa payload khi SENT hoặc FAILED. Ngưỡng 168/720 giờ tính từ terminal_at, không xóa template hoặc dữ liệu Core.
- `tests/retention-reference.js` chỉ mô phỏng dọn dữ liệu bằng DML trong schema kiểm thử cô lập. Không import vào ứng dụng. Theo ADR-0001, khi TV1 hoàn tất GOV.4, adapter production chỉ được gọi routine đã duyệt bằng login bảo trì riêng có quyền EXECUTE. DB tự xác định cutoff và giới hạn batch. Không cấp quyền đọc, sửa hoặc xóa trực tiếp cho login này, không cấp DELETE cho cb_notification_app. Chưa có adapter production.
- Trong test ở ngưỡng 720 giờ, replay giữ `FOR SHARE` đến commit nên purge dùng `FOR UPDATE SKIP LOCKED` bỏ qua dòng. Nếu purge xóa trước, replay chờ giao dịch đó rồi kiểm tra lại điều kiện enqueue khi không còn dòng. Unique key xử lý hai yêu cầu tạo mới cùng lúc. Routine GOV.4 cần giữ hành vi tương đương và kiểm thử lại dưới đúng ACL.
- Chạy `npm test -w @cinebook/notification-service` với PostgreSQL 17 test cô lập theo CI. Các ca queue dùng transaction rollback của notification-migrations.test.js.

## Ti?n tr?nh SMTP

T? root, sau migration v? seed template, ch?y `node services/notification-service/src/smtp-worker.js`. Th?m `--once` ?? x? l? t?i ?a m?t email. D?ng b?ng SIGTERM/SIGINT. L?i c?u h?nh ho?c DB k?t th?c ti?n tr?nh v?i m? l?i. Kh?ng t? b?t worker trong API ho?c Compose.

D?ng DB ri?ng c?a Notification, WEB_ORIGIN, SMTP_HOST, SMTP_PORT, SMTP_FROM v? NOTIFICATION_PAYLOAD_KEYS. Bi?n cu?i l? JSON object ?nh x? s? phi?n b?n sang kh?a payload 32 byte d?ng base64, c?p ngo?i Git. C?n ?? c?c phi?n b?n ?ang n?m trong queue. Ch? worker ???c c?p quy?n gi?i m?. C?n tri?n khai kh?a m?i cho worker tr??c khi ??i phi?n b?n enqueue. Ki?m tra kh? n?ng gi?i m? trong m?i tr??ng c? l?p tr??c khi ch?y v?i d? li?u th?t.

M?c ??nh ?? xu?t cho demo l? NOTIFICATION_POLL_MS=1000, SMTP timeout 5 gi?y, lease 30 gi?y, t?i ?a 5 l?n trong 24 gi?, ch? 10 gi?y, 1 ph?t, 5 ph?t r?i 30 ph?t. Cho ph?p SMTP kh?ng TLS v?i Mailpit/loopback ngo?i production. Host kh?c y?u c?u TLS. Ch?a c?u h?nh ??ng nh?p SMTP b?n ngo?i. Ch?y v?i Mailpit ri?ng v? TV5_ISOLATED_MAILPIT=1, MAILPIT_SMTP_PORT, MAILPIT_HTTP_PORT v? NOTIFICATION_TEST_DATABASE_URL khi ki?m th?. Ch?a c?p quy?n d?n d? li?u ho?c b?t l?ch retention.
