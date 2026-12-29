# ADR-0003 — Chính sách tạo tài khoản Google-only (`GOOGLE_OIDC_SIGNUP_ENABLED`) và khôi phục tài khoản

- Status: Pending
- Date: 2026-12-29
- Owner: TV1 – Võ Minh Khoa
- Source document: `docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md`, `docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`, PR #137 (EXT-02)

## Context

Ở giai đoạn foundation EXT-02, cột `users.password_hash` được phép `NULL` (M4) kèm trigger trì hoãn CR-09 bảo đảm chỉ tài khoản role `customer` thuần có bản ghi `user_external_identities(provider='google')` mới được phép không có mật khẩu cục bộ. Trước PR #137, `services/core-service/src/config/auth-env.js` chặn cứng `GOOGLE_OIDC_SIGNUP_ENABLED=true` (`Google-only signup is blocked pending recovery policy approval`) vì `forgot-password`, `reset-password` và `change-password` cố tình từ chối tài khoản `password_hash IS NULL` (`auth.repository.js`, `auth.service.js`), nên tài khoản Google-only chưa có đường tự đặt/khôi phục mật khẩu cục bộ nếu mất quyền truy cập tài khoản Google.

## Problem

Làm thế nào cho phép người dùng mới đăng ký và đăng nhập trực tiếp bằng Google (`GOOGLE_OIDC_SIGNUP_ENABLED`) theo cơ chế opt-in an toàn trên cloud demo/production mà:

1. Không làm suy giảm các bất biến bảo mật EXT-02 / CR-06 / CR-09 (không auto-link theo email trùng, không áp dụng cho Admin/Manager/Staff, không biến `forgot-password` thành cửa hậu chuyển tài khoản Google-only sang mật khẩu).
2. Xác định rõ trách nhiệm và quy trình khôi phục/vô hiệu hóa tài khoản khi người dùng mất quyền truy cập Google.

## Options

### Phương án A — Opt-in hai lớp + Identity Provider làm kênh khôi phục chính + Khóa/chuyển giao vận hành (Đề xuất)

1. **Cổng kích hoạt kép (mặc định tắt `false`):**
   - Chỉ kích hoạt luồng tạo mới `step: 'CREATE'` khi đồng thời bật biến môi trường `GOOGLE_OIDC_SIGNUP_ENABLED=true` (và `GOOGLE_OIDC_ENABLED=true`, `ENABLE_CORE_AUTH=true`) **và** bản ghi CR-06 DB `public.oidc_policy_versions.signup_enabled = true`.
   - Có thể tắt tức thời bất kỳ lúc nào qua kill-switch `operator_update_oidc_policy` hoặc biến môi trường mà không ảnh hưởng người dùng đã liên kết (`step: 'SIGN_IN'`).
2. **Ranh giới tạo tài khoản:**
   - Yêu cầu `email_verified === true` và `emailAuthoritative === true` (`gmail.com`, `googlemail.com`, hoặc Google Workspace có `hd`).
   - Từ chối hoàn toàn (`403 OIDC_NOT_ALLOWED`, `EMAIL_ALREADY_REGISTERED_UNLINKED`) nếu `lower(btrim(email))` đã tồn tại trong `users` — người dùng phải đăng nhập bằng email/mật khẩu rồi tự liên kết tại `/profile` (`CONFIRM_LINK`).
   - Tài khoản tạo mới chỉ nhận duy nhất role `customer`, `password_hash: null`, `status: 'ACTIVE'`, `email_verified_at: now`, `user_external_identities(provider='google', subject)`.
3. **Chính sách khôi phục tài khoản Google-only:**
   - **Khôi phục thông thường:** Google Account (Google Account Recovery + MFA của Google) là kênh xác thực và khôi phục chính. Định danh bền vững theo bất biến `subject` (không theo email thay đổi).
   - **Giữ nguyên chặn mật khẩu cục bộ:** `POST /auth/forgot-password` (vẫn trả `202` chống dò tài khoản), `POST /auth/reset-password` (`400 INVALID_TOKEN`) và `POST /auth/change-password` (`403 FORBIDDEN`) tiếp tục từ chối với `password_hash IS NULL` để không phá vỡ CR-09 và không cho phép chuyển lén cơ chế đăng nhập.
   - **Xử lý sự cố mất/bị chiếm quyền Google:** Quản trị viên xác minh danh tính ngoài băng (đối chiếu email, mã đơn/vé/giao dịch thanh toán hợp lệ) và khóa tài khoản qua `PATCH /admin/users/{userId}/status { status: 'LOCKED' }` (thu hồi toàn bộ refresh family và `oidc_browser_epochs`); không gán lại mật khẩu cục bộ hoặc gán thủ công quyền nhân sự cho tài khoản không có mật khẩu.
   - **Mở rộng hậu MVP (nếu cần tự đặt mật khẩu cục bộ):** Phải qua ADR riêng yêu cầu step-up Google re-authentication (tương đương độ nghiêm ngặt của `LINK`) trước khi cho phép thiết lập mật khẩu lần đầu.

### Phương án B — Cho phép `forgot-password` đặt mật khẩu đầu tiên cho tài khoản Google-only

Loại bỏ vì biến luồng email token thành đường vượt Google MFA/session provenance và vi phạm quy ước D04/CR-09 hiện hành trong `auth.repository.js`.

## Decision

Chờ TV1, TV4 và TV5 review/duyệt PR #137 trước khi đổi trạng thái từ `Pending` sang `Accepted`.

## Consequences

- **API contract & OpenAPI:** Cập nhật `docs/api-contracts/tv1-auth-api.md` mục `2.1` mô tả 6 endpoint `/api/v1/auth/google/*`, bước `CREATE` trên `/preview`/`/complete`, và hành vi mật khẩu cho tài khoản Google-only.
- **Database & Migration:** Không cần migration mới (tái sử dụng `M1`–`M4`, `CR-06`, `CR-09` đã chốt). Các trạng thái lỗi tại `/complete` bắt buộc commit trạng thái terminal (`FAILED`/`CANCELLED`/`EXPIRED`) trước khi ném lỗi HTTP.
- **UI & Test:** Bổ sung caption phân biệt chế độ chỉ liên kết vs hỗ trợ đăng ký mới trên `GoogleSignInButton`, màn xác nhận bước `CREATE` trên `GoogleCompletePage`, cảnh báo `text-destructive` tương phản cao, và regression tests (unit + PG17 + Playwright E2E).
- **Hoàn tác:** Đổi `GOOGLE_OIDC_SIGNUP_ENABLED=false` hoặc cập nhật CR-06 `signup_enabled = false` để dừng tạo user mới ngay lập tức mà vẫn giữ đăng nhập bình thường cho khách hàng đã tạo.
