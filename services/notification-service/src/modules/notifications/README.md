# Hàng đợi thông báo TV5

Nhánh độc lập dựa trên N04 (#41). Chưa mount API, cấu hình khóa, cấp quyền dọn dữ liệu hoặc chạy scheduler. Cần TV1/TV4 xác nhận M02, service token và tham số vận hành. Đối chiếu ADR-0001 trước khi tích hợp.

- Chỉ gọi enqueueEmail sau xác thực. Ghi notification_messages và trả ACK sau commit. Replay so fingerprint bằng phiên bản ban đầu trước khi xét hạn mới. Khi mất khóa lịch sử trả 503.
- Giả định thử nghiệm để TV1 duyệt: AES-256-GCM, nonce ngẫu nhiên 12 byte và tag 16 byte, khóa 32 byte độc lập với khóa HMAC. Format 1 sắp key object theo thứ tự ổn định và giữ thứ tự mảng. Truyền hai key ring từ cấu hình riêng, không lưu khóa vào DB.
- createEmailWorker trả hàm xử lý một job. Truyền hàm gửi SMTP của #35 với transport có timeout. Hạn của lời gọi không bảo đảm hủy được email đã đến SMTP. Khi mất ACK có thể gửi lại. Cần giám sát các attempt hết lease, không hứa gửi đúng một lần.
- Mỗi lần xử lý ghi notification_attempts. Chỉ attempt hiện hành cập nhật trạng thái. Xóa ciphertext và phiên bản khóa payload khi SENT hoặc FAILED. Ngưỡng 168/720 giờ tính từ terminal_at, không xóa template hoặc dữ liệu Core.
- `tests/retention-reference.js` chỉ mô phỏng dọn dữ liệu bằng DML trong schema kiểm thử cô lập. Không import vào ứng dụng. Theo ADR-0001, khi TV1 hoàn tất GOV.4, adapter production chỉ được gọi routine đã duyệt bằng login bảo trì riêng có quyền EXECUTE. DB tự xác định cutoff và giới hạn batch. Không cấp quyền đọc, sửa hoặc xóa trực tiếp cho login này, không cấp DELETE cho cb_notification_app. Chưa có adapter production.
- Trong test ở ngưỡng 720 giờ, replay giữ `FOR SHARE` đến commit nên purge dùng `FOR UPDATE SKIP LOCKED` bỏ qua dòng. Nếu purge xóa trước, replay chờ giao dịch đó rồi kiểm tra lại điều kiện enqueue khi không còn dòng. Unique key xử lý hai yêu cầu tạo mới cùng lúc. Routine GOV.4 cần giữ hành vi tương đương và kiểm thử lại dưới đúng ACL.
- Chạy `npm test -w @cinebook/notification-service` với PostgreSQL 17 test cô lập theo CI. Các ca queue dùng transaction rollback của notification-migrations.test.js.
