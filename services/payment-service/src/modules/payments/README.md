# Module Payments (Mock, VNPAY Sandbox & Đối soát hoàn tiền)

Module đã được gắn vào runtime của Payment Service qua `runtime-assembly.js`, xử lý giao dịch thanh toán (`payment_transactions`), hoàn tiền (`payment_refunds`), sự kiện (`payment_events`), **Mock Payment** (môi trường `development`/`test` hoặc `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo`), **VNPAY Sandbox** ([ADR-0002](../../../../../docs/adr/0002-vnpay-sandbox.md), [ADR-0004](../../../../../docs/adr/0004-vnpay-sandbox-refund.md)) và **đối soát hoàn tiền thủ công** (`PAYMENT_VNPAY_REFUND_MODE=AUTO|MANUAL|MANUAL_SIMULATED`, [ADR-0005](../../../../../docs/adr/0005-manual-refund.md)). Xem thêm [contract TV4–TV5 §4.1–4.3](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md) và [contract VNPAY](../../../../../docs/api-contracts/tv5-vnpay-sandbox.md).

Khi có khóa dòng, simulator lấy thời điểm của PostgreSQL và chỉ ghi kết quả cho giao dịch PENDING còn hạn. Cùng kết quả trả REPLAY, khác kết quả trả CONFLICT. Số tiền lấy từ giao dịch. Thay đổi trạng thái, event và lịch gửi cùng commit hoặc cùng rollback trên Payment DB.

Ledger nhận yêu cầu tạo, tra cứu, hoàn toàn phần và lấy dữ liệu thu/hoàn theo batch. Khi retry, đối chiếu key và hash chuẩn hóa trước khi xét trạng thái hiện tại. Từ chối hoàn dứt điểm chỉ được mô phỏng bằng tùy chọn nội bộ, lưu bền vững trên cùng attempt. Một khoản thu đã hoàn vẫn có hai biến động. Reference chưa biết trả facts null để Reports giữ trạng thái chưa đối soát.

Mỗi lần gọi worker chỉ claim một delivery bằng khóa dòng, tăng attempt và đặt thời điểm được claim lại trước khi gọi HTTP. Sau khi nhả khóa, worker ký payload đã lưu, gửi đến Core với timeout và kiểm tra attempt trước khi ghi kết quả. Retry 429 tôn trọng Retry-After trong ngân sách cấu hình. Core chịu trách nhiệm dedup eventId. Worker hết lượt hoặc hết hạn thì dừng và ghi FAILED để đối soát.

Các route thanh toán, hoàn tiền, đối soát `GET/POST /internal/payments/{paymentId}/refund-review` và webhook worker đã được tích hợp vào `runtime-assembly.js` của Payment Service (hệ thống fail-closed trả `409` nếu gọi `MANUAL_SIMULATED` trên attempt `AUTO` đã gửi sang cổng `provider_requested_at IS NOT NULL`).

### Mock Payment qua Core proxy

TV1 gắn router vào `internalRouter` đã được Payment phục vụ dưới `/internal`. Chỉ bật trong development/test sau khi Core có proxy kiểm tra quyền sở hữu. Mặc định tắt. Trong production cả hai đường dẫn đều trả 404.

```js
internalRouter.use(
  '/payments',
  createDemoRouter({
    db,
    enabled: demoEnabled,
    nodeEnv,
    apiKey,
    previousApiKey,
    demoSecret,
  }),
);
```

Truyền `enabled` kiểu boolean, `apiKey` từ `CORE_TO_PAYMENT_API_KEY` và `demoSecret` từ `PAYMENT_DEMO_GRANT_SECRET` riêng của Payment (ít nhất 32 ký tự, khác API key hiện tại và trước đó, webhook secret và JWT). Nếu chỉ truyền `verifyGrant` và `requireCore` như #68 thì không có đường cấp grant. Khi có `demoSecret`, router tạo middleware M06.5 với allowlist chỉ gồm hai POST bên dưới và dùng cùng bí mật để ký và xác minh.

1. Core xác minh chủ booking hoặc phiên guest, tra paymentId từ booking. Gọi `POST /internal/payments/{paymentId}/demo-grant` với `X-Api-Key`, `X-Request-Id` UUID v4/v7, không query, không body hoặc JSON `{}`. Không nhận TTL từ client.
2. HTTP 200 với `Cache-Control: no-store`. Đọc `data.paymentId`, `data.demoGrant`, `data.expiresAt` (UTC). Chỉ cấp cho PENDING. Hạn là mốc sớm hơn giữa hạn thanh toán và 15 phút tính theo đồng hồ DB sau khi khóa giao dịch. Cấp grant không đổi trạng thái hay tạo webhook.
3. Core kiểm tra quyền khi chuyển tiếp, dùng cùng hai header M06.5 và thêm `Authorization: Bearer <demoGrant>` cho `POST /internal/payments/{paymentId}/mock-result`. Body JSON chỉ có `status` bằng `SUCCEEDED` hoặc `FAILED`. Khi mất phản hồi, gửi lại cùng kết quả với grant còn hạn hoặc tra cứu trạng thái trước khi xin cấp lại. Không ghi grant vào log, URL hay phản hồi cho trình duyệt. Webhook vẫn là nguồn xác nhận thanh toán cho Booking.
4. Cấp grant trả 400 khi sai request ID, tham số hoặc query, 401 khi sai API key, 404 khi không có payment hoặc demo bị tắt, 409 với `PAYMENT_EXPIRED` hoặc `PAYMENT_CONFLICT`, 422 khi gửi field ngoài contract. Xem [OpenAPI](../../../../../docs/api-contracts/tv5-payment-openapi.draft.json) và [mẫu phản hồi](../../../../../docs/api-contracts/examples/tv5-demo-grant.json).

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
