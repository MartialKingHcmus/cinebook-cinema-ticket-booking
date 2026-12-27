# Seat Reservations Module (TV4)

## Chức năng

Cung cấp sơ đồ ghế theo suất chiếu (`GET /showtimes/:showtimeId/seats`), giữ ghế nguyên tử TTL 7 phút (`POST /showtimes/:showtimeId/seat-holds`), và nhả ghế giữ sớm (`DELETE /seat-holds/:holdId`) cho cả khách vãng lai (`GUEST` qua signed cookie `cbk_guest_sid` + `X-Hold-Token`) và khách hàng đã đăng nhập (`CUSTOMER`). Áp dụng quy tắc ghép cặp ghế `COUPLE` nguyên tử, `Idempotency-Key` bắt buộc, `ETag`/`304` khi polling hợp lệ và bootstrap session khách vãng lai an toàn.

## Endpoints (`/api/v1`)

| Method   | Path                                | Quyền                                      | Trạng thái tích hợp                                                                                      |
| -------- | ----------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `GET`    | `/showtimes/:showtimeId/seats`      | Public (`optionalAuthenticate`)            | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_SEAT_RESERVATIONS` (`runtime-assembly`) |
| `POST`   | `/showtimes/:showtimeId/seat-holds` | Public / Customer (`optionalAuthenticate`) | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_SEAT_RESERVATIONS`                      |
| `DELETE` | `/seat-holds/:holdId`               | Hold owner (`userId` hoặc `X-Hold-Token`)  | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_SEAT_RESERVATIONS`                      |

Lưu ý tích hợp runtime (`services/core-service/src/shared/runtime-assembly.js`): module hiện được kích hoạt theo cờ `ENABLE_TV4_SEAT_RESERVATIONS` và yêu cầu `SEAT_HOLD_SECRET` (>= 32 ký tự); các giá trị `SEAT_GUEST_SESSION_SECRET` và `SEAT_IP_HASH_PEPPER` mặc định fallback về `holdSecret` nếu chưa tách riêng.

EXT-04 bổ sung WebSocket tùy chọn tại `/ws/v1/showtimes/:showtimeId/seats`; bật bằng `ENABLE_TV4_SEAT_AVAILABILITY_WS=true` cùng với `ENABLE_TV4_SEAT_RESERVATIONS=true`. Mặc định WebSocket tắt; REST SeatMap và polling 5 giây vẫn là nguồn dữ liệu dự phòng/chính thức. Gateway hiện chỉ hỗ trợ broadcast trong một Core instance. Xem [EXT-04 contract](../../../../../docs/api-contracts/tv4-ext04-seat-availability-ws.md).

## Bảng dữ liệu và protocol khóa

Sử dụng các bảng **C12 (`showtime_seats`, `seat_holds`)**, **C13 (`seat_hold_items`)** và **C14 (`idempotency_keys`)** (không sửa migration đã merge).

Protocol khóa tuân theo thứ tự toàn hệ thống:
`movies (FOR SHARE) → rooms (FOR SHARE) → showtimes (FOR SHARE) → showtime_seats (FOR UPDATE, sắp xếp seatId tăng dần) → seat_holds (FOR UPDATE)`.

- Dùng PostgreSQL advisory locks cho phạm vi khách vãng lai (`acquireGuestSessionAdvisoryLock`, `acquireGuestIpAdvisoryLock`) và giới hạn giữ ghế active mỗi khách (`acquireCustomerShowtimeAdvisoryLock`) để chống race tạo quá quota (`guestMaxActiveHolds`, mặc định 3) hoặc hai hold active cùng `(user_id, showtime_id)`.
- Mọi thao tác tạo/thay hold lấy advisory lock theo `showtimeId` trước các advisory lock theo actor. Lock này tuần tự hóa orphan-seat validation theo toàn suất chiếu để hai customer/guest giữ hai ghế khác nhau không cùng tạo ra một ghế lẻ.
- Khi `replaceHoldId` + `replaceHoldToken` được truyền để thay đổi lựa chọn ghế, transaction khóa hold cũ và tập ghế hợp nhất trước khi chuyển trạng thái CAS `ACTIVE -> RELEASED` và tạo hold mới.
- **Guest bootstrap vs ETag/304:** Trong nhánh `needsGuestBootstrap` (cookie `cbk_guest_sid` thiếu, sai chữ ký hoặc hết hạn), router bỏ qua `If-None-Match`, cấp cookie `httpOnly` `sameSite=lax` `path=/api/v1`, đặt `Cache-Control: private, no-store` và ghi JSON qua `res.end()` để tránh Express tự chuyển thành `304 Not Modified`. Nhánh valid guest session và authenticated polling giữ nguyên `Cache-Control: private, no-cache`, `Vary: Cookie, Authorization`, `ETag` và `304`.
- Nếu request gửi header `Authorization` nhưng middleware không xác thực được `req.user.id`, `requireVerifiedOptionalUser` fail-closed trả `401 UNAUTHORIZED` thay vì giáng cấp xuống guest.

## Quy tắc nghiệp vụ và mã lỗi chính

- Ghế `COUPLE` phải được chọn/nhả đủ cặp; validate bằng `validateSeatSelection` và phân bổ giá bằng `allocateCoupleSeatPrices`.
- Quy tắc ghế lẻ (_orphan seat_, `validateNoOrphanSeats`): không cho phép chọn hoặc cập nhật hold để lại 1 ghế `AVAILABLE` đơn độc bị kẹp giữa hai ghế đã đặt/giữ/chọn trong cùng một block hàng liên tục (tách block tại lối đi `positionX` nhảy bậc hoặc ghế `BLOCKED`/`INACTIVE`); cho phép lấp ghế lẻ đã tồn tại sẵn. Vi phạm trả `422 ORPHAN_SEAT_NOT_ALLOWED`.
- Giá ghế lấy qua adapter TV2 (`createTv2PricingProvider`); thiếu hoặc lỗi provider trả `503 PRICING_UNAVAILABLE`.
- Hold token (`deriveHoldToken`/`verifyHoldToken`) dùng chữ ký versioned (`holdKeyVersion`), không lộ raw secret hay IP gốc (hash với `ipHashPepper`).
- Các mã lỗi miền chính: `400 INVALID_REQUEST`, `401 UNAUTHORIZED` / `GUEST_SESSION_REQUIRED`, `404 SHOWTIME_NOT_FOUND` / `HOLD_NOT_FOUND`, `409 SHOWTIME_NOT_ON_SALE` / `SHOWTIME_NOT_SELLABLE` / `SEAT_CONFLICT` / `IDEMPOTENCY_CONFLICT` / `HOLD_ALREADY_CONVERTED`, `422 VALIDATION_ERROR` / `INVALID_COUPLE_GROUP` / `ORPHAN_SEAT_NOT_ALLOWED`, `429 GUEST_HOLD_LIMIT_REACHED`, `503 PRICING_UNAVAILABLE`.

## Cấu trúc mã nguồn

- `index.js`: factory `createSeatReservationsModule` và các exports dùng chung.
- `router.js`: Express router (`/showtimes/:showtimeId/seats`, `/showtimes/:showtimeId/seat-holds`, `/seat-holds/:holdId`).
- `service.js`: orchestration cho seat map, guest session, create/replace/release hold và idempotency replay.
- `repository.js`: `createPostgresSeatReservationStore` với CAS state transitions và advisory locks.
- `couple-seats.js`: kiểm tra tính nguyên tử của ghế đôi và phân bổ giá nhóm.
- `orphan-seats.js`: kiểm tra quy tắc chống chừa 1 ghế trống lẻ giữa hai ghế đã chọn/giữ/đặt (`findOrphanSeats`, `validateNoOrphanSeats`).
- `pricing-adapter.js`: tích hợp `quoteShowtimeSeats` từ TV2 Pricing Service.
- `schemas.js`: Zod validation schemas cho params, headers (`Idempotency-Key`), body và `registerSeatReservationsOpenApi`.
- `tokens.js`: `computeSeatMapEtag`, `deriveHoldToken`, `verifyHoldToken`, `issueGuestSessionCookie`, `verifyGuestSessionCookie`, `hashClientIp`.
- `errors.js`: `DomainError`, `formatZodValidationDetails`, `resolveRequestId`, `sendErrorResponse`.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- tests/seat-reservations.domain.test.js tests/seat-reservations.tokens.test.js tests/seat-reservations.api.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/seat-reservations.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
