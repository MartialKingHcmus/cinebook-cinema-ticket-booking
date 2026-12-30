# Cinebook Core Service

Core là API nghiệp vụ của Cinebook. Web gọi Core để xác thực, xem lịch chiếu, giữ ghế, đặt vé và quản trị. Core sở hữu dữ liệu nghiệp vụ trong PostgreSQL. Payment xử lý giao dịch, Notification chuyển thư. Hai dịch vụ trao đổi với Core qua HTTP nội bộ, không cần đọc chung bảng.

## Cách đọc bằng chứng

Mốc đối chiếu là develop `cbe3f999b2555df9ff06d8edcbafac807f5c078c`. Trạng thái áp dụng cho từng nhận định.

- **VERIFIED** — đã đối chiếu trực tiếp khai báo route, mount, migration hoặc script. Về hành vi, chỉ năm suite ghi ở cuối có kết quả chạy trong lượt tài liệu này.
- **IMPLEMENTED_NOT_TESTED** — có implementation, chưa chạy xác nhận luồng tương ứng trong lượt này. Mặc định áp dụng cho hành vi API, worker và tích hợp DB bên dưới.
- **NOT_VERIFIED** — chưa xác nhận cấu hình triển khai, migration history, ACL thực tế, dịch vụ ngoài, tỷ lệ coverage hoặc E2E trên môi trường đích.

## Khởi động cục bộ

Dùng Node.js >=22, npm workspaces và PostgreSQL 17. Chạy từ **gốc repository** trên bản checkout mới. `npm ci` thay thế dependencies cục bộ. Cấp biến môi trường cho từng tiến trình qua môi trường chạy. Script `dev:core` không tự đọc file môi trường ở gốc.

1. Chạy `npm ci` để cài theo lockfile và liên kết `@cinebook/contracts`.
2. Chuẩn bị database riêng theo [quy tắc governance](../../docs/database/database-governance-and-security.md). Sau khi provision role và schema, cấp `CORE_MIGRATION_DATABASE_URL` cho tiến trình migration với đúng migrator. Chạy `npm run migrate:governed -w @cinebook/core-service`. [CLI](../../infra/postgres/governance/migrate-cli.js) từ chối truyền thông tin đăng nhập trên dòng lệnh.
3. Trên **DB demo cô lập** đã migrate, dùng phiên seed được phép ghi fixture. [Knexfile](knexfile.js) đọc `CORE_DATABASE_URL`. Chạy `npm run seed:run -w @cinebook/core-service`. [Seeds 01–08](src/db/seeds) tạo role, catalog, assignment, giá, phim, suất, tồn ghế và dữ liệu UI theo điều kiện từng script. Seed 01 chỉ tạo tài khoản demo khi có `CORE_SEED_DEMO_PASSWORD` hợp lệ ở development/test. Thư mục `seeds-showcase` nằm ngoài đường dẫn này. Script `seed:run` tại root có mục đích khác.
4. Mở phiên runtime dùng role ứng dụng với `CORE_DATABASE_URL` riêng. Chạy `npm run dev:core` (watch) hoặc `npm run start -w @cinebook/core-service`. Không cấp quyền DDL cho runtime. `npm run migrate:latest -w @cinebook/core-service` là đường Knex trực tiếp dùng URL của Knexfile, chỉ phù hợp DB thử nghiệm biệt lập đã cấp đúng quyền.
5. Với port mặc định, gọi `GET http://localhost:3001/health` rồi `GET http://localhost:3001/ready`. Nếu health 200 và ready 503, kiểm tra kết nối và quyền DB trước. Ready không kiểm chứng mail, thanh toán hay đủ toàn bộ migration.

### Cấu hình và điều kiện mount

| Nguồn                                                                | Cấu hình cần biết                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [env.js](src/config/env.js)                                          | `CORE_PORT` mặc định 3001, `CORE_DATABASE_URL` PostgreSQL, `WEB_ORIGIN` mặc định `http://localhost:5173`, `CORE_DB_POOL_MIN` và `CORE_DB_POOL_MAX` mặc định 0/10                                                                                                                                           |
| [Auth](src/config/auth-env.js)                                       | `ENABLE_CORE_AUTH`, issuer, audience và khóa JWT. `ENABLE_CORE_AUTH_EMAIL` cần Notification. Xem [Auth và Users](src/modules/auth/README.md)                                                                                                                                                               |
| [Runtime assembly](src/shared/runtime-assembly.js)                   | `ENABLE_TV4_SEAT_RESERVATIONS`, `ENABLE_TV4_BOOKINGS`, `ENABLE_TV4_BOOKING_TICKETS`, `ENABLE_TV4_ADMIN_BOOKINGS`, `ENABLE_TV5_REPORTS_CLIENT` điều khiển các module tương ứng. Một số tính năng kéo theo yêu cầu Auth. Thiếu khóa giữ ghế, QR, xác thực webhook hoặc client bắt buộc có thể chặn khởi động |
| [S2S](src/config/s2s-env.js) và [clients](src/shared/s2s-clients.js) | Cấu hình đích Payment/Notification và thông tin xác thực dịch vụ theo chiều gọi. Reports cần Payment Facts. `ENABLE_CORE_MOCK_PAYMENT_PROXY` chỉ dùng profile được phép. `ENABLE_CORE_VNPAY_CHECKOUT` là cờ riêng                                                                                          |
| [server.js](src/server.js)                                           | `ENABLE_CORE_BOOKING_SWEEPER` cần Bookings. `ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER` điều khiển chuyển trạng thái suất độc lập. `ENABLE_TV4_SEAT_AVAILABILITY_WS` cần Seat Reservations                                                                                                                     |

## Kiến trúc và đường đi của request

[server.js](src/server.js) nối cấu hình, DB, HTTP server, worker và vòng đời shutdown. [app.js](src/app.js) tạo Express app, gắn request ID, Helmet, CORS, cookie parser, nén, probe, limiter và các router. [runtime-assembly.js](src/shared/runtime-assembly.js) ghép router bảo vệ với middleware Auth và dependency từng feature.

TV2/TV3 thường tách routes → controller → service → repository. Auth và nhiều router TV4 xử lý HTTP ngay trong router rồi gọi service. Schema kiểm tra đầu vào, service quyết định nghiệp vụ, tầng truy vấn thực hiện đọc và transaction. Ví dụ khi đặt vé, tra [giữ ghế](src/modules/seat-reservations/) trước, [booking](src/modules/bookings/) nhận giữ chỗ và gọi Payment, webhook cập nhật nghiệp vụ, [booking-tickets](src/modules/booking-tickets/) phục vụ tra cứu và soát vé. Không dùng trạng thái trả về trên URL trình duyệt để xác nhận thanh toán.

## Danh mục route theo module

**VERIFIED về khai báo**. Ghép tiền tố `/api/v1` vào mỗi path trong bảng. Mỗi động từ áp dụng cho các path sau nó đến dấu chấm. Quyền cuối cùng phụ thuộc guard, ownership và scope tại server. Các đường dẫn ngoài tiền tố nằm dưới bảng.

| Module và source                                                                                  | Method và path tương đối                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Auth](src/modules/auth/auth.router.js)                                                           | POST `/auth/register`, `/auth/verify-email`, `/auth/resend-verification`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/change-password`                                 |
| [Users](src/modules/auth/users.router.js)                                                         | GET/PATCH `/users/me`. GET `/admin/users`, `/admin/users/:userId`. PATCH `/admin/users/:userId/status`. PUT `/admin/users/:userId/roles`. GET/PUT `/admin/users/:userId/clusters`                                                  |
| [Google OIDC tùy cấu hình](src/modules/auth/oidc.router.js)                                       | GET `/auth/google/capabilities`, `/auth/google/callback`. POST `/auth/google/start`, `/auth/google/preview`, `/auth/google/complete`, `/auth/google/cancel`                                                                        |
| [Cinemas](src/modules/cinemas/cinemas.routes.js)                                                  | GET `/cinemas`. GET/POST `/admin/cinema-clusters`. GET/PATCH `/admin/cinema-clusters/:clusterId`. POST `/admin/cinemas`. PATCH `/admin/cinemas/:cinemaId`                                                                          |
| [Catalog theo quyền](src/shared/runtime-assembly.js)                                              | GET `/admin/cinemas`, `/admin/combos`, `/manager/cinemas`, `/manager/cinemas/:cinemaId/rooms`                                                                                                                                      |
| [Rooms](src/modules/rooms/rooms.routes.js), [Seats](src/modules/seats/seats.routes.js)            | GET `/cinemas/:cinemaId/rooms`, `/rooms/:roomId/seats`. POST `/admin/cinemas/:cinemaId/rooms`. PATCH `/admin/rooms/:roomId`. PUT `/admin/rooms/:roomId/seats`                                                                      |
| [Pricing](src/modules/pricing/pricing.routes.js), [Combos](src/modules/combos/combos.routes.js)   | POST `/pricing/quote`. GET/POST `/admin/pricing-rules`. PATCH `/admin/pricing-rules/:ruleId`. GET `/combos`. POST `/admin/combos`. PATCH `/admin/combos/:comboId`                                                                  |
| [Genres](src/modules/genres/genres.routes.js)                                                     | GET `/genres`. POST `/admin/genres`. PATCH/DELETE `/admin/genres/:genreId`                                                                                                                                                         |
| [Movies](src/modules/movies/movies.routes.js)                                                     | GET `/movies`, `/movies/suggestions`, `/movies/:movieId`. GET/POST `/admin/movies`. GET/PATCH/DELETE `/admin/movies/:movieId`                                                                                                      |
| [Showtimes](src/modules/showtimes/showtimes.routes.js)                                            | GET `/showtimes`, `/showtimes/:showtimeId`, `/movies/:movieId/showtimes`, `/cinemas/:cinemaId/showtimes`. GET/POST `/manager/showtimes`. GET/PATCH `/manager/showtimes/:showtimeId`. POST `/manager/showtimes/:showtimeId/publish` |
| [Seat reservations](src/modules/seat-reservations/router.js)                                      | GET `/showtimes/:showtimeId/seats`. POST `/showtimes/:showtimeId/seat-holds`. DELETE `/seat-holds/:holdId`                                                                                                                         |
| [Bookings](src/modules/bookings/router.js)                                                        | POST `/bookings`, `/bookings/:bookingCode/cancel`, `/bookings/:bookingCode/mock-payment` (proxy có điều kiện)                                                                                                                      |
| [Booking, vé và check-in](src/modules/booking-tickets/router.js)                                  | GET `/bookings/:bookingCode`, `/users/me/bookings`, `/tickets/:ticketCode`, `/staff/showtimes/:showtimeId/attendees`. POST `/tickets/:ticketCode/access`, `/staff/check-ins/verify`, `/staff/check-ins`                            |
| [Admin bookings](src/modules/admin-bookings/router.js)                                            | GET `/manager/bookings`, `/manager/bookings/:bookingId`. POST `/admin/bookings/:bookingId/cancel`                                                                                                                                  |
| [Reports](src/modules/reports/reports.routes.js) và [views](src/modules/reports/reports.views.js) | GET `/reports/overview`, `/reports/revenue`, `/reports/tickets`, `/reports/occupancy`, `/reports/by-movie`, `/reports/by-cinema`                                                                                                   |

- [App](src/app.js) phục vụ GET `/health`, `/ready`, `/openapi.json` và Swagger UI tại `/docs`. [SSR](src/modules/movies/movies-share.routes.js) trả HTML tại GET `/share/movies/:movieId`, có handler báo thiếu ID tại `/share/movies/`.
- [Webhook](src/modules/bookings/router.js) nhận POST `/internal/payment-events` từ Payment. [WebSocket](src/modules/seat-reservations/availability-ws.js) xử lý upgrade `/ws/v1/showtimes/:showtimeId/seats` trên HTTP server.
- [Registry OpenAPI](src/shared/openapi.js) mô tả cả feature tùy chọn. Đối chiếu [endpoint registry](../../docs/api-contracts/endpoint-registry.md) với mount thực tế khi gặp 404. Ví dụ SSR và WS nằm ngoài luồng JSON, các thao tác quản trị rạp, phòng, ghế, giá và combo có trong spec nhưng yêu cầu quyền Admin khi gọi. Các thư mục `users`, `tickets`, `check-ins` không đại diện router độc lập.

## PostgreSQL và quan hệ

[24 migration Core](src/db/migrations) khai báo **35 bảng nghiệp vụ**. Không tính bảng lịch sử/khóa của Knex. Đọc theo thứ tự migration, gồm cả FK bổ sung sau khi tạo hai phía.

| Nhóm     | Quan hệ                                                                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity | `users` ↔ `roles` qua `user_roles`. `user_cluster_assignments` nối user với `cinema_clusters` theo role. `email_verification_tokens`, `password_reset_tokens` thuộc user                                                  |
| Session  | `users` → `refresh_token_families` → `refresh_tokens`. `user_external_identities` gắn user. `oidc_transactions` tham chiếu `oidc_browser_epochs` và có thể gắn user khi liên kết. `oidc_policy_versions` lưu chính sách   |
| Rạp      | `cinema_clusters` → `cinemas` → `rooms` → `seats`. `seat_types` phân loại ghế. `pricing_rules` áp dụng theo điều kiện giá. `combos` → `combo_items`                                                                       |
| Lịch     | `movies` ↔ `genres` qua `movie_genres`. `showtimes` gắn phim với phòng. `showtime_seats` là tồn ghế theo suất                                                                                                             |
| Đặt vé   | `seat_holds` → `seat_hold_items`. `bookings` → `booking_seats`, `booking_combos`, `booking_events`. `tickets` ràng buộc duy nhất theo `booking_seat_id`. `payment_webhook_events` và `idempotency_keys` phục vụ xử lý lặp |

Đối chiếu [ERD và thứ tự tạo](../../docs/database/system-erd-and-order.md). Khi sửa layout phải xét ghế đã được tham chiếu. Trạng thái hiện trên SeatMap có thể thay đổi trước lúc hold, nên kết quả ghi tại server là quyết định cuối cùng.

Migration [refund email outbox](src/db/migrations/202612290001_tv4_refund_email_outbox.js) bổ sung `refund_email_outbox`. Khóa chính `refund_id` phân biệt từng khoản hoàn. `booking_id` tham chiếu `bookings.id`. Trạng thái gửi thông báo được theo dõi riêng với kết quả hoàn tiền.

## Quyền, lỗi và vận hành

[Middleware](src/middlewares/auth.js) xác thực Bearer, kiểm tra phiên rồi giới hạn role và cụm. Không lấy quyền Manager từ assignment Staff. Các route Guest vẫn có bước xác minh quyền đối với hold, booking hoặc vé. Check-in dùng hai bước verify và ghi nhận. Router Staff cho phép Staff, Manager và Admin theo scope, dù mô tả trong [contract TV4](../../docs/api-contracts/tv4-booking-api.md) có thể hẹp hơn.

[Response](../../packages/contracts/src/http-responses.js) trả `data` và `meta.requestId` với JSON thành công, có metadata phân trang khi cần. [Error](../../packages/contracts/src/http-errors.js) trả `error.code`, `message`, `requestId` và `details` khi cho phép, đều bên trong `error`. Không parse message để quyết định nghiệp vụ. Phân biệt 401 (phiên), 403 (quyền), 404 (không tìm thấy hoặc che scope), 409 (xung đột), 422 (validation) và 503 (chưa sẵn sàng). Với 429 đọc `Retry-After`, tránh phát lại thao tác ghi khi chưa đảm bảo idempotency.

Limiter chung mặc định 120 yêu cầu/60 giây, hai probe đứng trước limiter. Một số endpoint có giới hạn riêng. Khi điều tra dùng request ID và mã lỗi, không lưu header xác thực, query token, cookie, QR hoặc payload người dùng.

## Kiểm thử

Từ root, chọn lệnh phù hợp trong [package.json](package.json). `build` kiểm tra cú pháp app/server, `openapi:check` sinh spec rồi lint. Dùng `CORE_TEST_DATABASE_URL` chỉ cho DB test biệt lập, theo điều kiện trong từng suite. Không tính suite bị skip là PASS.

```sh
npm run build -w @cinebook/core-service
npm run openapi:check -w @cinebook/core-service
npm test -w @cinebook/core-service
npm run test:coverage -w @cinebook/core-service
```

[Vitest](vitest.config.js) đặt ngưỡng lines 60%. **VERIFIED** 43/43 test case trong bản sao có cùng nội dung Core và contracts sau chuẩn hóa LF, không đo coverage. Lệnh tái lập cho [năm suite](tests/) dưới đây.

```sh
npm test -w @cinebook/core-service -- tests/auth.test.js tests/health.test.js tests/http-errors.test.js tests/ext02-oidc-security.test.js tests/booking-tickets.api.test.js --maxWorkers=1
```
