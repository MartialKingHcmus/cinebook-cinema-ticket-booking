# TV5 – HUỲNH VĨNH AN – PAYMENT SERVICE, NOTIFICATION SERVICE & REPORTS

> **Vai trò:** phụ trách hai dịch vụ Express phụ trợ (Payment, Notification), tích hợp giao tiếp server-to-server và module báo cáo doanh thu/vé bán/tỷ lệ lấp đầy.
>
> Những endpoint, bảng dữ liệu và cơ chế chi tiết dưới đây là đề xuất triển khai. Các yêu cầu bảo mật server-to-server, webhook HMAC, API key, service token và 3-service architecture có trong đề gốc.

## 1. Mục tiêu và phạm vi

- Xây dựng Payment Service độc lập, có database riêng.
- Xây dựng Notification Service độc lập, có database riêng.
- Mô phỏng cổng thanh toán, không cần cổng thanh toán thật ở phạm vi bắt buộc.
- Bảo vệ giao tiếp giữa các dịch vụ bằng API key, HMAC và service token theo yêu cầu.
- Gửi email xác nhận đặt vé và QR qua Nodemailer/Mailpit.
- Xây dựng báo cáo doanh thu, số vé bán, tỷ lệ lấp đầy theo phim, rạp, thời gian.
- Kiểm thử tích hợp Core → Payment → Core → Notification.
- Sở hữu trang kết quả payment; trang chỉ đọc trạng thái booking từ Core API do TV4 cung cấp. Phối hợp TV4 test callback lặp/trễ, email lỗi, hủy/hoàn tiền và E2E.

## 2. Ranh giới dịch vụ

### Payment Service

Sở hữu:
- Payment transactions.
- Trạng thái giao dịch.
- Mock gateway result.
- Webhook/event delivery và idempotency record.
- Endpoint nội bộ tra payment và lấy payment facts theo batch `bookingReference` để Core Reports sử dụng.

Không sở hữu:
- Booking, showtime, movie, cinema, ticket.
- Không truy cập Core DB trực tiếp.

### Notification Service

Sở hữu:
- Email notification records.
- Template email.
- Trạng thái gửi, số lần thử, lỗi gửi.
- Gửi mail qua Nodemailer và Mailpit.

Không sở hữu:
- Booking/payment state.
- Không truy cập Core DB hoặc Payment DB trực tiếp.

### Reports

Đề xuất đặt module Reports trong Core Service nhưng TV5 phụ trách triển khai. Core Reports đọc dữ liệu nghiệp vụ của Core DB thông qua repository của Core Service và gọi Payment Service qua API nội bộ để lấy dữ liệu giao dịch. Không đọc trực tiếp Payment DB vì đề yêu cầu mỗi dịch vụ chỉ đọc/ghi database của chính nó.

## 3. Payment Service – công việc chi tiết

### 3.1. Thiết kế database riêng

Các bảng gợi ý:

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `payment_transactions` | Giao dịch thanh toán | `id`, `booking_reference`, `amount_vnd`, `currency`, `status`, `provider_reference`, `idempotency_key`, `created_at`, `updated_at` |
| `payment_events` | Event/webhook đã nhận/xử lý | `id`, `event_id`, `transaction_id`, `event_type`, `payload_hash`, `processed_at` |
| `webhook_deliveries` | Theo dõi gửi webhook tới Core | `id`, `event_id`, `target`, `attempt_count`, `next_retry_at`, `status` |

Không lưu dữ liệu thẻ thanh toán thật. Chỉ lưu dữ liệu giả lập và reference cần thiết.

### 3.2. API thanh toán

- Nhận yêu cầu tạo payment từ Core Service.
- Kiểm tra service authentication, amount, currency, booking reference, idempotency key.
- Tạo transaction ở trạng thái PENDING.
- Mô phỏng kết quả thành công/thất bại theo cách demo được thống nhất (ví dụ sandbox UI hoặc endpoint mock chỉ bật trong môi trường demo).
- Cập nhật transaction.
- Phát event/webhook đã ký về Core Service.
- API tra cứu trạng thái transaction.
- API nội bộ lấy các khoản thu/hoàn tiền theo batch `bookingReference`; Core tự lọc phim/rạp/thời gian trước khi ghép dữ liệu. Payment Service không có dữ liệu cinema/movie để lọc trực tiếp.

### 3.3. Bảo mật server-to-server

Đề gốc yêu cầu:

- API key; so sánh an toàn thời gian.
- Webhook ký HMAC có timestamp và mã sự kiện để chống giả mạo/phát lại.
- Token dịch vụ ký Ed25519 có `aud`, `scope`, hạn 60 giây.
- Mỗi môi trường dùng bí mật riêng.

Hướng triển khai:

1. Core gọi Payment bằng service credential, không dùng JWT người dùng làm service credential.
2. Payment xác minh API key cho tạo/tra giao dịch; API payment facts dùng service token Ed25519 theo quyết định Giai đoạn 1.
3. Webhook ký và xác minh trên raw body theo quyết định Giai đoạn 1; không parse rồi serialize khác cách trước khi xác minh.
4. Kiểm tra timestamp không quá 5 phút theo đề.
5. Kiểm tra event ID chưa được xử lý; lưu unique constraint để chống replay.
6. Xác minh HMAC bằng constant-time comparison.
7. Token service kiểm tra chữ ký Ed25519, `aud`, `scope`, `exp` và thời hạn 60 giây.
8. Không log secret, API key, token hoặc toàn bộ payload nhạy cảm.

### 3.4. Idempotency

- Yêu cầu tạo payment phải có idempotency key.
- Nếu Core retry cùng key, Payment trả lại transaction cũ thay vì tạo giao dịch mới.
- Event webhook phải có event ID duy nhất.
- Core xử lý event idempotently; TV5 cần phối hợp TV4 thống nhất event schema.
- Có thể có retry delivery với backoff; tránh gửi event vô hạn.

## 4. Notification Service – công việc chi tiết

### 4.1. Thiết kế database

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `notification_messages` | Lịch sử thông báo | `id`, `type`, `recipient`, `subject`, `status`, `provider_message_id`, `created_at`, `sent_at` |
| `notification_attempts` | Lịch sử thử gửi | `id`, `notification_id`, `attempt_number`, `error_code`, `error_message`, `attempted_at` |
| `notification_templates` | Template email | `id`, `code`, `subject_template`, `body_template`, `version`, `active` |

### 4.2. Chức năng

- API nội bộ nhận yêu cầu gửi email.
- Email xác nhận đặt vé.
- Email chứa mã QR/vé điện tử.
- Email xác thực tài khoản/đặt lại mật khẩu theo yêu cầu TV1.
- Email thông báo thanh toán thành công/thất bại nếu nhóm chọn.
- Tạo QR code bằng thư viện `qrcode`; QR chỉ chứa token/code không chứa PII.
- Dùng Nodemailer và Mailpit để demo; không cần email thật.
- Lưu trạng thái PENDING/SENT/FAILED và lịch sử thử gửi.
- Có retry khi Mailpit/SMTP tạm thời lỗi.
- Không làm lỗi gửi email rollback booking đã thanh toán; notification là tác vụ hậu xử lý.
- Template phải escape dữ liệu người dùng; không chèn HTML không tin cậy.

### 4.3. API đề xuất

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `POST` | `/internal/notifications/email` | Gửi email nội bộ | Service authentication |
| `GET` | `/internal/notifications/:id` | Tra trạng thái gửi | Service authentication |
| `GET` | `/health` | Health check | Internal/public theo cấu hình |

## 5. Reports – công việc chi tiết

### 5.1. Báo cáo cần có

- Doanh thu theo khoảng thời gian.
- Số vé bán theo khoảng thời gian.
- Tỷ lệ lấp đầy theo phim.
- Tỷ lệ lấp đầy theo rạp/cụm rạp.
- Tỷ lệ lấp đầy theo thời gian/ngày.
- Bộ lọc thời gian, rạp, phim.
- Manager chỉ xem báo cáo của các cinema thuộc cluster được gán; admin xem toàn hệ thống.

### 5.2. Cách tổng hợp dữ liệu

- Dữ liệu showtime/movie/cinema/booking/ticket thuộc Core DB; module Reports trong Core Service truy vấn Core DB qua repository của Core Service.
- Payment facts thuộc Payment DB; Core Reports gọi API nội bộ theo batch `bookingReference` để ghép khoản thu/hoàn tiền, không query thẳng Payment DB.
- Doanh thu thuần = tổng khoản thu thành công trừ tổng khoản hoàn tiền thành công, tính từ payment facts; không tính trùng khi giao dịch đổi trạng thái từ `SUCCEEDED` sang `REFUNDED`. Ghi rõ thời gian và trạng thái đối soát trong báo cáo.
- Tỷ lệ lấp đầy theo suất = số ghế đã xác nhận / số ghế có thể bán; loại ghế inactive/blocked khỏi mẫu số theo quyết định Giai đoạn 1.
- Tính tỷ lệ phần trăm bằng số liệu server; tránh chia cho 0.
- Truy vấn báo cáo phải có filter theo cluster scope; Core lọc phim/rạp/thời gian rồi lấy payment facts theo batch `bookingReference` qua Payment API.
- Nếu query nặng, cân nhắc summary/query optimization; không cần làm hệ thống data warehouse cho đồ án.

### 5.3. Front-end

- Dashboard Admin.
- Dashboard Manager giới hạn theo cụm rạp.
- Thẻ KPI: doanh thu, vé bán, tỷ lệ lấp đầy.
- Biểu đồ doanh thu theo thời gian.
- Bảng doanh thu theo phim/rạp.
- Bộ lọc date range/cinema/movie.
- Hiển thị VND và thời gian Asia/Ho_Chi_Minh.
- Recharts; loading/error/empty state.

## 6. API đề xuất

### Payment Service

| Method | Endpoint | Mục đích |
|---|---|---|
| `POST` | `/internal/payments` | Tạo giao dịch giả lập |
| `GET` | `/internal/payments/:paymentId` | Tra trạng thái giao dịch |
| `POST` | `/internal/payments/:paymentId/mock-result` | Mô phỏng kết quả trong môi trường demo |
| `POST` | `/internal/payments/facts/batch` | Lấy khoản thu/hoàn tiền theo danh sách `bookingReference` (service token) |

Luồng đã chốt: Payment Service gửi webhook ký HMAC trên raw body đến endpoint nội bộ của Core Service (ví dụ `POST /internal/payment-events`, do Booking của TV4 sở hữu). Core xác minh chữ ký, timestamp, event ID và xử lý idempotent. API tra trạng thái payment phục vụ đối soát; browser không tự thông báo thanh toán thành công.

### Notification Service

| Method | Endpoint | Mục đích |
|---|---|---|
| `POST` | `/internal/notifications/email` | Gửi email |
| `GET` | `/internal/notifications/:id` | Tra trạng thái gửi |

### Core Reports (TV5 phụ trách code trong Core Service)

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `GET` | `/reports/overview` | KPI tổng quan | Admin/Manager scope |
| `GET` | `/reports/revenue` | Doanh thu theo thời gian | Admin/Manager scope |
| `GET` | `/reports/tickets` | Số vé bán | Admin/Manager scope |
| `GET` | `/reports/occupancy` | Tỷ lệ lấp đầy | Admin/Manager scope |
| `GET` | `/reports/by-movie` | Báo cáo theo phim | Admin/Manager scope |
| `GET` | `/reports/by-cinema` | Báo cáo theo rạp | Admin/Manager scope |

## 7. Cấu trúc thư mục đề xuất

```text
services/
├── payment-service/
│   └── src/
│       ├── app.js
│       ├── server.js
│       ├── config/
│       ├── db/
│       │   ├── migrations/
│       │   └── seeds/
│       ├── middlewares/
│       │   ├── authenticate-service.js
│       │   └── error-handler.js
│       ├── modules/
│       │   ├── payments/
│       │   ├── webhooks/
│       │   └── reports/
│       └── shared/
│
├── notification-service/
│   └── src/
│       ├── app.js
│       ├── server.js
│       ├── config/
│       ├── db/
│       │   ├── migrations/
│       │   └── seeds/
│       ├── middlewares/
│       ├── modules/
│       │   ├── notifications/
│       │   ├── email/
│       │   └── templates/
│       └── shared/
│
└── core-service/src/modules/reports/  # TV5 phụ trách; dùng Core DB qua repository Core

apps/web/src/features/
├── payment-result/
└── reports/
```

## 8. Kiểm thử cần có

**Payment**
- Tạo giao dịch hợp lệ.
- Cùng idempotency key không tạo transaction mới.
- Amount âm/không hợp lệ bị từ chối.
- Service API key/token sai bị 401.
- Token sai `aud` bị 401.
- Token hết hạn bị 401.
- HMAC đúng và timestamp hợp lệ được chấp nhận.
- HMAC sai bị 401.
- Webhook quá 5 phút bị từ chối.
- Event ID lặp không xử lý lần hai.
- Retry webhook không tạo trạng thái trùng.

**Notification**
- Gửi email thành công qua Mailpit.
- SMTP/Mailpit lỗi ghi nhận FAILED.
- Retry tạo attempt mới, không duplicate vô hạn.
- Template escape dữ liệu người dùng.
- QR code được tạo đúng và không chứa PII.
- Notification Service không truy cập DB service khác.

**Reports**
- Doanh thu chỉ tính trạng thái đã thống nhất.
- Filter theo ngày.
- Filter theo cinema.
- Manager không xem dữ liệu ngoài scope.
- Tỷ lệ lấp đầy tính đúng.
- Không chia cho 0.
- Không có dữ liệu trả empty state phù hợp.
- API phân trang nếu trả danh sách.

## 9. Kết quả cần bàn giao

- Payment Service chạy độc lập, có DB riêng, health check và OpenAPI.
- Notification Service chạy độc lập, có DB riêng, Mailpit và OpenAPI.
- Giao dịch giả lập hoạt động; HMAC/API key/service token được kiểm thử.
- Email vé/QR gửi được vào Mailpit.
- Reports hiển thị doanh thu, vé bán, tỷ lệ lấp đầy theo phim/rạp/thời gian.
- Có test tích hợp xuyên 3 services.
- Docker Compose chạy được cả 3 service và các database.
- README từng service/module, env example, hướng dẫn test.

## 10. Tài liệu tham khảo

- Express 5: https://expressjs.com/en/5x/api.html
- Node.js Crypto: https://nodejs.org/api/crypto.html
- PostgreSQL 17: https://www.postgresql.org/docs/17/
- Knex: https://knexjs.org/guide/
- Nodemailer: https://nodemailer.com/
- Mailpit: https://mailpit.axllent.org/
- qrcode: https://github.com/soldair/node-qrcode
- Pino: https://getpino.io/
- Docker Compose: https://docs.docker.com/compose/
- OpenAPI: https://spec.openapis.org/oas/v3.1.0
- Redocly CLI: https://redocly.com/docs/cli/
- OWASP Webhook Security guidance: https://cheatsheetseries.owasp.org/
- Recharts: https://recharts.org/en-US/guide

## 11. Checklist hoàn thành

- [ ] Payment DB và Notification DB độc lập.
- [ ] Không truy cập trực tiếp DB của service khác.
- [ ] Service-to-service authentication hoạt động.
- [ ] HMAC timestamp/event ID được xác minh.
- [ ] Idempotency được test.
- [ ] Mailpit nhận email vé/QR.
- [ ] Reports gọi Payment API, không query Payment DB.
- [ ] Reports có filter và scope.
- [ ] Có tests, OpenAPI, README.
- [ ] Docker Compose và CI chạy được.
- [ ] PR được review và CI xanh.

## Đầu ra Giai đoạn 1 trước khi code tích hợp

- **User stories/use cases:** thanh toán giả lập thành công/thất bại/hoàn tiền, gửi lại email khi lỗi, admin/manager xem doanh thu–vé–occupancy; ghi cả trường hợp payment đã thu nhưng Core hết hold.
- **ERD:** Payment transactions/events/deliveries và Notification messages/attempts/templates trong hai DB riêng; khóa liên hệ Core chỉ là booking reference qua API, không có FK xuyên DB.
- **Contract:** Core→Payment tạo/tra payment, Payment→Core webhook HMAC, Core→Notification email auth/vé, API payment facts theo batch booking reference và báo cáo Core; ghi auth API key/service token, timeout/retry/idempotency; có OpenAPI success/error.
- **Mock data:** payment PENDING/SUCCEEDED/FAILED/REFUNDED, webhook hợp lệ/sai/trùng, email SENT/FAILED, payment facts và báo cáo theo phim/rạp/thời gian; không chứa secret hoặc PII thật.
- **Review:** TV4 xác nhận payment event, refund và booking status; TV1 xác nhận email auth/service token; TV2–TV3 xác nhận filter cinema/movie cho báo cáo. TV5 không đọc trực tiếp Core DB từ Payment/Notification Service.

Trước khi demo/bảo vệ, đối chiếu phần TV5 trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; lưu PR, test bảo mật/E2E, Mailpit, dashboard và số đo thực tế để trả lời.

### Bàn giao kỹ thuật từ TV1 (Proposed, cần TV5 review)

- **Owner/bảng:** Payment DB `payment_transactions`, `payment_events`, `webhook_deliveries`; Notification DB `notification_messages`, `notification_attempts`, `notification_templates`. [ERD tổng](database/system-erd-and-order.md) đề xuất thêm `payment_refunds` để lưu refundId/facts, **TV5 quyết định schema**. Không FK/DB query xuyên service. Reports là module TV5 trong Core, dùng repository Core và Payment facts API.
- **API/credential:** cung cấp Payment/Notification internal và Reports ở [registry](api-contracts/endpoint-registry.md). Core→Payment create/lookup/refund API key; facts batch và Core→Notification Ed25519 service token tách khóa user JWT; Payment→Core HMAC raw body. TV1 cần [email verification/reset payload](api-contracts/tv1-auth-api.md); TV4 cần [event/refund/notification contract](api-contracts/tv4-tv5-booking-payment-notification.md). TV5 duyệt type/field/TTL/idempotency rồi thêm OpenAPI và mock của mình.
- **Có thể bắt đầu:** Payment/Notification schema, fake payment độc lập, template Mailpit và mock facts. Nối booking/refund/email auth cần TV4/TV1 review. Manager reports dùng `authenticate()+authorize('manager','admin')+scopeToCinema(resolver)` từ TV1, filter cluster ở Core trước khi gọi Payment facts; UI dùng route fragment/client/token chung.
- **Acceptance/test:** 401 sai API key/service token/HMAC, replay/timeout/idempotency, refund facts không đếm hai lần, Mailpit retry, manager ngoài scope, report doanh thu thuần/vé/occupancy không chia 0; Compose smoke và formal review/CI trước merge.

### Review bổ sung M02, M03 và M08

- **M02:** TV5 review [schema email dùng chung](api-contracts/tv4-tv5-booking-payment-notification.md) cho xác thực, reset và vé QR, gồm ACK bền vững, replay và retry sau enqueue.
- **M03:** Payment chỉ nhận tổng dương trong giới hạn PostgreSQL integer. Core xử lý tổng 0 trước khi tạo booking/payment, xem [contract phối hợp](api-contracts/tv4-tv5-booking-payment-notification.md).
- **M08:** TV5 chuẩn bị schema/fixture payment facts, mẫu số lịch sử và test retry/refund theo [backlog Reports](implementation-backlog.md).
