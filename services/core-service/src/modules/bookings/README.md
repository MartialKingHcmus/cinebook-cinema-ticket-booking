# Bookings Module (TV4)

## Chức năng

Quản lý toàn bộ vòng đời đặt vé sau khi giữ ghế: tạo đơn `PENDING_PAYMENT` (`POST /api/v1/bookings`) có tính giá server-authoritative từ TV2 Pricing & Combo, xử lý webhook thanh toán có chữ ký HMAC (`POST /internal/payment-events`), hủy đơn/hoàn tiền dùng chung (`POST /api/v1/bookings/:bookingCode/cancel` và `refundService`), sinh vé & QR hash, đóng gói immutable email snapshot cho Notification Service, và chạy background sweeper thu hồi booking/hold quá hạn cũng như retry hoàn tiền/thông báo.

## Endpoints

| Method | Path                                   | Quyền                                     | Trạng thái tích hợp                                                                                                                                                                                                                                                                    |
| ------ | -------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/bookings`                     | Hold owner (`userId` hoặc `X-Hold-Token`) | Export qua `createBookingsModule` / `createBookingsRouter` (mount dưới `/api/v1`); **chưa mount** trong `app.js` / `runtime-assembly.js` (router Payment đã có trên `develop`, chờ mount runtime ở PR `#73` & `M065-D09-01`)                                                           |
| `POST` | `/api/v1/bookings/:bookingCode/cancel` | Chủ đơn (`userId` hoặc guest `email`)     | Export qua `createBookingsModule` / `createBookingsRouter` (mount dưới `/api/v1`, có rate limiter mặc định 30 req/60s); **chưa mount** trực tiếp                                                                                                                                       |
| `POST` | `/internal/payment-events`             | Payment Service (HMAC raw body `±300s`)   | Export qua `createPaymentWebhookRouter` (route `/payment-events` mount dưới `/internal`, dùng `express.raw`, limit `1mb`, khớp `bookings/schemas.js` & `payment-service/src/shared/webhook-dispatcher.js`); **chưa mount** trong runtime, chờ mount runtime ở PR `#73` & `M065-PAY-01` |

Lưu ý: `createRefundService` + `createPostgresBookingStore` đã được tái sử dụng trực tiếp trong `runtime-assembly.js` cho module `admin-bookings` (`ENABLE_TV4_ADMIN_BOOKINGS`). Các cờ `ENABLE_DEFERRED_NOTIFICATION_DISPATCH` (`M065-D09-01`) và `ENABLE_DEFERRED_PAYMENT_WEBHOOKS` (`M065-PAY-01`) hiện fail-closed chặn khởi động cho tới khi TV4/TV5 hoàn tất các gate tích hợp S2S liên quan.

## Bảng dữ liệu và protocol khóa

Sử dụng các bảng **C13 (`bookings`)**, **C14 (`booking_seats`, `booking_combos`, `payment_webhook_events`, `idempotency_keys`)**, **C15 (`tickets`)**, **C16 (`booking_events`)**, cùng cập nhật trạng thái CAS trên **C12 (`showtime_seats`, `seat_holds`)**.

Protocol khóa tuân thủ chiều tăng dần toàn cục để tránh deadlock:
`showtime_seats (FOR UPDATE, sorted seatIds) → seat_holds (FOR UPDATE) → bookings (FOR UPDATE)`.

- **Checkout (`checkout-service.js`):** Đọc lại giá ghế và combo từ `pricingProvider` (TV2) trên server; đối chiếu với `acceptedTotalVnd` của client và trả `409 PRICE_CHANGED` nếu lệch giá, `422 CHECKOUT_TOTAL_ZERO` nếu tổng <= 0. Yêu cầu `Idempotency-Key` bắt buộc (replay trả `200`, tạo mới trả `201`).
- **Webhook (`webhook-service.js`):** Bắt buộc raw JSON body để verify chữ ký HMAC và độ lệch timestamp (`verifyWebhookSignature`). Kiểm tra chéo số tiền (`422 AMOUNT_MISMATCH`) và idempotency theo event/payment. Khi xác nhận `CONFIRMED`, sinh mã vé (`generateTicketCode`), dẫn xuất/hash QR token (`deriveQrToken` / `hashQrToken` — không lưu raw QR token trong DB), và ghi immutable snapshot `BOOKING_TICKETS_EMAIL_SNAPSHOT` vào `booking_events` (không chứa raw QR token, không expose qua API DTO/log).
- **Refund (`refund-service.js`):** Dùng chung cho cả customer/guest cancel và admin operational cancel. Fail-closed khi gặp `CONFIRMED + FAILED` (không tự động retry trong sweeper), trả `409 REFUND_IN_PROGRESS` khi đang đối soát thủ công, và `409 REFUND_STATE_CONFLICT` khi trạng thái hoàn tiền xung đột (frontend cần refresh authoritative state thay vì tự replay cancel).
- **Sweeper (`sweeper.js`):** Gồm 4 tác vụ quét theo batch (`batchLimit = 25`):
  - `expirePendingBookings()`: khóa ghế → hold → booking, kiểm lại `clock` trước khi chuyển `PENDING_PAYMENT -> EXPIRED`.
  - `expireActiveSeatHolds()`: khóa ghế → hold, kiểm lại `clock` trước khi nhả hold quá hạn.
  - `processRefundRetries()`: bỏ qua `CONFIRMED + FAILED`, chuyển `MANUAL_REVIEW` nếu vượt `refundSlaMs` (mặc định 5 phút) hoặc giới hạn `maxLateRefundAttempts` (mặc định 5).
  - Notification retry dùng `notification-payload.js` và `findNotificationRetryCandidateIds(limit)`; hiện lưu ý blocker `M065-D09-01` về lịch backoff/deadline cứng `confirmed_at + 15m` theo GOV-D09 đang chờ đồng bộ ở `runtime-assembly.js`.

## Mã lỗi miền chính

- `400 INVALID_REQUEST`
- `401 INVALID_WEBHOOK_SIGNATURE`
- `404 BOOKING_NOT_FOUND` / `HOLD_NOT_FOUND` / `SHOWTIME_NOT_FOUND`
- `409 PRICE_CHANGED` / `SHOWTIME_NOT_SELLABLE` / `SEAT_CONFLICT` / `REFUND_IN_PROGRESS` / `REFUND_STATE_CONFLICT`
- `422 VALIDATION_ERROR` / `CHECKOUT_TOTAL_ZERO` / `AMOUNT_MISMATCH`
- `429 RATE_LIMITED`
- `500 INTERNAL_ERROR`

## Cấu trúc mã nguồn

- `index.js`: factory `createBookingsModule` và exports (`registerBookingsOpenApi`, helpers crypto/pricing).
- `router.js`: `createBookingsRouter` và `createPaymentWebhookRouter`.
- `checkout-service.js`: xử lý `POST /api/v1/bookings`, verify hold ownership và giá server.
- `webhook-service.js`: xử lý `POST /internal/payment-events` — xác minh HMAC webhook, confirm booking, sinh vé/QR hash và immutable snapshot.
- `refund-service.js`: luồng hủy/hoàn tiền dùng chung (customer/guest & admin).
- `sweeper.js`: batch jobs cho expiry booking/hold, refund retries và notification retries.
- `notification-payload.js`: đóng gói payload email vé, phân loại lỗi gửi và xác thực ACK.
- `pricing.js` & `pricing-provider.js`: kiểm tra/tính lại giá ghế (gồm `COUPLE`) và combo từ TV2.
- `repository.js`: `createPostgresBookingStore` (transactions, row locks, CAS updates, candidate queries).
- `crypto.js`: `deriveHoldToken`, `verifyHoldToken`, `deriveQrToken`, `hashQrToken`, `generateBookingCode`, `generateTicketCode`, `verifyWebhookSignature`.
- `schemas.js` & `errors.js`: Zod schemas, OpenAPI registration và `DomainError`.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- tests/bookings.domain.test.js tests/bookings.api.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/bookings.db.test.js tests/tv4-booking-db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
