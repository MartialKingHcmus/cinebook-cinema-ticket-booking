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

- **`CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo`:** cho phép chạy Mock Payment có kiểm soát ngay cả khi `NODE_ENV=production` (vẫn giữ TLS `verify-full`, secret validation, demo grant TTL, rate limit và khóa không bật chung VNPAY).
- **VNPAY Sandbox (`EXT-01`):** bật qua cờ riêng, xem [ADR-0002](../../docs/adr/0002-vnpay-sandbox.md), [ADR-0004](../../docs/adr/0004-vnpay-sandbox-refund.md) và [hướng dẫn local](../../docs/testing/vnpay-sandbox-local.md).
- **3 chế độ đối soát hoàn tiền (`PAYMENT_VNPAY_REFUND_MODE`, [ADR-0005](../../docs/adr/0005-manual-refund.md)):**

| Chế độ             | Hành vi                                                                                                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTO`             | Tự động gọi VNPAY Refund API và QueryDr (cần `PAYMENT_VNPAY_REFUND_SERVER_IP`).                                                                                                                                                              |
| `MANUAL`           | Chuyển thẳng sang đối soát thủ công; Admin ghi nhận chứng từ (`evidence`, `refundedAt` UTC, `note`).                                                                                                                                         |
| `MANUAL_SIMULATED` | Chỉ dùng với Sandbox trên `development`, `test` hoặc `cloud-demo`; xác nhận mô phỏng (`acknowledgeSimulation: true`), gắn nhãn Sandbox. **Fail-closed trả `409`** nếu attempt `AUTO` đã gửi sang cổng (`provider_requested_at IS NOT NULL`). |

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

Thư mục [src/db/migrations](src/db/migrations) gồm **4 bảng** qua 7 migration (`202612130001..0003`, `202612260001`, `202612270001`, `202612290002`, `202612300001`):

- `payment_transactions` — sổ cái giao dịch theo `bookingReference` và `payment_provider`.
- `payment_refunds` — bản ghi hoàn tiền, theo dõi Refund API / đối soát thủ công.
- `payment_events` — sự kiện bất biến phục vụ kiểm toán và tạo webhook.
- `webhook_deliveries` — hàng đợi chuyển webhook HMAC sang Core (có chỉ mục đến hạn).

## Kiểm thử

Đặt `PAYMENT_TEST_DATABASE_URL` trỏ PostgreSQL 17 loopback sạch (`cinebook_payment_test`) theo [docs/database/test-infrastructure.md](../../docs/database/test-infrastructure.md):

```bash
npm test -w @cinebook/payment-service -- --maxWorkers=3
npm run test:coverage -w @cinebook/payment-service
```
