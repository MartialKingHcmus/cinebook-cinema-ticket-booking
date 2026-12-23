# Kiểm tra email mẫu với Mailpit

Chạy từ thư mục gốc khi Docker đang hoạt động. Chỉ khởi động Mailpit nếu chưa có instance local.

```sh
docker compose up -d mailpit
npm run mailpit:smoke -w @cinebook/notification-service
```

Script chỉ kết nối đến `127.0.0.1`. Mặc định SMTP dùng cổng 1025 và HTTP dùng cổng 8025. Đặt `MAILPIT_SMTP_PORT` và `MAILPIT_HTTP_PORT` nếu dùng cổng khác. Chỉ trỏ đến Mailpit thử nghiệm không chuyển tiếp thư ra ngoài.

Mỗi lần chạy tạo ba thư mới cho địa chỉ ngẫu nhiên thuộc `example.test` và giữ lại thư cũ. Mở [Mailpit](http://127.0.0.1:8025) để xem. Kiểm tra tự động so sánh tiêu đề và văn bản nhận được với renderer, số ảnh PNG và việc ẩn token QR. Email vé có hai ảnh. Giải mã từng PNG và so sánh trong bộ nhớ, chỉ ghi kết quả khớp hoặc không khớp. Vé TK2 ghế F06 dùng fixture thứ hai trong `mailpit-smoke.js`. Vé TK7M9P2Q8X ghế F05 đối chiếu với `M02.ticket.request.body.payload.tickets[0].qrToken` trong `docs/api-contracts/examples/merge-readiness-examples.json`.

Bài kiểm tra dùng template seed trong bộ nhớ và thời điểm cố định của fixture M02. Không cần DB hoặc tài khoản thật. `sendTemplateEmail` thực hiện một lần gửi, trả `SENT` khi SMTP chấp nhận người nhận, `EXPIRED` khi liên kết đã hết hạn hoặc `SMTP_ERROR` khi gửi thất bại. Lỗi dữ liệu đầu vào được ném trước khi gọi SMTP. Việc xác nhận booking, xếp hàng, thử lại và lưu trạng thái thuộc bước tích hợp riêng.
