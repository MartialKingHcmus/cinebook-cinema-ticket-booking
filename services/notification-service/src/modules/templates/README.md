# Mẫu email và kết xuất vé QR / PDF (`templates`)

Module nhận dữ liệu do worker cung cấp, kết xuất nội dung **plain-text**, **HTML thiết kế mới** (thoát ký tự HTML chống XSS, định dạng giờ `Asia/Ho_Chi_Minh` và tiền tệ `VND`), ảnh QR PNG và **file PDF vé** (`BeVietnamPro` + artwork phim) rồi chuyển cho transport (`smtp` hoặc `brevo-https`). Module không mở HTTP route hay kết nối DB riêng. Xem tổng quan tại [Notification Service](../../../README.md).

## Danh mục đầy đủ `7` mẫu email trong `notification_templates`

|  #  | Mã template             | File render HTML / PDF                                                            | Dữ liệu & Nội dung chính                                                                                                                             |
| :-: | ----------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1  | `VERIFY_EMAIL`          | `html/auth-email.js`                                                              | Liên kết xác thực email đúng `WEB_ORIGIN` và thời điểm hết hạn                                                                                       |
|  2  | `PASSWORD_RESET`        | `html/auth-email.js`                                                              | Liên kết đặt lại mật khẩu đúng `WEB_ORIGIN` và thời điểm hết hạn                                                                                     |
|  3  | `BOOKING_TICKETS_QR`    | `html/booking-email.js`, `html/horizontal-ticket.js`, `pdf/booking-ticket-pdf.js` | Thông tin phim, phòng, ghế, giờ chiếu, số tiền, thẻ vé ngang, **ảnh QR PNG** và **PDF vé đính kèm** (dùng cho cả lần cấp vé đầu và gửi lại email vé) |
|  4  | `BOOKING_CANCELLED`     | `html/refund-email.js`                                                            | Hủy vé & hoàn tiền thành công; mã đơn, suất chiếu, số tiền và thời điểm hoàn                                                                         |
|  5  | `LATE_PAYMENT_REFUNDED` | `html/refund-email.js`                                                            | Thanh toán đến muộn khi hết hạn giữ ghế (chưa phát hành vé) và thông tin hoàn tiền                                                                   |
|  6  | `REFUND_REJECTED`       | `html/refund-email.js`                                                            | Yêu cầu hoàn tiền bị từ chối sau đối soát kèm số tiền, thời điểm xử lý và lưu ý vé còn hiệu lực nếu chưa đến giờ chiếu                               |
|  7  | `CANCELLATION_RECEIVED` | `html/refund-email.js`                                                            | Xác nhận đã tiếp nhận yêu cầu hủy vé và hoàn tiền, hiện đang chờ quản trị viên đối soát                                                              |

Các mẫu seed nằm tại [01_tv5_notification_templates.js](../../db/seeds/01_tv5_notification_templates.js). `template-renderer.js` xử lý chuẩn hóa văn bản, giờ Việt Nam và VND; `mail.js` kiểm tra địa chỉ, mã mẫu và hạn gửi trước khi gọi transport. Tuyệt đối không ghi token, nội dung thư, mã QR hoặc dữ liệu người nhận vào log.

Nếu thư đã hết hạn, `sendTemplateEmail` trả `EXPIRED`. Khi bị hủy trước khi gửi, hàm trả `SMTP_TIMEOUT`. Kết quả được trả về cho worker để ghi nhận trong `notification_attempts`.

## Kiểm thử

```bash
npm test -w @cinebook/notification-service -- tests/template-renderer.test.js tests/mail.test.js
```

Với [Mailpit cô lập](../../../README.md), chạy thêm `tests/notification-migrations.test.js` để kiểm tra toàn bộ mẫu thư từ hàng đợi.
