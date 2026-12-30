# Cinebook Payment Service

Payment Service quản lý vòng đời giao dịch thanh toán, hoàn tiền, đối soát thủ công VNPAY và hàng đợi gửi webhook sang Core trên cơ sở dữ liệu riêng `payment_db` (**7 migrations** trên mốc **RC.6**). Trình duyệt quay về trang kết quả chỉ để đọc lại trạng thái chính thức do Core xác nhận qua webhook.

## Khởi động và kiểm tra

Yêu cầu **Node.js 22+** và **PostgreSQL 17**. Chạy từ **thư mục gốc repository**:

1. `npm ci` và chuẩn bị `payment_db` theo [quy định database](../../docs/database/README.md).
2. Cấp `PAYMENT_DATABASE_URL` đúng tài khoản runtime, `WEB_ORIGIN` khớp origin SPA và `PAYMENT_PORT` (mặc định `3002`).
3. Khởi động bằng `npm start -w @cinebook/payment-service` (hoặc `npm run dev:payment` trong watch mode).
4. Kiểm tra:
   - `GET /health` (tiến trình sống) và `GET /ready` (`200` khi DB sẵn sàng, `503` khi mất kết nối).
   - `GET /docs` (Swagger UI) và `GET /openapi.json`.
   - `npm run openapi:check -w @cinebook/payment-service`.

## Cấu hình và chế độ hoạt động

Trong môi trường `development`, `test` hoặc profile `cloud-demo`, Mock Payment và VNPAY Sandbox có thể cùng hoạt động khi từng phương thức có đủ cờ và khóa hợp lệ. Profile không tự bật các phương thức. Xem [kiểm thử lựa chọn phương thức của Core](../core-service/tests/runtime-integration.test.js).

- **Mock Payment:** bật proxy Core và chế độ demo Payment theo [hướng dẫn gốc](../../README.md). Vẫn kiểm tra khóa, thời hạn demo grant và giới hạn tần suất.
- **VNPAY Sandbox:** Payment cần `ENABLE_PAYMENT_VNPAY=true` và cấu hình merchant Sandbox hợp lệ. Core dùng `ENABLE_CORE_VNPAY_CHECKOUT` để mở checkout. Xem [ADR-0002](../../docs/adr/0002-vnpay-sandbox.md), [ADR-0004](../../docs/adr/0004-vnpay-sandbox-refund.md) và [hướng dẫn local](../../docs/testing/vnpay-sandbox-local.md).

### Chọn chế độ hoàn tiền VNPAY

[loadVnpayConfig](src/config/vnpay-env.js) ưu tiên `PAYMENT_VNPAY_REFUND_MODE` nếu được đặt. Khi VNPAY tắt, đặt bất kỳ chế độ nào cũng khiến Payment từ chối khởi động. [ADR-0005](../../docs/adr/0005-manual-refund.md) đang ở trạng thái **Pending**.

| Giá trị             | Hành vi khi bật VNPAY Sandbox                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Để trống (mặc định) | Dùng cờ cũ `ENABLE_PAYMENT_VNPAY_REFUND`. Mặc định `false` nên tắt hoàn tự động. Nếu bật cờ, phải cấu hình IP như với `AUTO`. |
| `AUTO`              | Cho phép gọi Refund API và QueryDr. `PAYMENT_VNPAY_REFUND_SERVER_IP` phải là địa chỉ IP hợp lệ.                               |
| `MANUAL`            | Admin đối soát thủ công. Khi phê duyệt, cung cấp chứng từ, thời điểm hoàn và ghi chú.                                         |
| `MANUAL_SIMULATED`  | Phê duyệt với `acknowledgeSimulation: true` chỉ ghi bút toán demo. Không xác nhận VNPAY đã chuyển tiền.                       |

Đối soát không gửi lại lệnh hoàn. Nếu lần hoàn đang `PENDING` đã có `provider_requested_at`, cả hai chế độ thủ công đều từ chối `APPROVE` và `REJECT` với HTTP `409`. Mốc này chỉ ghi nhận hệ thống bắt đầu gửi, chưa chứng minh cổng đã nhận lệnh. Xem [quy tắc đối soát](src/modules/payments/README.md).

## Danh mục API

| Tác vụ                                   | Đường dẫn                                                                                               | Xác thực                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Tạo và tra cứu giao dịch                 | `POST /internal/payments`, `GET /internal/payments`, `GET /internal/payments/{paymentId}`               | API key của Core                             |
| Hoàn tiền                                | `POST /internal/payments/{paymentId}/refund`                                                            | API key và khóa idempotency                  |
| Đối soát hoàn tiền thủ công (`ADR-0005`) | `GET /internal/payments/{paymentId}/refund-review`, `POST /internal/payments/{paymentId}/refund-review` | API key và khóa của lần hoàn gốc             |
| Dữ liệu đối soát báo cáo                 | `POST /internal/payments/facts/batch`                                                                   | Token Ed25519 có scope `payments:facts:read` |
| Mock Payment qua Core proxy              | `POST /internal/payments/{paymentId}/demo-grant`, `POST /internal/payments/{paymentId}/mock-result`     | API key + `demoGrant` đúng giao dịch         |
| VNPAY Sandbox IPN                        | `GET /api/v1/payments/vnpay/ipn` (theo mount runtime)                                                   | Kiểm tra chữ ký VNPAY (`vnp_SecureHash`)     |

Chi tiết luồng giao dịch xem [src/modules/payments/README.md](src/modules/payments/README.md) và worker gửi webhook xem [src/modules/webhooks/README.md](src/modules/webhooks/README.md).

## Cơ sở dữ liệu (`7` migrations)

Thư mục [src/db/migrations](src/db/migrations) gồm **5 bảng nghiệp vụ** qua 7 migration (`202612130001..0003`, `202612260001`, `202612270001`, `202612290002`, `202612300001`):

- `payment_transactions` — sổ cái giao dịch theo `bookingReference` và `payment_provider`.
- `payment_refunds` — bản ghi hoàn tiền, theo dõi Refund API / đối soát thủ công.
- `payment_events` — sự kiện bất biến phục vụ kiểm toán và tạo webhook.
- `webhook_deliveries` — hàng đợi chuyển webhook HMAC sang Core (có chỉ mục đến hạn).
- `refund_review_audit` — [P07](src/db/migrations/202612300001_manual_refund.js) lưu quyết định, người xử lý, phương thức, chứng từ và thời điểm đối soát. `refund_id` vừa là khóa chính vừa tham chiếu `payment_refunds.id`. [Quyền runtime](../../infra/postgres/governance/acl-policy.js) chỉ cho phép `SELECT` và `INSERT`, không cấp `UPDATE` hay `DELETE`.

## Kiểm thử

Đặt `PAYMENT_TEST_DATABASE_URL` trỏ PostgreSQL 17 loopback sạch (`cinebook_payment_test`) theo [docs/database/test-infrastructure.md](../../docs/database/test-infrastructure.md):

```bash
npm test -w @cinebook/payment-service -- --maxWorkers=3
npm run test:coverage -w @cinebook/payment-service
```
