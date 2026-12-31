# Module Payments (Mock, VNPAY Sandbox & Đối soát hoàn tiền)

Module xử lý giao dịch thanh toán (`payment_transactions`), hoàn tiền (`payment_refunds`), sự kiện bất biến (`payment_events`), **Mock Payment** (môi trường `development`/`test` hoặc `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo`), **VNPAY Sandbox** ([ADR-0002](../../../../../docs/adr/0002-vnpay-sandbox.md), [ADR-0004](../../../../../docs/adr/0004-vnpay-sandbox-refund.md)) và **đối soát hoàn tiền thủ công** (`PAYMENT_VNPAY_REFUND_MODE=AUTO|MANUAL|MANUAL_SIMULATED`, [ADR-0005](../../../../../docs/adr/0005-manual-refund.md)). Xem thêm [contract TV4–TV5](../../../../../docs/api-contracts/tv4-tv5-booking-payment-notification.md) và [contract VNPAY](../../../../../docs/api-contracts/tv5-vnpay-sandbox.md).

## Luồng giao dịch và sổ cái

- Khi giữ khóa dòng, hệ thống dùng đồng hồ PostgreSQL và chỉ ghi kết quả cho giao dịch `PENDING` còn hạn. Gửi lại cùng kết quả trả `REPLAY`, khác kết quả trả `CONFLICT`. Số tiền luôn lấy từ bản ghi giao dịch. Thay đổi trạng thái, event và lịch gửi webhook cùng commit hoặc rollback trên `payment_db`.
- Sổ cái hỗ trợ tạo giao dịch, tra cứu, hoàn toàn phần và đọc biến động theo lô (`POST /internal/payments/facts/batch`). Một khoản thu đã hoàn vẫn trả đủ hai biến động (`CAPTURE` và `REFUND`). Mã tham chiếu chưa có giao dịch trả `facts: null` để báo cáo phát hiện trạng thái chưa đối soát.
- Dùng `GET /internal/payments/{paymentId}/refund-review` để đọc trạng thái. Khi chưa rõ kết quả, đọc lại trạng thái thay vì gửi lại lệnh hoàn.
- Với `POST /internal/payments/{paymentId}/refund-review`, [reviewRefund](ledger.service.js) trả `409` cho quyết định mới `APPROVE` hoặc `REJECT` ở cả `MANUAL` và `MANUAL_SIMULATED` nếu lần hoàn đang `PENDING` đã có `provider_requested_at`. Mốc này ghi nhận bắt đầu gửi, chưa chứng minh VNPAY đã nhận hoặc xử lý lệnh.
- Phê duyệt mô phỏng chỉ tạo bút toán demo. Xem [cấu hình Payment](../../../README.md) và [cách đọc doanh thu](../../../../core-service/src/modules/reports/README.md).

## Mock Payment qua Core proxy

Router nội bộ `createDemoRouter` được gắn dưới `/internal/payments` và chỉ bật khi ở `development`/`test` hoặc khi `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo` (mặc định production trả `404`).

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

Cấu hình bắt buộc gồm `enabled` (boolean), `apiKey` (`CORE_TO_PAYMENT_API_KEY`) và `demoSecret` (`PAYMENT_DEMO_GRANT_SECRET`, tối thiểu 32 ký tự, tách biệt với API key, webhook secret và JWT):

1. Core xác minh chủ booking hoặc phiên guest, tra `paymentId` từ booking rồi gọi `POST /internal/payments/{paymentId}/demo-grant` kèm `X-Api-Key` và `X-Request-Id` (UUID v4/v7, không query, body `{}`).
2. Payment trả HTTP `200` (`Cache-Control: no-store`) gồm `data.paymentId`, `data.demoGrant`, `data.expiresAt` (UTC). Grant chỉ cấp cho `PENDING`, hết hạn tại mốc sớm hơn giữa hạn thanh toán và 15 phút tính theo đồng hồ DB.
3. Core chuyển tiếp kết quả qua `POST /internal/payments/{paymentId}/mock-result` kèm `Authorization: Bearer <demoGrant>` và body `{ status: 'SUCCEEDED' | 'FAILED' }`. Thành công trả `data.outcome` là `RECORDED` hoặc `REPLAY`; **Booking chỉ được xác nhận qua webhook**. Không ghi `demoGrant` vào log, URL hoặc response trả cho trình duyệt.
4. Mã lỗi cấp grant: `400` sai request ID/tham số/query, `401` sai API key, `404` không tìm thấy hoặc demo đang tắt, `409` với `PAYMENT_EXPIRED`/`PAYMENT_CONFLICT`, `422` field ngoài contract. Xem [mẫu phản hồi](../../../../../docs/api-contracts/examples/tv5-demo-grant.json).

## Giới hạn gửi webhook

- `createWebhookWorker` nhận `db`, cấu hình S2S và `schedule`, dùng `createHttpWebhookDispatcher` để gửi lần đầu và thử lại tối đa một lần cho mỗi phần tử trong `backoffMs`. Tổng các khoảng chờ phải nhỏ hơn `windowMs` (mỗi khoảng tối thiểu `1.000 ms`).
- Trước mỗi lần gửi HTTP, worker chọn timeout là giá trị nhỏ nhất giữa timeout cấu hình (tối đa `5.000 ms`), thời gian lease còn lại và thời gian còn lại đến hết cửa sổ retry.
- Tôn trọng header `Retry-After` cho HTTP `429` và `503`. Khi hết lượt, vượt hạn hoặc gặp lỗi vĩnh viễn, delivery chuyển `FAILED` để đối soát. Core đảm nhiệm dedup theo `eventId`.

## Kiểm thử

Từ gốc repository, đặt `PAYMENT_TEST_DATABASE_URL` trỏ tới PostgreSQL 17 loopback sạch (`cinebook_payment_test`) để chạy test Payment có dùng DB. Không dùng database demo hoặc runtime.

```sh
npm test -w @cinebook/payment-service
```

Nếu cần kiểm tra môi trường chung trước khi chạy cả ba suite, chuẩn bị đủ `CORE_TEST_DATABASE_URL`, `PAYMENT_TEST_DATABASE_URL` và `NOTIFICATION_TEST_DATABASE_URL` theo [hướng dẫn DB test](../../../../../docs/database/test-infrastructure.md), rồi chạy `npm run test:db:validate`. [Script kiểm tra](../../../../../scripts/validate-test-databases.mjs) luôn duyệt cả ba DB.
