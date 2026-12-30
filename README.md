# Cinebook – Cinema Ticket Booking System

Cinebook là hệ thống đặt vé xem phim gồm React SPA, ba dịch vụ Express 5 và ba cơ sở dữ liệu PostgreSQL 17. [Core](services/core-service/README.md) quản lý [tài khoản và phân quyền](services/core-service/src/modules/auth/README.md), danh mục, lịch chiếu, giữ ghế, đặt vé và soát vé. Payment xử lý thanh toán và hoàn tiền. Notification gửi email nghiệp vụ. Xem [quyết định kiến trúc](docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [hướng dẫn vận hành cloud](docs/deploy/cloud-cd-runbook.md).

## Thành viên và ownership

| TV  | Thành viên                 | Back-end                                                | Front-end                                                  |
| --- | -------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| TV1 | Võ Minh Khoa (trưởng nhóm) | Core foundation, Auth, User, RBAC; điều phối/hỗ trợ TV4 | App shell, router root, shared UI/API client, auth/profile |
| TV2 | Bùi Nhật Bảo               | Cinema, Room, Seat, Pricing, Combo                      | Rạp, ghế vật lý, giá, combo                                |
| TV3 | Lê Hoàng Nam               | Movie, Genre, Showtime, Search                          | Phim, lịch chiếu                                           |
| TV4 | Trương Lê Vũ Hoàng         | Seat Reservation, Booking, Ticket, Check-in             | Đặt vé, tra cứu, vé, check-in                              |
| TV5 | Huỳnh Vĩnh An              | Payment Service, Notification Service, Core Reports     | Kết quả thanh toán, báo cáo                                |

Chi tiết owner và quy tắc file chung ở [docs/06](docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). Mỗi feature giữ public entry riêng; TV1 ghép vào root route/Core bootstrap sau review. Không import sâu vào module khác hoặc tự sửa migration đã merge.

Các giá trị màu/font hiện trong `apps/web/src/styles/index.css` là token khởi đầu để thống nhất skeleton; TV1 và nhóm cần review, chốt ở PR token/style đầu tiên theo docs/08 trước khi mở rộng UI.

## Cấu trúc

```text
apps/web/                 React 19, Vite, React Router Data Router, TanStack Query, Tailwind 4
services/core-service/    Express, Knex, OpenAPI, Core DB
services/payment-service/ Express, Knex, OpenAPI, Payment DB
services/notification-service/ Express, Knex, OpenAPI, Notification DB
packages/contracts/       Zod schemas dùng chung đã được duyệt
infra/docker/             Dockerfiles và nginx SPA fallback
compose.yaml              Web, ba service, ba DB, Mailpit
docs/                     Yêu cầu, quyết định, phân công, backlog và minh chứng
docs-site/index.html      Bản HTML offline sinh tự động từ mọi docs/**/*.md
scripts/build-docs.mjs    Markdown → HTML
.github/workflows/        CI và GitHub Pages
```

## Bắt đầu trong 5 phút

Yêu cầu Node.js **22+**, npm và Docker Compose. Trên Windows PowerShell có thể cần `npm.cmd` nếu execution policy chặn `npm.ps1`.

```bash
git clone <repository-url>
cd <repository-directory>
npm ci
npm run seed:init
docker compose up --build -d
docker compose ps
```

### Nạp dữ liệu demo đầy đủ

Sau khi Core và Payment hoàn tất migration (cả hai endpoint `/ready` trả HTTP 200), chạy từ **thư mục gốc** trên máy host:

```bash
npm run seed:run
npm run seed:check
```

Lệnh đầu tự nạp các fixture Core 01–08 trên DB mới, sau đó tạo lịch chiếu, ghế, đơn, vé, combo và giao dịch MOCK trong Core và Payment. Lệnh thứ hai chỉ đọc để đối soát báo cáo Manager. Đăng nhập bằng `manager@example.test` với `CORE_SEED_DEMO_PASSWORD` trong `.env` của máy tạo dữ liệu.

`npm run seed:init` tạo `.env` cho demo local với khóa riêng và các tính năng cần thiết. Lệnh này giữ nguyên file đã tồn tại. Nếu đã có `.env`, xem [điều kiện chạy và cách kiểm tra](scripts/manager-demo.md). Không chạy lại seed riêng của Core sau khi đã mở rộng phòng chiếu.

### Cấu hình cơ sở và seed riêng cho từng service

File `.env.example` chỉ chứa mật khẩu **dev local**; đổi toàn bộ credential trước khi dùng môi trường chia sẻ. `.env` không commit. Trong Compose, DB chỉ bind vào `127.0.0.1`; mỗi service chỉ truy cập DB riêng qua private network. Cổng mặc định: web `5173`, Core `3001`, Payment `3002`, Notification `3003`, Mailpit UI `8025`, DB local `5433–5435`.

Kiểm tra: `http://localhost:5173`, tài liệu `http://localhost:5173/docs/index.html`, Swagger UI từng service tại `http://localhost:3001/docs`, `:3002/docs`, `:3003/docs`; OpenAPI JSON ở `/openapi.json`. `GET /health` báo process còn sống; `GET /ready` chỉ trả 200 khi DB truy cập được. Xem log: `docker compose logs -f core-service payment-service notification-service`. Dừng: `docker compose down` (giữ volume). Chỉ dùng `docker compose down -v` khi chủ động reset toàn bộ DB local.

Phần này chỉ dành cho kiểm thử Core riêng trên DB chưa mở rộng. Compose hiện tại tự chạy migration khi service khởi động và dành cho local cách ly. Core demo seed chỉ chạy khi NODE_ENV là development hoặc test; Compose local đặt NODE_ENV=development. Trong development/test, CORE_SEED_DEMO_PASSWORD là bắt buộc và phải có ít nhất 12 ký tự, tối đa 72 byte UTF-8. Nạp password từ local secret store hoặc môi trường shell; không hardcode vào Compose hay commit. Production không tạo demo account, kể cả khi biến này được cấp nhầm. PowerShell kiểm tra và truyền password rõ ràng vào lệnh seed như sau:

```powershell
if ([string]::IsNullOrWhiteSpace($env:CORE_SEED_DEMO_PASSWORD)) { throw 'Load CORE_SEED_DEMO_PASSWORD from your local secret store first.' }
docker compose exec -e "CORE_SEED_DEMO_PASSWORD=$env:CORE_SEED_DEMO_PASSWORD" core-service npm run seed:run -w @cinebook/core-service
```

[Chính sách quyền database và AI](docs/database/database-governance-and-security.md) ghi thay đổi Foundation cần triển khai trước khi cấp quyền shared. [Hướng dẫn Auth DB](docs/database/README.md#tv1-auth-db-foundation) ghi migration, seed và kiểm thử PostgreSQL.

Xem [hướng dẫn chạy VNPAY Sandbox trên máy local khác](docs/testing/vnpay-sandbox-local.md) để cấu hình terminal thử nghiệm và IPN.

### Cấu hình Core DB pool (tùy chọn khi triển khai)

`compose.yaml` truyền hai biến `CORE_DB_POOL_MIN` (mặc định `0`) và `CORE_DB_POOL_MAX` (mặc định `10`, tối đa `50`, bắt buộc `min <= max`) vào `core-service`. Mặc định sản xuất giữ nguyên `0/10` (không tự bật `20` trên runtime chính thức). Chỉ cân nhắc opt-in `CORE_DB_POOL_MAX=20` sau khi đã xác minh ngân sách `max_connections` của PostgreSQL (`postgres:17-alpine` mặc định `100` connections; 1 replica `core-service` dùng ~26 peak slots, `>= 5` replicas cần PgBouncer hoặc tăng `max_connections`) và kiểm chứng benchmark tích hợp.

## Chạy ứng dụng ngoài Compose

Khởi động riêng ba DB bằng `docker compose up -d core-db payment-db notification-db mailpit`, nạp `.env` vào shell hoặc dùng Node 22 `--env-file=.env` cho service. Trong các terminal riêng:

```bash
npm run dev:web
npm run dev:core
npm run dev:payment
npm run dev:notification
```

`npm run dev:*` không tự nạp `.env`; cần export biến môi trường từ `.env` trước. Các `*_DATABASE_URL` trong `.env.example` trỏ cổng DB local, còn Compose tự thay bằng hostname container. Front-end chỉ nhận biến public `VITE_API_BASE_URL`; không đưa secret vào `VITE_*`.

## Lệnh kiểm tra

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

PostgreSQL integration suites dùng URL test riêng: CORE_TEST_DATABASE_URL cho Core/TV2/TV3; Payment và Notification có database test riêng. Chúng chỉ chấp nhận loopback, PostgreSQL 17, database đúng tên và schema public sạch; không fallback sang runtime URL. Hướng dẫn chạy PostgreSQL local không cần Docker, skip/fail-fast và owner handoff nằm trong docs/database/test-infrastructure.md.

OpenAPI 3.1 sinh từ Zod trong từng service; schema nghiệp vụ phải do provider viết và consumer review. CI gồm unit/API test, coverage report, build, OpenAPI lint, npm audit và Compose smoke. Job `CI / checks` trên GitHub kiểm 8 service bằng dữ liệu giả, gồm sentinel build context, SQL kiểm kết nối 3 DB, health/readiness, Web và Mailpit. Gate Core coverage tối thiểu 60% theo quyết định tạm thời trong docs/09; cần hỏi giảng viên cách diễn giải path `services/api` của đề. Kết quả E2E 5 luồng, component test theo đề và cloud deployment là công việc các giai đoạn sau; không được báo là đã hoàn thành từ skeleton này.

## Cách làm việc

Đọc [bộ docs](docs/README.md), [AGENTS.md](AGENTS.md), [quy tắc nhóm](docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md), [UI context](docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md), [backlog](docs/implementation-backlog.md) và file phân công của mình. Branch từ `develop`: `feat/tv4-seat-hold`, `fix/tv3-showtime-filter`, `docs/team-api-contract`. Commit `feat(booking): add seat hold endpoint`. PR `[TV4][BOOKING] Add seat hold`; tối thiểu một reviewer khác tác giả, TV1 và owner liên quan review file chung; không merge khi CI đỏ. Xem [CONTRIBUTING.md](CONTRIBUTING.md).

## Website tài liệu và ADR

`npm run docs:build` quét đệ quy mọi Markdown trong `docs/`, giữ nội dung đầy đủ và tạo `docs-site/index.html` có thể mở trực tiếp bằng trình duyệt. Push tài liệu lên `main` sẽ kích hoạt workflow Pages sau khi chủ repository bật **Settings → Pages → Build and deployment → GitHub Actions**. Workflow dùng URL Pages do GitHub cấp, không hardcode username/repository. Các quyết định mới dùng [ADR template](docs/adr/0000-template.md); quyết định đã chốt ở docs/09 không được chọn lại bằng ADR mới.

## Đối chiếu dữ liệu và hợp đồng khi tích hợp

[ERD baseline v1](docs/database/system-erd-and-order.md) ghi lại thiết kế ban đầu. Tại mốc tích hợp hoàn tiền và email, [Core](services/core-service/src/db/migrations) có 24 migration, [Payment](services/payment-service/src/db/migrations) có 6 và [Notification](services/notification-service/src/db/migrations) có 6. Số file migration không phải số bảng hay bằng chứng database đích đã cập nhật. Kiểm tra lịch sử migration riêng cho từng dịch vụ. Core lưu quan hệ giữa khoản hoàn và đơn đặt vé trong `refund_email_outbox`. Thông báo gửi thành công không xác nhận tiền đã về tài khoản.

Khi thay đổi API, đối chiếu [registry](docs/api-contracts/endpoint-registry.md), OpenAPI và consumer với owner. Xem [quyết định kỹ thuật](docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [ma trận minh chứng](docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md) để xác định phạm vi cần kiểm thử lại.
