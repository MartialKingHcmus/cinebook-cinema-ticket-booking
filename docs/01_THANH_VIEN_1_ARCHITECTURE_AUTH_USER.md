# TV1 – VÕ MINH KHOA (TRƯỞNG NHÓM) – SYSTEM FOUNDATION, AUTHENTICATION & USER MANAGEMENT

> **Vai trò:** phụ trách nền tảng Core Service, Authentication, Authorization, User Management; điều phối tích hợp kỹ thuật và hỗ trợ TV4 ở phần nền tảng, contract, auth/scope và review.
>
> **Phạm vi:** đây là bản mô tả công việc triển khai đề xuất dựa trên yêu cầu đồ án gốc. Những endpoint, bảng dữ liệu và cấu trúc thư mục bên dưới là đề xuất kỹ thuật để nhóm thống nhất, không phải nguyên văn bắt buộc của đề.

## 1. Mục tiêu và trách nhiệm

Bạn chịu trách nhiệm xây dựng nền móng kỹ thuật để các module Core Service có thể phát triển độc lập và tích hợp được. Module Authentication/Authorization phải bảo vệ được toàn bộ API cần đăng nhập, kiểm soát đúng 5 vai trò và giới hạn dữ liệu theo cụm rạp.

### Phạm vi sở hữu

- Khởi tạo cấu trúc `core-service` và các thành phần dùng chung của Core Service.
- Cấu hình Express 5, ES Module, middleware chung, error handling, logging, request ID, health check.
- Cấu hình kết nối PostgreSQL và Knex cho Core Service; thiết lập migration/seed framework.
- Đăng ký, đăng nhập, đăng xuất, xác thực email, đổi mật khẩu, quên/đặt lại mật khẩu.
- JWT Access Token 15 phút; Refresh Token rotation, hash, phát hiện reuse và thu hồi token family.
- RBAC cho guest, customer, staff, manager, admin.
- Middleware `authenticate`, `authorize`, `scopeToCinema` và kiểm tra quyền sở hữu tài nguyên.
- Quản lý hồ sơ người dùng và API quản trị người dùng.
- Tích hợp với Notification Service để gửi email xác thực/đặt lại mật khẩu thông qua API nội bộ do Thành viên 5 cung cấp.
- Điều phối kỹ thuật: theo dõi contract/API dùng chung, thứ tự tích hợp, CI và các điểm nghẽn phụ thuộc; không thay owner module viết toàn bộ tính năng của họ.
- Hỗ trợ TV4: chuẩn bị middleware auth/scope, error handling, request ID, DB/transaction conventions; review thiết kế giữ ghế và check-in; cùng gỡ lỗi integration/test khi booking kết nối TV2/TV3/TV5.
- Viết test, OpenAPI, README và hướng dẫn chạy module.

### Không sở hữu trực tiếp

- CRUD cụm rạp, phòng, ghế vật lý, bảng giá, combo: Thành viên 2.
- Phim, thể loại, suất chiếu: Thành viên 3.
- Giữ ghế theo suất chiếu, booking, vé, check-in: Thành viên 4.
- Payment Service, Notification Service và logic gửi email: Thành viên 5.

Thành viên 1 xây middleware dùng chung, nhưng không tự ý viết thay nghiệp vụ của các module khác.

### Trách nhiệm DBA

TV1 quản trị role, credential, ACL, migration shared, backup và restore của cả ba PostgreSQL database. TV1 thiết kế bảng Core Auth/User và review migration của các owner theo [chính sách quản trị database và AI](database/database-governance-and-security.md).

### Hỗ trợ TV4 mà không chồng quyền sở hữu

- **TV4 vẫn sở hữu** `seat-reservations`, `bookings`, `tickets`, `check-ins`, schema/migration của các bảng này, API nghiệp vụ và UI booking.
- TV1 cung cấp API/middleware dùng chung và review các rủi ro về auth, scope, transaction boundary, idempotency và error contract. TV1 chỉ sửa file TV4 khi có task phối hợp rõ ràng và TV4 đồng ý review.
- Với race condition giữ ghế, TV1 hỗ trợ thiết kế/review và kiểm tra hướng xử lý ở mức tích hợp; TV4 triển khai logic, migration và test sở hữu module.
- TV1 có thể cùng TV4 dựng test tích hợp xuyên service, nhưng không được ghi nhận test/review là thay thế cho bàn giao code của TV4.
- Điều phối nên tập trung vào unblock và chốt quyết định; không biến TV1 thành người duyệt mọi chi tiết hoặc điểm nghẽn của các PR độc lập.

## 2. Công việc chi tiết

### 2.1. Khởi tạo nền tảng Core Service

- Tạo Express app theo ES Module (`"type": "module"`).
- Tách cấu hình app và khởi động server để test có thể import app mà không mở port.
- Cấu hình biến môi trường và kiểm tra biến bắt buộc khi startup.
- Cấu hình `helmet`, `cors`, `cookie-parser`, `express-rate-limit`, `compression`.
- Cấu hình giới hạn kích thước body.
- Tạo middleware request ID; chuyển request ID khi gọi service khác.
- Dùng Pino/Pino HTTP để log JSON; không log mật khẩu, token, API key, dữ liệu nhạy cảm.
- Tạo error handler tập trung; chuẩn hóa mã lỗi và HTTP status.
- Tạo `/health` hoặc `/health/live` và `/health/ready`.
- Tạo Knex config, connection pool, migration và seed command.
- Tạo test database riêng; không chạy test phá dữ liệu development.

### 2.2. Authentication

Các chức năng cần xử lý:

1. Đăng ký customer bằng email và mật khẩu.
2. Băm mật khẩu bằng bcrypt; không lưu mật khẩu dạng rõ.
3. Tạo token xác thực email; token xác thực chỉ dùng một lần và có thời hạn.
4. Gửi email xác thực thông qua Notification Service.
5. Chỉ cho phép đăng nhập theo chính sách xác thực email mà nhóm thống nhất.
6. Đăng nhập và phát hành Access Token JWT.
7. Access Token có thời hạn 15 phút, chỉ lưu trong bộ nhớ ở Front-end theo yêu cầu đề.
8. Refresh Token là chuỗi ngẫu nhiên có entropy cao; chỉ lưu hash ở database.
9. Refresh Token đặt trong cookie `HttpOnly`, `Secure`, `SameSite=Strict`, giới hạn `Path` phù hợp.
10. Khi refresh thành công phải rotate: token cũ bị vô hiệu hóa, token mới được phát hành.
11. Phát hiện refresh token cũ bị sử dụng lại; thu hồi toàn bộ token family tương ứng.
12. Thu hồi phiên khi logout, đổi mật khẩu hoặc khóa tài khoản.
13. Đổi mật khẩu cần xác minh mật khẩu hiện tại; sau khi đổi phải thu hồi các phiên theo yêu cầu đề.
14. Quên mật khẩu và đặt lại mật khẩu bằng token dùng một lần.
15. Không trả thông tin giúp kẻ tấn công dò email có tồn tại hay không trong luồng quên mật khẩu.

### 2.3. Authorization và RBAC

Triển khai 5 vai trò theo tài liệu gốc:

| Role | Quyền tổng quát |
|---|---|
| `guest` | Xem phim/lịch chiếu; tìm kiếm; đặt vé guest; tra cứu/hủy theo mã đặt chỗ và chính sách. |
| `customer` | Quyền guest; hồ sơ; lịch sử đặt vé. |
| `staff` | Soát vé và xem danh sách khán giả trong cụm rạp được gán. |
| `manager` | Quyền staff; quản lý suất chiếu, xem đặt chỗ và báo cáo trong cụm rạp được gán. |
| `admin` | Quản trị toàn hệ thống. |

Yêu cầu triển khai:

- `authenticate`: xác minh chữ ký JWT, `iss`, `aud`, `exp`, thuật toán cho phép và trạng thái tài khoản.
- `authorize`: kiểm tra role/permission ở server trên từng endpoint cần bảo vệ.
- `scopeToCinema`: xác minh staff/manager có thuộc cụm rạp đang thao tác.
- Kiểm tra quyền sở hữu booking/ticket/user profile; không dựa vào ID do client gửi mà không xác minh.
- Trả 404 cho tài nguyên của người khác theo yêu cầu chống IDOR.
- Không coi việc ẩn nút ở Front-end là biện pháp phân quyền.
- Viết unit test riêng cho permission matrix.

### 2.4. User Management

- Xem thông tin tài khoản hiện tại (`me`).
- Cập nhật hồ sơ cá nhân theo whitelist trường được phép.
- Xem danh sách người dùng dành cho admin; lọc, phân trang.
- Xem chi tiết người dùng theo quyền.
- Khóa/mở khóa tài khoản theo quyền admin.
- Quản lý role và gán role theo quy tắc nhóm thống nhất.
- Quản lý quan hệ nhân viên/quản lý với cụm rạp. Bảng gán user–cluster do TV1 sở hữu; TV2/TV3/TV4/TV5 dùng middleware scope để giới hạn dữ liệu theo cluster.
- Không cho phép người dùng tự nâng role qua request cập nhật profile.

## 3. Thiết kế dữ liệu đề xuất

Các bảng thuộc quyền sở hữu TV1 trong Core DB:

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `users` | Tài khoản | `id`, `email`, `password_hash` (bắt buộc), `full_name`, `phone`, `email_verified_at`, `status`, `created_at`, `updated_at` |
| `roles` | Danh mục vai trò | `id`, `code`, `name` |
| `user_roles` | Gán role | `user_id`, `role_id` |
| `user_cluster_assignments` | Gán staff/manager vào cụm rạp | `user_id`, `cluster_id`, `assignment_role`, `active` |
| `refresh_token_families` | Nhóm phiên refresh | `id`, `user_id`, `revoked_at`, `reuse_detected_at`, `created_at` |
| `refresh_tokens` | Refresh token đã hash | `id`, `family_id`, `token_hash`, `expires_at`, `used_at`, `revoked_at`, `replaced_by_id` |
| `email_verification_tokens` | Token xác thực email | `id`, `user_id`, `token_hash`, `expires_at`, `used_at` |
| `password_reset_tokens` | Token reset mật khẩu | `id`, `user_id`, `token_hash`, `expires_at`, `used_at` |

Quy tắc:

- Tên bảng/cột dùng tiếng Anh và `snake_case`.
- PK/FK có kiểu thống nhất toàn Core DB (nhóm chọn UUID hoặc BIGINT và ghi vào quyết định kiến trúc).
- Email có unique constraint; chuẩn hóa email trước khi lưu.
- Không lưu token gốc nếu chỉ cần xác minh hash.
- Không thêm cột vào bảng của thành viên khác khi chưa thống nhất qua issue/PR.

## 4. API đề xuất

Prefix: `/api/v1`.

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `POST` | `/auth/register` | Đăng ký customer | Public |
| `POST` | `/auth/verify-email` | Xác thực email | Public + token |
| `POST` | `/auth/resend-verification` | Gửi lại email xác thực với phản hồi không lộ tài khoản | Public |
| `POST` | `/auth/login` | Đăng nhập | Public |
| `POST` | `/auth/refresh` | Rotate refresh token | Cookie refresh |
| `POST` | `/auth/logout` | Thu hồi phiên | Cookie/đăng nhập |
| `POST` | `/auth/forgot-password` | Yêu cầu reset mật khẩu | Public |
| `POST` | `/auth/reset-password` | Đặt mật khẩu mới | Public + token |
| `POST` | `/auth/change-password` | Đổi mật khẩu | Customer/staff/manager/admin |
| `GET` | `/users/me` | Hồ sơ hiện tại | Authenticated |
| `PATCH` | `/users/me` | Cập nhật hồ sơ | Authenticated |
| `GET` | `/admin/users` | Danh sách người dùng | Admin |
| `GET` | `/admin/users/:userId` | Chi tiết người dùng | Admin |
| `PATCH` | `/admin/users/:userId/status` | Khóa/mở tài khoản | Admin |
| `PUT` | `/admin/users/:userId/roles` | Cập nhật role | Admin |
| `GET` | `/admin/users/:userId/clusters` | Xem gán cụm rạp | Admin |
| `PUT` | `/admin/users/:userId/clusters` | Thay tập gán cụm rạp | Admin |

Đây là danh sách phạm vi. DTO/claim/cookie/role/scope/response và 17 operation cụ thể nằm ở [TV1 Auth contract Proposed](api-contracts/tv1-auth-api.md), [OpenAPI Draft](api-contracts/tv1-openapi.draft.json), [mock](api-contracts/examples/tv1-examples.json) và [permission registry](api-contracts/endpoint-registry.md); provider/consumer phải duyệt trước code tích hợp. Nhân sự tự đăng ký/xác thực email, sau đó admin gán role và cluster; không có luồng mời nhân sự trong MVP. `users`/role/cluster/refresh bảng TV1 và migration order ở [ERD tổng](database/system-erd-and-order.md).

## 5. Bảo mật bắt buộc cần hoàn thành

- JWT: Access Token 15 phút, chỉ lưu trong memory; secret/key từ env tối thiểu 32 byte nếu dùng thuật toán đối xứng; validate signature, `iss`, `aud`, `exp`, algorithm allowlist.
- Refresh Token: random opaque token, lưu hash; cookie HttpOnly/Secure/SameSite Strict/Path giới hạn; rotation; reuse detection; revoke family.
- CSRF/CORS: endpoint dùng cookie phải kiểm tra Origin; CORS allowlist; không dùng wildcard với credentials.
- Rate limit: login, forgot password, reset password, refresh.
- IDOR: mọi API lấy user/session/resource theo ID đều phải kiểm tra quyền sở hữu.
- DTO: tuyệt đối không trả `password_hash`, `token_hash`, refresh token hoặc dữ liệu nội bộ.
- Không ghi token hoặc mật khẩu vào log.
- Cấu hình secret riêng cho local/test/staging/production.

## 6. Kiểm thử cần có

Mỗi module tối thiểu 8 trường hợp unit test theo đề. Gợi ý danh sách:

- Đăng ký thành công.
- Email trùng.
- Mật khẩu không đạt policy.
- Đăng nhập sai mật khẩu.
- Đăng nhập tài khoản chưa xác thực email (nếu policy yêu cầu).
- JWT hợp lệ.
- JWT hết hạn.
- JWT sai chữ ký.
- JWT `alg: none` bị từ chối.
- Sai `iss` hoặc `aud`.
- Refresh token hợp lệ được rotate.
- Refresh token cũ bị reuse → 401 và revoke family.
- Logout thu hồi phiên.
- Đổi mật khẩu thu hồi phiên cũ.
- Customer gọi API admin → 403.
- Manager truy cập tài nguyên thuộc cụm rạp khác → 404 theo quy tắc chống IDOR.
- Response không chứa `password_hash` hoặc `token_hash`.

Integration test phải có trường hợp thành công và lỗi cho từng endpoint chính. Chạy `npm audit` trong CI.

## 7. Front-end thuộc module

- Trang đăng nhập, đăng ký, xác thực email.
- Quên mật khẩu, đặt lại mật khẩu, đổi mật khẩu.
- Trang hồ sơ và chỉnh sửa hồ sơ.
- Admin user list/detail/lock/role management.
- Auth provider/store: Access Token chỉ giữ trong memory; không lưu access token vào localStorage/sessionStorage.
- Route guard chỉ cải thiện trải nghiệm; server vẫn là nơi quyết định quyền.
- Xử lý refresh khi nhận 401 theo một cơ chế tập trung; tránh nhiều request refresh đồng thời.
- Loading, error, empty state và thông báo thành công.

## 8. Cấu trúc thư mục đề xuất

```text
services/core-service/src/
├── app.js
├── server.js
├── config/
│   ├── env.js
│   ├── database.js
│   └── security.js
├── db/
│   ├── knexfile.js
│   ├── migrations/
│   └── seeds/
├── middlewares/
│   ├── authenticate.js
│   ├── authorize.js
│   ├── scope-to-cinema.js
│   ├── request-id.js
│   ├── validate.js
│   └── error-handler.js
├── modules/
│   ├── auth/
│   │   ├── auth.routes.js
│   │   ├── auth.controller.js
│   │   ├── auth.service.js
│   │   ├── auth.repository.js
│   │   ├── auth.schema.js
│   │   └── auth.test.js
│   └── users/
│       ├── users.routes.js
│       ├── users.controller.js
│       ├── users.service.js
│       ├── users.repository.js
│       ├── users.schema.js
│       └── users.test.js
├── shared/
│   ├── errors/
│   ├── http/
│   ├── logger/
│   ├── security/
│   └── utils/
└── docs/
    └── README.md

apps/web/src/features/auth/
├── api/
├── components/
├── hooks/
├── pages/
├── schemas/
└── index.js
```

## 9. Kết quả cần bàn giao

- Core Service khởi động được, kết nối Core PostgreSQL.
- Migration/seed của module auth/user chạy được.
- Đăng ký, xác thực email, đăng nhập, refresh, logout hoạt động.
- RBAC và scope theo cinema hoạt động ở server.
- User profile và admin user management hoạt động.
- OpenAPI cho toàn bộ endpoint thuộc module.
- Unit/integration tests và kết quả test.
- README: chức năng, endpoint, bảng dữ liệu, biến môi trường, cách chạy, cách test.
- PR nhỏ, có test và được review.

## 10. Tài liệu tham khảo

- Express 5: https://expressjs.com/en/5x/api.html
- Node.js API: https://nodejs.org/docs/latest/api/
- PostgreSQL 17: https://www.postgresql.org/docs/17/
- Knex: https://knexjs.org/guide/
- Zod: https://zod.dev/
- jose: https://github.com/panva/jose
- OWASP Authentication Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
- OWASP Authorization Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
- OWASP JWT Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_for_Java_Cheat_Sheet.html
- OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- React: https://react.dev/learn
- React Router: https://reactrouter.com/

## 11. Checklist hoàn thành

- [ ] Thống nhất API contract với TV2–TV5.
- [ ] Thống nhất role/permission matrix.
- [ ] Thống nhất ID và quy tắc timestamp với cả nhóm.
- [ ] Migration và seed chạy được từ database trống.
- [ ] JWT đáp ứng toàn bộ yêu cầu mục 3.1.
- [ ] Refresh token rotation và reuse detection đã test.
- [ ] RBAC/IDOR đã test.
- [ ] Không lộ dữ liệu nhạy cảm trong response/log.
- [ ] Front-end auth flow hoạt động.
- [ ] OpenAPI, README, tests được cập nhật.
- [ ] PR được review và CI xanh.

## Đầu ra Giai đoạn 1 trước khi code tích hợp

- **User stories/use cases:** đăng ký, xác thực email, đăng nhập/refresh/logout, quản lý hồ sơ và phân quyền theo cluster; ghi actor, luồng chính/lỗi và tiêu chí nghiệm thu.
- **ERD:** bảng user/role/token/`user_cluster_assignments`, PK/FK/index và thứ tự migration sau `cinema_clusters` của TV2. Tổng hợp ERD Core/Payment/Notification từ sơ đồ do các TV cung cấp; không tự thiết kế thay bảng của owner khác.
- **Contract:** access JWT claims, role/scope middleware, auth/user API, response/error envelope và contract gửi email xác thực/reset với TV5; mô tả OpenAPI/schema và quyền theo endpoint.
- **Mock data:** ví dụ JSON success/error của auth và user, tài khoản demo từng vai trò, ví dụ token claims **không có secret thật**; cùng TV5 xác nhận payload email.
- **Review:** TV2–TV5 xác nhận auth/scope và response dùng được; TV2 xác nhận FK cluster; TV5 xác nhận email contract. TV1 theo dõi việc provider/consumer duyệt các contract chung, không tự duyệt hộ họ.

Trước khi demo/bảo vệ, đối chiếu phần TV1 trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; lưu PR, kết quả test, sơ đồ và số đo thực tế để trả lời.
