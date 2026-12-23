# Cổng thanh toán giả lập

TV5 dùng mô-đun nội bộ để thử việc chốt kết quả trên một giao dịch đã tồn tại. Xem [contract TV4–TV5 §4.1–4.3](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md). Endpoint demo trong [registry](../../../../../docs/api-contracts/endpoint-registry.md) cần TV1 duyệt bảo mật trước khi mount.

Khi có khóa dòng, simulator lấy thời điểm của PostgreSQL và chỉ ghi kết quả cho giao dịch PENDING còn hạn. Cùng kết quả trả REPLAY, khác kết quả trả CONFLICT. Số tiền lấy từ giao dịch. Thay đổi trạng thái, event và lịch gửi cùng commit hoặc cùng rollback trên Payment DB.

Ledger nhận yêu cầu tạo, tra cứu, hoàn toàn phần và lấy dữ liệu thu/hoàn theo batch. Khi retry, đối chiếu key và hash chuẩn hóa trước khi xét trạng thái hiện tại. Từ chối hoàn dứt điểm chỉ được mô phỏng bằng tùy chọn nội bộ, lưu bền vững trên cùng attempt. Một khoản thu đã hoàn vẫn có hai biến động. Reference chưa biết trả facts null để Reports giữ trạng thái chưa đối soát.

Mỗi lần gọi worker chỉ claim một delivery bằng khóa dòng, tăng attempt và đặt thời điểm được claim lại trước khi gọi HTTP. Sau khi nhả khóa, worker ký payload đã lưu, gửi đến Core với timeout và kiểm tra attempt trước khi ghi kết quả. Retry 429 tôn trọng Retry-After trong ngân sách cấu hình. Core chịu trách nhiệm dedup eventId. Worker hết lượt hoặc hết hạn thì dừng và ghi FAILED để đối soát.

Các module chạy độc lập trong test. Chưa mount route, chưa bật lịch gửi hoặc kết nối Core. TV1 và TV4 cần duyệt contract và cấu hình trước khi tích hợp.

## Kiểm tra

Đặt PAYMENT_TEST_DATABASE_URL trỏ tới PostgreSQL 17 cô lập theo CI với database cinebook_payment_test. Harness rollback schema tạm khi kết thúc. Từ root chạy:

```sh
npm run test:db:validate
npm test -w @cinebook/payment-service
```

Lệnh test:db:validate cần đủ cả ba URL test khi dùng để kiểm tra môi trường CI.
