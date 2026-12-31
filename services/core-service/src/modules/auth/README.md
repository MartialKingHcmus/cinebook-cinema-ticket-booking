# Auth và Users trong Core

Đọc cùng [README Core](../../../README.md) và [contract TV1](../../../../../docs/api-contracts/tv1-auth-api.md). Khi xử lý một request, bắt đầu từ [app.js](../../app.js) để kiểm tra mount, sau đó theo [index.js](index.js) đến router, service và repository. Các thao tác người dùng nằm trong [users.router.js](users.router.js).

## Kiến trúc và phạm vi xác nhận

- [auth.router.js](auth.router.js) và [users.router.js](users.router.js) có **17 thao tác** khớp [schema và OpenAPI](auth.schemas.js). [oidc.router.js](oidc.router.js) có thêm **6 thao tác** có điều kiện trong [OIDC OpenAPI](oidc.openapi.js). [Registry](../../shared/openapi.js) đăng ký spec cả khi runtime chưa mount.
- Router quản lý parser, cookie, limiter và HTTP response. [auth.service.js](auth.service.js) điều phối bcrypt, token, thời gian và Notification. [auth.repository.js](auth.repository.js) thực hiện transaction, khóa, cập nhật user và session. [Middleware](../../middlewares/auth.js) xác minh JWT và dựng principal từ DB.
- Chính sách tạo tài khoản Google-only (`GOOGLE_OIDC_SIGNUP_ENABLED`) và khôi phục tài khoản tuân theo [ADR-0003](../../../../../docs/adr/0003-google-oidc-customer-signup-and-recovery.md).

## API mật khẩu và phiên

Tiền tố `/api/v1/auth`. Tất cả các hàng sau là **POST** trong [auth.router.js](auth.router.js). Dữ liệu JSON thành công nằm trong `data`, có `meta.requestId`. Với 204 không gọi JSON parser.

| Path                   | Đầu vào                                           | Kết quả thành công                                                        |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- |
| `/register`            | `email`, `password`, `fullName`, tùy chọn `phone` | 201, user Customer ở `PENDING_VERIFICATION`, có `verificationEmailQueued` |
| `/verify-email`        | `token`                                           | 200, xác minh và chuyển sang `ACTIVE`                                     |
| `/resend-verification` | `email`                                           | 202, cấp lại token cho tài khoản đủ điều kiện                             |
| `/login`               | `email`, `password`                               | 200, access token, `tokenType`, `expiresIn`, user và cookie refresh       |
| `/refresh`             | Cookie refresh, Origin đúng                       | 200, access token mới và cookie đã xoay                                   |
| `/logout`              | Cookie nếu có, Origin đúng                        | 204, thu hồi phiên phù hợp, xóa cookie theo kết quả service               |
| `/forgot-password`     | `email`                                           | 202, yêu cầu được tiếp nhận                                               |
| `/reset-password`      | `token`, `newPassword`                            | 200, thay mật khẩu và thu hồi phiên                                       |
| `/change-password`     | Bearer, `currentPassword`, `newPassword`          | 200, xác minh mật khẩu cũ, thay hash, thu hồi phiên và xóa cookie refresh |

### Từ đăng ký đến đăng xuất

1. [Zod](auth.schemas.js) chuẩn hóa email bằng trim và chữ thường, kiểm tra định dạng, giới hạn 255 ký tự. Tên sau trim dài 2–120, số điện thoại nếu có dài 9–20 theo regex. Mật khẩu đăng ký hoặc thay mới dài 12–72 ký tự theo schema và tối đa 72 byte UTF-8. Login kiểm tra 1–72 để xác thực đầu vào. Body strict chặn field lạ như role tự cấp.
2. Service băm mật khẩu bằng bcrypt. Repository ghi user, role Customer và hash token xác minh. Notification nhận yêu cầu `VERIFY_EMAIL` khi đã cấu hình. Kiểm tra `verificationEmailQueued` nếu cần resend. Việc enqueue chưa chứng minh thư tới inbox.
3. Verify và reset dùng token một lần (đầu vào 16–256 ký tự sau trim). DB lưu SHA-256, kiểm tra thời hạn và dấu đã sử dụng. Resend và forgot trả phản hồi chung để hạn chế dò tài khoản. Forgot dùng `PASSWORD_RESET`. Sau reset, đăng nhập lại. Change yêu cầu có mật khẩu cục bộ và xác minh mật khẩu hiện tại.
4. Login kiểm tra hash và trạng thái user. Khi thành công server tạo refresh family, lưu hash refresh token và phát JWT. Client giữ access token trong bộ nhớ, gửi Bearer cho route bảo vệ. Dùng `credentials: include` khi cần cookie qua origin được phép.
5. Refresh và logout yêu cầu một Origin khớp `WEB_ORIGIN`. `cb_refresh` là HttpOnly, SameSite Strict, path `/api/v1/auth`, Secure theo cấu hình production. Cookie ràng buộc trình duyệt `cb_oidc_browser` có SameSite Lax riêng. Không đưa token vào log hoặc persistent storage.
6. `rotateRefreshSession` khóa và kiểm tra lại trạng thái thay đổi được trong transaction. Token cũ được thay thế bằng token mới trong cùng family. Nếu phát hiện reuse trên family đang hoạt động, repository thu hồi cả family và commit trước khi service trả 401 `REFRESH_REUSE_DETECTED`. Client nên đồng bộ refresh, không tự phát lại request của user cũ khi đổi phiên.
7. Logout xử lý theo token và binding hiện tại. Không suy ra đăng xuất mọi thiết bị từ 204. Reset/change password, khóa user, thay role hoặc assignment đi qua đường thu hồi phiên tại repository.

## Users và quản trị

Các path sau tính từ `/api/v1`. [users.router.js](users.router.js) yêu cầu xác thực cho profile và guard Admin cho toàn bộ `/admin/users`. ID trên path phải là UUID.

| Method và path                      | Quy tắc                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/users/me`                     | Đọc profile từ principal hiện tại                                                                                                       |
| PATCH `/users/me`                   | Ít nhất một trong `fullName`, `phone`. Có thể xóa phone bằng null. Không đổi email, trạng thái hoặc quyền qua profile                   |
| GET `/admin/users`                  | `page`, `pageSize` mặc định 20 mục/trang, `q` sau trim dài 1–100, `status`, `sort` theo `createdAt` hoặc `email`, `order` mặc định desc |
| GET `/admin/users/:userId`          | Chi tiết user                                                                                                                           |
| PATCH `/admin/users/:userId/status` | Chỉ nhận `ACTIVE` hoặc `LOCKED`. Kiểm tra điều kiện trạng thái trong transaction                                                        |
| PUT `/admin/users/:userId/roles`    | Thay tập `roles`, từ 1 đến 4 mã khác nhau                                                                                               |
| GET `/admin/users/:userId/clusters` | Xem assignment cụm theo role                                                                                                            |
| PUT `/admin/users/:userId/clusters` | Thay tập `assignments` tối đa 50 dòng gồm `clusterId`, `assignmentRole` (staff/manager), `active` boolean. Không trùng cặp cụm và role  |

Repository dùng advisory lock trong transaction để tuần tự hóa thao tác khóa hoặc hạ quyền Admin. `409 LAST_ADMIN_REQUIRED` ngăn mất Admin hoạt động cuối cùng. `ROLE_ASSIGNMENT_MISMATCH` báo phân công không phù hợp với role.

GET và PATCH `/users/me` trả thêm hai cờ chỉ đọc cho chủ tài khoản. `hasPassword` phản ánh `users.password_hash IS NOT NULL`. `googleLinked` phản ánh sự tồn tại của bản ghi Google tương ứng trong `user_external_identities`. Cả hai có thể cùng đúng. API quản trị không trả hai cờ này.

## JWT, quyền nghiệp vụ và scope

[auth-env.js](../../config/auth-env.js) đọc `AUTH_ISSUER` (cinebook-core), `AUTH_AUDIENCE` (cinebook-web), `JWT_ACCESS_KEY_ID`, `JWT_ACCESS_PRIVATE_KEY` (PKCS#8 Ed25519), `JWT_ACCESS_PUBLIC_KEY` (SPKI) hoặc bộ khóa xác minh `JWT_ACCESS_PUBLIC_KEYS_JSON`. Cấp khóa qua môi trường bảo mật. TTL mặc định theo giây cho `JWT_ACCESS_TTL_SECONDS` là 900, `REFRESH_TTL_SECONDS` 604800, `EMAIL_VERIFICATION_TTL_SECONDS` 86400 và `PASSWORD_RESET_TTL_SECONDS` 1800.

[authenticate](../../middlewares/auth.js) giới hạn thuật toán EdDSA, kiểm tra khóa, issuer, audience, thời hạn và UUID của `sub` (user), `sid` (family). User phải ACTIVE. Family phải thuộc user, chưa bị thu hồi hoặc đánh dấu reuse. Nếu family có `security_version`, phiên bản phải khớp user. Role và assignment đang hiệu lực được đọc từ server.

| Actor    | Phạm vi theo implementation                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest    | Không có mã role DB. Route công khai hoặc xác thực tùy chọn vẫn áp dụng điều kiện sở hữu, ví dụ [truy cập vé khách](../booking-tickets/router.js)                                           |
| Customer | Role `customer` khi đăng ký. Xem booking và vé của mình theo guard của [booking-tickets](../booking-tickets/router.js)                                                                      |
| Staff    | `staff` được kiểm tra danh sách tham dự, verify QR và check-in trong phạm vi được giao                                                                                                      |
| Manager  | `manager` quản lý [suất](../showtimes/showtimes.routes.js), xem [báo cáo](../reports/reports.routes.js) và [booking](../admin-bookings/router.js) theo scope, cũng nằm trong guard check-in |
| Admin    | `admin` quản trị Users và catalog, được hủy booking vận hành. Bỏ lọc cụm khi guard cho phép Admin. Không mặc định có quyền với endpoint chỉ cho chủ sở hữu                                  |

`authorize` giới hạn role hiệu lực trước khi `scopeToCinema` xét cụm. Với Manager ở A và Staff ở B, route chỉ cho Manager không thể dùng assignment B. Không dùng danh sách cụm tổng hợp thay `clusterIdsByRole`. Ngoài scope có thể trả 404 hoặc 403 theo resolver. Kiểm tra owner là bước riêng.

## Google OIDC có điều kiện

[Runtime assembly](../../shared/runtime-assembly.js) nạp cấu hình, [index.js](index.js) chỉ tạo router khi bật. `GOOGLE_OIDC_ENABLED` điều khiển tính năng, `GOOGLE_OIDC_LINK_ENABLED` điều khiển liên kết, và `GOOGLE_OIDC_SIGNUP_ENABLED` (mặc định tắt) cho phép tự tạo tài khoản `customer` lần đầu qua Google khi đồng thời bật cờ chính sách DB `oidc_policy_versions.signup_enabled` và email Google đã xác minh thuộc nhà cung cấp có thẩm quyền. Không tự liên kết khi email đã tồn tại trên hệ thống và chỉ tài khoản role `customer` thuần mới được phép không có mật khẩu cục bộ.

Dưới `/api/v1/auth/google`, [router](oidc.router.js) cung cấp GET `/capabilities` để đọc khả năng, POST `/start` để khởi tạo, GET `/callback` để nhận phản hồi provider, POST `/preview` và `/complete` để xem trước và hoàn tất, POST `/cancel` để hủy. POST dùng parser giới hạn 8 KiB. Callback có thể trả HTML hoặc chuyển hướng, không áp dụng giả định JSON cho mọi phản hồi.

Xem [schema](oidc.schemas.js), [policy](oidc-policy.js), [provider](oidc-provider.js), [security](oidc-security.js), [service](oidc.service.js) và [repository](oidc.repository.js). Kiểm tra state, nonce, PKCE, `canonicalCallbackUrl` khớp `GOOGLE_OIDC_REDIRECT_URI` và cookie ràng buộc trình duyệt. Tại `/complete`, mọi nhánh lỗi terminal đều **commit** trạng thái `FAILED`/`CANCELLED`/`EXPIRED` (`markCompleteTerminal`) trước khi ném `AppError`, và đánh dấu `CONSUMED` trước khi tạo phiên mới. Định danh ngoài dựa trên `provider` và `subject`; không liên kết tự động dựa vào email trùng.

## Lược đồ và bất biến

Nguồn là [migration Core](../../db/migrations), đặc biệt 202612140001–003, 005 và 202612270001–004. Các ràng buộc unique bên dưới cũng tạo index duy nhất trong PostgreSQL.

| Bảng                                                               | Khóa, index hoặc điều kiện quan trọng                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`, `roles`, `user_roles`                                     | `uq_users_email_normalized` trên `lower(btrim(email))`, CHECK trạng thái, `security_version` không âm. `roles.code` unique với bốn mã. PK ghép `(user_id, role_id)` tham chiếu hai bảng                                                         |
| `user_cluster_assignments`                                         | FK tới user và `cinema_clusters`, unique `(user_id, cluster_id, assignment_role)`, lọc theo `active`                                                                                                                                            |
| `email_verification_tokens`, `password_reset_tokens`               | FK user, `token_hash` unique trên từng bảng                                                                                                                                                                                                     |
| `refresh_token_families`, `refresh_tokens`                         | Family thuộc user, `idx_rtf_user_auth_method_active` hỗ trợ tìm phiên. Hash refresh unique, FK family và FK tự tham chiếu token thay thế                                                                                                        |
| `user_external_identities`                                         | FK user, `uq_uei_provider_subject`, `uq_uei_user_provider`, `idx_uei_user_id`                                                                                                                                                                   |
| `oidc_policy_versions`, `oidc_browser_epochs`, `oidc_transactions` | Chính sách singleton, epoch theo binding. Giao dịch tham chiếu binding và user liên kết khi cần. Unique state hash, finish hash, confirmation ID. `uq_oidc_tx_active_per_binding` giới hạn giao dịch đang mở. Index thời hạn hỗ trợ dọn dữ liệu |

CR-09 dùng constraint trigger trì hoãn trên user, identity và role để bảo toàn phương thức đăng nhập. User không có mật khẩu chỉ được giữ role Customer thuần. Mutation liên quan phải dùng READ COMMITTED hoặc SERIALIZABLE. Kiểm tra cả lỗi khi commit transaction.

## Xử lý lỗi và kiểm thử

Đọc `error.code` và đối chiếu `error.requestId` với request ID. Không ghi lại token, cookie, URL callback hoặc nội dung email. Các route nhạy cảm có limiter riêng và response không lưu cache.

- 400 `INVALID_TOKEN`, 409 `TOKEN_ALREADY_USED`, 410 `TOKEN_EXPIRED` phân biệt token không hợp lệ, đã dùng và quá hạn.
- 401 `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN` hoặc `REFRESH_REUSE_DETECTED`. Dừng vòng refresh nếu phiên không còn hợp lệ.
- 403 `EMAIL_NOT_VERIFIED`, `ACCOUNT_LOCKED`, `INVALID_ORIGIN` hoặc thiếu quyền. Với 409 `EMAIL_ALREADY_REGISTERED`, không tạo thêm user.
- 422 cho dữ liệu không đạt schema. 429 cần tôn trọng `Retry-After`. Không chuyển lỗi nội bộ của Notification thành thông báo chứa chi tiết nhạy cảm.

Chạy từ gốc repo. **VERIFIED** hai suite đầu đã pass trong lượt 5 suite của Core, gồm kiểm tra Bearer, scope, schema và primitive OIDC. Đây là test cục bộ, không gọi Google thật.

```sh
npm test -w @cinebook/core-service -- tests/auth.test.js tests/ext02-oidc-security.test.js --maxWorkers=1
```

**IMPLEMENTED_NOT_TESTED** trong lượt này. Chuẩn bị `CORE_TEST_DATABASE_URL` trỏ PostgreSQL 17 dùng riêng cho test trước khi chạy các suite DB. Xem [test API](../../../tests/auth-api.db.test.js), [schema](../../../tests/tv1-auth-db.test.js), [scope](../../../tests/tv1-targeted-rbac-scope.db.test.js), [lock](../../../tests/tv1-auth-governed-lock.test.js) và [các suite ext02](../../../tests/). Kiểm tra điều kiện skip và quyền fixture của từng file.

```sh
npm test -w @cinebook/core-service -- tests/auth-api.db.test.js tests/tv1-auth-db.test.js tests/tv1-targeted-rbac-scope.db.test.js tests/tv1-auth-governed-lock.test.js --maxWorkers=1
npm test -w @cinebook/core-service -- tests/ext02- --maxWorkers=1
```
