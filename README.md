# Cinebook — Hệ thống đặt vé xem phim cho chuỗi rạp

Cinebook là hệ thống đặt vé xem phim cho chuỗi rạp tại Việt Nam, gồm một ứng dụng **React 19 SPA**, **ba dịch vụ Express 5** và **ba cơ sở dữ liệu PostgreSQL 17 độc lập**. Hệ thống phục vụ đầy đủ 5 luồng nghiệp vụ cốt lõi: thiết lập rạp/lịch chiếu, giữ ghế & đặt vé, phát hành vé QR & gửi email, hủy vé & hoàn tiền/đối soát, soát vé & báo cáo (**RC.6**).

- **Web Demo (Cloud):** https://cinebook-web.cinebook-hoang.workers.dev
- **Swagger UI & OpenAPI:** https://cinebook-web.cinebook-hoang.workers.dev/docs · https://cinebook-web.cinebook-hoang.workers.dev/openapi.json
- **Kho mã nguồn:** https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking

## Bản triển khai Cloud (`RC.6`)

| Thành phần                    | URL / Nền tảng                                                                                                      | Vai trò                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Web SPA + Reverse Proxy**   | https://cinebook-web.cinebook-hoang.workers.dev (Cloudflare Worker)                                                 | Phục vụ React SPA và proxy cùng origin `/api/*`, `/ws/*`, `/share/movies/*`, `/docs`, `/openapi.json`    |
| **Swagger UI / OpenAPI JSON** | https://cinebook-web.cinebook-hoang.workers.dev/docs · https://cinebook-web.cinebook-hoang.workers.dev/openapi.json | Đặc tả OpenAPI 3.1 sinh tự động từ Zod                                                                   |
| **Core Service**              | https://cinebook-core.onrender.com (Render Free)                                                                    | Auth/RBAC, Catalog, Showtimes, Holds, Bookings, Tickets, Check-in, Reports, SSR `/share/movies/:movieId` |
| **Payment Service**           | https://cinebook-payment.onrender.com (Render Free)                                                                 | Giao dịch, Mock Payment (`cloud-demo`), VNPAY Sandbox, hoàn tiền & đối soát, Webhook HMAC                |
| **Notification Service**      | https://cinebook-notification.onrender.com (Render Free)                                                            | Hàng đợi email mã hóa AES-256-GCM, 7 mẫu thư kèm QR PNG & PDF vé                                         |
| **3 Database PostgreSQL 17**  | Neon (`singapore`, TLS `verify-full`)                                                                               | `core_db`, `payment_db`, `notification_db` tách biệt hoàn toàn                                           |

## Tính năng chính

- **Khách hàng & Khách vãng lai:**
  - Duyệt danh sách phim, tìm kiếm/gợi ý theo tên, lọc theo thể loại và tra cứu lịch chiếu theo rạp, ngày và định dạng (`2D`, `3D`, `IMAX`).
  - Chọn ghế trực quan trên sơ đồ theo suất chiếu (hỗ trợ góc nhìn POV ghế, chống ghế mồ côi, giữ ghế có thời hạn và tùy chọn cập nhật thời gian thực qua WebSocket).
  - Chọn combo bắp nước, tính giá chính xác phía máy chủ và thanh toán qua **Mock Payment** hoặc **VNPAY Sandbox**.
  - Nhận vé điện tử kèm mã QR (QR PNG và PDF qua email), tra cứu đơn hàng, gửi lại email vé, yêu cầu hủy vé và hoàn tiền.
  - Đăng ký, xác thực email, đặt lại mật khẩu, đổi mật khẩu và đăng nhập/liên kết tài khoản **Google OIDC**.
  - Trang chia sẻ phim render phía máy chủ (SSR) tại `/share/movies/:movieId`.
- **Quản trị viên (Admin):**
  - Quản lý người dùng, vai trò và phân công cụm rạp.
  - Quản lý cụm rạp, rạp, phòng chiếu, sơ đồ ghế vật lý, quy tắc giá và combo.
  - Quản lý danh mục phim và thể loại (có ràng buộc bảo vệ khi đã phát sinh lịch chiếu).
  - Quản lý đơn hàng toàn chuỗi, đối soát hoàn tiền thủ công và xem báo cáo tổng hợp.
- **Quản lý cụm rạp (Manager):**
  - Tạo, chỉnh sửa và mở bán suất chiếu trong cụm được phân công (tự động chống trùng lịch phòng kèm buffer 15 phút bằng chỉ mục GiST).
  - Tra cứu đơn hàng và theo dõi báo cáo doanh thu, lượng vé bán và tỷ lệ lấp đầy theo phim, rạp và ngày.
- **Nhân viên soát vé (Staff):**
  - Xem danh sách khán giả theo suất chiếu, quét/xác minh mã QR vé và thực hiện soát vé chống dùng lại.
- **Nền tảng kỹ thuật & bảo mật:**
  - Kiến trúc 3 dịch vụ và 3 cơ sở dữ liệu độc lập, không khóa ngoại xuyên database.
  - Xác thực bằng JWT ký **Ed25519**, refresh token trong cookie `HttpOnly`, phân quyền RBAC kết hợp phạm vi cụm rạp (`clusterIdsByRole`).
  - Giao tiếp nội bộ bảo vệ bằng API key/Ed25519 S2S, webhook ký **HMAC**, khóa chống trùng lặp (`Idempotency-Key`).
  - Payload hàng đợi email mã hóa **AES-256-GCM** kèm chính sách lưu giữ và che PII.
  - Đặc tả **OpenAPI 3.1** sinh tự động từ Zod schema tại `/openapi.json` và giao diện Swagger UI tại `/docs`.

## Thành viên và phần đảm nhận

| Mã      | Thành viên                   | Back-end                                                                       | Front-end                                                   |
| ------- | ---------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **TV1** | Võ Minh Khoa _(Trưởng nhóm)_ | Core foundation, Auth/User/RBAC, Google OIDC, DB governance, tích hợp & CI/CD  | App shell, router root, shared UI, API client, auth/profile |
| **TV2** | Bùi Nhật Bảo                 | Cụm rạp, Rạp, Phòng, Ghế vật lý, Quy tắc giá, Combo                            | Quản trị rạp, sơ đồ ghế vật lý, giá, combo                  |
| **TV3** | Lê Hoàng Nam                 | Phim, Thể loại, Suất chiếu, Tìm kiếm & chống trùng lịch                        | Danh mục phim, chi tiết phim, lịch chiếu                    |
| **TV4** | Trương Lê Vũ Hoàng           | Giữ ghế, Checkout, Đặt vé, Vé QR, Check-in, Seat POV & WebSocket               | Sơ đồ ghế, đặt vé (Flux), tra cứu đơn, vé điện tử, soát vé  |
| **TV5** | Huỳnh Vĩnh An                | Payment Service, Notification Service, Core Reports, VNPAY Sandbox & hoàn tiền | Kết quả thanh toán, đối soát hoàn tiền, báo cáo             |

## Cấu trúc dự án

```text
apps/web/                      React 19 SPA (Vite 7, Data Router, TanStack Query, Tailwind 4)
services/core-service/         Express 5, Knex, OpenAPI, Core DB (25 migrations)
services/payment-service/      Express 5, Knex, OpenAPI, Payment DB (7 migrations)
services/notification-service/ Express 5, Knex, OpenAPI, Notification DB (8 migrations)
packages/contracts/            Zod envelopes, SSR renderer, S2S client dùng chung
infra/docker/                  Dockerfiles và cấu hình Nginx SPA fallback
infra/cloudflare-worker/       Reverse proxy cùng origin trên Cloudflare Workers
infra/postgres/governance/     Bootstrap, phân tách quyền & kiểm thử GOV.1/GOV.2
e2e/                           Playwright specs mở rộng (responsive, catalog, showtime, booking/check-in)
scripts/verification/          Kịch bản kiểm chứng Compose 5-flow, CSR/SSR, backup/restore
docs/                          Đặc tả API, thiết kế CSDL, ADR, runbook triển khai và báo cáo
.github/workflows/             Pipeline kiểm tra tự động CI/CD (checks, GOV.1, GOV.2, Compose E2E, Deploy)
```

Tài liệu chi tiết từng thành phần:

- [apps/web/README.md](apps/web/README.md) · [packages/contracts/README.md](packages/contracts/README.md)
- [services/core-service/README.md](services/core-service/README.md) · [services/payment-service/README.md](services/payment-service/README.md) · [services/notification-service/README.md](services/notification-service/README.md)
- [infra/postgres/governance/README.md](infra/postgres/governance/README.md) · [scripts/verification/README.md](scripts/verification/README.md) · [docs/README.md](docs/README.md)

## Hướng dẫn cài đặt và chạy hệ thống

### 1. Chạy nhanh bằng Docker Compose

Yêu cầu **Node.js 22+**, **npm** và **Docker Compose**. Trên Windows PowerShell có thể dùng `npm.cmd` nếu execution policy chặn `npm.ps1`.

```bash
git clone --branch develop https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking.git
cd cinebook-cinema-ticket-booking
npm ci
npm run seed:init
```

Để thử **Mock Payment** trên máy cá nhân, đặt `ENABLE_CORE_MOCK_PAYMENT_PROXY=true` và `ENABLE_PAYMENT_DEMO_MODE=true` trong `.env` trước khi khởi động. [Script tạo cấu hình](scripts/generate-local-env.mjs) mặc định tắt cả hai, tạo riêng `PAYMENT_DEMO_GRANT_SECRET` và bật các điều kiện cần là `ENABLE_TV4_BOOKINGS` và `ENABLE_PAYMENT_INTERNAL_API`. Giữ khóa trong môi trường server. Các giao dịch mẫu do seed tạo không chứng minh luồng thanh toán đang bật.

```bash
docker compose up --build -d
docker compose ps -a
```

Chờ `db-governed-init` kết thúc với mã `0`, các dịch vụ chạy thường trực báo `healthy` và cả ba API trả `200` tại `/ready`. Nếu khởi tạo lỗi, xem [hướng dẫn database](docs/database/README.md) trước khi tiếp tục.

Chỉ trên **database demo riêng mới khởi tạo**, tạm dừng đặt vé và chạy từ gốc repository:

```bash
npm run seed:run
npm run seed:check
```

- `npm run seed:init`: tạo file `.env` local với các khóa ngẫu nhiên riêng và cờ tính năng cần thiết (giữ nguyên nếu file đã tồn tại).
- `npm run seed:run`: nạp fixture Core `01–08` trên DB trắng, sau đó sinh lịch chiếu, ghế, đơn hàng, vé, combo và giao dịch `MOCK` trong Core và Payment (chỉ dành cho local Compose).
- `npm run seed:check`: chỉ đọc để đối soát báo cáo Manager.

Xem thêm [hướng dẫn dữ liệu demo](scripts/manager-demo.md). Không chạy lại seed riêng của Core sau khi đã mở rộng phòng chiếu.

### 2. Cổng mặc định local

| Thành phần                                     | URL / Cổng local                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Web SPA                                        | `http://localhost:5173`                                                                         |
| Core / Payment / Notification API & Swagger UI | `http://localhost:3001/docs` · `:3002/docs` · `:3003/docs` _(OpenAPI JSON tại `/openapi.json`)_ |
| Health / Readiness                             | `GET /health` (process sống) · `GET /ready` (`200` khi DB sẵn sàng)                             |
| Mailpit Inbox (bắt email local)                | `http://localhost:8025`                                                                         |
| PostgreSQL 17 local (`127.0.0.1`)              | `5433` (`core_db`), `5434` (`payment_db`), `5435` (`notification_db`)                           |

- Xem log: `docker compose logs -f core-service payment-service notification-service`.
- Dừng hệ thống (giữ volume dữ liệu): `docker compose down`. Chỉ dùng `docker compose down -v` khi chủ động xóa sạch dữ liệu DB local.

### 3. Tài khoản demo các vai trò

Các tài khoản demo chỉ được tạo khi `NODE_ENV=development` hoặc `test`. Mật khẩu dùng chung được đọc từ biến môi trường **`CORE_SEED_DEMO_PASSWORD`** trong `.env` local (dài `12–72` byte UTF-8; không commit mật khẩu thật vào Git):

| Vai trò      | Email demo             | Phạm vi truy cập                                                         |
| ------------ | ---------------------- | ------------------------------------------------------------------------ |
| **Admin**    | `admin@example.test`   | Toàn chuỗi rạp, quản lý user/role/cluster, catalog, booking, reports     |
| **Manager**  | `manager@example.test` | Quản lý lịch chiếu, đơn hàng và báo cáo trong cụm được phân công (`HCM`) |
| **Staff**    | `staff@example.test`   | Danh sách khán giả và soát vé QR trong cụm được phân công (`HCM`)        |
| **Customer** | `demo@example.test`    | Đặt vé, xem lịch sử cá nhân, hủy vé, liên kết Google (khi bật)           |

### 4. Biến môi trường và tính năng tùy chọn

Dùng `npm run seed:init` cho lần cài local đầu tiên. Nếu đã có `.env`, đối chiếu với `.env.example` và [điều kiện demo](scripts/manager-demo.md). Không thay khóa của hệ thống đã có dữ liệu, không commit `.env`.

| Nhóm biến                                                                         | Mặc định          | Ý nghĩa                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CORE_DB_POOL_MIN` / `CORE_DB_POOL_MAX`                                           | `0` / `10`        | Giới hạn pool PostgreSQL của Core (`max <= 50`, `min <= max`). Mặc định production giữ `0/10`.                                                                                                                                                                                     |
| `CINEBOOK_DEPLOYMENT_PROFILE`                                                     | _(tắt)_           | `cloud-demo` cho phép dùng Mock Payment và VNPAY Sandbox cùng lúc nếu từng bên có đủ cờ và khóa hợp lệ. Chọn profile không tự bật các phương thức thanh toán.                                                                                                                      |
| `GOOGLE_OIDC_ENABLED` / `GOOGLE_OIDC_LINK_ENABLED` / `GOOGLE_OIDC_SIGNUP_ENABLED` | `false`           | Tích hợp đăng nhập, liên kết và opt-in tạo tài khoản khách hàng Google (`EXT-02`, [ADR-0003](docs/adr/0003-google-oidc-customer-signup-and-recovery.md)). Tạo tài khoản mới yêu cầu bật cả biến env và `oidc_policy_versions.signup_enabled` trong DB.                             |
| `ENABLE_CORE_VNPAY_CHECKOUT` / `ENABLE_PAYMENT_VNPAY`                             | `false` / `false` | Hai cờ riêng cho checkout tại Core và VNPAY Sandbox tại Payment. Xem [hướng dẫn local](docs/testing/vnpay-sandbox-local.md).                                                                                                                                                       |
| `PAYMENT_VNPAY_REFUND_MODE`                                                       | _(trống)_         | Chỉ đặt khi bật VNPAY Sandbox. Giá trị tường minh ưu tiên hơn `ENABLE_PAYMENT_VNPAY_REFUND`. Khi để trống, cờ này mặc định `false`, nên hoàn tự động tắt. Xem [điều kiện từng chế độ](services/payment-service/README.md) và [ADR-0005](docs/adr/0005-manual-refund.md) (Pending). |
| `EMAIL_TRANSPORT`                                                                 | `smtp`            | Chọn `smtp` (Mailpit local / Brevo SMTP cổng `2525`) hoặc `brevo-https` (Brevo HTTPS API cho Render Free).                                                                                                                                                                         |
| `ENABLE_TV4_SEAT_AVAILABILITY_WS`                                                 | `false`           | Cập nhật trạng thái ghế thời gian thực qua WebSocket (`EXT-04`).                                                                                                                                                                                                                   |

Để nạp riêng fixture Core thay vì tạo bộ dữ liệu Manager, chọn [quy trình seed qua Compose](docs/database/README.md) ngay từ đầu. Không chạy cả hai quy trình trên cùng DB.

### 5. Quy mô Migration cơ sở dữ liệu (`RC.6`)

| Cơ sở dữ liệu         | Số migration | Thành phần chính                                                                                                                                                                                                                    |
| --------------------- | -----------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`core_db`**         |     **`25`** | Auth/RBAC, OIDC (`M1–M4`, CR-09), Rạp/Phòng/Ghế/Giá/Combo, Phim/Thể loại/Suất, Holds/Bookings/Tickets/Events, `DB-PERF-01`, `backdrop_url`, `refund_email_outbox`, `manual_refund` — [Core README](services/core-service/README.md) |
| **`payment_db`**      |      **`7`** | Giao dịch, sự kiện, hoàn tiền, hàng đợi webhook, `payment_provider`, VNPAY refund tracking, `manual_refund` — [Payment README](services/payment-service/README.md)                                                                  |
| **`notification_db`** |      **`8`** | Mẫu thư, hàng đợi mã hóa AES-256-GCM, attempts, retention metadata, index đến hạn và 7 mẫu email nghiệp vụ — [Notification README](services/notification-service/README.md)                                                         |

Xem thêm [docs/database/README.md](docs/database/README.md) và [database-governance-and-security.md](docs/database/database-governance-and-security.md).

### 6. Chạy Node trên máy, PostgreSQL và Mailpit trong Compose

Dùng cách này khi phát triển từng service. Chọn một cách chạy ứng dụng để tránh trùng cổng và worker. Từ gốc repository, chạy `npm ci` và `npm run seed:init` như mục 1. Với DB local mới, khởi tạo quyền và schema trước khi chạy Node:

```bash
docker compose up -d --wait core-db payment-db notification-db mailpit
docker compose run --rm --build --no-deps db-governed-init
```

Chỉ tiếp tục khi init trả mã `0`. Trên máy host, cấu hình riêng cho từng service theo [Core](services/core-service/README.md), [Payment](services/payment-service/README.md) và [Notification](services/notification-service/README.md). Dùng URL runtime trỏ tới `127.0.0.1` và cổng ở mục 2, SMTP local tại `127.0.0.1:1025`. Kiểm tra các URL gọi giữa service cũng trỏ tới cổng host. Tên DNS như `core-db` và `mailpit` chỉ dùng trong mạng Compose.

Mở bốn terminal tại gốc repo. Nạp biến môi trường của đúng service vào từng phiên trước khi chạy lệnh tương ứng. Không truyền biến quản trị hay migrator cho tiến trình ứng dụng.

```bash
npm run dev:web
npm run dev:core
npm run dev:payment
npm run dev:notification
```

Web đọc `VITE_API_BASE_URL`, `VITE_SEAT_AVAILABILITY_WS_ENABLED` và `VITE_WS_BASE_URL`. Xem [cấu hình Web](apps/web/README.md) để chọn địa chỉ API và WebSocket theo môi trường.

### 7. Lệnh kiểm thử và build

```bash
npm run lint
npm run format:check
npm run test
npm run test:coverage
npm run build
npm run openapi:check
```

- Các bộ test tích hợp PostgreSQL dùng 3 URL test độc lập (`CORE_TEST_DATABASE_URL`, `PAYMENT_TEST_DATABASE_URL`, `NOTIFICATION_TEST_DATABASE_URL`) trỏ tới PostgreSQL 17 loopback với schema sạch; xem [hướng dẫn DB test](docs/database/test-infrastructure.md).
- Kiểm thử tự động trên CI gồm: `checks` (ESLint, Prettier, test + coverage `≥ 60%` lines mỗi workspace, build, OpenAPI lint, Compose smoke, `npm audit --audit-level=high`), `GOV.1` (bảo mật PostgreSQL 17), `GOV.2` (phân tách quyền & credential) và `Compose 5-Flow Playwright, SSR & CSR/SSR Verification`.
