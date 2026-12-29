# Kiểm tra email mẫu với Mailpit

Chạy từ thư mục gốc khi Docker đang hoạt động. Chỉ khởi động Mailpit nếu chưa có instance local.

```sh
docker compose up -d mailpit
npm run mailpit:smoke -w @cinebook/notification-service
```

Script chỉ kết nối đến `127.0.0.1`. Mặc định SMTP dùng cổng 1025 và HTTP dùng cổng 8025. Đặt `MAILPIT_SMTP_PORT` và `MAILPIT_HTTP_PORT` nếu dùng cổng khác. Chỉ trỏ đến Mailpit thử nghiệm không chuyển tiếp thư ra ngoài.

Mỗi lần chạy tạo ba thư mới cho địa chỉ ngẫu nhiên thuộc `example.test` và giữ lại thư cũ. Mở [Mailpit](http://127.0.0.1:8025) để xem. Smoke mặc định kiểm tra tiêu đề, văn bản, số ảnh PNG, tên tệp theo vé và ghế, đồng thời kiểm tra token QR không xuất hiện trong văn bản hoặc tên tệp.

## Đối chiếu QR với TV4

Để giải mã cả hai PNG từ cùng một email, dùng môi trường có lệnh `python` với OpenCV và NumPy. Bước này chạy cục bộ, không thêm dependency vào workspace.

```sh
python -I -c "import cv2, numpy; print(cv2.__version__)"
npm run mailpit:smoke -w @cinebook/notification-service -- --decode-qr
```

Script thay vé mẫu M02 trong bộ nhớ bằng hai vé có UUID riêng. Theo công thức của TV4 (#37, #38), mỗi lần chạy dùng khóa ngẫu nhiên 32 byte để ký `ticket:<ticketId>:v1` bằng HMAC-SHA256. Token gồm tiền tố `CBK.` và 43 ký tự base64url. Script tải từng ảnh từ Mailpit, đưa qua stdin cho OpenCV, kiểm tra định dạng TV4 (32–128 ký tự sau tiền tố) và so sánh chính xác với token của vé tương ứng. Script dừng khi có sai lệch. Log thành công chỉ hiển thị mã vé, ghế và kết quả đối chiếu QR.

```text
TK7M9P2Q8X F05 MATCH
TK2R8J5V3Z F06 MATCH
2/2 MATCH
```

Bài kiểm tra dùng template seed trong bộ nhớ và thời điểm cố định của fixture M02. Không cần DB hoặc tài khoản thật. `sendTemplateEmail` thực hiện một lần gửi, trả `SENT` khi SMTP chấp nhận người nhận, `EXPIRED` khi liên kết đã hết hạn hoặc `SMTP_ERROR` khi gửi thất bại. Lỗi dữ liệu đầu vào được ném trước khi gọi SMTP. Việc xác nhận booking, xếp hàng, thử lại và lưu trạng thái thuộc bước tích hợp riêng.
