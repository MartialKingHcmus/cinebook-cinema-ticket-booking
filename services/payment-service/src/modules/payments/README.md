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

### Ti?n tr?nh webhook

T? root, ch?y `node services/payment-service/src/webhook-worker.js` sau khi migrate Payment DB v? x?c nh?n Core ?? nh?n POST /internal/payment-events. Th?m `--once` ?? ch? x? l? t?i ?a m?t b?n ghi. Kh?ng kh?i ch?y v?i queue d?ng chung khi receiver ch?a s?n s?ng v? 404 l? l?i cu?i. Ti?n tr?nh nh?n SIGINT/SIGTERM s? ??i l??t hi?n t?i v? ??ng pool.

C?n c?u h?nh DB theo service, CORE_SERVICE_URL ch? ch?a origin, PAYMENT_WEBHOOK_SECRET ri?ng ?t nh?t 32 k? t?. C?c gi? tr? t?m cho m?i tr??ng t?ch h?p l? PAYMENT_WEBHOOK_POLL_MS=1000, S2S_HTTP_TIMEOUT_MS=5000, lease 15 gi?y, c?a s? m?t gi? v? c?c m?c ch? 1, 5, 30, 120, 600 gi?y. Ch? TV1/TV4 duy?t tr??c khi b?t m?c ??nh. Kh?ng ghi kh?a v?o repo ho?c g?i cho browser.

Worker nh?n dispatcherFactory ?? ki?m th? t??ng th?ch M06.5. Tr??c khi publication ???c merge, entry point d?ng sender hi?n t?i. Khi t?ch h?p c?n truy?n createHttpWebhookDispatcher v? d?ng c?u h?nh S2S ?? duy?t. T?n tr?ng Retry-After cho 429/503, d?ng khi kho?ng ch? kh?ng bi?u di?n ???c ho?c v??t ng?n s?ch.
