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
| `Payment → Core` (webhook)   | Gửi `PAYMENT_SUCCEEDED` / `PAYMENT_FAILED` theo MVP                 | **HMAC trên raw body** + `timestamp` + `eventId`                                                | Từ chối nếu quá 5 phút, unique `eventId` chống replay, constant-time compare, retry backoff hữu hạn  |
| `Core → Notification`        | Gửi email xác thực/reset (TV1) và email vé/QR sau `CONFIRMED` (TV4) | **Ed25519 Service Token** (`aud`, `scope`, `exp` ≤ 60 giây)                                     | `Idempotency-Key`, timeout hữu hạn, retry tách khỏi booking transaction (lỗi mail không rollback vé) |

- **Truy vết request (M06.2 — nền tảng tracing & safe logging; xác thực internal thật và HTTP client M06.5 còn chờ triển khai):**
  - **Shared runtime helper:** `@cinebook/contracts/request-context` (zero dependency, `AsyncLocalStorage` private; cung cấp `REQUEST_ID_HEADER`, `UNMATCHED_ROUTE`, `isValidRequestId`, `extractIncomingRequestId`, `getRequestId`, `createTraceHeaders`, `withRouteBase`, `resolveSafeRouteTemplate`, `createRequestIdMiddleware`, `createTrustedInternalRequestIdMiddleware`, `createSafeHttpSerializers`, `createServiceLoggerOptions`). Root export `@cinebook/contracts` giữ thuần M06.1 wire schemas.
  - **Trust boundary (`D1`):** Public routes, `/health`, `/ready` và caller chưa xác thực luôn sinh UUIDv4 mới (`randomUUID()`). Chỉ chấp nhận incoming `X-Request-Id` qua post-auth hook `createTrustedInternalRequestIdMiddleware` **sau khi caller internal đã được xác thực** (không tin riêng prefix `/internal/`). Lỗi xác thực luôn dùng ID local. Middleware xác thực internal thật (Ed25519 Service Token / API Key / HMAC) và shared HTTP client liên dịch vụ (M06.5) **chưa** được triển khai trong M06.2.
  - **Format & validation (`D2`, `D3`):** ID mới là UUIDv4. `createTrustedInternalRequestIdMiddleware` và `extractIncomingRequestId` mặc định **`allowLegacyFormat: false`** (chỉ chấp nhận UUIDv4/v7); định dạng legacy `req_...` ASCII 8–64 ký tự chỉ được bật opt-in rõ ràng tại nơi contract cho phép. Header lặp, ký tự điều khiển, dấu phẩy và giá trị sai đều bị từ chối. Trên public: ID không hợp lệ bị bỏ qua và sinh mới. Trên internal bắt buộc header: trả `400 INVALID_REQUEST` kèm `details: [{ path: 'headers.x-request-id', issue }]` và ID local. Không log hoặc echo raw untrusted ID.
  - **Đồng bộ & ranh giới logging an toàn (`D5`, F01/F02/F05):**
    - Đồng bộ `req.id`, response header `X-Request-Id` (`cors.exposedHeaders: ['X-Request-Id']`), response/error envelope, `AsyncLocalStorage` (`getRequestId()` / `createTraceHeaders()` cho M06.5), và Pino JSON (`mixin`).
    - **Lỗi (F01 / M06.3.2):** `safeSerializers.err` và `toSafeDiagnosticError` dùng chung một exact allowlist (`ALLOWED_DIAGNOSTIC_ERROR_NAMES`, `ALLOWED_DIAGNOSTIC_ERROR_TYPES`, `ALLOWED_DIAGNOSTIC_ERROR_CODES`) trong `@cinebook/contracts/request-context` — **không** dựa vào regex định dạng hay SQLSTATE pattern; tên/mã không nằm trong allowlist bị đưa về `type: 'Error'` hoặc loại bỏ; property lookup chống throwing getter; **không** ghi raw `err.message`, `err.stack`, `err.cause`, SQL hay phản hồi dịch vụ ngoài để tránh rò rỉ credentials, token hoặc PII.
    - **Route (F02):** Log HTTP chỉ ghi route template do server khai báo (`withRouteBase` + `req.route.path`, fallback `<unmatched>` cho route không khớp); **không** ghi raw URL path hay query string.
    - **Redaction (F05):** Pino redact các khóa nhạy cảm đã biết (credentials, cookies, API keys, signatures, hold/QR tokens, idempotency keys, `recipientName`, `actionUrl`, `payloadCiphertext` và các trường PII/camelCase/snake_case liên quan) tới tối đa **3 mức lồng nhau** như lớp phòng thủ chiều sâu. Redaction **không** khử PII tùy ý trong chuỗi tự do hay độ sâu bất kỳ; caller tuyệt đối không được truyền raw request/response body, bản ghi DB thô hoặc dữ liệu PII chưa cấu trúc vào logger.
- **Chuẩn hóa HTTP Error Foundation (M06.3 — Core, Payment, Notification; giữ nguyên legacy routers và chưa triển khai M06.4–M06.7):**
  - **Shared runtime helper:** `@cinebook/contracts/http-errors` (zero dependency ngoài Node/contracts) cung cấp lớp chuẩn `AppError(status, code, message, details)`, `CORE_SERVICE_5XX_CONTRACTS`, `DEFAULT_SERVICE_5XX_CONTRACTS`, `getService5xxContracts`, `sanitizeErrorDetails`, `normalizeHttpError`, `resolveCanonicalRequestId`, `toSafeDiagnosticError`, `buildErrorEnvelope`, `sendErrorResponse`, `createNotFoundHandler`, `createRateLimitExceededHandler` và `createErrorMiddleware`. Root export `@cinebook/contracts` giữ thuần M06.1 wire schemas.
  - **Tương thích ngược có kiểm soát (`D1`):** Chấp nhận canonical `AppError` (gắn Symbol nội bộ) và các lớp lỗi kế thừa đã biết (`isAppError === true` với `name === 'AppError'` hoặc `'CatalogHttpError'`). Lỗi không nhận diện hoặc gắn `isAppError: true` giả mạo / sai kiểu dữ liệu đều fail-closed về `500 INTERNAL_ERROR`. Các lớp lỗi legacy ở module nghiệp vụ (`tv2-http.js`, `pricing-http.js`, `catalog-http.js`, `seat-reservations/errors.js`) và `seat-reservations` router chưa mount được giữ nguyên.
  - **Ánh xạ và danh mục 5xx theo service (`D2`):** Chuẩn hóa JSON hỏng (`entity.parse.failed`) thành `400 INVALID_REQUEST` (`details: []`), payload vượt ngưỡng (`entity.too.large`) thành `413 PAYLOAD_TOO_LARGE` (`details: []`), generic untyped `4xx` hợp lệ thành `BAD_REQUEST` (không nhận JS runtime `SyntaxError`/`TypeError`/`ReferenceError`/`RangeError`), 404/429 qua shared handler (`NOT_FOUND` / `RATE_LIMITED`), và `/ready` lỗi kết nối DB qua `sendErrorResponse` + `toSafeDiagnosticError` (`503 SERVICE_UNAVAILABLE`). Lỗi `5xx` luôn ghi đè `message` công khai bằng chuỗi cố định, bỏ `details`, và chỉ mở `SERVICE_UNAVAILABLE`/`DEPENDENCY_UNAVAILABLE` (mặc định 3 service) cùng `PRICING_UNAVAILABLE` (`503`, riêng Core); mọi `5xx` ngoài danh mục hạ về `500 INTERNAL_ERROR`.
  - **Ranh giới bảo mật & HTTP (`D2`, `D3`, M06.3.2):** Mọi response lỗi hạ tầng (`/ready` 503, 404, 429, error middleware) đều gắn `Cache-Control: no-store`, đồng bộ `X-Request-Id` và `error.requestId`, và bỏ qua `details` khi `undefined` (bắt buộc dạng `{ path, issue }[]` với `INVALID_REQUEST`/`VALIDATION_ERROR`). Khi `res.headersSent === true`, error middleware ghi log chẩn đoán an toàn qua allowlist (kèm `headersSent: true`, `route` template) rồi chỉ chuyển tiếp một `Error('Request failed after headers sent')` đã khử sạch `stack`/`cause`/`code` cho Express `finalhandler` đóng kết nối an toàn trong mọi `NODE_ENV` (kể cả `production`), không ghi đè body/header.
  - **Lộ trình còn lại sau M06.3:** M06.4 đã triển khai ở phạm vi nền tảng cục bộ (chưa mở rộng sang M06.5–M06.7).
- **Chuẩn hóa Validation & Response Helpers (M06.4 — nền tảng dùng chung; migration các adapter TV2–TV5 thực hiện ở M06.7):**
  - **Shared runtime helpers:**
    - `@cinebook/contracts/http-validation`: cung cấp `DEFAULT_PAGE` (`1`), `DEFAULT_PAGE_SIZE` (`20`), `MAX_PAGE_SIZE` (`100`), snapshot mảng đóng băng `DEFAULT_LIST_VALUED_HEADERS` (`getDefaultListValuedHeaders()`, giữ Set nội bộ private), `uuidSchema`, `calendarDateSchema`, `isoUtcTimestampSchema`, `isValidCalendarDate`, `strictIntQuerySchema`, `createPaginationQuerySchema`, `createSortQuerySchema`, `zodIssuesToValidationDetails`, `parseParams`, `parseQuery`, `parseBody`, `parseHeaders`. Root `@cinebook/contracts` giữ thuần M06.1 wire schemas.
    - `@cinebook/contracts/http-responses`: cung cấp `buildPaginationMeta`, `sendSuccess` (từ chối `undefined`, giữ `null` hợp lệ, chặn status `204`/`205`), `sendPaginated` (kiểm safe-integer cho `page`/`pageSize`/`totalItems`/`totalPages`), `sendNoContent` (`204` không body) đồng bộ canonical `requestId` với `X-Request-Id` / `AsyncLocalStorage`, bảo vệ `res.headersSent`, không áp đặt `Cache-Control: no-store` lên response thành công có cache/ETag.
  - **Ranh giới hợp đồng & bảo mật (M06.4.1–M06.4.4):** Không ép lại `req.query` trên Express 5 (bảo toàn object `null`-prototype, từ chối missing/array/non-plain root ở `parseParams`/`parseQuery`/`parseBody`), fail-fast `TypeError`/`RangeError` khi factory config (`min`/`max`/`defaultValue`/`maxPageSize > 100`/`defaultSort`/`defaultOrder`) sai; không ép kiểu lỏng `parseInt`/`Number('')`; không clamp `pageSize > 100`; map `zodIssuesToValidationDetails` sang thông điệp tĩnh an toàn (chỉ giữ custom message qua `safeMessages`/`safeMessageKey` do developer kiểm soát) và áp dụng **provenance path resolution** fail-closed duyệt AST schema Zod v4 (`z.object` shape tĩnh, index mảng/tuple hợp lệ kiểu safe integer không âm được xác minh trên `input` trực tiếp chưa qua transform/`default`/`prefault`/`pipe`/`catch` hoặc `safePaths` tường minh) để mọi khóa lạ (`<unrecognized_field>`), dynamic record/map/catchall key kể cả số (`<dynamic_key>`), custom segment chuỗi/số chưa kiểm chứng, thiếu `input` ở caller standalone, vượt quá `Number.MAX_SAFE_INTEGER` hoặc ngoài biên mảng (`<invalid_field>`), query lặp lạ và duplicate unknown header (`headers.<unrecognized_header>`) đều được khử an toàn bất kể ký tự alphanumeric hay numeric; tích lũy đếm trùng lặp theo tên header chữ thường ở cả `req.rawHeaders` (ưu tiên cho Express) lẫn fallback plain-object (lưu ý: không thể tách ngược header đã bị reverse proxy/Node gộp trước khi tới tầng parser), chặn cả `listValuedHeaders` lẫn `allowDuplicateKeys` đối với các header singleton nhạy cảm (`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `host`, `origin`, `x-api-key`, `x-hold-token`, `idempotency-key`, `x-request-id`, `x-webhook-signature`, `x-webhook-event-id`, `x-webhook-timestamp`), và tuyệt đối không tự động tin incoming `X-Request-Id` qua `parseHeaders`.
  - **Tích hợp & lộ trình còn lại (M06.6–M06.7 còn chờ triển khai):** `/health` và `/ready` (nhánh `200`) trên Core, Payment, Notification đã dùng `sendSuccess`. Các adapter TV2 (`tv2-http.js`, `pricing-http.js`), TV3 (`catalog-http.js`) và TV4 (`seat-reservations/router.js`, `schemas.js`) giữ nguyên hành vi để tránh mass-refactor và sẽ chuyển đổi có kiểm soát ở **M06.7**.
    - **M06.5 (nền tảng S2S & internal auth cục bộ — chưa mount endpoint nghiệp vụ):**
      - `@cinebook/contracts/s2s-client`: shared HTTP client trên Node 22 `fetch` với một origin cố định (`redirect: 'error'`), deadline tổng `5000 ms` bao gồm đọc stream response, giới hạn body `1 MiB` (`reader.cancel()` + `releaseLock()`), phân biệt hủy `AbortSignal` từ caller với timeout, đúng **1 attempt** (zero retry tự động, giữ retry ở domain và đọc `Retry-After`), bảo vệ header nhạy cảm/`cookie`, chuẩn hóa lỗi upstream theo endpoint allowlist + message cục bộ (`DEPENDENCY_UNAVAILABLE` cho mã ngoài danh mục).
      - `core-service` (`s2s-env.js`, `service-auth.js`, `s2s-clients.js`): PKCS#8 Ed25519 signer (`kid` bắt buộc, `ttl <= 60s`), concrete `createHttpPaymentClient`, `createHttpPaymentFactsClient`, `createHttpNotificationClient`, và `createPaymentWebhookAuthMiddleware` (giữ HMAC `${timestamp}.${eventId}.${rawBody}`, `±300s`, dual-secret rotation, nhận `X-Request-Id` UUIDv4/v7 chỉ sau khi xác thực HMAC).
      - `payment-service` & `notification-service` (`s2s-env.js`, `service-auth.js`, `webhook-dispatcher.js`): SPKI `kid`-indexed public keyset (`jose`), `matchesApiKeyWithRotation`, endpoint allowlists, fail-closed `401`/`403` giữ `req.id` local và post-auth UUIDv4/v7 `X-Request-Id`. Việc mount `/internal/payment-events` (cùng bypass `express.json` cho raw body), `/internal/payments/*` và `/internal/notifications/*` chờ `M06.6` / `M06.7` và các PR provider TV5/TV1 Auth.
    - `M06.6`: Service lifecycle.
    - `M06.7`: Adapter audit và guarded route mounting.
- **Giám sát sức khỏe:**
  - `GET /health`: xác nhận process còn sống (liveness).
  - `GET /ready`: chỉ trả `200` khi kết nối được PostgreSQL của đúng service đó (readiness); khi lỗi DB trả `503 SERVICE_UNAVAILABLE` kèm `Cache-Control: no-store`.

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

## 5. Góc nhìn tổng quan và triển khai (TV1 bổ sung, Proposed)

Sơ đồ §1 là SOA topology hiện có; dưới đây chỉ thêm góc nhìn actor/module/deployment. Contract Auth ở [TV1 Auth](../api-contracts/tv1-auth-api.md), quyền theo endpoint ở [registry](../api-contracts/endpoint-registry.md), ERD ở [system-erd-and-order](../database/system-erd-and-order.md). Sơ đồ là thiết kế, chưa chứng minh Compose đã chạy.

```mermaid
flowchart LR
  Guest[Guest/Customer] --> Browser[React SPA]
  Staff[Staff/Manager/Admin] --> Browser
  Browser --> Core[Core REST API]
  Core --> Pay[Payment Service]
  Pay --> Core
  Core --> Notif[Notification Service]
  Notif --> Mail[Mailpit demo SMTP]
  Manager[Manager report] --> Browser
```

```mermaid
flowchart TB
  subgraph Core[Core Service + core_db]
    Auth[TV1 Auth/User/RBAC]
    Cinema[TV2 Cinema/Seat/Pricing/Combo]
    Movie[TV3 Movie/Showtime/Search]
    Booking[TV4 Hold/Booking/Ticket]
    Reports[TV5 Reports module]
    Auth --> Cinema
    Auth --> Movie
    Auth --> Booking
    Auth --> Reports
    Cinema --> Booking
    Movie --> Booking
    Booking --> Reports
  end
  Booking -- REST/API key --> Payment[TV5 Payment + payment_db]
  Payment -- signed webhook --> Booking
  Booking -- REST/service token --> Notification[TV5 Notification + notification_db]
  Auth -- verification/reset email --> Notification
  Reports -- facts batch/service token --> Payment
```

Các mũi tên giữa module **trong Core** là gọi function/repository nội bộ trong cùng process/transaction khi cần, không phải HTTP hay truy cập DB chéo. `compose.yaml` hiện có 8 container: web, 3 service, 3 PostgreSQL và Mailpit. Port Payment/Notification hiện được publish cho **demo/local**; khi deploy cần gateway/reverse proxy chỉ cho SPA gọi Core và hạn chế `/internal` vào mạng riêng. Không suy từ sơ đồ rằng cloud đã triển khai.

```mermaid
flowchart LR
  Internet --> ReverseProxy[Web/Nginx + HTTPS]
  ReverseProxy --> SPA[Static React SPA]
  SPA --> Core[Core API 3001]
  Core --> CDB[(core_db)]
  Core --> Payment[Payment API 3002]
  Payment --> PDB[(payment_db)]
  Payment --> Core
  Core --> Notification[Notification API 3003]
  Notification --> NDB[(notification_db)]
  Notification --> SMTP[Mailpit local / SMTP deploy]
```

## 6. Sequence các luồng chính (thiết kế, chờ owner review)

**Đăng ký/xác thực email — TV1↔TV5:**

Trong MVP TV1 chọn nhân sự tự đăng ký/xác thực email như customer, sau đó admin gán role và cluster theo [TV1 Auth Draft](../api-contracts/tv1-auth-api.md). Không phát sinh email kích hoạt riêng; TV5 vẫn cần review payload `VERIFY_EMAIL`/`PASSWORD_RESET` trước khi contract email được Accepted.

```mermaid
sequenceDiagram
  participant U as Browser
  participant C as Core/TV1
  participant DB as core_db
  participant N as Notification/TV5
  U->>C: POST /auth/register
  C->>DB: TX tạo user PENDING + token hash
  DB-->>C: commit
  C->>N: POST /internal/notifications/email (service token, idempotency)
  N-->>C: 202 QUEUED
  C-->>U: 201 PENDING_VERIFICATION
  U->>C: POST /auth/verify-email (one-time token)
  C->>DB: TX khóa token, mark used, user ACTIVE
  DB-->>C: commit
  C-->>U: 200 ACTIVE
```

**Đăng nhập/refresh — TV1:**

```mermaid
sequenceDiagram
  participant U as Browser/AuthProvider
  participant C as Core/TV1
  participant DB as core_db
  U->>C: POST /auth/login email/password
  C->>DB: kiểm bcrypt + ACTIVE; tạo family/hash refresh
  DB-->>C: commit
  C-->>U: access JWT 15m + HttpOnly refresh cookie
  Note over U: access chỉ trong memory
  U->>C: POST /auth/refresh cookie + Origin
  C->>DB: TX lock family/token; rotate hoặc revoke family nếu reuse
  DB-->>C: commit
  C-->>U: JWT mới + cookie mới (hoặc 401)
```

**Guest/customer checkout — TV2/TV3/TV4/TV5:**

```mermaid
sequenceDiagram
  participant U as Browser
  participant C as Core/TV4
  participant DB as core_db
  participant P as Payment/TV5
  U->>C: POST seat-holds (Idempotency-Key)
  C->>DB: TX lock showtime, seats by ID, then replaced hold if any; hold 7m
  DB-->>C: commit
  C-->>U: holdId/expiresAt
  U->>C: POST bookings (acceptedTotalVnd)
  C->>DB: tính lại giá TV2 và suất TV3
  alt giá thay đổi
    C-->>U: 409 PRICE_CHANGED, chưa tạo payment
  else giá khớp
    C->>DB: TX convert hold + booking PENDING + snapshot
    DB-->>C: commit
    C->>P: POST /internal/payments API key + same idempotency key
    P-->>C: paymentId/paymentUrl
    C-->>U: PENDING_PAYMENT + paymentUrl
  end
```

**Webhook/vé/email — transaction boundary không bao qua network:**

```mermaid
sequenceDiagram
  participant P as Payment/TV5
  participant C as Core/TV4
  participant DB as core_db
  participant N as Notification/TV5
  P->>C: HMAC raw body + timestamp + eventId
  C->>C: verify HMAC/clock/id
  C->>DB: TX lock seats by ID, hold, booking, tickets if needed; unique eventId
  alt hold còn hạn, amount/ID khớp
    C->>DB: CONFIRMED + BOOKED + vé QR một lần
  else hold hết hoặc ghế bị chiếm
    C->>DB: EXPIRED + refund PENDING; không cấp vé
  end
  DB-->>C: commit
  C-->>P: 200 ack (hoặc 5xx để retry khi DB rollback)
  opt CONFIRMED
    C->>N: email vé sau commit, service token + idempotency
    N-->>C: 202 QUEUED; lỗi mail không rollback vé
  end
```

**Hủy/hoàn tiền và check-in — TV4↔TV5:**

```mermaid
sequenceDiagram
  participant U as Browser/Staff
  participant C as Core/TV4
  participant DB as core_db
  participant P as Payment/TV5
  U->>C: POST booking cancel trước startAt-2h
  C->>DB: TX check ticket/check-in; refund PENDING
  DB-->>C: commit; giữ vé/ghế
  C->>P: POST refund API key + idempotency
  alt refund xác nhận thành công
    P-->>C: refundId + data.status REFUNDED
    C->>DB: TX CANCELLED, hủy vé, mở ghế CAS
  else refund timeout/lỗi
    P-->>C: timeout/error
    C->>DB: giữ CONFIRMED, vé và ghế; retry/đối soát
  end
  U->>C: POST /staff/check-ins QR
  C->>DB: TX lock booking/ticket; cluster+time+status; CAS VALID→CHECKED_IN
  DB-->>C: commit hoặc 409 lần quét lặp
```

Mỗi sequence chỉ mô tả boundary và bất biến. Branch chi tiết webhook trễ, mismatch, refund retry và notification retry thuộc [TV4–TV5 contract](../api-contracts/tv4-tv5-booking-payment-notification.md), chưa có E2E.

## 7. Smoke test cần TV1 chạy khi có Docker

Chạy trong **checkout thử nghiệm riêng** với `.env` demo riêng; không đè `.env` hoặc volume đang dùng. Dùng project name `cinebook_tv1_smoke` để Compose tạo network/volume riêng. Các lệnh dưới kiểm topology skeleton, chưa chứng minh chức năng nghiệp vụ nếu migration/seed của owner chưa có.

```powershell
Copy-Item .env.example .env # chỉ trong checkout thử nghiệm mới, chưa có .env
docker compose -p cinebook_tv1_smoke config
docker compose -p cinebook_tv1_smoke up --build -d
docker compose -p cinebook_tv1_smoke ps
Invoke-WebRequest http://localhost:3001/health
Invoke-WebRequest http://localhost:3001/ready
Invoke-WebRequest http://localhost:3002/health
Invoke-WebRequest http://localhost:3002/ready
Invoke-WebRequest http://localhost:3003/health
Invoke-WebRequest http://localhost:3003/ready
Invoke-WebRequest http://localhost:5173/
Invoke-WebRequest http://localhost:5173/docs/index.html
docker compose -p cinebook_tv1_smoke logs --no-color core-service payment-service notification-service
docker compose -p cinebook_tv1_smoke down # giữ volume để còn kiểm tra nếu lỗi
```

Topology hiện tại kỳ vọng **8 container** theo `compose.yaml`; nếu config đổi, dùng `docker compose ps` làm nguồn sự thật. Sau khi owner có migration/seed, chạy `npm run migrate:latest` và `npm run seed:run` trong đúng service/database của project thử nghiệm, kiểm số bảng/FK và seed idempotent; lưu log làm minh chứng. Trước khi merge cần smoke cả CI Linux; lệnh ở trên chưa được chạy tại máy TV1 vì Docker chưa có trong PATH.
