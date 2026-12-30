# Booking Tickets Module (TV4)

## Chức năng

[Router](router.js) và [service](service.js) trong module này xử lý cả vé điện tử và soát vé. Chọn luồng theo người thực hiện:

- **Khách vãng lai:** tra cứu đơn theo mã để nhận thông tin đã che. Muốn mở vé có QR, cần xác minh thông tin liên hệ qua `POST /tickets/:ticketCode/access`.
- **Khách đã đăng nhập:** xem lịch sử và mở vé thuộc tài khoản hiện tại. Ảnh QR nhúng trong email dùng đường dẫn ký HMAC riêng.
- **Nhân viên soát vé:** gọi `POST /staff/check-ins/verify` để kiểm tra vé mà không đổi trạng thái. Sau khi nhân viên xác nhận, gọi `POST /staff/check-ins`. Kết quả verify không giữ chỗ cho lần quét. Chỉ lần ghi nguyên tử thành công mới xác nhận vé đã được dùng.

## Endpoints (`/api/v1`)

| Method | Path                                     | Quyền                                       | Trạng thái tích hợp                                                                                    |
| ------ | ---------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET`  | `/bookings/:bookingCode`                 | Public (IP + bookingCode rate limit)        | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS` (`runtime-assembly`) |
| `POST` | `/tickets/:ticketCode/access`            | Public (IP rate limit, verify contact)      | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS`                      |
| `GET`  | `/tickets/email-qr/:ticketId/:signature` | Public (ký HMAC, IP rate limit)             | Trả ảnh QR PNG nhúng trong email `BOOKING_TICKETS_QR`                                                  |
| `GET`  | `/users/me/bookings`                     | `CUSTOMER` (chủ sở hữu `req.user.id`)       | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS`                      |
| `GET`  | `/tickets/:ticketCode`                   | `CUSTOMER` (chủ sở hữu vé)                  | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS`                      |
| `GET`  | `/staff/showtimes/:showtimeId/attendees` | `STAFF`, `MANAGER`, `ADMIN` (cluster scope) | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS`                      |
| `POST` | `/staff/check-ins/verify`                | `STAFF`, `MANAGER`, `ADMIN` (cluster scope) | Xác minh vé chỉ đọc (không thay đổi trạng thái vé) trước khi check-in                                  |
| `POST` | `/staff/check-ins`                       | `STAFF`, `MANAGER`, `ADMIN` (cluster scope) | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_BOOKING_TICKETS`                      |

Lưu ý tích hợp runtime (`services/core-service/src/shared/runtime-assembly.js`): bật qua `ENABLE_TV4_BOOKING_TICKETS`, bắt buộc `TICKET_QR_SECRET_V1` (>= 32 ký tự) và hỗ trợ key rotation tùy chọn qua `TICKET_QR_SECRET_V2` (>= 32 ký tự). Mọi response đều gắn `Cache-Control: no-store`.

## Bảng dữ liệu và phân quyền

Đọc chủ yếu trên **C13 (`bookings`)**, **C14 (`booking_seats`)**, **C15 (`tickets`)** và cập nhật trạng thái check-in nguyên tử trên **C15** (`status = 'CHECKED_IN'`, `checked_in_at`, `checked_in_by`).

- **Public lookup & Guest access:** Che thông tin PII (masking qua `maskEmail`, `maskName`, `maskPhone`). Endpoint `/bookings/:bookingCode` áp dụng đồng thời 2 lớp rate limiter (theo IP và theo `bookingCode`, mặc định 30 req/60s); mã sai định dạng trả `400 INVALID_REQUEST` nếu chưa bị giới hạn, vượt ngưỡng trả `429 RATE_LIMITED`. Guest phải cung cấp thông tin khớp khi gọi `POST /tickets/:ticketCode/access` mới nhận được dữ liệu vé và QR token dẫn xuất từ `qrSecrets`.
- **Customer routes:** Yêu cầu `authenticate`, `requireVerifiedActor` và `authorize('CUSTOMER')`. Luôn lọc theo `req.user.id`; không tiết lộ vé thuộc người dùng khác (`404 TICKET_NOT_FOUND`).
- **Staff routes:** Yêu cầu `STAFF`, `MANAGER` hoặc `ADMIN` và kiểm tra cluster scope qua `listStaffUserActiveClusterIds` (ADMIN toàn cục, STAFF/MANAGER chỉ thao tác suất chiếu trong cụm rạp được phân công).
- **Check-in nguyên tử (`checkInTicketAtomically`):** Tìm vé theo `qr_token_hash` (SHA-256 của token QR hợp lệ), đối chiếu showtime (`422 TICKET_WRONG_SHOWTIME`), cửa sổ check-in sớm `checkInLeadMinutes` (mặc định 60 phút), trạng thái đơn và vé; chống race double check-in và trả `409 TICKET_ALREADY_USED` kèm metadata lần check-in trước, hoặc `409 TICKET_CANCELLED` / `409 BOOKING_NOT_CONFIRMED`.
- Escape ký tự wildcard LIKE (`escapeLikeLiteral`) cho các truy vấn tìm kiếm.

## Mã lỗi miền chính

- `400 INVALID_REQUEST`
- `401 UNAUTHENTICATED`
- `403 FORBIDDEN`
- `404 BOOKING_NOT_FOUND` / `SHOWTIME_NOT_FOUND` / `TICKET_NOT_FOUND`
- `409 TICKET_CANCELLED` / `BOOKING_NOT_CONFIRMED` / `TICKET_ALREADY_USED`
- `422 VALIDATION_ERROR` / `TICKET_WRONG_SHOWTIME` / `CHECKIN_WINDOW_CLOSED`
- `429 RATE_LIMITED`

## Cấu trúc mã nguồn

- `index.js`: factory `createBookingTicketsModule` và exports (gồm OpenAPI registration).
- `router.js`: `createPublicBookingTicketsRouter`, `createCustomerBookingTicketsRouter`, `createStaffBookingTicketsRouter`.
- `service.js`: logic che PII, phân quyền cluster scope, dẫn xuất QR token và check-in.
- `repository.js`: `createPostgresBookingTicketsRepository` với các truy vấn tra cứu và `checkInTicketAtomically`.
- `crypto.js`: `deriveQrToken`, `hashQrToken`, `resolveQrSecret`, `isValidQrTokenFormat`, `escapeLikeLiteral`, `maskEmail`, `maskName`, `maskPhone`.
- `schemas.js` & `errors.js`: Zod schemas, OpenAPI registrations, `AppError`, `sendSuccessResponse`, `sendPaginatedResponse`, `sendErrorResponse`.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- tests/booking-tickets.domain.test.js tests/booking-tickets.api.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/booking-tickets.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
