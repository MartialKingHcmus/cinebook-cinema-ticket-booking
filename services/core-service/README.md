# Cinebook Core Service

Core là dịch vụ API nghiệp vụ trung tâm của Cinebook (Express 5, Knex, PostgreSQL 17). Web gọi Core để xác thực, duyệt danh mục/lịch chiếu, giữ ghế, đặt vé, tra cứu/gửi lại email vé, soát vé QR và xem báo cáo. Core sở hữu `core_db` (**25 migrations** trên mốc **RC.6**); Payment xử lý giao dịch/hoàn tiền và Notification chuyển email qua HTTP nội bộ.

## Khởi động cục bộ

Yêu cầu **Node.js 22+**, npm workspaces và **PostgreSQL 17**. Chạy từ **gốc repository**:

**Chạy thử toàn hệ thống:** làm theo [README gốc](../../README.md) và chọn một [bộ dữ liệu local](../../docs/database/README.md). Compose tự chạy `db-governed-init`. Không chạy thêm migration hoặc seed bằng tài khoản ứng dụng.

**Phát triển Core bằng Node:**

1. Chạy `npm ci` tại gốc repository để cài dependency và liên kết `@cinebook/contracts`.
2. Nếu đã khởi tạo DB bằng Compose, chuyển sang bước 3. Với PostgreSQL riêng, provision theo [quy tắc governance](../../docs/database/database-governance-and-security.md). Trong phiên migrator được cấp `CORE_MIGRATION_DATABASE_URL`, chạy `npm run migrate:governed -w @cinebook/core-service`. Lệnh này chỉ chạy migration. [Showcase](src/db/seeds-showcase/README.md) tách khỏi dữ liệu demo thông thường.
3. Mở terminal runtime riêng, cấp `CORE_DATABASE_URL` cho `cb_core_app` cùng các biến cần cho module đang bật. Chọn một trong hai lệnh:

   ```bash
   npm run dev:core                        # Theo dõi thay đổi khi phát triển
   npm run start -w @cinebook/core-service # Chạy một tiến trình, không watch
   ```

4. Kiểm tra `GET http://localhost:3001/health` và `GET http://localhost:3001/ready` (mong đợi `200`). Mở `/docs` để xem Swagger UI hoặc `/openapi.json` để đọc đặc tả.

## Cấu hình chính

| Nguồn                                                                             | Biến / Ý nghĩa                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [env.js](src/config/env.js)                                                       | `CORE_PORT` (`3001`), `CORE_DATABASE_URL`, `WEB_ORIGIN` (`http://localhost:5173`), `CORE_DB_POOL_MIN`/`CORE_DB_POOL_MAX` (`0`/`10`), `CINEBOOK_DEPLOYMENT_PROFILE` (opt-in `cloud-demo`)                                                                     |
| [auth-env.js](src/config/auth-env.js)                                             | `ENABLE_CORE_AUTH`, issuer/audience, khóa Ed25519 JWT, `ENABLE_CORE_AUTH_EMAIL`, `GOOGLE_OIDC_ENABLED`, `GOOGLE_OIDC_LINK_ENABLED`, `GOOGLE_OIDC_SIGNUP_ENABLED` (mặc định tắt, [ADR-0003](../../docs/adr/0003-google-oidc-customer-signup-and-recovery.md)) |
| [runtime-assembly.js](src/shared/runtime-assembly.js)                             | `ENABLE_TV4_SEAT_RESERVATIONS`, `ENABLE_TV4_BOOKINGS`, `ENABLE_TV4_BOOKING_TICKETS`, `ENABLE_TV4_ADMIN_BOOKINGS`, `ENABLE_TV5_REPORTS_CLIENT`                                                                                                                |
| [s2s-env.js](src/config/s2s-env.js) & [s2s-clients.js](src/shared/s2s-clients.js) | URL & khóa gọi Payment/Notification, `ENABLE_CORE_MOCK_PAYMENT_PROXY`, `ENABLE_CORE_VNPAY_CHECKOUT`                                                                                                                                                          |
| [server.js](src/server.js)                                                        | `ENABLE_CORE_BOOKING_SWEEPER`, `ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER`, `ENABLE_TV4_SEAT_AVAILABILITY_WS`                                                                                                                                                    |

## Kiến trúc và đường đi của request

- [server.js](src/server.js) điều phối cấu hình, pool DB, HTTP server, background worker và graceful shutdown.
- [app.js](src/app.js) khởi tạo Express app, gắn `X-Request-Id`, Helmet, CORS whitelist, cookie parser, rate limiter, probes (`/health`, `/ready`), Swagger UI (`/docs`), SSR share route và các router.
- [runtime-assembly.js](src/shared/runtime-assembly.js) gắn các router bảo vệ cùng middleware `authenticate` / `authorize` / `scopeToCinema` và dependency từng feature.

## Danh mục route theo module (`/api/v1`)

| Module                             | README / Source                                                                                       | Method & Path tương đối                                                                                                                                                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth                               | [README](src/modules/auth/README.md) · [router](src/modules/auth/auth.router.js)                      | `POST /auth/register`, `/auth/verify-email`, `/auth/resend-verification`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password`                                                |
| Users & RBAC                       | [README](src/modules/auth/README.md) · [router](src/modules/auth/users.router.js)                     | `GET/PATCH /users/me`; `GET /admin/users`, `/admin/users/:userId`; `PATCH /admin/users/:userId/status`; `PUT /admin/users/:userId/roles`; `GET/PUT /admin/users/:userId/clusters`                                                                 |
| Google OIDC (`EXT-02`)             | [README](src/modules/auth/README.md) · [router](src/modules/auth/oidc.router.js)                      | `GET /auth/google/capabilities`, `/auth/google/callback`; `POST /auth/google/start`, `/auth/google/preview`, `/auth/google/complete`, `/auth/google/cancel`                                                                                       |
| Cinemas & Clusters                 | [README](src/modules/cinemas/README.md) · [routes](src/modules/cinemas/cinemas.routes.js)             | `GET /cinemas`, `/admin/cinemas`, `/manager/cinemas`; `GET/POST /admin/cinema-clusters`; `GET/PATCH /admin/cinema-clusters/:clusterId`; `POST /admin/cinemas`; `PATCH /admin/cinemas/:cinemaId`                                                   |
| Rooms & Seats                      | [Rooms](src/modules/rooms/README.md) · [Seats](src/modules/seats/README.md)                           | `GET /cinemas/:cinemaId/rooms`, `/manager/cinemas/:cinemaId/rooms`, `/rooms/:roomId/seats`; `POST /admin/cinemas/:cinemaId/rooms`; `PATCH /admin/rooms/:roomId`; `PUT /admin/rooms/:roomId/seats`                                                 |
| Pricing & Combos                   | [Pricing](src/modules/pricing/README.md) · [Combos](src/modules/combos/README.md)                     | `POST /pricing/quote`; `GET/POST /admin/pricing-rules`; `PATCH /admin/pricing-rules/:ruleId`; `GET /combos`, `/admin/combos`; `POST /admin/combos`; `PATCH /admin/combos/:comboId`                                                                |
| Genres & Movies                    | [Genres](src/modules/genres/README.md) · [Movies](src/modules/movies/README.md)                       | `GET /genres`; `POST /admin/genres`; `PATCH/DELETE /admin/genres/:genreId`; `GET /movies`, `/movies/suggestions`, `/movies/:movieId`; `GET/POST /admin/movies`; `GET/PATCH/DELETE /admin/movies/:movieId`                                         |
| Showtimes                          | [README](src/modules/showtimes/README.md) · [routes](src/modules/showtimes/showtimes.routes.js)       | `GET /showtimes`, `/showtimes/:showtimeId`, `/movies/:movieId/showtimes`, `/cinemas/:cinemaId/showtimes`; `GET/POST /manager/showtimes`; `GET/PATCH /manager/showtimes/:showtimeId`; `POST /manager/showtimes/:showtimeId/publish`                |
| Seat Reservations                  | [README](src/modules/seat-reservations/README.md) · [router](src/modules/seat-reservations/router.js) | `GET /showtimes/:showtimeId/seats`; `POST /showtimes/:showtimeId/seat-holds`; `DELETE /seat-holds/:holdId`                                                                                                                                        |
| Bookings & Checkout                | [README](src/modules/bookings/README.md) · [router](src/modules/bookings/router.js)                   | `GET /bookings/payment-options`; `POST /bookings`, `/bookings/:bookingCode/cancel`, `/bookings/:bookingCode/resend-email`, `/bookings/:bookingCode/mock-payment`                                                                                  |
| Booking Lookup, Tickets & Check-in | [README](src/modules/booking-tickets/README.md) · [router](src/modules/booking-tickets/router.js)     | `GET /bookings/:bookingCode`, `/users/me/bookings`, `/tickets/:ticketCode`, `/tickets/email-qr/:ticketId/:signature`, `/staff/showtimes/:showtimeId/attendees`; `POST /tickets/:ticketCode/access`, `/staff/check-ins/verify`, `/staff/check-ins` |
| Admin Bookings & Refund Review     | [README](src/modules/admin-bookings/README.md) · [router](src/modules/admin-bookings/router.js)       | `GET /manager/bookings`, `/manager/bookings/:bookingId`; `POST /admin/bookings/:bookingId/cancel`; `GET/POST /admin/bookings/:bookingId/refund-review`                                                                                            |
| Reports                            | [README](src/modules/reports/README.md) · [routes](src/modules/reports/reports.routes.js)             | `GET /reports/overview`, `/reports/revenue`, `/reports/tickets`, `/reports/occupancy`, `/reports/by-movie`, `/reports/by-cinema`                                                                                                                  |

**Đường dẫn ngoài `/api/v1`:**

- `GET /health`, `GET /ready`, `GET /openapi.json`, `GET /docs` (Swagger UI).
- `GET /share/movies/:movieId` (HTML SSR chia sẻ phim).
- `POST /internal/payment-events` (Webhook HMAC từ Payment Service).
- `WS /ws/v1/showtimes/:showtimeId/seats` (tùy chọn `ENABLE_TV4_SEAT_AVAILABILITY_WS`).

Toàn bộ các thao tác Admin TV2 (`cinemas`, `rooms`, `seats`, `pricing-rules`, `combos`) đều đã được đăng ký đầy đủ trong [src/shared/openapi.js](src/shared/openapi.js) kèm `bearerAuth`.

## PostgreSQL (`25` migrations)

Thư mục [src/db/migrations](src/db/migrations) gồm **25 file migration** (chi tiết baseline tại [docs/database/system-erd-and-order.md](../../docs/database/system-erd-and-order.md)):

| Nhóm bảng                      | Thành phần chính                                                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity & RBAC                | `users`, `roles`, `user_roles`, `user_cluster_assignments`, `email_verification_tokens`, `password_reset_tokens`                                          |
| Session & Google OIDC          | `refresh_token_families`, `refresh_tokens`, `user_external_identities`, `oidc_transactions`, `oidc_browser_epochs`, `oidc_policy_versions`                |
| Rạp, phòng, ghế, giá, combo    | `cinema_clusters`, `cinemas`, `rooms`, `seats`, `seat_types`, `pricing_rules`, `combos`, `combo_items`                                                    |
| Phim & lịch chiếu              | `movies` (có `backdrop_url`), `genres`, `movie_genres`, `showtimes`, `showtime_seats`                                                                     |
| Đặt vé, vé & sự kiện           | `seat_holds`, `seat_hold_items`, `bookings`, `booking_seats`, `booking_combos`, `booking_events`, `tickets`, `payment_webhook_events`, `idempotency_keys` |
| Hoàn tiền & email outbox (mới) | `refund_email_outbox` (`202612290001_tv4_refund_email_outbox.js`) và cột đối soát thủ công (`202612300002_tv4_manual_refund.js`)                          |

## Bảo mật, xử lý lỗi và kiểm thử

- Middleware [auth.js](src/middlewares/auth.js) xác thực Bearer EdDSA, kiểm tra trạng thái phiên trong DB rồi giới hạn vai trò & cụm (`clusterIdsByRole`).
- Chuẩn phản hồi thống nhất từ `@cinebook/contracts`: thành công `{ data, meta.requestId }`, lỗi `{ error: { code, message, details?, requestId } }`.
- Limiter mặc định `120` yêu cầu / `60s`; các endpoint nhạy cảm có giới hạn riêng. Log không chứa token, cookie, mã QR hoặc PII thô.

```bash
npm run build -w @cinebook/core-service
npm run openapi:check -w @cinebook/core-service
npm test -w @cinebook/core-service
npm run test:coverage -w @cinebook/core-service
```

Bộ test DB yêu cầu `CORE_TEST_DATABASE_URL` trỏ tới PostgreSQL 17 loopback sạch (xem [docs/database/test-infrastructure.md](../../docs/database/test-infrastructure.md)). Ngưỡng coverage của Vitest là `60%` lines.
