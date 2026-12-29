# Mẫu email và tệp QR

Module nhận dữ liệu do SMTP worker cung cấp, kết xuất thư văn bản thuần và chuyển cho transport. Module không có HTTP route hay kết nối DB riêng. [Notification Service](../../../README.md) cung cấp API xếp hàng.

| Mẫu trong `notification_templates` | Dữ liệu cần kiểm tra                                              |
| ---------------------------------- | ----------------------------------------------------------------- |
| `VERIFY_EMAIL`                     | Link xác thực đúng origin và còn hạn                              |
| `PASSWORD_RESET`                   | Link đặt lại mật khẩu đúng origin và còn hạn                      |
| `BOOKING_TICKETS_QR`               | Phim, phòng, ghế, giờ chiếu, số tiền và một tệp QR PNG cho mỗi vé |
| `BOOKING_CANCELLED`                | Hủy vé thành công, mã đặt vé, suất chiếu, số tiền và giờ hoàn     |
| `LATE_PAYMENT_REFUNDED`            | Thanh toán muộn, chưa phát hành vé, thông tin hoàn tiền           |

Các mẫu ban đầu nằm trong [seed](../../db/seeds/01_tv5_notification_templates.js). `template-renderer.js` xử lý nội dung, định dạng giờ Việt Nam và VND. `mail.js` kiểm tra địa chỉ, mã mẫu và hạn gửi trước khi gọi SMTP. QR chỉ mã hóa token vé. Không ghi token, nội dung thư hoặc dữ liệu người nhận vào log.

Nếu thư đã hết hạn, `sendTemplateEmail` trả `EXPIRED`. Khi bị hủy trước khi gửi, hàm trả `SMTP_TIMEOUT`. Kết quả SMTP được trả về cho worker để quản lý lần thử trong `notification_attempts`.

## Kiểm thử

Từ gốc repo chạy `npm test -w @cinebook/notification-service -- tests/template-renderer.test.js tests/mail.test.js`. Với [Mailpit cô lập](../../../README.md), chạy thêm `tests/notification-migrations.test.js` để kiểm tra các thư từ hàng đợi. Khi nghiệm thu vé, đối chiếu từng QR với vé tương ứng bằng dữ liệu giả lập.
