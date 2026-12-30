# Admin Bookings Module (TV4)

## Chức năng

Cung cấp API vận hành đơn đặt vé cho quản lý cụm rạp và quản trị viên: liệt kê/lọc đơn hàng theo phạm vi cụm rạp (`GET /manager/bookings`), xem chi tiết đơn hàng (`GET /manager/bookings/:bookingId`) trên snapshot nhất quán `REPEATABLE READ READ ONLY`, hủy đơn vận hành kèm hoàn tiền qua shared `refundService` (`POST /admin/bookings/:bookingId/cancel`), và đối soát hoàn tiền VNPAY thủ công (`GET/POST /admin/bookings/:bookingId/refund-review`, [ADR-0005](../../../../../docs/adr/0005-manual-refund.md)).

## Endpoints (`/api/v1`)

| Method | Path                                       | Quyền                         | Trạng thái tích hợp                                                                                   |
| ------ | ------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET`  | `/manager/bookings`                        | `MANAGER` (cluster) / `ADMIN` | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_ADMIN_BOOKINGS` (`runtime-assembly`) |
| `GET`  | `/manager/bookings/:bookingId`             | `MANAGER` (cluster) / `ADMIN` | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_ADMIN_BOOKINGS`                      |
| `POST` | `/admin/bookings/:bookingId/cancel`        | `ADMIN` only                  | Mount qua `mountCoreProtectedFeatureRouters` khi bật `ENABLE_TV4_ADMIN_BOOKINGS`                      |
| `GET`  | `/admin/bookings/:bookingId/refund-review` | `ADMIN` only                  | Đọc trạng thái đối soát hoàn tiền hiện tại từ Payment Service (`ADR-0005`)                            |
| `POST` | `/admin/bookings/:bookingId/refund-review` | `ADMIN` only                  | Ghi nhận quyết định `APPROVE` / `REJECT` / `SYNC` gắn với đúng `attempt`, `note` và chứng từ/mô phỏng |

Lưu ý tích hợp runtime (`services/core-service/src/shared/runtime-assembly.js`): bật qua `ENABLE_TV4_ADMIN_BOOKINGS`, yêu cầu `PAYMENT_SERVICE_URL` hợp lệ và `CORE_TO_PAYMENT_API_KEY` (>= 32 ký tự) để khởi tạo HTTP Payment client cho shared `refundService` (từ module `bookings`). Mọi response đều gắn `Cache-Control: no-store`.

## Bảng dữ liệu và phân quyền

Đọc trên **C13 (`bookings`)**, **C14 (`booking_seats`, `booking_combos`)**, **C15 (`tickets`)**, **C16 (`booking_events`)** kết hợp join phạm vi rạp/suất chiếu; không cấp `UPDATE`/`DELETE` trực tiếp lên `booking_events` hay tạo migration mới.

- **Cluster scoping cho `MANAGER`:** Trước khi trả dữ liệu hoặc chấp nhận filter `cinemaId`/`showtimeId`, service kiểm tra `listManagerActiveClusterIds(actor.id)`; đơn/rạp/suất ngoài cụm rạp được phân công trả `404 RESOURCE_NOT_FOUND` (fail-closed, tránh lộ sự tồn tại của tài nguyên).
- **Read consistency:** `findOperationsBookingDetail` chạy trong transaction `REPEATABLE READ READ ONLY` để toàn bộ thông tin booking, ghế, combo, vé và trạng thái hoàn tiền đồng nhất tại một snapshot.
- **Operational cancel (`ADMIN`):** Dùng `authorize('ADMIN')` ở router và kiểm tra lại trong service (`403 FORBIDDEN`). Ủy quyền toàn bộ transition hủy/hoàn tiền cho `refundService.requestCancellation` dùng chung của module `bookings` nhằm bảo đảm cùng luật trạng thái, refund retry/manual review và race safety với check-in.

## Mã lỗi miền chính

- `400 INVALID_REQUEST`
- `401 UNAUTHENTICATED`
- `403 FORBIDDEN`
- `404 RESOURCE_NOT_FOUND`
- `422 VALIDATION_ERROR`
- Các lỗi nghiệp vụ chuyển tiếp từ shared `refundService` (ví dụ `409 REFUND_IN_PROGRESS`, `409 REFUND_STATE_CONFLICT`)

## Cấu trúc mã nguồn

- `index.js`: factory `createAdminBookingsModule` và exports (gồm DTO schemas và `registerAdminBookingsOpenApi`).
- `router.js`: `createManagerBookingsRouter` và `createAdminBookingsRouter`.
- `service.js`: `createAdminBookingsService` (RBAC, cluster scope checks, ủy quyền hủy đơn sang `refundService`).
- `repository.js`: `createPostgresAdminBookingsRepository` (`listManagerActiveClusterIds`, `findCinemaScope`, `findShowtimeScope`, `listOperationsBookings`, `findOperationsBookingDetail`).
- `schemas.js`: Zod schemas, DTO (`bookingOpsSummaryDtoSchema`, `bookingOpsDetailDtoSchema`, `adminCancelResultDtoSchema`) và `registerAdminBookingsOpenApi`.
- `errors.js`: `DomainError`, `sendSuccessResponse`, `sendPaginatedResponse`, `sendErrorResponse`.

## Kiểm thử

```powershell
# Unit & route tests (không cần DB/Docker)
npm run test -w @cinebook/core-service -- tests/admin-bookings.domain.test.js tests/admin-bookings.api.test.js

# PostgreSQL 17 integration & concurrency tests (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npm run test -w @cinebook/core-service -- tests/admin-bookings.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```
