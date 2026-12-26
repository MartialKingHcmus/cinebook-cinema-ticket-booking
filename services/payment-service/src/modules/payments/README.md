# Cổng thanh toán giả lập

TV5 dùng mô-đun nội bộ để thử việc chốt kết quả trên một giao dịch đã tồn tại. Xem [contract TV4–TV5 §4.1–4.3](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md). Endpoint demo trong [registry](../../../../../docs/api-contracts/endpoint-registry.md) cần TV1 duyệt bảo mật trước khi mount.

Khi có khóa dòng, simulator lấy thời điểm của PostgreSQL và chỉ ghi kết quả cho giao dịch PENDING còn hạn. Cùng kết quả trả REPLAY, khác kết quả trả CONFLICT. Số tiền lấy từ giao dịch. Thay đổi trạng thái, event và lịch gửi cùng commit hoặc cùng rollback trên Payment DB.

Ledger nhận yêu cầu tạo, tra cứu, hoàn toàn phần và lấy dữ liệu thu/hoàn theo batch. Khi retry, đối chiếu key và hash chuẩn hóa trước khi xét trạng thái hiện tại. Từ chối hoàn dứt điểm chỉ được mô phỏng bằng tùy chọn nội bộ, lưu bền vững trên cùng attempt. Một khoản thu đã hoàn vẫn có hai biến động. Reference chưa biết trả facts null để Reports giữ trạng thái chưa đối soát.

Mỗi lần gọi worker chỉ claim một delivery bằng khóa dòng, tăng attempt và đặt thời điểm được claim lại trước khi gọi HTTP. Sau khi nhả khóa, worker ký payload đã lưu, gửi đến Core với timeout và kiểm tra attempt trước khi ghi kết quả. Retry 429 tôn trọng Retry-After trong ngân sách cấu hình. Core chịu trách nhiệm dedup eventId. Worker hết lượt hoặc hết hạn thì dừng và ghi FAILED để đối soát.

Các module chạy độc lập trong test. Chưa mount route, chưa bật lịch gửi hoặc kết nối Core. TV1 và TV4 cần duyệt contract và cấu hình trước khi tích hợp.

### Mock Payment qua Core proxy

POST /internal/payments/{paymentId}/mock-result chỉ dùng trong development hoặc test với cờ bật rõ ràng. Router chưa gắn vào server. Giả định để review là credential Bearer demo riêng có hạn sử dụng tối đa 15 phút (`demo-grant.js` dùng `PAYMENT_DEMO_GRANT_SECRET` tách biệt hoàn toàn với API key, webhook secret và JWT), ràng buộc với đúng paymentId. Không truyền API key Core hay bí mật cho SPA. Browser chỉ gọi Core. TV1 cung cấp middleware requireCore của M06.5 cho đúng POST mock-result, xác thực X-Api-Key và X-Request-Id. Payment yêu cầu đồng thời danh tính core-service qua API key và Authorization Bearer chứa grant. Grant đơn lẻ trả 401 trước khi chuyển trạng thái.

TV4 và TV1 xác minh chủ booking hoặc phiên guest, đối chiếu paymentId với booking trước khi cấp grant và khi chuyển tiếp kết quả. Đề xuất Payment cấp grant qua API nội bộ chỉ cho Core, chờ thống nhất contract trước khi đăng ký. Không đưa grant vào URL. Chưa gắn endpoint hoặc UI.

Body chỉ nhận status SUCCEEDED hoặc FAILED. Thành công trả data.outcome RECORDED hoặc REPLAY. Không trả raw event. Thiếu quyền hoặc hết hạn trả 401, sai giao dịch 403, không tồn tại 404, giao dịch hết hạn hoặc đổi kết quả 409. Xem tests/demo-http.test.js. Booking chỉ được xác nhận qua webhook.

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

### Worker webhook trong tiến trình Payment

TV1 quản lý createDbClient(), lịch chạy và shutdown. createWebhookWorker nhận db, cấu hình s2s và schedule, dùng createHttpWebhookDispatcher của M06.5 rồi trả hàm xử lý một delivery. Giới hạn mỗi lần gửi theo lease, timeout và cửa sổ retry. Tôn trọng Retry-After cho 429 và 503. Dừng nếu thời gian chờ không biểu diễn được hoặc vượt hạn.
