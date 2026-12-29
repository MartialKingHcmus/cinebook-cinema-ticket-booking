# Payment Service

Payment quản lý giao dịch, hoàn tiền và lịch sử sự kiện trong `payment_db`. Core liên kết qua `bookingReference` và REST. Trình duyệt quay về trang kết quả chỉ để đọc trạng thái đơn do Core xác nhận.

## Khởi động và kiểm tra

Từ thư mục gốc, dùng Node.js 22 trở lên, chạy `npm ci` và chuẩn bị PostgreSQL 17 theo [hướng dẫn dự án](../../README.md). Đặt `PAYMENT_DATABASE_URL` trỏ đúng DB Payment, `WEB_ORIGIN` trùng origin SPA và `PAYMENT_PORT` nếu đổi cổng 3002. Dùng đúng tài khoản runtime theo [quy định DB](../../docs/database/README.md). Chạy `npm start -w @cinebook/payment-service` sau khi DB đã migrate.

- `GET /health` kiểm tra tiến trình. `GET /ready` kiểm tra kết nối DB, trả 503 nếu DB chưa sẵn sàng.
- `GET /docs` và `GET /openapi.json` phục vụ đặc tả đã đăng ký. Kiểm tra lại bằng `npm run openapi:check -w @cinebook/payment-service`.
- Ở mốc `edc804c`, chạy server đơn lẻ chưa tự gắn router nghiệp vụ hoặc khởi động worker. Kiểm tra cấu hình ghép runtime của TV1 ở [#73](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/73) trước khi thử từ Core.

## Ranh giới API và dữ liệu

| Tác vụ           | Đường dẫn nội bộ                                                                                      | Xác thực                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Tạo và tra cứu   | `POST /internal/payments`, `GET /internal/payments`, `GET /internal/payments/{paymentId}`             | API key của Core                                                    |
| Hoàn tiền        | `POST /internal/payments/{paymentId}/refund`                                                          | API key và khóa idempotency                                         |
| Đối soát báo cáo | `POST /internal/payments/facts/batch`                                                                 | Token Ed25519 có scope `payments:facts:read`                        |
| Demo             | `POST /internal/payments/{paymentId}/demo-grant` và `POST /internal/payments/{paymentId}/mock-result` | Core dùng API key, khi gửi kết quả còn phải có grant đúng giao dịch |

Demo chỉ chạy khi bật rõ ràng ở development hoặc test. Grant tối đa 15 phút và không vượt hạn giao dịch. Giữ grant, API key và khóa HMAC ở server. Dùng `X-Request-Id` để truy vết. Xem [hợp đồng và quy tắc replay](src/modules/payments/README.md).

- `payment_transactions` lưu giao dịch theo đơn. `payment_refunds` lưu hoàn tiền.
- `payment_events` lưu sự kiện. [Worker webhook](src/modules/webhooks/README.md) nhận việc từ `webhook_deliveries` và gửi đến Core.

## Kiểm thử

Đặt `PAYMENT_TEST_DATABASE_URL` trỏ PostgreSQL 17 riêng trên loopback, đúng DB `cinebook_payment_test` theo [quy trình test](../../docs/database/test-infrastructure.md). Chạy `npm test -w @cinebook/payment-service -- --maxWorkers=3`. Kiểm tra các nhóm ledger, demo, xác thực, xử lý đồng thời và retry. Khi đối chiếu log chỉ dùng request ID, mã lỗi và trạng thái.
