# TV1 Auth, User và RBAC contract – bản bàn giao thiết kế

**Owner:** TV1 Võ Minh Khoa. **Trạng thái:** Proposed, chờ TV2–TV5 review các điểm dùng chung. Nguồn: [yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md), [quyết định 09](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), [phân công TV1](../01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md), [quy tắc 06](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). [OpenAPI Draft](tv1-openapi.draft.json) và [mock JSON](examples/tv1-examples.json) dùng cho review; OpenAPI production phải sinh từ Zod runtime khi triển khai. Không suy từ mock rằng middleware đã tồn tại.

## 1. Quy ước chung

- Prefix `/api/v1`; JSON camelCase; UUID entity; UTC ISO-8601 `Z`; success `{ "data": ..., "meta": { "requestId": "..." } }`; lỗi `{ "error": { "code": "...", "message": "...", "details": {}, "requestId": "..." } }`. Body Zod strict, path/query được kiểm tra. `400 INVALID_REQUEST` cho JSON/path/query lỗi; `422 VALIDATION_ERROR` cho body hợp lệ JSON nhưng sai schema; `413 PAYLOAD_TOO_LARGE`; `429 RATE_LIMITED` kèm `Retry-After`.
- Người dùng tự đăng ký ở `PENDING_VERIFICATION` với role `customer`; chỉ `ACTIVE` mới login. `LOCKED` không login/refresh hoặc dùng access token. Sau khi email được xác thực, admin có thể gán role `staff`/`manager` và cluster qua các endpoint quản trị đã có; người dùng không thể tự chọn role vận hành. Tài khoản admin đầu tiên do seed môi trường tạo. Danh mục role cố định `customer`, `staff`, `manager`, `admin`; `guest` là actor không có row `users`. **TV1 chốt hướng MVP này ngày 05/12/2026; TV5 còn phải review phần email, các consumer còn phải duyệt contract trước khi Accepted.**
- Email chuẩn hóa trim + lowercase, unique case-insensitive. Mật khẩu băm bcrypt; không trả hash/token hash/PII ngoài quyền. Verification/reset token random, lưu hash, dùng một lần, hết hạn (đề xuất 24 giờ/30 phút), không nhận qua query của endpoint đổi mật khẩu. Rate limit theo IP và email hash để chống dò. Response forgot-password luôn `202` dù email có tồn tại.
- Access JWT EdDSA/Ed25519 15 phút: `iss=cinebook-core`, `aud=cinebook-web`, `sub=<user UUID>`, `sid=<refresh family UUID>`, `jti=<UUID>`, `iat`, `nbf`, `exp`; `roles` là mã role tại lúc phát hành. `alg` allowlist chỉ `EdDSA`; verify chữ ký, `iss/aud/nbf/exp`, user ACTIVE, family chưa revoke và role hiện tại từ DB trước khi tạo `req.user`. Không dùng JWT người dùng cho service-to-service; cặp khóa ký riêng qua secret mount/env.
- Refresh opaque ≥256 bit, DB chỉ lưu SHA-256 hash; cookie `cb_refresh`, `HttpOnly; SameSite=Strict; Path=/api/v1/auth`, host-only (không đặt Domain), `Secure` ở production HTTPS. Development HTTP mới được tắt `Secure`. CORS chỉ cho đúng `WEB_ORIGIN` và `credentials: true`. `POST /auth/refresh` và `/auth/logout` **bắt buộc** `Origin` khớp WEB_ORIGIN, từ chối thiếu/sai Origin bằng `403 INVALID_ORIGIN`; không dùng wildcard CORS. Triển khai production cần SPA và API cùng site hoặc reverse proxy, kiểm `Path` thực tế trước deploy.
- Refresh thành công dùng transaction khóa token/family, đánh dấu token cũ `used_at`, tạo token mới và cookie mới. Dùng lại token đã dùng → revoke toàn family, `401 REFRESH_REUSE_DETECTED`; race hai tab phải dùng một refresh promise phía SPA, không tự hồi sinh family. Logout revoke family; đổi/reset mật khẩu hoặc khóa user revoke mọi family. Access token cũ bị vô hiệu qua kiểm family/user ở middleware.

## 2. Endpoint và DTO

Tất cả path dưới đây ghép với `/api/v1`. Response thành công luôn có `meta.requestId`; bảng ghi phần `data` chính. Bảng quyền từng endpoint nằm ở [permission registry](endpoint-registry.md); contract chi tiết TV1 là nguồn DTO, còn quyền liên module phải được owner review.

| Method/path                          | Request Zod (ngoài header/cookie)                                                                                  | Success HTTP và `data`                                                                              | Lỗi nghiệp vụ chính                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `POST /auth/register`                | `{email: email, password: string 12..72, fullName: string 2..120, phone?: string 9..20}`                           | `201 {userId: uuid, email, status: PENDING_VERIFICATION, verificationEmailQueued: boolean}`         | `409 EMAIL_ALREADY_REGISTERED`, `503 NOTIFICATION_UNAVAILABLE` (account vẫn pending; retry gửi thư cần flow riêng) |
| `POST /auth/verify-email`            | `{token: string}`                                                                                                  | `200 {userId, status: ACTIVE, verifiedAt}`                                                          | `400 INVALID_TOKEN`, `410 TOKEN_EXPIRED`, `409 TOKEN_ALREADY_USED`                                                 |
| `POST /auth/resend-verification`     | `{email}`                                                                                                          | `202 {accepted: true}` bất kể email/status; tạo token mới nếu pending, khóa token cũ, gửi lại email | `429 RATE_LIMITED`; lỗi Notification retry nội bộ                                                                  |
| `POST /auth/login`                   | `{email, password}`                                                                                                | `200 {accessToken, tokenType: Bearer, expiresIn: 900, user: UserSummary}` + Set-Cookie              | `401 INVALID_CREDENTIALS`, `403 EMAIL_NOT_VERIFIED` hoặc `ACCOUNT_LOCKED`                                          |
| `POST /auth/refresh`                 | Cookie `cb_refresh`; no body                                                                                       | `200 {accessToken, tokenType, expiresIn, user}` + rotated Set-Cookie                                | `401 INVALID_REFRESH_TOKEN`, `REFRESH_REUSE_DETECTED`; `403 INVALID_ORIGIN`                                        |
| `POST /auth/logout`                  | Cookie `cb_refresh`; no body                                                                                       | `204` no body + expired cookie                                                                      | `403 INVALID_ORIGIN`; nếu cookie vắng/đã revoke vẫn `204`                                                          |
| `POST /auth/forgot-password`         | `{email}`                                                                                                          | `202 {accepted: true}` cho cả email không tồn tại                                                   | `429 RATE_LIMITED`; lỗi Notification được ghi nội bộ, không lộ email                                               |
| `POST /auth/reset-password`          | `{token, newPassword: string 12..72}`                                                                              | `200 {passwordChanged: true}`; revoke mọi family                                                    | `400 INVALID_TOKEN`, `410 TOKEN_EXPIRED`, `409 TOKEN_ALREADY_USED`                                                 |
| `POST /auth/change-password`         | Bearer; `{currentPassword, newPassword}`                                                                           | `200 {passwordChanged: true}`; revoke mọi family, xóa refresh cookie                                | `401 INVALID_CREDENTIALS`, `422 VALIDATION_ERROR`                                                                  |
| `GET /users/me`                      | Bearer                                                                                                             | `200 UserProfile`                                                                                   | `401 UNAUTHENTICATED`                                                                                              |
| `PATCH /users/me`                    | Bearer; `{fullName?, phone?}`; ít nhất một field, không nhận role/status/email                                     | `200 UserProfile`                                                                                   | `422 VALIDATION_ERROR`                                                                                             |
| `GET /admin/users`                   | Admin; `page`, `pageSize ≤100`, `q?`, `status?`, `sort?` allowlist                                                 | `200 data: UserSummary[]; meta: {page, pageSize, totalItems, totalPages, requestId}`                | `400 INVALID_REQUEST`                                                                                              |
| `GET /admin/users/{userId}`          | Admin; UUID path                                                                                                   | `200 UserProfile` kèm `roles`, `clusterAssignments`                                                 | `404 RESOURCE_NOT_FOUND`                                                                                           |
| `PATCH /admin/users/{userId}/status` | Admin; `{status: ACTIVE\|LOCKED}`                                                                                  | `200 UserSummary`; LOCKED revoke mọi family                                                         | `409 EMAIL_NOT_VERIFIED` nếu kích hoạt pending                                                                     |
| `PUT /admin/users/{userId}/roles`    | Admin; `{roles: (customer\|staff\|manager\|admin)[]}` không rỗng, unique                                           | `200 {userId, roles}`; revoke mọi family                                                            | `409 LAST_ADMIN_REQUIRED` khi bỏ admin cuối                                                                        |
| `GET /admin/users/{userId}/clusters` | Admin; UUID path                                                                                                   | `200 {items: {clusterId, assignmentRole: staff\|manager, active}[]}`                                | `404 RESOURCE_NOT_FOUND`                                                                                           |
| `PUT /admin/users/{userId}/clusters` | Admin; `{assignments: {clusterId, assignmentRole: staff\|manager, active}[]}` unique `(clusterId, assignmentRole)` | `200` cùng DTO; transaction thay tập gán, revoke mọi family                                         | `422 REFERENCE_INVALID`, `409 ROLE_ASSIGNMENT_MISMATCH`                                                            |

`UserSummary = {id, email, fullName, status, roles}`; `UserProfile` thêm `phone`, `emailVerifiedAt`, `createdAt`, `updatedAt`. Không trả `passwordHash`, token hash hay refresh family. `GET /admin/users` dùng đúng envelope danh sách của `06 §5.2`: `data` là array, pagination trong `meta`. Role management ở MVP là **gán mã role cố định**, không mở CRUD role; `DELETE` cluster assignment được thực hiện bằng `PUT` thay tập để tránh hai contract cạnh tranh.

**Quyết định TV1 cho MVP:** không triển khai `POST /admin/users`, `POST /auth/activate-account` hoặc email `ACCOUNT_ACTIVATION`. Nhân sự dùng luồng register → verify email như customer; admin kiểm tra tài khoản đã `ACTIVE`, sau đó gán role bằng `PUT /admin/users/{userId}/roles` và cluster bằng `PUT /admin/users/{userId}/clusters`. Quyền mới chỉ có hiệu lực khi cả role và assignment hợp lệ ở server; không tự nâng quyền từ input đăng ký. Nếu admin cần thêm tài khoản khác trong tương lai, phải có ADR/contract riêng. TV5 review tác động Notification trước khi chốt boundary email; không coi đây là approval thay TV5.

### TV1 → TV5: email xác thực và reset

Core gọi `POST /internal/notifications/email` bằng **service token Ed25519 riêng**, `aud=notification-service`, `scope=notifications:send`, `exp ≤ 60s`, `X-Request-Id` và `Idempotency-Key` ổn định theo token id. Payload đề xuất `{type: VERIFY_EMAIL|PASSWORD_RESET, recipientEmail, recipientName, actionUrl, expiresAt}`; URL được tạo từ allowlisted `WEB_ORIGIN`, không nhận URL từ client. TV5 escape template, không log token/URL; trả `202 {notificationId, status: QUEUED}`. TV5 cần duyệt `type`, field, TTL/retry và template trước khi Accepted. Lỗi email không biến tài khoản pending thành ACTIVE và không làm lộ trạng thái email ở forgot-password/resend-verification. TV1 cần retry hữu hạn hoặc để khách yêu cầu resend sau rate limit, không gửi vô hạn.

## 3. Middleware interface để module khác dùng

| Interface                                                      | Input                                                   | Output / bảo đảm                                                                                                                                                   | Lỗi                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `authenticate()`                                               | Bearer access JWT                                       | `req.user = {id: uuid, roles: string[], clusterIds: uuid[], sessionId: uuid}` từ token **và DB hiện tại**; không tin roles/clusterIds do client gửi                | Thiếu/sai/hết hạn/revoked → `401 UNAUTHENTICATED`                                                                                    |
| `optionalAuthenticate()`                                       | Bearer nếu có                                           | Vắng bearer → `req.user = null` (guest); bearer có nhưng sai → `401`, không âm thầm hạ thành guest                                                                 | `401` khi token đã gửi mà không hợp lệ                                                                                               |
| `authorize(...roles)`                                          | `req.user`                                              | Cho nếu có ít nhất một role được liệt kê; admin không tự bypass nếu route không khai báo                                                                           | `401` nếu chưa auth; `403 FORBIDDEN` nếu sai role                                                                                    |
| `scopeToCinema(resolveCinemaId, { outsideScopeStatus = 404 })` | `req.user`, resolver async đọc Core DB từ resource path | Admin qua; manager/staff phải có active assignment tới `cinema.cluster_id`; resolver không dùng `cinemaId` client cung cấp nếu resource là showtime/booking/ticket | `404 RESOURCE_NOT_FOUND` mặc định để chống IDOR; `outsideScopeStatus: 403` chỉ cho route staff TV4 đã công bố 403; sai role luôn 403 |
| `requireOwner(resolveOwnerId)`                                 | `req.user`, resolver từ DB                              | `ownerId === req.user.id`; guest dùng booking code + email/hold token theo contract TV4 riêng                                                                      | `404 RESOURCE_NOT_FOUND` nếu người khác hoặc không có resource                                                                       |

`clusterIds` trong `req.user` là snapshot **đọc lại từ DB trong request**, không phải claim để tin lâu dài. Resolver trả `{cinemaId, resourceId}` hoặc `null`; `null` → 404. Với list, không lấy một `cinemaId` tùy ý rồi trả dữ liệu toàn cụm: repository phải thêm `WHERE cinemas.cluster_id IN (:clusterIds)` trước phân trang/count. Với admin list toàn hệ thống, không áp scope. Header `X-Request-Id` phải đi qua các lời gọi service, log không chứa credential.

Ví dụ lắp route (interface thiết kế, chưa có code runtime):

```js
router.post('/admin/cinemas', authenticate(), authorize('admin'), createCinema); // TV2
router.post(
  '/manager/showtimes',
  authenticate(),
  authorize('manager', 'admin'),
  scopeToCinema(resolveCinemaFromRoom),
  createShowtime,
); // TV3
router.get(
  '/staff/showtimes/:showtimeId/attendees',
  authenticate(),
  authorize('staff', 'manager', 'admin'),
  scopeToCinema(resolveCinemaFromShowtime, { outsideScopeStatus: 403 }),
  listAttendees,
); // TV4
router.get(
  '/reports/by-cinema',
  authenticate(),
  authorize('manager', 'admin'),
  scopeToCinema(resolveCinemaFromReportFilter),
  reportByCinema,
); // TV5 Core module
```

TV2–TV5 không tự viết middleware auth khác. `scopeToCinema` và resolver là interface cần TV1 triển khai/test; owner resource cung cấp query resolve theo bảng mình. Khi route chưa có `req.user` runtime thì code chỉ dùng mock adapter trong test, không mount endpoint protected như đã an toàn.

## 4. Review và test bắt buộc trước code tích hợp

TV2/TV3/TV4/TV5 review `req.user`, 401/403/404, resolver scope, route tương ứng. TV5 review email payload/credential. TV1 test token sai `alg/iss/aud/exp`, account LOCKED, refresh rotation/reuse, logout/revoke, role đổi giữa hai request, cluster ngoài scope, IDOR, Origin lạ, CORS credentials, rate limit, forgot-password enumeration và cookie attributes ở local/prod. Các giá trị TTL verification/reset, rule role đa trị và `Path` production là **Proposed** đến khi review; quyết định nền 15 phút/EdDSA/rotation/Strict đã chốt ở `09`.
