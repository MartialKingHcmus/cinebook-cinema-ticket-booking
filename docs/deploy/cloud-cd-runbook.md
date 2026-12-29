# Cinebook Cloud CD Runbook

Tài liệu mô tả quy trình **Continuous Deployment (CD)** có kiểm chứng provenance cho môi trường `cloud-demo` của Cinebook bằng GitHub Actions, Cloudflare Workers, Render REST API và Neon PostgreSQL 17.

## 1. Kiến trúc triển khai

| Thành phần                | Nền tảng                           | URL mặc định                                      | Vai trò                                                                                                                                                                   |
| ------------------------- | ---------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SPA + Reverse Proxy       | Cloudflare Worker (`cinebook-web`) | `https://cinebook-web.cinebook-hoang.workers.dev` | Phục vụ React SPA (`VITE_API_BASE_URL=/api/v1`), proxy cùng origin `/api/*`, `/ws/*`, `/share/movies/*`, `/health`, `/ready`, `/docs`, `/docs/*`, `/openapi.json` về Core |
| Core Service              | Render Free (Docker)               | `https://cinebook-core.onrender.com`              | REST API chính, Auth/RBAC, Catalog, Booking, Tickets, SSR `/share/movies/:id`, Swagger UI                                                                                 |
| Payment Service           | Render Free (Docker)               | `https://cinebook-payment.onrender.com`           | Giao dịch thanh toán, Mock Payment (`cloud-demo`), Webhook HMAC                                                                                                           |
| Notification Service      | Render Free (Docker)               | `https://cinebook-notification.onrender.com`      | Gửi email thật qua Brevo SMTP port `2525` (`VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR`)                                                                        |
| Database (3 DB tách biệt) | Neon PostgreSQL 17 (`singapore`)   | Managed TLS `verify-full`                         | `core_db`, `payment_db`, `notification_db`                                                                                                                                |

> **Lưu ý same-origin proxy & SSR:** Đặt Cloudflare Worker làm proxy cùng origin giúp cookie `cb_refresh` (`HttpOnly; Secure; SameSite=Strict`) và `cbk_guest_sid` (`HttpOnly; Secure; SameSite=Lax`) hoạt động ổn định, đồng thời bảo toàn trang SSR `/share/movies/:id` kèm đầy đủ header bảo mật từ Core Service.

## 2. Cơ chế kích hoạt & kiểm soát phát hành (`.github/workflows/deploy-cloud.yml`)

- **Mặc định tắt auto-deploy:** Trigger `workflow_run` sau khi **`CI` hoặc `Compose E2E & Verification`** hoàn tất trên `main` **chỉ triển khai khi**:
  1. `ENABLE_CLOUD_AUTO_DEPLOY=true` (kiểm tra trong step của job gắn `environment: cloud-demo` nên hỗ trợ đúng cả scope Repository lẫn Environment `cloud-demo`; **không** đặt `vars.*` ở job-level `if:`),
  2. `head_sha` khớp `origin/main` mới nhất (không auto-deploy commit cũ đã bị vượt qua),
  3. **Cả hai workflow `CI` và `Compose E2E & Verification`** đều có lượt `push` `completed`/`success` cho **đúng `head_sha` đó** (fail-closed, chống race condition giữa hai workflow độc lập).
- **Chạy thủ công (`workflow_dispatch`):**
  - Chỉ cho phép chạy từ nhánh `main` (hoặc `develop` khi bật `CLOUD_ALLOW_DEVELOP_DISPATCH=true`).
  - Với `target` là `all`, `frontend`, hoặc `backend`, bắt buộc nhập `release_sha` (SHA commit 40 ký tự hex đầy đủ).
  - Bước `preflight` xác minh commit tồn tại, là tổ tiên của nhánh được phép, khớp `origin/main` (trừ khi bật rõ `allow_rollback=true` cho rollback đã duyệt), **và có lượt `success` của cả `CI` lẫn `Compose E2E & Verification` cho đúng `release_sha` đó**.
- **Thứ tự deploy tuần tự:** Khi `target=all`, `deploy-backend` **phải deploy xong, khớp provenance commit SHA và `/ready` HTTP 200** rồi `deploy-frontend` mới bắt đầu build và deploy.
- **Kiểm chứng provenance backend:** `scripts/render-deploy-and-verify.mjs` gọi `POST /v1/services/{id}/deploys` với `{ commitId: releaseSha }`, theo dõi đúng `deployId` mới tạo đến khi `status === 'live'`, đối chiếu `deploy.commit.id === releaseSha`, sau đó mới kiểm tra `/ready`.
- **An toàn log & secret:** Mọi job gắn `environment: cloud-demo`. Quét secret trong `apps/web/dist` dùng `grep -rlE` (chỉ in tên file vi phạm, không bao giờ in nội dung secret; bao gồm cả `xsmtpsib-` và `xkeysib-` của Brevo). Worker đặt `observability.logs.invocation_logs: false` để tránh Cloudflare tự ghi URL/query thô; log lỗi có cấu trúc đã che UUID, mã đặt vé, mã vé và token trên đường dẫn (`redactPathname`).

## 3. Cấu hình GitHub Environment `cloud-demo`

Vào **GitHub Repository → Settings → Environments → `cloud-demo`** (khuyến nghị bật required reviewers nếu cần cổng duyệt thủ công):

### Secrets (bắt buộc trong environment `cloud-demo`)

| Tên Secret              | Mục đích                                                                 | Nơi lấy                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Deploy Worker `cinebook-web`                                             | Cloudflare Dashboard → API Tokens → quyền tối thiểu **`Workers Scripts: Edit`** + **`Workers Observability: Edit`** |
| `CLOUDFLARE_ACCOUNT_ID` | ID tài khoản Cloudflare                                                  | Cloudflare Dashboard → Workers & Pages → Account ID                                                                 |
| `RENDER_API_KEY`        | Gọi Render REST API deploy đúng `commitId` & xác minh `deploy.commit.id` | Render Dashboard → Account Settings → API Keys                                                                      |

### Variables (tùy chọn trong environment `cloud-demo`)

| Tên Variable                         | Giá trị mặc định / ý nghĩa                                             |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `ENABLE_CLOUD_AUTO_DEPLOY`           | `false` (đặt `true` chỉ sau khi duyệt mở CD tự động trên `main`)       |
| `CLOUD_ALLOW_DEVELOP_DISPATCH`       | `false` (đặt `true` nếu cần chạy tay từ nhánh `develop`)               |
| `CLOUD_SEAT_AVAILABILITY_WS_ENABLED` | `false` (truyền vào `VITE_SEAT_AVAILABILITY_WS_ENABLED` lúc build SPA) |
| `CLOUD_WEB_ORIGIN`                   | `https://cinebook-web.cinebook-hoang.workers.dev`                      |
| `CLOUD_CORE_ORIGIN`                  | `https://cinebook-core.onrender.com`                                   |
| `CLOUD_PAYMENT_ORIGIN`               | `https://cinebook-payment.onrender.com`                                |
| `CLOUD_NOTIFICATION_ORIGIN`          | `https://cinebook-notification.onrender.com`                           |
| `RENDER_SERVICE_ID_CORE`             | `srv-dcp35kt6e07s73ckb2pg`                                             |
| `RENDER_SERVICE_ID_PAYMENT`          | `srv-dcp35ll6e07s73ckb5t0`                                             |
| `RENDER_SERVICE_ID_NOTIFICATION`     | `srv-dcp35mks728c73atosdg`                                             |

> **Chuyển nhánh Render sang `main`:** Chỉ đổi Branch của 3 service Render từ `develop` sang `main` **sau khi `develop` đã được merge vào `main`**. Giữ `Auto-Deploy: Off` để GitHub Actions điều phối.

## 4. Chính sách Database Migration trên Neon

CD pipeline **không tự động chạy `migrate:latest`** lên Neon nhằm tránh rủi ro khóa/hỏng schema và do Neon Managed Postgres không cấp `rolsuper` cho owner database mặc định.

Baseline schema hiện tại sau PR #114 (`23a3948`):

- `core_db`: **23 migrations** (bao gồm `202612280002_add_movie_backdrops.js` thêm cột `movies.backdrop_url`).
- `payment_db`: **5 migrations**.
- `notification_db`: **5 migrations**.

Khi có migration mới trên `main`/`develop`:

1. Kiểm tra tương thích schema Neon và chạy script migration theo governance từ máy quản trị / pipeline DBA riêng (dùng host direct `:5432`, TLS `verify-full`).
2. Re-apply governed ACLs (`SET ROLE cb_<service>_owner`) để runtime role `cb_*_app` có quyền tối thiểu trên bảng mới.
3. Sau khi schema tương thích xong mới kích hoạt `Deploy Cloud` (auto-deploy luôn tắt mặc định cho tới khi migration và bản phát hành được duyệt).

## 5. Kiểm tra cục bộ trước khi mở PR

```bash
node --test infra/cloudflare-worker/worker.test.js scripts/render-deploy-and-verify.test.js
VITE_API_BASE_URL=/api/v1 npm run build -w @cinebook/web
npx --yes wrangler@4.177.0 deploy --dry-run --config infra/cloudflare-worker/wrangler.jsonc
node scripts/cloud-smoke-check.mjs
```

## 6. Rollback nhanh

- **Cloudflare Worker:** Vào Cloudflare Dashboard → Workers & Pages → `cinebook-web` → **Deployments → Rollback** về version trước (có hiệu lực ngay).
- **Render Services:** Vào từng service trên Render → **Events / Deploys → Rollback** về deploy `live` trước đó (hoặc chạy `workflow_dispatch` với `release_sha` là commit ổn định trước đó).
- **Lưu ý dữ liệu:** Rollback Worker hoặc container không tự rollback migration database; chỉ dùng migration backward-compatible (expand-and-contract).
