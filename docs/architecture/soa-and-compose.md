# Kiến trúc SOA và Runbook Docker Compose – Cinebook

> **Trạng thái:** Bản đề xuất Giai đoạn 1 (`RF-02`) do **TV5 (Huỳnh Vĩnh An)** soạn để **TV1 (Võ Minh Khoa)** và **TV4 (Trương Lê Vũ Hoàng)** review trước khi merge vào `develop`.
> Tham chiếu quyết định nền tại [docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và quy tắc chung tại [docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md).

## 1. Sơ đồ kiến trúc SOA (1 SPA – 3 Express Services – 3 DB – Mailpit)

```mermaid
flowchart LR
  User["Trình duyệt (Guest / Customer / Staff / Manager / Admin)"]
  SPA["Web SPA (React 19 + Nginx)\nPort 5173"]

  subgraph CoreBoundary["Core Domain (TV1–TV4 + TV5 Reports)"]
    Core["Core Service (Express 5)\nPort 3001\n/api/v1 & /internal"]
    CoreDB[("core_db\nPostgreSQL 17\n127.0.0.1:5433")]
  end

  subgraph PaymentBoundary["Payment Domain (TV5)"]
    Payment["Payment Service (Express 5)\nPort 3002\n/internal"]
    PaymentDB[("payment_db\nPostgreSQL 17\n127.0.0.1:5434")]
  end

  subgraph NotificationBoundary["Notification Domain (TV5)"]
    Notification["Notification Service (Express 5)\nPort 3003\n/internal"]
    NotificationDB[("notification_db\nPostgreSQL 17\n127.0.0.1:5435")]
    Mailpit["Mailpit (SMTP 1025 / UI 8025)"]
  end

  User -->|"HTTPS / HTTP"| SPA
  SPA -->|"REST JSON /api/v1\nJWT Ed25519 (memory) + Refresh Cookie"| Core

  Core -->|"Knex / core-private"| CoreDB
  Payment -->|"Knex / payment-private"| PaymentDB
  Notification -->|"Knex / notification-private"| NotificationDB

  Core -->|"1. Tạo/tra/hoàn tiền\nPOST/GET /internal/payments\nAPI Key (timingSafeEqual)"| Payment
  Core -->|"2. Lấy payment facts theo batch\nPOST /internal/payments/facts/batch\nEd25519 Service Token (60s)"| Payment
  Payment -->|"3. Kết quả thanh toán (Webhook)\nPOST /internal/payment-events\nHMAC raw body + timestamp (<=5p) + eventId"| Core
  Core -->|"4. Gửi email auth / vé QR\nPOST /internal/notifications/email\nEd25519 Service Token (60s)"| Notification
  Notification -->|"SMTP (Nodemailer)\nnotification-private"| Mailpit
```

### Nguyên tắc cô lập dữ liệu và mạng

| Service                | Network Compose                  | Database sở hữu   | Phạm vi truy cập                                                                |
| ---------------------- | -------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| `web`                  | `public`                         | Không có          | Chỉ gọi `core-service` qua REST `/api/v1`                                       |
| `core-service`         | `public`, `core-private`         | `core_db`         | Chỉ đọc/ghi `core_db`; gọi `payment-service` và `notification-service` qua HTTP |
| `payment-service`      | `public`, `payment-private`      | `payment_db`      | Chỉ đọc/ghi `payment_db`; gọi webhook về `core-service` qua HTTP                |
| `notification-service` | `public`, `notification-private` | `notification_db` | Chỉ đọc/ghi `notification_db`; gửi SMTP sang `mailpit`                          |
| `core-db`              | `core-private`                   | —                 | Chỉ `core-service` truy cập qua mạng nội bộ; host bind `127.0.0.1:5433`         |
| `payment-db`           | `payment-private`                | —                 | Chỉ `payment-service` truy cập qua mạng nội bộ; host bind `127.0.0.1:5434`      |
| `notification-db`      | `notification-private`           | —                 | Chỉ `notification-service` truy cập qua mạng nội bộ; host bind `127.0.0.1:5435` |
| `mailpit`              | `notification-private`, `public` | —                 | SMTP `1025`, Web UI `127.0.0.1:8025`                                            |

> **Bất biến SOA:** Tuyệt đối không truy cập DB chéo service và không tạo foreign key xuyên DB. Liên kết giữa `core_db` và `payment_db` chỉ thực hiện qua `bookingReference` thông qua REST API.

---

## 2. Chiều gọi liên dịch vụ, xác thực và truy vết

| Chiều gọi                    | Mục đích                                                            | Cơ chế xác thực                                                                                 | Bảo vệ bổ sung                                                                                       |
| ---------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `SPA → Core`                 | Nghiệp vụ public/customer/staff/manager/admin                       | Access JWT Ed25519 (15 phút, memory) + Refresh Cookie (`HttpOnly`, `Secure`, `SameSite=Strict`) | RBAC + cluster scope ở server, CORS allowlist, Origin check cho cookie endpoint, rate limit          |
| `Core → Payment` (giao dịch) | Tạo payment, tra trạng thái, yêu cầu hoàn tiền giả lập              | **API Key** (so sánh hằng thời gian `timingSafeEqual`)                                          | `Idempotency-Key`, timeout hữu hạn, `x-request-id`                                                   |
| `Core → Payment` (báo cáo)   | Lấy payment facts theo batch `bookingReference`                     | **Ed25519 Service Token** (`aud`, `scope`, `exp` ≤ 60 giây, cặp khóa riêng)                     | Timeout hữu hạn, `x-request-id`, không dùng JWT người dùng                                           |
| `Payment → Core` (webhook)   | Gửi kết quả `SUCCEEDED` / `FAILED` / `REFUNDED`                     | **HMAC trên raw body** + `timestamp` + `eventId`                                                | Từ chối nếu quá 5 phút, unique `eventId` chống replay, constant-time compare, retry backoff hữu hạn  |
| `Core → Notification`        | Gửi email xác thực/reset (TV1) và email vé/QR sau `CONFIRMED` (TV4) | **Ed25519 Service Token** (`aud`, `scope`, `exp` ≤ 60 giây)                                     | `Idempotency-Key`, timeout hữu hạn, retry tách khỏi booking transaction (lỗi mail không rollback vé) |

- **Truy vết request:** Mọi lời gọi từ SPA → Core → Payment/Notification phải truyền tiếp header `x-request-id` và ghi log JSON có cấu trúc qua `pino` / `pino-http` (che toàn bộ secret, password, token, API key).
- **Giám sát sức khỏe:**
  - `GET /health`: xác nhận process còn sống (liveness).
  - `GET /ready`: chỉ trả `200` khi kết nối được PostgreSQL của đúng service đó (readiness).

---

## 3. Runbook vận hành Docker Compose

### 3.1. Khởi chạy toàn hệ thống từ DB trống

```bash
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
docker compose up --build -d
docker compose ps
```

Mỗi service trong `compose.yaml` tự động đợi DB tương ứng đạt `service_healthy`, chạy `npm run migrate:latest` rồi mới khởi động ứng dụng.

### 3.2. Kiểm tra smoke test

```bash
# Kiểm tra readiness 3 service (phải trả HTTP 200)
curl --fail http://localhost:3001/ready
curl --fail http://localhost:3002/ready
curl --fail http://localhost:3003/ready

# Kiểm tra SPA, Docs offline và Mailpit UI
curl --fail http://localhost:5173/
curl --fail http://localhost:5173/docs/index.html
curl --fail http://localhost:8025/api/v1/info
```

Swagger UI từng service:

- Core: `http://localhost:3001/docs` (`/openapi.json`)
- Payment: `http://localhost:3002/docs` (`/openapi.json`)
- Notification: `http://localhost:3003/docs` (`/openapi.json`)
- Mailpit Inbox UI: `http://localhost:8025`

### 3.3. Chạy dev từng service ngoài Compose

```bash
docker compose up -d core-db payment-db notification-db mailpit
```

Sau khi nạp `.env` vào shell (hoặc dùng `node --env-file=.env`), chạy riêng:

- `npm run dev:core` (`3001`)
- `npm run dev:payment` (`3002`)
- `npm run dev:notification` (`3003`, gửi SMTP tới `localhost:1025`)
- `npm run dev:web` (`5173`)

### 3.4. Dừng và reset môi trường local

- Dừng giữ dữ liệu: `docker compose down`
- Reset hoàn toàn 3 DB local (chỉ dùng ở máy cá nhân): `docker compose down -v && docker compose up --build -d`
- Xem log realtime: `docker compose logs -f core-service payment-service notification-service`

---

## 4. Ghi nhận review `compose.yaml` và `.env.example` (TV5 → TV1)

Các điểm đã cập nhật nhỏ trong PR này để TV1 review:

1. **Map port SMTP local cho Mailpit (`127.0.0.1:1025:1025`):** Giúp `notification-service` khi chạy dev ngoài Compose (`SMTP_HOST=localhost`, `SMTP_PORT=1025`) kết nối được vào Mailpit.
2. **Bổ sung `depends_on: mailpit` (`service_healthy`) cho `notification-service`:** Đảm bảo Mailpit sẵn sàng trước khi Notification Service nhận request gửi mail.
3. **Khai báo biến URL nội bộ giữa các service trong `compose.yaml` và `.env.example`:** `PAYMENT_SERVICE_URL`, `NOTIFICATION_SERVICE_URL` cho `core-service`; `CORE_SERVICE_URL` cho `payment-service`.
4. **Quy ước rõ chỗ đặt biến credential liên service** (sẽ được từng module bổ sung Zod validation tại `RF-04` / `T5-02`, tuyệt đối không commit secret thật).
