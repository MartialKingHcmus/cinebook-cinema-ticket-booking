# Cinebook — Hệ thống đặt vé xem phim cho chuỗi rạp

Cinebook là hệ thống đặt vé xem phim cho chuỗi rạp tại Việt Nam, gồm một ứng dụng **React 19 SPA**, **ba dịch vụ Express 5** và **ba cơ sở dữ liệu PostgreSQL 17 độc lập**. Dự án đã hoàn thiện đầy đủ 5 luồng nghiệp vụ cốt lõi (thiết lập rạp/lịch chiếu, giữ ghế & đặt vé, phát hành vé QR & email, hủy vé & hoàn tiền/đối soát, soát vé & báo cáo), kèm kiểm thử tự động CI/CD và triển khai Cloud (**RC.6**).

- **Web Demo (Cloud):** https://cinebook-web.cinebook-hoang.workers.dev
- **Swagger UI & OpenAPI:** https://cinebook-web.cinebook-hoang.workers.dev/docs · https://cinebook-web.cinebook-hoang.workers.dev/openapi.json
- **Website tài liệu & quyết định kiến trúc:** [docs/README.md](docs/README.md) · [docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md](docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) · [docs/deploy/cloud-cd-runbook.md](docs/deploy/cloud-cd-runbook.md)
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

## Thành viên và phạm vi sở hữu

| Mã      | Thành viên                   | Back-end                                                                       | Front-end                                                   |
| ------- | ---------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **TV1** | Võ Minh Khoa _(Trưởng nhóm)_ | Core foundation, Auth/User/RBAC, Google OIDC, DB governance, tích hợp & CI/CD  | App shell, router root, shared UI, API client, auth/profile |
| **TV2** | Bùi Nhật Bảo                 | Cụm rạp, Rạp, Phòng, Ghế vật lý, Quy tắc giá, Combo                            | Quản trị rạp, sơ đồ ghế vật lý, giá, combo                  |
| **TV3** | Lê Hoàng Nam                 | Phim, Thể loại, Suất chiếu, Tìm kiếm & chống trùng lịch                        | Danh mục phim, chi tiết phim, lịch chiếu                    |
| **TV4** | Trương Lê Vũ Hoàng           | Giữ ghế, Checkout, Đặt vé, Vé QR, Check-in, Seat POV & WebSocket               | Sơ đồ ghế, đặt vé (Flux), tra cứu đơn, vé điện tử, soát vé  |
| **TV5** | Huỳnh Vĩnh An                | Payment Service, Notification Service, Core Reports, VNPAY Sandbox & hoàn tiền | Kết quả thanh toán, đối soát hoàn tiền, báo cáo             |

Chi tiết ownership và quy tắc sửa file chung nằm trong [docs/06](docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). Mỗi module giữ public entry riêng; không import sâu vào nội bộ module khác hoặc tự sửa migration đã merge.

## Kiến trúc và cấu trúc thư mục

```text
apps/web/                      React 19 SPA (Vite 7, Data Router, TanStack Query, Tailwind 4) — xem apps/web/README.md
services/core-service/         Express 5, Knex, OpenAPI, Core DB — xem services/core-service/README.md
services/payment-service/      Express 5, Knex, OpenAPI, Payment DB — xem services/payment-service/README.md
services/notification-service/ Express 5, Knex, OpenAPI, Notification DB — xem services/notification-service/README.md
packages/contracts/            Zod envelopes, SSR renderer, S2S client dùng chung — xem packages/contracts/README.md
infra/docker/                  Dockerfiles và cấu hình Nginx SPA fallback
infra/cloudflare-worker/       Reverse proxy cùng origin trên Cloudflare Workers
infra/postgres/governance/     Bootstrap, phân tách quyền & kiểm thử GOV.1/GOV.2 — xem infra/postgres/governance/README.md
e2e/                           Playwright specs mở rộng (responsive, catalog, showtime, booking/check-in)
scripts/verification/          Kịch bản kiểm chứng Compose 5-flow, CSR/SSR, bundle — xem scripts/verification/README.md
docs/                          Yêu cầu gốc, ADR, hợp đồng API, ERD, báo cáo hiệu năng & bảo mật — xem docs/README.md
docs-site/index.html           Trang tài liệu HTML offline sinh từ docs/**/*.md
.github/workflows/             CI (checks, GOV.1, GOV.2), Compose E2E, Deploy Cloud & GitHub Pages
```

- [apps/web/README.md](apps/web/README.md) · [packages/contracts/README.md](packages/contracts/README.md)
- [services/core-service/README.md](services/core-service/README.md) · [services/payment-service/README.md](services/payment-service/README.md) · [services/notification-service/README.md](services/notification-service/README.md)
- [infra/postgres/governance/README.md](infra/postgres/governance/README.md) · [scripts/verification/README.md](scripts/verification/README.md)

## Bắt đầu nhanh với Docker Compose

Yêu cầu **Node.js 22+**, **npm** và **Docker Compose**. Trên Windows PowerShell có thể dùng `npm.cmd` nếu execution policy chặn `npm.ps1`.

```bash
git clone https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking.git
cd cinebook-cinema-ticket-booking
npm ci
npm run seed:init
docker compose up --build -d
docker compose ps
```

### Nạp và đối soát dữ liệu demo đầy đủ

Khi Core và Payment hoàn tất migration (`/ready` đều trả HTTP `200`), chạy từ **thư mục gốc**:

```bash
npm run seed:run
npm run seed:check
```

- `npm run seed:init`: tạo file `.env` local với các khóa ngẫu nhiên riêng và cờ tính năng cần thiết (giữ nguyên nếu file đã tồn tại).
- `npm run seed:run`: nạp fixture Core `01–08` trên DB trắng, sau đó sinh lịch chiếu, ghế, đơn hàng, vé, combo và giao dịch `MOCK` trong Core và Payment (chỉ dành cho local Compose).
- `npm run seed:check`: chỉ đọc để đối soát báo cáo Manager.

Xem thêm [điều kiện chạy và cách kiểm tra demo](scripts/manager-demo.md). Không chạy lại seed riêng của Core sau khi đã mở rộng phòng chiếu.

### Cổng mặc định và điểm kiểm tra local

| Thành phần                                     | URL / Cổng local                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Web SPA                                        | `http://localhost:5173`                                                                         |
| Tài liệu HTML offline                          | `http://localhost:5173/docs/index.html`                                                         |
| Core / Payment / Notification API & Swagger UI | `http://localhost:3001/docs` · `:3002/docs` · `:3003/docs` _(OpenAPI JSON tại `/openapi.json`)_ |
| Health / Readiness                             | `GET /health` (process sống) · `GET /ready` (`200` khi DB sẵn sàng)                             |
| Mailpit Inbox (bắt email local)                | `http://localhost:8025`                                                                         |
| PostgreSQL 17 local (`127.0.0.1`)              | `5433` (`core_db`), `5434` (`payment_db`), `5435` (`notification_db`)                           |

- Xem log: `docker compose logs -f core-service payment-service notification-service`.
- Dừng hệ thống (giữ volume dữ liệu): `docker compose down`. Chỉ dùng `docker compose down -v` khi chủ động xóa sạch dữ liệu DB local.

### Tài khoản demo các vai trò

Các tài khoản demo chỉ được tạo khi `NODE_ENV=development` hoặc `test`. Mật khẩu dùng chung được đọc từ biến môi trường **`CORE_SEED_DEMO_PASSWORD`** trong `.env` local (dài `12–72` byte UTF-8; **không commit mật khẩu thật vào Git**):

| Vai trò      | Email demo             | Phạm vi truy cập                                                         |
| ------------ | ---------------------- | ------------------------------------------------------------------------ |
| **Admin**    | `admin@example.test`   | Toàn chuỗi rạp, quản lý user/role/cluster, catalog, booking, reports     |
| **Manager**  | `manager@example.test` | Quản lý lịch chiếu, đơn hàng và báo cáo trong cụm được phân công (`HCM`) |
| **Staff**    | `staff@example.test`   | Danh sách khán giả và soát vé QR trong cụm được phân công (`HCM`)        |
| **Customer** | `demo@example.test`    | Đặt vé, xem lịch sử cá nhân, hủy vé, liên kết Google (khi bật)           |

## Biến môi trường và tính năng tùy chọn

Sao chép và tùy chỉnh từ `.env.example` (chỉ chứa giá trị dev local; đổi toàn bộ khóa trước khi triển khai môi trường chia sẻ; không commit `.env`):

| Nhóm biến                                                                         | Mặc định                 | Ý nghĩa                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CORE_DB_POOL_MIN` / `CORE_DB_POOL_MAX`                                           | `0` / `10`               | Giới hạn pool PostgreSQL của Core (`max <= 50`, `min <= max`). Mặc định production giữ `0/10`.                                                                                                                                                         |
| `CINEBOOK_DEPLOYMENT_PROFILE`                                                     | _(tắt)_                  | Đặt `cloud-demo` để cho phép Mock Payment có kiểm soát khi `NODE_ENV=production` (giữ cookie `Secure`, TLS `verify-full`, Ed25519/HMAC; không bật chung VNPAY).                                                                                        |
| `GOOGLE_OIDC_ENABLED` / `GOOGLE_OIDC_LINK_ENABLED` / `GOOGLE_OIDC_SIGNUP_ENABLED` | `false`                  | Tích hợp đăng nhập, liên kết và opt-in tạo tài khoản khách hàng Google (`EXT-02`, [ADR-0003](docs/adr/0003-google-oidc-customer-signup-and-recovery.md)). Tạo tài khoản mới yêu cầu bật cả biến env và `oidc_policy_versions.signup_enabled` trong DB. |
| `ENABLE_CORE_VNPAY_CHECKOUT` / `PAYMENT_VNPAY_REFUND_MODE`                        | `false` / _(theo cờ cũ)_ | Thanh toán VNPAY Sandbox (`EXT-01`, [hướng dẫn local](docs/testing/vnpay-sandbox-local.md)) và 3 chế độ đối soát hoàn tiền: `AUTO`, `MANUAL`, `MANUAL_SIMULATED` ([ADR-0005](docs/adr/0005-manual-refund.md)).                                         |
| `EMAIL_TRANSPORT`                                                                 | `smtp`                   | Chọn `smtp` (Mailpit local / Brevo SMTP cổng `2525`) hoặc `brevo-https` (Brevo HTTPS API cho Render Free).                                                                                                                                             |
| `ENABLE_TV4_SEAT_AVAILABILITY_WS`                                                 | `false`                  | Cập nhật trạng thái ghế thời gian thực qua WebSocket (`EXT-04`).                                                                                                                                                                                       |

_(Nạp seed Core riêng biệt trên DB trắng không dùng `npm run seed:run` ở root: truyền tường minh `CORE_SEED_DEMO_PASSWORD` vào `docker compose exec -e "CORE_SEED_DEMO_PASSWORD=..." core-service npm run seed:run -w @cinebook/core-service`.)_

## Quy mô Migration cơ sở dữ liệu (`RC.6`)

| Cơ sở dữ liệu         | Số migration | Chi tiết & Quản trị                                                                                                                                                                                                                 |
| --------------------- | -----------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`core_db`**         |     **`25`** | Auth/RBAC, OIDC (`M1–M4`, CR-09), Rạp/Phòng/Ghế/Giá/Combo, Phim/Thể loại/Suất, Holds/Bookings/Tickets/Events, `DB-PERF-01`, `backdrop_url`, `refund_email_outbox`, `manual_refund` — [Core README](services/core-service/README.md) |
| **`payment_db`**      |      **`7`** | Giao dịch, sự kiện, hoàn tiền, hàng đợi webhook, `payment_provider`, VNPAY refund tracking, `manual_refund` — [Payment README](services/payment-service/README.md)                                                                  |
| **`notification_db`** |      **`8`** | Mẫu thư, hàng đợi mã hóa AES-256-GCM, attempts, retention metadata, index đến hạn và 7 mẫu email nghiệp vụ — [Notification README](services/notification-service/README.md)                                                         |

Xem thêm [docs/database/README.md](docs/database/README.md) và [chính sách quản trị DB & AI](docs/database/database-governance-and-security.md). Khi thay đổi API/DB, cập nhật contract, OpenAPI và test cùng PR.

## Chạy ứng dụng ngoài Compose

Khởi động riêng hạ tầng nền bằng `docker compose up -d core-db payment-db notification-db mailpit`, nạp biến môi trường từ `.env` (Node 22 hỗ trợ `--env-file=.env`), sau đó mở các terminal riêng:

```bash
npm run dev:web
npm run dev:core
npm run dev:payment
npm run dev:notification
```

Front-end chỉ nhận biến public `VITE_API_BASE_URL`; tuyệt đối không đưa secret vào biến `VITE_*`.

## Lệnh kiểm tra và CI/CD

```bash
npm run lint
npm run format:check
npm run test
npm run test:coverage
npm run build
npm run openapi:check
npm run docs:build
npm run docs:check
```

- Các bộ test tích hợp PostgreSQL dùng 3 URL test độc lập (`CORE_TEST_DATABASE_URL`, `PAYMENT_TEST_DATABASE_URL`, `NOTIFICATION_TEST_DATABASE_URL`) trỏ tới PostgreSQL 17 loopback với schema sạch; xem [hướng dẫn DB test](docs/database/test-infrastructure.md).
- **4 cổng CI tự động** trên mỗi PR và `push` (`main`/`develop`):
  1. `checks`: ESLint, Prettier, test + coverage (ngưỡng `≥ 60%` lines mỗi workspace), build, OpenAPI lint, `docs:check`, Compose smoke, `npm audit --audit-level=high`.
  2. `GOV.1 Mandatory PostgreSQL 17 Security Gate`.
  3. `GOV.2 Mandatory PostgreSQL 17 Credential Separation Gate` (`>= 31` tests).
  4. `Compose 5-Flow Playwright, SSR & CSR/SSR Verification` (`scripts/verification/playwright-mvp-e2e.mjs`).
- **CD tự động fail-closed (`.github/workflows/deploy-cloud.yml`):** chỉ triển khai khi `ENABLE_CLOUD_AUTO_DEPLOY=true`, SHA khớp `origin/main` mới nhất và cả `CI` lẫn `Compose E2E` đều `success`; backend Render phải deploy xong, khớp provenance SHA và `/ready` HTTP `200` trước khi deploy frontend Cloudflare Worker.

## Quy trình làm việc và Website tài liệu

- Đọc [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), [docs/README.md](docs/README.md), [docs/implementation-backlog.md](docs/implementation-backlog.md) và [docs/10](docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md) trước khi đóng góp.
- Quy ước nhánh từ `develop`: `feat/tv4-seat-hold`, `fix/tv3-showtime-filter`, `docs/team-api-contract`. Tiêu đề PR: `[TV4][BOOKING] Add seat hold`. Tối thiểu 1 reviewer khác tác giả; không merge khi CI đỏ.
- Chạy `npm run docs:build` để biên dịch đệ quy `docs/**/*.md` thành `docs-site/index.html` (offline) và triển khai GitHub Pages khi push lên `main`. Quyết định kiến trúc mới dùng [ADR template](docs/adr/0000-template.md).
