# Cổng thanh toán giả lập

TV5 dùng mô-đun nội bộ để thử việc chốt kết quả trên một giao dịch đã tồn tại. Xem [contract TV4–TV5 §4.1–4.3](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md). Endpoint demo trong [registry](../../../../../docs/api-contracts/endpoint-registry.md) cần TV1 duyệt bảo mật trước khi mount.

Khi có khóa dòng, simulator lấy thời điểm của PostgreSQL và chỉ ghi kết quả cho giao dịch PENDING còn hạn. Cùng kết quả trả REPLAY, khác kết quả trả CONFLICT. Số tiền lấy từ giao dịch. Thay đổi trạng thái, event và lịch gửi cùng commit hoặc cùng rollback trên Payment DB.

Các hàm webhook kế bên chuẩn bị chữ ký trên raw body và thời điểm retry. Lớp gửi sẽ dùng timeout, giữ nguyên eventId và raw body, ký lại ở mỗi lượt. Lịch retry chỉ hợp lệ khi còn lượt, còn thời gian và đã qua Retry-After nếu Core trả 429. Worker gửi và kiểm thử tích hợp phía Core thuộc phần tiếp theo cùng TV4.

## Kiểm tra

Đặt PAYMENT_TEST_DATABASE_URL trỏ tới PostgreSQL 17 cô lập theo CI với database cinebook_payment_test. Harness rollback schema tạm khi kết thúc. Từ root chạy:

```sh
npm run test:db:validate
npm test -w @cinebook/payment-service
```

Lệnh test:db:validate cần đủ cả ba URL test khi dùng để kiểm tra môi trường CI.
