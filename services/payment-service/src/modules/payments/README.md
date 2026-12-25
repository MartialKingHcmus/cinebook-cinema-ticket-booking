# Cổng thanh toán giả lập

TV5 dùng mô-đun nội bộ để thử việc chốt kết quả trên một giao dịch đã tồn tại. Xem [contract TV4–TV5 §4.1–4.3](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md). Endpoint demo trong [registry](../../../../../docs/api-contracts/endpoint-registry.md) cần TV1 duyệt bảo mật trước khi mount.

Khi có khóa dòng, simulator lấy thời điểm của PostgreSQL và chỉ ghi kết quả cho giao dịch PENDING còn hạn. Cùng kết quả trả REPLAY, khác kết quả trả CONFLICT. Số tiền lấy từ giao dịch. Thay đổi trạng thái, event và lịch gửi cùng commit hoặc cùng rollback trên Payment DB.

Ledger nhận yêu cầu tạo, tra cứu, hoàn toàn phần và lấy dữ liệu thu/hoàn theo batch. Khi retry, đối chiếu key và hash chuẩn hóa trước khi xét trạng thái hiện tại. Từ chối hoàn dứt điểm chỉ được mô phỏng bằng tùy chọn nội bộ, lưu bền vững trên cùng attempt. Một khoản thu đã hoàn vẫn có hai biến động. Reference chưa biết trả facts null để Reports giữ trạng thái chưa đối soát.

Mỗi lần gọi worker chỉ claim một delivery bằng khóa dòng, tăng attempt và đặt thời điểm được claim lại trước khi gọi HTTP. Sau khi nhả khóa, worker ký payload đã lưu, gửi đến Core với timeout và kiểm tra attempt trước khi ghi kết quả. Retry 429 tôn trọng Retry-After trong ngân sách cấu hình. Core chịu trách nhiệm dedup eventId. Worker hết lượt hoặc hết hạn thì dừng và ghi FAILED để đối soát.

Các module chạy độc lập trong test. Chưa mount route, chưa bật lịch gửi hoặc kết nối Core. TV1 và TV4 cần duyệt contract và cấu hình trước khi tích hợp.

### Giới hạn gửi webhook (§4.2)

Worker gửi lần đầu và thử lại tối đa một lần cho mỗi phần tử của `backoffMs`. Mảng rỗng chỉ cho gửi lần đầu. Contract không ấn định số lượt hoặc độ dài cửa sổ riêng cho webhook. Cấu hình phải hữu hạn, mỗi khoảng chờ từ 1.000 ms để ký lại theo giây và tổng các khoảng chờ phải nhỏ hơn `windowMs`. Lượt đã claim vẫn tính vào ngân sách nếu tiến trình dừng.

Ngay trước HTTP, worker lấy giá trị nhỏ nhất giữa timeout cấu hình (tối đa 5.000 ms), thời gian còn lại của lease và thời gian còn lại từ lúc tạo delivery đến hết cửa sổ. Khi không còn thời gian thì không gửi. Nếu backoff hoặc Retry-After đưa lần thử tiếp theo đến đúng hạn hoặc muộn hơn, worker ghi FAILED. Hạn xác minh chữ ký 5 phút không phải cửa sổ retry.

Test mất ACK dùng bên nhận giả lập lưu eventId và tạo lại worker trên cùng PostgreSQL. Việc Core thật ghi dedup cùng giao dịch nghiệp vụ cần kiểm tra trong E2E.

## Kiểm tra

Đặt PAYMENT_TEST_DATABASE_URL trỏ tới PostgreSQL 17 cô lập theo CI với database cinebook_payment_test. Harness rollback schema tạm khi kết thúc. Từ root chạy:

```sh
npm run test:db:validate
npm test -w @cinebook/payment-service
```

Lệnh test:db:validate cần đủ cả ba URL test khi dùng để kiểm tra môi trường CI.

### ?? xu?t demo ch? TV1 ph? duy?t

POST /internal/payments/{paymentId}/mock-result ch? ???c d?ng trong development ho?c test v?i c? b?t r? r?ng. Router kh?ng g?n v?o server m?c ??nh. Gi? ??nh cho review l? credential Bearer demo ri?ng, ???c b?n c?p quy?n x?c minh v? r?ng bu?c v?i ??ng paymentId c? h?n s? d?ng. Kh?ng truy?n API key Core hay b? m?t v?o SPA. Vi?c ph?t credential v? c? ch? x?c th?c ch?nh th?c ch? TV1 v? M06.5.

Body ch? nh?n status SUCCEEDED ho?c FAILED. Th?nh c?ng tr? data.outcome RECORDED ho?c REPLAY. Kh?ng tr? raw event. L?i 401 khi thi?u ho?c h?t h?n, 403 khi sai giao d?ch, 404 khi kh?ng t?n t?i, 409 khi h?t h?n ho?c ??i k?t qu?. Xem test demo-http.test.js ?? ki?m tra l?i v? idempotency. Booking ch? ???c c?p nh?t qua webhook.
