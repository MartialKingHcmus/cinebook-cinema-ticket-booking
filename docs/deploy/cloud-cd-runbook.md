# Cinebook Cloud CD Runbook

Tài liệu mô tả quy trình **Continuous Deployment (CD)** tự động cho môi trường `cloud-demo` của Cinebook bằng GitHub Actions, Cloudflare Workers, Render Deploy Hooks và Neon PostgreSQL 17.

## 1. Kiến trúc triển khai

| Thành phần                | Nền tảng                           | URL mặc định                                      | Vai trò                                                                                                                  |
| ------------------------- | ---------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| SPA + Reverse Proxy       | Cloudflare Worker (`cinebook-web`) | `https://cinebook-web.cinebook-hoang.workers.dev` | Phục vụ React SPA, proxy cùng origin `/api/*`, `/ws/*`, `/health`, `/ready`, `/docs`, `/docs/*`, `/openapi.json` về Core |
| Core Service              | Render Free (Docker)               | `https://cinebook-core.onrender.com`              | REST API chính, Auth/RBAC, Catalog, Booking, Tickets, Swagger UI                                                         |
| Payment Service           | Render Free (Docker)               | `https://cinebook-payment.onrender.com`           | Giao dịch thanh toán, Mock Payment (`cloud-demo`), Webhook HMAC                                                          |
| Notification Service      | Render Free (Docker)               | `https://cinebook-notification.onrender.com`      | Gửi email thật qua Brevo SMTP port `2525` (`VERIFY_EMAIL`, `PASSWORD_RESET`, `BOOKING_TICKETS_QR`)                       |
| Database (3 DB tách biệt) | Neon PostgreSQL 17 (`singapore`)   | Managed TLS `verify-full`                         | `core_db`, `payment_db`, `notification_db`                                                                               |

> **Lưu ý same-origin proxy:** Đặt Cloudflare Worker làm proxy cùng origin giúp cookie `cb_refresh` (`HttpOnly; Secure; SameSite=Strict`) và `cbk_guest_sid` (`HttpOnly; Secure; SameSite=Lax`) hoạt động ổn định trên mọi trình duyệt hiện đại mà không vướng lỗi third-party cookie.

## 2. Cơ chế kích hoạt workflow `.github/workflows/deploy-cloud.yml`

1. **Tự động khi `CI` xanh trên nhánh `main`:** Dùng `workflow_run` (`workflows: ['CI']`, `branches: [main]`, `conclusion == 'success'`, `event == 'push'`). Workflow checkout đúng `head_sha` mà CI đã kiểm chứng.
2. **Chạy thủ công (`workflow_dispatch`):** Chọn `target` gồm:
   - `all`: Deploy cả backend (Render) và frontend (Cloudflare Worker), sau đó chạy smoke check.
   - `frontend`: Chỉ test Worker, build SPA, quét secret rò rỉ, deploy Cloudflare Worker và smoke check.
   - `backend`: Chỉ gọi 3 Render Deploy Hooks, chờ `/ready` và smoke check.
   - `smoke-only`: Chỉ kiểm tra sức khỏe toàn hệ thống qua `scripts/cloud-smoke-check.mjs`.

Concurrency được cấu hình `cancel-in-progress: false` để không cắt ngang một lần deploy đang chạy.

## 3. Cấu hình GitHub Secrets & Variables

Vào **GitHub Repository → Settings → Secrets and variables → Actions** (hoặc trong Environment `cloud-demo`):

### Secrets (bắt buộc)

| Tên Secret                        | Mục đích                                       | Nơi lấy                                                                                                                                           |
| --------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`            | Deploy Worker `cinebook-web`                   | Cloudflare Dashboard → My Profile → API Tokens → tạo custom token với quyền tối thiểu **Account → Workers Scripts: Edit** (chỉ chọn đúng account) |
| `CLOUDFLARE_ACCOUNT_ID`           | ID tài khoản Cloudflare                        | Cloudflare Dashboard → Workers & Pages → Account ID                                                                                               |
| `RENDER_DEPLOY_HOOK_CORE`         | Kích hoạt build/deploy `cinebook-core`         | Render → `cinebook-core` → Settings → Deploy Hook                                                                                                 |
| `RENDER_DEPLOY_HOOK_PAYMENT`      | Kích hoạt build/deploy `cinebook-payment`      | Render → `cinebook-payment` → Settings → Deploy Hook                                                                                              |
| `RENDER_DEPLOY_HOOK_NOTIFICATION` | Kích hoạt build/deploy `cinebook-notification` | Render → `cinebook-notification` → Settings → Deploy Hook                                                                                         |

### Variables (tùy chọn — nếu đổi domain/service)

| Tên Variable                | Giá trị mặc định                                  |
| --------------------------- | ------------------------------------------------- |
| `CLOUD_WEB_ORIGIN`          | `https://cinebook-web.cinebook-hoang.workers.dev` |
| `CLOUD_CORE_ORIGIN`         | `https://cinebook-core.onrender.com`              |
| `CLOUD_PAYMENT_ORIGIN`      | `https://cinebook-payment.onrender.com`           |
| `CLOUD_NOTIFICATION_ORIGIN` | `https://cinebook-notification.onrender.com`      |

> **Chuyển nhánh Render sang `main`:** Trước khi dùng CD tự động trên `main`, vào Settings của cả 3 service trên Render, đổi **Branch** từ `develop` sang `main` và giữ **Auto-Deploy: Off** (để GitHub Actions kiểm soát thứ tự deploy sau khi CI xanh).

## 4. Chính sách Database Migration trên Neon

CD pipeline **không tự động chạy `migrate:latest`** lên Neon nhằm tránh rủi ro khóa/hỏng schema và do Neon Managed Postgres không cấp `rolsuper` cho owner database mặc định.

Khi có migration mới trên `main`/`develop`:

1. Chạy script migration theo governance từ máy quản trị / pipeline DBA riêng (dùng host direct `:5432`, TLS `verify-full`).
2. Re-apply governed ACLs (`SET ROLE cb_<service>_owner`) để runtime role `cb_*_app` có quyền tối thiểu trên bảng mới.
3. Sau khi schema tương thích xong mới chạy `Deploy Cloud`.

## 5. Kiểm tra cục bộ trước khi mở PR

```bash
node --test infra/cloudflare-worker/worker.test.js
npm run build -w @cinebook/web
npx --yes wrangler@4.177.0 deploy --dry-run --config infra/cloudflare-worker/wrangler.jsonc
node scripts/cloud-smoke-check.mjs
```

## 6. Rollback nhanh

- **Cloudflare Worker:** Vào Cloudflare Dashboard → Workers & Pages → `cinebook-web` → **Deployments → Rollback** về version trước (có hiệu lực ngay).
- **Render Services:** Vào từng service trên Render → **Events / Deploys → Rollback** về deploy `live` trước đó.
- **Lưu ý dữ liệu:** Rollback Worker hoặc container không tự rollback migration database; chỉ dùng migration backward-compatible (expand-and-contract).
