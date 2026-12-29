# Bảng chuyển trạng thái & Hợp đồng tích hợp TV4 ↔ TV5

- **Status:** Draft (Pending Review)
- **Owner:** TV4 – Trương Lê Vũ Hoàng (phối hợp TV5 – Huỳnh Vĩnh An)
- **Reviewers:** TV1 (Võ Minh Khoa), TV5 (Huỳnh Vĩnh An)
- **Source:** [`04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [`05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md`](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md), [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), [`tv4-booking-use-cases.md`](../requirements/tv4-booking-use-cases.md)

---

TV4 và TV5 dùng [Database Design Baseline v1](../database/system-erd-and-order.md) cho idempotency, sự kiện và refund. Payment giữ mốc thu khi đổi trạng thái REFUNDED, lưu mốc hoàn trên refund và cung cấp cả hai cho facts batch M08. Notification trả ACK sau commit với cùng notificationId khi replay. Thiết kế DB không đổi request/response đã mô tả bên dưới.

## 1. Tập trạng thái đã chốt & Trạng thái phụ trợ nội bộ

### 1.1. Các enum nền đã chốt trong `docs/09` (không tự ý đổi)

- **`ShowtimeSeat.status`** (theo suất chiếu): `AVAILABLE`, `HELD`, `BOOKED`, `BLOCKED`
- **`Booking.status`**: `PENDING_PAYMENT`, `CONFIRMED`, `PAYMENT_FAILED`, `EXPIRED`, `CANCELLED`
- **`Ticket.status`**: `VALID`, `CHECKED_IN`, `CANCELLED`
- **`Payment.status`** (Payment DB của TV5): `PENDING`, `SUCCEEDED`, `FAILED`, `REFUNDED`

### 1.2. Trạng thái nội bộ TV4 (giữ nguyên 5 enum `Booking.status` ở mặt ngoài)

- **`SeatHold.status`**: `ACTIVE`, `CONVERTED`, `RELEASED`, `EXPIRED`
- **`Booking.refundStatus`** (xử lý race condition Cancel vs Check-in và callback trễ mà không thêm enum vào `Booking.status`):
  - `NONE`: chưa có yêu cầu hoàn tiền.
  - `PENDING`: đang khóa hủy/chờ kết quả hoàn tiền từ Payment Service (chặn check-in và request hủy thứ 2).
  - `SUCCEEDED`: Payment đã xác nhận hoàn tiền thành công.
  - `FAILED`: Payment trả lỗi xác định chưa hoàn tiền được (booking `CONFIRMED` vẫn giữ hiệu lực; cho phép thử hủy lại với `refund_attempt + 1`).
  - `MANUAL_REVIEW`: `PENDING` kéo dài quá SLA (ví dụ > 5 phút hoặc vượt `maxRetries`), cần nhân viên đối soát thủ công (chặn check-in; chỉ chuyển về `FAILED` hoặc `SUCCEEDED` sau khi nhân viên đối soát xong với TV5).
- **`Booking.notificationStatus`**: `NONE`, `QUEUED`, `SENT`, `FAILED`
  - `NONE`: mặc định khi booking chưa `CONFIRMED` (khi vừa `CONFIRMED` đặt `notification_next_retry_at = clock_timestamp() + 60s` để dự phòng crash trước khi gọi TV5).
  - `QUEUED`: Notification Service đã nhận `202 Accepted` (**trạng thái kết thúc phía Core**, đặt `notification_next_retry_at = NULL`; TV5 tự retry SMTP nội bộ; nếu khách bấm `resend-email` thì dùng key mới `notify:booking-resend:<bookingId>:<resendAttempt>`).
  - `SENT`: đã xác nhận gửi thành công (khi đối soát thủ công/tùy chọn qua `GET /internal/notifications/:id`, `notification_next_retry_at = NULL`).
  - `FAILED`: HTTP call từ Core sang Notification Service bị lỗi/timeout (sweeper retry cùng key tối đa 5 lần; hết 5 lần đặt `notification_next_retry_at = NULL`).

---

## 2. Sơ đồ & Bảng chuyển trạng thái (State Machine)

### 2.1. Vòng đời Booking & Vòng đời Refund

> **Ghi chú hiển thị:** Hai khối `mermaid` dưới đây hiển thị thành biểu đồ trên GitHub/IDE có hỗ trợ Mermaid; bản ASCII bên dưới phục vụ trang tài liệu offline `docs-site/index.html` (vốn chỉ build Markdown thuần).

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT: POST /bookings (from ACTIVE hold)
    PENDING_PAYMENT --> CONFIRMED: Webhook SUCCEEDED and hold intact
    PENDING_PAYMENT --> PAYMENT_FAILED: Webhook FAILED
    PENDING_PAYMENT --> EXPIRED: Hold expired (sweeper, lookup or late webhook)
    CONFIRMED --> CANCELLED: Cancel (at least 2h before showtime) and refund SUCCEEDED
    CONFIRMED --> CONFIRMED: Cancel failed keeps CONFIRMED
    EXPIRED --> EXPIRED: Late SUCCEEDED triggers full refund
    PAYMENT_FAILED --> PAYMENT_FAILED: Late SUCCEEDED triggers full refund
```

```mermaid
stateDiagram-v2
    [*] --> NONE: Booking created
    NONE --> PENDING: POST /cancel or late SUCCEEDED webhook
    PENDING --> SUCCEEDED: TV5 returns REFUNDED
    PENDING --> FAILED: Payment confirms REFUND_REJECTED with no refund
    FAILED --> PENDING: Customer retries CONFIRMED cancel, or sweeper retries EXPIRED/PAYMENT_FAILED (attempt + 1)
    PENDING --> MANUAL_REVIEW: Timeout SLA exceeded or mismatch
    MANUAL_REVIEW --> SUCCEEDED: Ops verifies TV5 REFUNDED
    MANUAL_REVIEW --> FAILED: Ops verifies TV5 not refunded
```

```text
[Booking.status]
  POST /bookings ──► PENDING_PAYMENT
                        ├──(Webhook SUCCEEDED & hold còn hạn)──► CONFIRMED
                        │                                           ├──(Cancel >= 2h & refund SUCCEEDED)──► CANCELLED
                        │                                           └──(Cancel refund lỗi)──► giữ CONFIRMED
                        ├──(Webhook FAILED)──► PAYMENT_FAILED ──(Late SUCCEEDED)──► giữ PAYMENT_FAILED + Refund
                        └──(Quá 7 phút TTL)──► EXPIRED ─────────(Late SUCCEEDED)──► giữ EXPIRED + Refund

[Booking.refundStatus]
  NONE ──► PENDING ──(TV5 REFUNDED)──► SUCCEEDED
             │  ▲
             │  └──(CONFIRMED: khách hủy lại | EXPIRED/PAYMENT_FAILED: sweeper retry, attempt + 1)── FAILED
             │                                                                                         ▲
             └──(Quá SLA timeout / mismatch)──► MANUAL_REVIEW ──(Ops xác nhận TV5 đã hoàn)──► SUCCEEDED ──┘ (hoặc FAILED nếu chưa hoàn)
```

### 2.2. Bảng chuyển trạng thái chi tiết

| Đối tượng              | Từ trạng thái                                                          | Sự kiện / Hành động                                             | Điều kiện Guard (trong Transaction, kiểm tra `clock_timestamp()` sau khi lock)                                                                                                                                                                                                                                             | Sang trạng thái mới                                                          | Tác động phụ & Idempotency                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SeatHold`             | `—`                                                                    | `POST /seat-holds`                                              | Toàn bộ ghế thuộc phòng suất, active, đủ cặp ghế đôi; trên `showtime_seats`: `AVAILABLE` hoặc `HELD` với `hold_expires_at <= clock_timestamp()`; nếu Customer có hold cũ trên cùng suất (hoặc Guest gửi `replaceHoldId` + `replaceHoldToken`) thì khóa hợp ghế cũ/mới trước khi khóa và nhả hold cũ trong cùng transaction | `ACTIVE`                                                                     | `expires_at = clock_timestamp() + 7 phút`; **chỉ ghi đè trực tiếp `showtime_seats`** (`current_hold_id = newHoldId`, `hold_expires_at = newExpiresAt`), **không chạm `bookings` cũ** để tránh deadlock ngược thứ tự khóa. Replay cùng `idempotencyKey` trả lại `status` hiện tại và `holdToken` HMAC tất định.                                                                                                      |
| `SeatHold`             | `ACTIVE`                                                               | Khách tạo hold mới có thay thế hold cũ                          | Customer cùng `userId` trên cùng suất **hoặc** Guest gửi `replaceHoldId` + `replaceHoldToken` hợp lệ                                                                                                                                                                                                                       | `RELEASED`                                                                   | Thực hiện atomic trong cùng transaction của `POST /seat-holds`; nếu nhóm ghế mới không giữ được thì rollback để không mất hold cũ                                                                                                                                                                                                                                                                                   |
| `SeatHold`             | `ACTIVE`                                                               | `DELETE /seat-holds/:holdId`                                    | Đúng chủ hold (`userId` / `holdToken`); nếu đã `RELEASED`/`EXPIRED` trả `204` idempotent (no-op)                                                                                                                                                                                                                           | `RELEASED`                                                                   | Nhả `showtime_seats` → `AVAILABLE` bằng CAS `status = 'HELD' AND current_hold_id = holdId` (xóa `current_hold_id` & `hold_expires_at`)                                                                                                                                                                                                                                                                              |
| `SeatHold`             | `ACTIVE`                                                               | `POST /bookings`                                                | Đúng chủ hold, `expires_at > clock_timestamp()`, suất `on_sale`                                                                                                                                                                                                                                                            | `CONVERTED`                                                                  | `UNIQUE(bookings.hold_id)` chặn tạo 2 booking từ 1 hold                                                                                                                                                                                                                                                                                                                                                             |
| `SeatHold` / `Booking` | `ACTIVE`/`CONVERTED` (`PENDING_PAYMENT`)                               | Sweeper / Lookup quá hạn                                        | `expires_at <= clock_timestamp()` & `booking.status = PENDING_PAYMENT`                                                                                                                                                                                                                                                     | `EXPIRED`                                                                    | Chuyển `seat_holds` / `bookings` quá hạn → `EXPIRED`; giải phóng `showtime_seats` bằng CAS `status = 'HELD' AND current_hold_id = holdId`                                                                                                                                                                                                                                                                           |
| `Booking`              | `—`                                                                    | `POST /bookings`                                                | Hold `ACTIVE` & còn hạn (`expires_at > clock_timestamp()`)                                                                                                                                                                                                                                                                 | `PENDING_PAYMENT`                                                            | `bookings.expires_at = seat_holds.expires_at`; `refund_status = NONE`; `notification_status = NONE`; commit trước khi gọi TV5                                                                                                                                                                                                                                                                                       |
| `Booking`              | `PENDING_PAYMENT`                                                      | Webhook `SUCCEEDED`                                             | Khóa `showtime_seats` (id ASC) → `seat_holds` → `bookings` theo §2.4; đủ mọi ghế của đơn còn `status = 'HELD' AND current_hold_id = booking.hold_id`; `expires_at > clock_timestamp()`; `amountVnd === totalVnd`; nếu `booking.payment_id` đã có thì phải khớp `webhook.paymentId`                                         | `CONFIRMED`                                                                  | Ghế → `BOOKED` (gán `current_booking_id = booking.id`, **xóa cả `current_hold_id = NULL` và `hold_expires_at = NULL`**); tạo `tickets` (`VALID`, ứng dụng sinh UUID `ticketId` trước khi insert); `notification_status = NONE` & đặt `notification_next_retry_at = clock_timestamp() + 60s`; sau commit gọi Notification                                                                                            |
| `Booking`              | `PENDING_PAYMENT`                                                      | Webhook `SUCCEEDED` (trễ hoặc ghế đã bị chiếm)                  | `expires_at <= clock_timestamp()` **hoặc** bất kỳ ghế nào không còn `HELD` bởi `booking.hold_id`                                                                                                                                                                                                                           | `EXPIRED` (`refund_status = PENDING`)                                        | **Không cấp vé**; giải phóng ghế bằng CAS (xóa `current_hold_id` và `hold_expires_at`) nếu còn thuộc `booking.hold_id`; đặt `refund_attempt = 1`, `refund_requested_at = clock_timestamp()`, `refund_next_retry_at = clock_timestamp() + 20s`, `refund_reason = LATE_PAYMENT_AFTER_HOLD_EXPIRY`; commit + **trả `200 OK` rồi mới gọi TV5 refund bất đồng bộ**                                                       |
| `Booking`              | `PENDING_PAYMENT`                                                      | Webhook `FAILED`                                                | Khớp `bookingReference` (và `paymentId` nếu đã có)                                                                                                                                                                                                                                                                         | `PAYMENT_FAILED`                                                             | `seat_holds` → `EXPIRED`; nhả ghế → `AVAILABLE` bằng CAS `status = 'HELD' AND current_hold_id = holdId` (xóa `current_hold_id` & `hold_expires_at`)                                                                                                                                                                                                                                                                 |
| `Booking`              | `EXPIRED` / `PAYMENT_FAILED` / `CANCELLED`                             | Webhook `SUCCEEDED` (trễ / out-of-order)                        | `refund_status IN ('NONE', 'FAILED')` (cho phép thử lại nếu trước đó `FAILED`; bỏ qua nếu đang `PENDING`, `SUCCEEDED` hoặc `MANUAL_REVIEW`). Với `CANCELLED` đã `SUCCEEDED` cùng `paymentId`, coi là trùng (`200 OK`); nếu bất thường khác `paymentId`, ghi audit ở transaction riêng và chuyển `MANUAL_REVIEW`            | Giữ nguyên `Booking.status` (`refund_status = PENDING` hoặc `MANUAL_REVIEW`) | **Không cấp vé**, không chạm lại `showtime_seats`; commit + **trả `200 OK` rồi mới gọi TV5 refund bất đồng bộ**                                                                                                                                                                                                                                                                                                     |
| `Booking`              | `CONFIRMED` / `CANCELLED`                                              | Webhook `FAILED` (out-of-order)                                 | Đã qua trạng thái xác nhận/hủy                                                                                                                                                                                                                                                                                             | Giữ nguyên trạng thái                                                        | Guard fail-closed bỏ qua không lùi trạng thái; đối soát `GET /internal/payments/:paymentId` nếu cần; ghi `booking_events`; trả `200 OK`                                                                                                                                                                                                                                                                             |
| `Booking`              | `CONFIRMED`                                                            | `POST /cancel` (Nhánh 1: khởi tạo / retry `FAILED`)             | `refund_status IN (NONE, FAILED)` AND `clock_timestamp() <= bookings.showtime_start_at - 2h` AND chưa có ticket `CHECKED_IN`                                                                                                                                                                                               | `CONFIRMED` (`refund_status = PENDING`)                                      | Khóa `bookings` → `tickets` (`FOR UPDATE`); **tăng `refund_attempt + 1`** (lần đầu là `1`), **reset `refund_requested_at = clock_timestamp()`**, đặt `refund_next_retry_at = clock_timestamp() + 20s`; commit ngắn rồi gọi TV5 refund; chặn Cancel song song & Check-in                                                                                                                                             |
| `Booking`              | `CONFIRMED` (`refund_status = PENDING`)                                | `POST /cancel` (Nhánh 2: retry `PENDING >= 15s`)                | `refund_status = PENDING` AND `clock_timestamp() - refund_requested_at >= 15s` (**không kiểm lại cutoff 2h** vì lệnh hủy đã hợp lệ ở lần đầu)                                                                                                                                                                              | `CONFIRMED` (`refund_status = PENDING`)                                      | **Giữ nguyên `refund_attempt` & `refund_requested_at`** (không đổi Idempotency-Key và không đẩy lùi SLA 5 phút); chỉ dời `refund_next_retry_at = clock_timestamp() + 20s`; commit ngắn rồi gọi lại TV5 với cùng key                                                                                                                                                                                                 |
| `Booking`              | `CONFIRMED` (`refund_status = PENDING`)                                | TV5 refund trả `REFUNDED`                                       | Thành công (từ HTTP sync hoặc sweeper recovery)                                                                                                                                                                                                                                                                            | `CANCELLED` (`refund_status = SUCCEEDED`)                                    | Mở transaction `showtime_seats` (id ASC) → `bookings` → `tickets`: đặt `refund_next_retry_at = NULL`; ghế → `AVAILABLE` (CAS `status = 'BOOKED' AND current_booking_id = booking.id`, xóa `current_booking_id`), `tickets` → `CANCELLED`                                                                                                                                                                            |
| `Booking`              | `EXPIRED` / `PAYMENT_FAILED` (`refund_status = PENDING`)               | TV5 refund trả `REFUNDED`                                       | Thành công (nhánh callback trễ, từ HTTP async hoặc sweeper)                                                                                                                                                                                                                                                                | Giữ nguyên `EXPIRED`/`PAYMENT_FAILED` (`refund_status = SUCCEEDED`)          | Đặt `refund_next_retry_at = NULL`; không đổi sang `CANCELLED` và không chạm vào `showtime_seats`                                                                                                                                                                                                                                                                                                                    |
| `Booking`              | `CONFIRMED` / `EXPIRED` / `PAYMENT_FAILED` (`refund_status = PENDING`) | TV5 refund trả lỗi nghiệp vụ xác định                           | `REFUND_REJECTED` cho đúng attempt với bảo đảm ở §4.3                                                                                                                                                                                                                                                                      | Giữ `Booking.status` (`refund_status = FAILED`)                              | Với `CONFIRMED`: đặt **`refund_next_retry_at = NULL`**, vé vẫn `VALID` cho check-in (**sweeper không tự retry `FAILED` của `CONFIRMED`**; chỉ khi khách bấm hủy lại mới tăng `refund_attempt`). Với `EXPIRED`/`PAYMENT_FAILED` (callback trễ): **đặt `refund_next_retry_at`** để sweeper tăng `refund_attempt + 1` và thử lại tới `maxRetries`, quá giới hạn chuyển `MANUAL_REVIEW` (`refund_next_retry_at = NULL`) |
| `Booking`              | `CONFIRMED` / `EXPIRED` / `PAYMENT_FAILED` (`refund_status = PENDING`) | TV5 refund chưa xác định kết quả (§4.3)                         | Không rõ kết quả hoặc lỗi tạm thời                                                                                                                                                                                                                                                                                         | Giữ `Booking.status` (`refund_status = PENDING`)                             | Giữ nguyên `refund_attempt` & key, dời `refund_next_retry_at` để sweeper hoặc khách retry; quá SLA (ví dụ > 5 phút từ `refund_requested_at` / hết `maxRetries`) → `MANUAL_REVIEW` (`refund_next_retry_at = NULL`)                                                                                                                                                                                                   |
| `Booking`              | `CONFIRMED` (`refund_status = MANUAL_REVIEW`)                          | Nhân viên đối soát thủ công với TV5                             | Xác nhận TV5 đã `REFUNDED` → `SUCCEEDED` (`CANCELLED` + hủy vé + mở ghế bằng CAS `BOOKED`); xác nhận chưa hoàn → `FAILED` (`refund_next_retry_at = NULL`)                                                                                                                                                                  | `CANCELLED` hoặc `CONFIRMED` (`FAILED`)                                      | Tuyệt đối không tự hạ `MANUAL_REVIEW` về `FAILED` chỉ vì hết timeout                                                                                                                                                                                                                                                                                                                                                |
| `Booking`              | `EXPIRED` / `PAYMENT_FAILED` (`refund_status = MANUAL_REVIEW`)         | Nhân viên đối soát thủ công với TV5                             | Xác nhận TV5 đã `REFUNDED` → `SUCCEEDED`; xác nhận chưa hoàn → `FAILED` (`refund_next_retry_at = NULL` hoặc xử lý hoàn tay)                                                                                                                                                                                                | Giữ nguyên `EXPIRED`/`PAYMENT_FAILED` (`SUCCEEDED` hoặc `FAILED`)            | Không đổi sang `CANCELLED` và không chạm vào `showtime_seats`                                                                                                                                                                                                                                                                                                                                                       |
| `Booking`              | `PENDING_PAYMENT` (`refund_status = MANUAL_REVIEW`)                    | Nhân viên đối soát ca `AMOUNT_MISMATCH` / `PAYMENT_ID_MISMATCH` | Giải phóng ghế nếu còn giữ bằng CAS; đối soát & hoàn tiền đúng số `refund_amount_vnd` thực thu bên TV5 (luôn xử lý tay, không vào sweeper tự động)                                                                                                                                                                         | `EXPIRED` (`SUCCEEDED`) hoặc `PAYMENT_FAILED`                                | Đảm bảo không cấp vé cho đơn lệch tiền/lệch `paymentId`                                                                                                                                                                                                                                                                                                                                                             |
| `Ticket`               | `VALID`                                                                | `POST /staff/check-ins`                                         | Lock `bookings FOR UPDATE`; `booking.status = 'CONFIRMED'` **AND `booking.refund_status IN ('NONE', 'FAILED')`** (chặn cả `PENDING`, `MANUAL_REVIEW`, `SUCCEEDED`)                                                                                                                                                         | `CHECKED_IN`                                                                 | CAS `WHERE id = :ticketId AND status = 'VALID'`; lần 2 trả `409 Conflict`                                                                                                                                                                                                                                                                                                                                           |
| `Ticket`               | `VALID`                                                                | Booking hủy thành công                                          | `bookings.status` chuyển `CANCELLED`                                                                                                                                                                                                                                                                                       | `CANCELLED`                                                                  | Không thể check-in                                                                                                                                                                                                                                                                                                                                                                                                  |

### 2.3. Bảng xử lý sự kiện lỗi và tính lặp (đầu vào review TV4/TV5)

| Current state              | Event                      | Preconditions                                                          | Next state                                  | Side effects                                            | Owner             | Idempotency                                           | Error handling                                                                    |
| -------------------------- | -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------- | ----------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Chưa có hold               | Giữ ghế                    | Suất on_sale, ghế physical ACTIVE, theo suất AVAILABLE                 | Hold ACTIVE 7 phút                          | Ghế HELD                                                | TV4               | Cùng key trả hold cũ, không kéo dài hạn               | Ghế bận → 409; transaction rollback                                               |
| Hold ACTIVE                | Tạo booking                | Còn hạn, giá server khớp `acceptedTotalVnd`                            | PENDING_PAYMENT                             | Snapshot giá, commit Core trước HTTP Payment            | TV4               | Cùng key/payload trả booking hiện tại                 | Giá đổi → 409, không tạo payment; Payment timeout → giữ booking và retry cùng key |
| PENDING_PAYMENT            | Webhook SUCCEEDED          | HMAC hợp lệ, tiền/ID khớp, hold còn hạn                                | CONFIRMED                                   | Ghế BOOKED, tạo vé một lần, enqueue email sau commit    | TV4 nhận, TV5 gửi | `eventId` unique; cùng `paymentId` không cấp vé lần 2 | DB lỗi → 5xx để TV5 retry; sai HMAC → 401                                         |
| PENDING_PAYMENT            | Webhook FAILED             | HMAC/ID khớp, chưa xác nhận                                            | PAYMENT_FAILED                              | Nhả ghế bằng CAS                                        | TV4 nhận, TV5 gửi | Event lặp → 200                                       | Callback SUCCEEDED sau đó đi nhánh refund, không cấp vé                           |
| PENDING_PAYMENT            | Hết 7 phút / SUCCEEDED trễ | Đồng hồ DB, hold hết hạn hoặc ghế bị chiếm                             | EXPIRED; nếu đã thu tiền thì refund PENDING | Không cấp vé, nhả ghế thuộc hold, gọi refund sau commit | TV4 + TV5         | Key refund theo booking/attempt                       | Timeout refund → giữ PENDING, đối soát/retry hữu hạn                              |
| CONFIRMED                  | Khách hủy trước 2 giờ      | Chưa check-in, refund chưa chạy                                        | CONFIRMED + refund PENDING                  | Chưa nhả ghế/vé                                         | TV4 + TV5         | Cùng attempt dùng cùng key                            | Refund lỗi chắc chắn → FAILED, vé/ghế giữ nguyên                                  |
| CONFIRMED + refund PENDING | Refund SUCCEEDED           | TV5 xác nhận kết quả                                                   | CANCELLED + refund SUCCEEDED                | Hủy vé, mở ghế bằng CAS                                 | TV4 + TV5         | Cùng refund ID chỉ áp dụng một lần                    | Timeout/không rõ kết quả → đối soát, không mở ghế sớm                             |
| CONFIRMED                  | Notification lỗi           | Booking/vé đã xác nhận                                                 | CONFIRMED                                   | Retry email, không rollback booking                     | TV5; TV4 theo dõi | Key gửi theo booking, resend có attempt riêng         | SMTP lỗi → FAILED/queue retry hữu hạn                                             |
| Ticket VALID               | Staff check-in             | Đúng cluster, đúng cửa sổ, booking CONFIRMED và không refund đang chạy | CHECKED_IN                                  | Ghi người/thời điểm check-in                            | TV4               | CAS ticket status                                     | Quét lặp → 409, không có hai lần check-in                                         |

Các nhánh mismatch số tiền/ID, callback sai thứ tự, `MANUAL_REVIEW` và sweeper có điều kiện chi tiết ở bảng §2.2 và §2.4 bên dưới; TV4/TV5 phải review cùng test trước khi Accepted.

### 2.4. Quy tắc chống Deadlock, Thời gian thực & CAS

- **Thứ tự khóa toàn cục:** `rooms` → `showtimes` → `showtime_seats` (id ASC) → `seat_holds` → `bookings` → `tickets`. Chỉ khóa tài nguyên cần cho nhánh đang xử lý, sắp ID tăng dần trong mỗi lớp. Đọc ID trước, lấy đủ tập khóa rồi đọc lại scope/state/TTL/CAS. Nếu tập khóa đổi hoặc cần lấy lớp sớm hơn, rollback và retry hữu hạn. HTTP chỉ sau commit.
- **Ca kiểm concurrency:** hold mới tranh ghế với expiry job; đổi hold tranh checkout cũ; webhook đến khi sweeper nhả ghế; check-in tranh yêu cầu refund; hoàn tất refund tranh một lần check-in; đổi phòng/layout tranh publish/hold. Kiểm thứ tự khóa, guard đọc lại, CAS và không double-book/double-refund. Đây là acceptance cho implementation PR.
- **Quét job:** đọc ID ứng viên theo lô. Với nhánh chạm ghế, chỉ dùng `SKIP LOCKED` ở lớp hợp lệ theo thứ tự, bỏ cả mục nếu không lấy đủ khóa. Job chỉ đọc/đổi trạng thái retry của booking có thể khóa booking riêng, commit trước HTTP. Pha hoàn tất refund nhả ghế là transaction mới.
- **Kiểm tra thời hạn bằng `clock_timestamp()`:** Trong PostgreSQL, `NOW()` trả thời điểm bắt đầu transaction (`transaction_timestamp()`). Vì vậy mọi kiểm tra hết hạn `expires_at` / `cutoff` sau khi đã lấy row lock (`FOR UPDATE`) bắt buộc dùng **`clock_timestamp()`**.
- **Compare-and-Swap (CAS) theo đúng chủ sở hữu ghế:**
  - Giải phóng ghế đang giữ (`RELEASED`, `PAYMENT_FAILED`, `EXPIRED`):
    `SET status = 'AVAILABLE', current_hold_id = NULL, hold_expires_at = NULL WHERE showtime_id = :showtimeId AND seat_id = ANY(:seatIds) AND status = 'HELD' AND current_hold_id = :holdId`
  - Giải phóng ghế đã đặt khi hủy đơn (`CONFIRMED → CANCELLED`):
    `SET status = 'AVAILABLE', current_booking_id = NULL WHERE showtime_id = :showtimeId AND seat_id = ANY(:seatIds) AND status = 'BOOKED' AND current_booking_id = :bookingId`
- **Chống lặp & sai thứ tự Webhook:**
  - Đọc `bookingReference` để xác định tập ID, khóa theo thứ tự §2.4 và đọc lại booking. Sau đó `INSERT INTO payment_webhook_events (...) ON CONFLICT (event_id) DO NOTHING` **trong cùng transaction** cập nhật booking; nếu chèn 0 dòng thì trả `200 OK` idempotent; nếu DB lỗi tạm thời thì rollback và trả `5xx` cho TV5 thử lại.
  - Bắt buộc đối chiếu `booking.payment_id` (nếu đã có) khớp `webhook.paymentId`. Nếu nhận webhook `PAYMENT_SUCCEEDED` thứ 2 mang `eventId` khác nhưng **cùng `paymentId`** khi đơn đã `CONFIRMED` hoặc đã có `refund_status IN ('PENDING', 'SUCCEEDED', 'MANUAL_REVIEW')`, coi là trùng theo `paymentId`, trả `200 OK` và **không cấp thêm vé / không hoàn tiền lần 2**.
  - Khi `SUCCEEDED` nhưng `amountVnd !== totalVnd` hoặc `paymentId` không khớp `bookings.payment_id`: rollback transaction chính (đảm bảo đã nhả hết lock trước khi mở transaction mới để tránh self-deadlock), rồi trong **transaction riêng** ghi `booking_events` + `payment_webhook_events` (lưu số tiền thực thu vào `refund_amount_vnd` & `payload`), đặt `refund_status = MANUAL_REVIEW` (`refund_reason = AMOUNT_MISMATCH` hoặc `PAYMENT_ID_MISMATCH`), `refund_next_retry_at = NULL` (luôn xử lý tay, không vào sweeper), cảnh báo ops và trả `422`. Khi `bookingReference` không tồn tại (`404`): ghi `payment_webhook_events` (`booking_id = NULL`) + `booking_events` ở transaction riêng sau rollback để ops/TV5 đối soát.

---

## 3. Ma trận xác thực liên service (Credential Matrix)

Theo [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md#L29):

| Chiều gọi                           | Endpoint                                                                                                                                                   | Cơ chế xác thực                       | Ghi chú triển khai                                                                                                                                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core (TV4) → Payment (TV5)          | `POST /internal/payments`, `GET /internal/payments/:paymentId`, `GET /internal/payments?bookingReference=...`, `POST /internal/payments/:paymentId/refund` | **API Key** (`X-Api-Key`)             | So sánh constant-time (`crypto.timingSafeEqual`); tách key riêng cho Core→Payment; idempotency key cho mutation.                                                                                                            |
| Payment (TV5) → Core (TV4)          | `POST /internal/payment-events`                                                                                                                            | **HMAC-SHA256 trên raw body**         | Kèm `X-Webhook-Timestamp`, `X-Webhook-Event-Id`, `X-Webhook-Signature`; lệch timestamp tối đa **±300 giây**; TV5 phải ký lại timestamp mới khi retry.                                                                       |
| Core (TV1/TV4) → Notification (TV5) | `POST /internal/notifications/email`, `GET /internal/notifications/:id`                                                                                    | **Service Token JWT (EdDSA/Ed25519)** | `Authorization: Bearer <token>`, `iss: "core-service"`, `aud: "notification-service"`, `scope: "notifications:send"` hoặc `"notifications:read"`, `exp` tối đa **60 giây**. Dùng cặp khóa Ed25519 riêng với JWT người dùng. |
| Core Reports (TV5) → Payment (TV5)  | `POST /internal/payments/facts/batch`                                                                                                                      | **Service Token JWT (EdDSA/Ed25519)** | Scope `payments:facts:read`, `aud: "payment-service"`, `exp` tối đa 60 giây; do TV5 sở hữu hai đầu theo hợp đồng Reports.                                                                                                   |

> **Timeout & Retry chuẩn:** Mọi HTTP call liên service đặt timeout **5.000 ms** (cấu hình qua env), truyền `X-Request-Id` xuyên 3 service theo nền tảng tracing & safe logging M06.2 ([soa-and-compose.md §2](../architecture/soa-and-compose.md#2-chiều-gọi-liên-dịch-vụ-xác-thực-và-truy-vết): chỉ giữ incoming ID sau xác thực internal; mặc định UUIDv4/v7, legacy `req_...` chỉ opt-in nơi contract cho phép; log route template + metadata lỗi an toàn + redact field nhạy cảm đã biết, không thay thế việc tránh log PII tự do). Xác thực internal thật và shared HTTP client (M06.5) **còn chờ triển khai**.

---

## 4. Chi tiết Contract & Mock JSON

### 4.1. Core (TV4) → Payment (TV5): Tạo giao dịch thanh toán

- **Endpoint:** `POST /internal/payments` (1 booking tương ứng 1 giao dịch payment; không tạo nhiều payment attempt song song cho cùng `bookingId`).
- **Headers:** `X-Api-Key: <CORE_TO_PAYMENT_API_KEY>`, `X-Request-Id: <uuid>`, `Idempotency-Key: payment:booking:<bookingId>`
- **Request Body:** _(Không nhận `returnUrl` tùy ý từ client; Core/TV5 dùng `WEB_ORIGIN` từ cấu hình môi trường để tránh open redirect.)_

```json
{
  "bookingReference": "CBK9F4K2M8",
  "bookingId": "01937651-8f2a-7c10-9a11-445566778899",
  "amountVnd": 295000,
  "currency": "VND",
  "expiresAt": "2026-11-29T09:25:00.000Z",
  "description": "Thanh toan ve xem phim Cinebook CBK9F4K2M8"
}
```

- **Response `201 Created` (hoặc `200 OK` khi retry cùng `Idempotency-Key` & cùng payload):**

```json
{
  "data": {
    "paymentId": "01937651-9100-7b3a-9d22-112233445566",
    "bookingReference": "CBK9F4K2M8",
    "amountVnd": 295000,
    "currency": "VND",
    "status": "PENDING",
    "paymentUrl": "http://localhost:5173/payment/mock?paymentId=01937651-9100-7b3a-9d22-112233445566",
    "createdAt": "2026-11-29T09:18:05.000Z"
  },
  "meta": { "requestId": "req_123456" }
}
```

- **Response lỗi mẫu (`409 Conflict` khi trùng `Idempotency-Key` nhưng khác `amountVnd`/`bookingReference`):**

```json
{
  "error": {
    "code": "IDEMPOTENCY_CONFLICT",
    "message": "Idempotency key already used with different payload",
    "details": {},
    "requestId": "req_123456"
  }
}
```

- **Quy tắc tích hợp:**
  - Nếu Core gọi TV5 bị timeout/5xx: Core đã lưu `bookings` (`PENDING_PAYMENT`); khi client retry `POST /bookings` cùng `idempotencyKey`, Core gọi lại `POST /internal/payments` với **cùng `Idempotency-Key: payment:booking:<bookingId>`**.
  - **M03 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract.** Payment chỉ nhận `amountVnd` là số nguyên từ 1 đến 2.147.483.647, ngoài phạm vi trả `422 VALIDATION_ERROR` và không tạo giao dịch. Core kiểm tổng server trước khi ghi booking/gọi Payment. Tổng 0 trả `422 CHECKOUT_TOTAL_ZERO` ở Core, không gửi sang Payment. TV2 vẫn có thể quote thành phần 0 VND. Xem [fixture hai phía](examples/merge-readiness-examples.json).
  - TV5 trả `401` nếu thiếu/sai `X-Api-Key`, và **kiểm tra `expiresAt` trên cổng thanh toán giả lập** để từ chối thanh toán khi quá hạn 7 phút.

---

### 4.2. Payment (TV5) → Core (TV4): Webhook kết quả thanh toán

> **Phương án MVP đã chọn:** Refund hoàn toàn do Core gọi chủ động qua `POST /internal/payments/:paymentId/refund` (§4.3), nên webhook chỉ gửi 2 sự kiện thanh toán là `PAYMENT_SUCCEEDED` và `PAYMENT_FAILED` (không gửi `PAYMENT_REFUNDED` để tránh trùng/lệch luồng).

- **Endpoint:** `POST /internal/payment-events`
- **Headers bắt buộc:**
  - `Content-Type: application/json`
  - `X-Webhook-Timestamp`: Unix epoch seconds (ví dụ `"1795943910"`). Hợp lệ khi `|NOW - timestamp| <= 300`.
  - `X-Webhook-Event-Id`: ID duy nhất cho mỗi biến cố (ví dụ `"01937652-aabb-4cdd-8e11-223344556677"`), **bắt buộc khớp `body.eventId`**.
  - `X-Webhook-Signature`: `"v1=" + hex(HMAC_SHA256(WEBHOOK_SECRET, UTF8("${timestamp}.${eventId}.${rawBody}")))` — xác minh trên chính `rawBody` trước khi parse JSON, so sánh bằng `crypto.timingSafeEqual`.
  - `X-Request-Id`: UUID truy vết.
- **Request Body:**

```json
{
  "eventId": "01937652-aabb-4cdd-8e11-223344556677",
  "eventType": "PAYMENT_SUCCEEDED",
  "occurredAt": "2026-11-29T09:19:10.000Z",
  "bookingReference": "CBK9F4K2M8",
  "paymentId": "01937651-9100-7b3a-9d22-112233445566",
  "status": "SUCCEEDED",
  "amountVnd": 295000,
  "providerReference": "MOCK_GW_987654"
}
```

_(Giá trị `eventType` / `status` hỗ trợ: `PAYMENT_SUCCEEDED` / `SUCCEEDED`, `PAYMENT_FAILED` / `FAILED`.)_

- **Response `200 OK` (xử lý thành công hoặc đã xử lý trước đó cùng `eventId`):**

```json
{
  "data": {
    "received": true,
    "eventId": "01937652-aabb-4cdd-8e11-223344556677",
    "bookingStatus": "CONFIRMED",
    "duplicate": false
  },
  "meta": { "requestId": "req_webhook_01" }
}
```

- **Response lỗi mẫu (`401 Unauthorized` — tách rõ `INVALID_WEBHOOK_SIGNATURE` và `STALE_TIMESTAMP`):**

```json
{
  "error": {
    "code": "INVALID_WEBHOOK_SIGNATURE",
    "message": "Webhook signature is invalid",
    "details": {},
    "requestId": "req_webhook_02"
  }
}
```

```json
{
  "error": {
    "code": "STALE_TIMESTAMP",
    "message": "Webhook timestamp is outside the 5-minute window; re-sign with a fresh timestamp",
    "details": { "maxSkewSeconds": 300 },
    "requestId": "req_webhook_02b"
  }
}
```

- **Response lỗi mẫu (`422 Unprocessable Entity` khi lệch `amountVnd` hoặc `X-Webhook-Event-Id` không khớp `body.eventId`):**

```json
{
  "error": {
    "code": "AMOUNT_MISMATCH",
    "message": "Payment amount does not match booking total",
    "details": {
      "bookingReference": "CBK9F4K2M8",
      "expectedAmountVnd": 295000,
      "actualAmountVnd": 230000
    },
    "requestId": "req_webhook_03"
  }
}
```

- **Bảng phản ứng HTTP của Core để TV5 xử lý retry:**
  - `200`: Đã xử lý, hoặc `eventId` trùng, hoặc out-of-order bị guard bỏ qua, hoặc đã ghi nhận callback trễ chờ refund bất đồng bộ → **TV5 dừng retry**.
  - `400` / `401` / `404` / `422`: Sai cấu trúc/khớp `eventId`, sai chữ ký, sai `bookingReference` hoặc lệch `amountVnd` → **TV5 dừng retry và ghi cảnh báo đối soát** (riêng nếu Core trả `401` do `STALE_TIMESTAMP` lúc TV5 retry chậm quá 5 phút, TV5 phải **ký lại với `X-Webhook-Timestamp` mới** trước khi gửi lại).
  - `429 RATE_LIMITED`: TV5 retry hữu hạn theo **M065-PAY-01**. Nếu `Retry-After` hợp lệ (`valid`: số giây không âm hoặc HTTP-date), dùng `max(backoff, header delay)` và không rút ngắn backoff hiện hành; nếu `missing`/`invalid` dùng backoff hữu hạn hiện hành; nếu `unrepresentable` (ví dụ số quá lớn/tràn giới hạn) phải **dừng retry ngay**, lưu delivery `FAILED` và chuyển đối soát. HTTP timeout mỗi lần gọi bị chặn bởi phần còn lại của `lease` và `retry window`; nếu hết ngân sách retry hoặc mốc kế tiếp vượt `retry window`, lưu `FAILED` và chuyển đối soát.
  - `500` / `503` / timeout: TV5 retry theo backoff hữu hạn. Core có thể đã commit trước khi response bị mất.
  - Mọi lần retry giữ `eventId` và raw body của sự kiện, tạo timestamp mới và tính lại HMAC. Core ghi dedup cùng transaction nghiệp vụ. Replay cùng eventId trả ACK mà không tạo thêm transition, ticket hoặc tác động nghiệp vụ. Hết retry lưu delivery FAILED để đối soát. Khi limiter chặn trước khi dispatch, response có thể chỉ gồm error.code, message và requestId. [Fixture webhook 429](examples/merge-readiness-examples.json).

---

### 4.3. Core (TV4) → Payment (TV5): Hoàn tiền giả lập (Refund)

Dùng cho **hai ngữ cảnh**: (1) Khách hủy vé trước cutoff 2h, và (2) Webhook `SUCCEEDED` tới sau khi booking/hold đã `EXPIRED`/`CANCELLED`/`PAYMENT_FAILED` (gọi bất đồng bộ sau khi webhook đã trả `200 OK`, tránh circular HTTP call).

- **Endpoint:** `POST /internal/payments/:paymentId/refund` _(nếu Core chưa có `paymentId` do timeout bước tạo payment, tra cứu trước qua `GET /internal/payments?bookingReference=<bookingCode>`)_
- **Headers:** `X-Api-Key: <CORE_TO_PAYMENT_API_KEY>`, `X-Request-Id: <uuid>`, `Idempotency-Key: refund:booking:<bookingId>:attempt-<n>`
- **Request Body:**

```json
{
  "bookingReference": "CBK9F4K2M8",
  "amountVnd": 295000,
  "reason": "CUSTOMER_CANCELLED_BEFORE_CUTOFF"
}
```

_(Giá trị `reason`: `CUSTOMER_CANCELLED_BEFORE_CUTOFF` hoặc `LATE_PAYMENT_AFTER_HOLD_EXPIRY`.)_

- **Response `200 OK` (Hoàn tiền thành công):**

```json
{
  "data": {
    "paymentId": "01937651-9100-7b3a-9d22-112233445566",
    "refundId": "01937653-1122-4344-8a55-667788990011",
    "bookingReference": "CBK9F4K2M8",
    "amountVnd": 295000,
    "status": "REFUNDED",
    "refundedAt": "2026-11-29T09:30:00.000Z"
  },
  "meta": { "requestId": "req_ref_01" }
}
```

- **Response lỗi mẫu (`409` hoặc `422`, kết quả có bảo đảm theo bảng phân loại bên dưới):**

```json
{
  "error": {
    "code": "REFUND_REJECTED",
    "message": "Payment cannot be refunded in current state",
    "details": { "paymentStatus": "PENDING" },
    "requestId": "req_ref_02"
  }
}
```

#### Replay và phân loại kết quả refund

1. Payment xác thực API key và kiểm tra schema. Dưới khóa giao dịch Payment, tra `Idempotency-Key` và so request hash chuẩn hóa, gồm paymentId từ path và toàn bộ payload, trước khi kiểm tra trạng thái giao dịch cho attempt mới. Cùng key và cùng payload trả kết quả đã lưu, kể cả giao dịch hiện là REFUNDED. Nếu chưa có kết quả cuối, chờ/đối soát trong giới hạn hiện có và dùng phản hồi tạm thời (ví dụ 503). Cùng key khác payload trả `409 IDEMPOTENCY_CONFLICT` và giữ nguyên lần xử lý trước. Payment không tạo refund thứ hai cho giao dịch đã có refund thành công hoặc đang xử lý.
2. Payment chỉ phát `REFUND_REJECTED` cho đúng booking, payment và attempt khi đã khóa và đối chiếu ledger: không có refund đang xử lý hay đã hoàn cho khoản thanh toán đó, và kết quả từ chối của key hiện tại được lưu bền vững. Lần replay kết quả từ chối đã lưu giữ nguyên code và HTTP status. Nếu phát hiện refund đang chạy, đã hoàn dưới key khác hoặc chưa xác định được kết quả, phản hồi conflict/tạm thời thay vì gắn `REFUND_REJECTED`.

| Kết quả Payment                                                                                             | Core xử lý                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200` với `data.status: REFUNDED` và paymentId, bookingReference, amountVnd, refundId hợp lệ                | Đối chiếu key/attempt của lời gọi với attempt hiện tại dưới khóa. Chuyển refund Core sang SUCCEEDED. Với booking CONFIRMED, hủy booking/vé và giải phóng ghế bằng CAS. Thu muộn giữ trạng thái EXPIRED/PAYMENT_FAILED và không đụng ghế. Replay cùng kết quả không lặp tác động. |
| `REFUND_REJECTED` từ Payment cho đúng attempt hiện tại                                                      | Đây là **mã duy nhất** xác nhận chưa hoàn. Core đặt FAILED. CONFIRMED giữ vé và ghế, dừng sweeper và cho khách thử lại theo cutoff. Với EXPIRED/PAYMENT_FAILED, sweeper có thể tạo attempt mới trong giới hạn hiện hành.                                                         |
| `IDEMPOTENCY_CONFLICT`, 409/422 mã khác (kể cả `VALIDATION_ERROR`), lỗi xác thực 401, response sai/mismatch | Giữ PENDING khi còn có thể sửa nguyên nhân và đối soát trong giới hạn, hoặc chuyển MANUAL_REVIEW khi có conflict/mismatch cần người xử lý. Không xem HTTP status đơn lẻ là bằng chứng. Không tự gửi payload khác với key cũ.                                                     |
| Timeout, mất kết nối, 429, 5xx hoặc lỗi ngoài tập xác định                                                  | Giữ PENDING, retry hữu hạn cùng key và payload gốc. Hết SLA/hết lượt chuyển MANUAL_REVIEW, đặt lịch retry NULL.                                                                                                                                                                  |

Trong PENDING/MANUAL_REVIEW không cho check-in, không hủy vé hay nhả ghế, không tăng attempt hoặc đổi key. Dưới khóa booking, bỏ qua kết quả cũ nếu attempt đã đổi hoặc kết quả cuối đã được áp dụng. Check-in và khởi tạo refund khóa booking rồi ticket. Bước xác nhận refund có mở ghế khóa ghế theo ID → booking → ticket theo quy tắc chung.

**Đối soát:** replay POST với key/payload đã lưu là đường lấy lại refundId và kết quả gốc. Dùng GET Payment hiện có bằng paymentId hoặc bookingReference để tra cứu, nhưng snapshot GET chưa REFUNDED chưa đủ chứng minh attempt không thể commit. Nếu replay chưa đủ, người vận hành đối chiếu ledger Payment theo paymentId, bookingReference, key/attempt và số tiền. Chỉ xác nhận chưa hoàn khi Payment đã xác định và lưu kết quả từ chối bền vững cho key đó, chặn retry đến muộn của cùng attempt. Còn khả năng đã hoặc đang hoàn thì giữ MANUAL_REVIEW. Khi đối soát xác nhận REFUNDED và refundId tương ứng, Core áp dụng cùng transition thành công.

**Nghiệm thu:** kiểm refund thường, mất response sau commit, replay cùng key, payload mismatch, 409/422 chưa xác định, REFUND_REJECTED, hết retry và race check-in. Xác nhận một refund và một transition, giữ vé/ghế trong nhánh chưa xác định. [Fixture refund](examples/merge-readiness-examples.json).

---

### 4.4. Notification email contract

**M02 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract. TV5 provider, TV1 và TV4 consumer.** `POST /internal/notifications/email` dùng chung cho năm loại email. Xem [OpenAPI Draft](tv4-tv5-openapi.draft.json) và [mock](examples/merge-readiness-examples.json).

- Bắt buộc có Bearer service token theo §3 với scope `notifications:send`, `X-Request-Id` là correlation ID của Core (chuỗi, giữ nguyên qua service) và `Idempotency-Key` ở header. Response HTTP trả cùng ID ở header và envelope.
- Body JSON strict: `{ templateCode, recipientEmail, recipientName, payload }`. Email hợp lệ, tên không rỗng, dữ liệu người nhận lấy từ Core, tên và nội dung dùng khi render phải được escape. `templateCode` quyết định schema của `payload`. Không có template `ACCOUNT_ACTIVATION` trong MVP.

| Template                | Dữ liệu trong `payload`                                               | Key ổn định cho cùng yêu cầu                                                                                      |
| ----------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `VERIFY_EMAIL`          | `actionUrl`, `expiresAt` ISO UTC                                      | `notify:verify-email:<tokenRecordId>`                                                                             |
| `PASSWORD_RESET`        | `actionUrl`, `expiresAt` ISO UTC                                      | `notify:password-reset:<tokenRecordId>`                                                                           |
| `BOOKING_TICKETS_QR`    | Snapshot booking/ghế/combo/vé như ví dụ bên dưới, chỉ sau `CONFIRMED` | `notify:booking-confirmed:<bookingId>`. Resend chủ động dùng `notify:booking-resend:<bookingId>:<resendAttempt>`. |
| `BOOKING_CANCELLED`     | Hủy đơn đã xác nhận, hoàn tiền thành công                             | `notify:booking-cancelled:<refundId>`                                                                             |
| `LATE_PAYMENT_REFUNDED` | Hoàn tiền cho đơn hết hạn hoặc thanh toán thất bại, chưa phát hành vé | `notify:late-refund:<refundId>`                                                                                   |

Hai mẫu hoàn tiền dùng cùng [dữ liệu và ví dụ 202/409](examples/refund-emails.json). Payload gồm `bookingCode`, `movieTitle`, `cinemaName`, `roomName`, `showtimeStartIso`, `refundedAt` (hai mốc thời gian UTC kết thúc bằng Z) và `refundedAmountVnd` nguyên dương. Không kèm vé, token, QR hay lý do nội bộ của admin. UUID trong key là mã hoàn tiền đã xác nhận từ Payment.

Core ghi một yêu cầu vào `refund_email_outbox` khi hoàn tiền chuyển sang `SUCCEEDED`. Gửi sau commit, độc lập với email QR. Giả định mở rộng GOV-D09 cho thư hoàn tiền là dùng lịch thử lại bên dưới với hạn 15 phút tính từ lúc Core ghi nhận hoàn tiền. ACK 202 kết thúc việc chuyển giao. Khi chưa có ACK, booking sweeper tiếp tục với cùng key và nội dung. Không gửi lại cho các đơn lịch sử.

Với mail Auth, Core dựng `actionUrl` từ `WEB_ORIGIN`, TV5 kiểm origin cấu hình và từ chối payload hết hạn khi tiếp nhận. Worker bỏ lượt gửi Auth đã hết hạn. Token, URL hành động, QR token và PII không xuất hiện trong log. UUID bản ghi token dùng trong key, token thô chỉ có trong URL gửi đến người dùng.

Ví dụ request email vé:

```json
{
  "templateCode": "BOOKING_TICKETS_QR",
  "recipientEmail": "khachhang@example.com",
  "recipientName": "Nguyen Van A",
  "payload": {
    "bookingCode": "CBK9F4K2M8",
    "movieTitle": "Dune: Part Two",
    "cinemaName": "Cinebook Nguyen Du",
    "roomName": "Phong 02",
    "showtimeStartIso": "2026-11-29T13:00:00.000Z",
    "seats": ["F05", "F06"],
    "combos": [{ "name": "Combo Bap Nuoc 1", "quantity": 1 }],
    "totalVnd": 295000,
    "tickets": [
      {
        "ticketCode": "TK7M9P2Q8X",
        "seatCode": "F05",
        "qrToken": "CBK.dGhpcy1pcy1hLWRldGVybWluaXN0aWMtaG1hYy10b2tlbg"
      },
      {
        "ticketCode": "TK3N8R5W2Z",
        "seatCode": "F06",
        "qrToken": "CBK.YW5vdGhlci1kZXRlcm1pbmlzdGljLWhtYWMtdG9rZW4"
      }
    ]
  }
}
```

> **Lưu ý bảo mật QR & Template:** `qrToken` chỉ chứa chuỗi HMAC `CBK.<base64url>`, **không chứa PII**. Notification Service dùng thư viện `qrcode` render từ đúng `qrToken` này, escape toàn bộ trường text khi render HTML email và **không ghi `qrToken` rõ vào log request**.

- **Response `202 Accepted`:**

```json
{
  "data": {
    "notificationId": "01937652-4455-4677-8a11-223344556688",
    "status": "QUEUED",
    "idempotencyKey": "notify:booking-confirmed:01937651-8f2a-7c10-9a11-445566778899"
  },
  "meta": { "requestId": "req_ntf_01" }
}
```

- **Response lỗi mẫu (`401 Unauthorized` khi Service Token sai `aud`/`scope`/`exp`):**

```json
{
  "error": {
    "code": "INVALID_SERVICE_TOKEN",
    "message": "Service token is missing, expired or has invalid scope",
    "details": {},
    "requestId": "req_ntf_02"
  }
}
```

- **Validation:** `400 INVALID_REQUEST` cho JSON hoặc header bắt buộc sai, `401 INVALID_SERVICE_TOKEN` cho credential sai, `422 VALIDATION_ERROR` cho body không khớp template, URL ngoài origin hoặc email Auth hết hạn. Lỗi dùng envelope chung, `details` chỉ ghi path/issue an toàn, không echo giá trị nhạy cảm.
- **Chống enqueue lặp:** TV5 lưu key unique, dấu vân tay của payload chuẩn hóa và ID notification trong cùng thao tác ghi bền vững. Cùng key và payload trả lại `202` với cùng `notificationId` và `status: QUEUED` như ACK tiếp nhận, kể cả khi worker đã gửi. Trạng thái hiện tại đọc qua GET ở §4.5. Cùng key khác payload trả `409 IDEMPOTENCY_CONFLICT`. Kiểm replay sau xác thực và kiểm schema, trước guard thời hạn chỉ áp dụng cho bản ghi mới.
- **Timeout và lỗi (`GOV-D09` / `M065-D09-01`):** Core dùng timeout mỗi HTTP request tối đa 5.000 ms, đồng thời bị chặn bởi phần còn lại của lease/window/deadline. Booking handoff dùng deadline cố định **`confirmed_at + 15 phút`** (không reset); Auth handoff bị chặn bởi **`min(expiresAt, deadline gốc tác vụ)`**. Khi gặp timeout, mất kết nối, `5xx` hoặc `429`, Core retry với cùng `Idempotency-Key` và payload snapshot bất biến theo lịch **`30 / 60 / 120 / 240 / 420` giây** (tối đa **5 lần retry / 6 HTTP attempts** gồm lần đầu; deadline ưu tiên hơn retry count, tuyệt đối không lên lịch hoặc gửi vượt deadline). Xử lý `Retry-After`: `valid` dùng `max(backoff, header delay)` (dừng nếu vượt deadline); `missing`/`invalid` dùng backoff hữu hạn; `unrepresentable` dừng retry ngay và chuyển đối soát. Dừng ngay khi nhận `202` (nếu mất ACK và retry với cùng key/payload trước purge ngày 30, Notification trả lại `notificationId` cũ; sau khi đã purge `404`, Core **không tự replay** tác vụ cũ), gặp lỗi 4xx cố định hoặc Auth hết hạn. TV5 sở hữu worker SMTP tối đa **5 attempts (gồm lần đầu)** trong **24 giờ** từ lúc enqueue (`created_at`). Lỗi email không rollback booking/vé hoặc tự kích hoạt tài khoản.

---

### 4.5. Tra cứu đối soát liên service (Payment & Notification)

1. **Tra trạng thái Payment:** `GET /internal/payments/:paymentId` hoặc `GET /internal/payments?bookingReference=<bookingCode>`
   - **Headers:** `X-Api-Key: <CORE_TO_PAYMENT_API_KEY>`, `X-Request-Id: <uuid>`
   - **Response `200 OK`:**
     ```json
     {
       "data": {
         "paymentId": "01937651-9100-7b3a-9d22-112233445566",
         "bookingReference": "CBK9F4K2M8",
         "amountVnd": 295000,
         "currency": "VND",
         "status": "SUCCEEDED",
         "updatedAt": "2026-11-29T09:19:10.000Z"
       },
       "meta": { "requestId": "req_pay_get_01" }
     }
     ```
   - **Lỗi `404 Not Found`:** `{ "error": { "code": "PAYMENT_NOT_FOUND", "message": "Payment not found", "details": {}, "requestId": "req_pay_get_02" } }`

2. **Tra trạng thái Notification:** `GET /internal/notifications/:id`
   - **Headers:** `Authorization: Bearer <EdDSA_Service_JWT>` (`scope: "notifications:read"`), `X-Request-Id: <uuid>`
   - **Response `200 OK`:**
     ```json
     {
       "data": {
         "notificationId": "01937652-4455-4677-8a11-223344556688",
         "status": "SENT",
         "attemptCount": 1,
         "sentAt": "2026-11-29T09:19:14.000Z"
       },
       "meta": { "requestId": "req_ntf_get_01" }
     }
     ```
   - **Lỗi `404 Not Found`:** `{ "error": { "code": "NOTIFICATION_NOT_FOUND", "message": "Notification not found", "details": {}, "requestId": "req_ntf_get_02" } }`

---

## 5. Versioning & Quy tắc tương thích ngược

- **Version hiện hành:** Contract nội bộ TV4 ↔ TV5 là phiên bản `v1` (khớp với mốc triển khai MVP hiện tại).
- **Thay đổi tương thích (Non-breaking):** Chỉ được phép bổ sung field tùy chọn (optional) trong response/event hoặc thêm mã lỗi mới khi đã thông báo cho cả TV4 và TV5. Consumer phải bỏ qua các field chưa dùng thay vì lỗi khi parse.
- **Thay đổi phá vỡ (Breaking change):** Mọi thay đổi đổi tên field, đổi enum đã chốt ở [`09_...`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), đổi công thức ký HMAC hoặc đổi URL/header xác thực bắt buộc phải mở ADR/PR có cả TV4, TV5 và TV1 duyệt, đồng thời cập nhật OpenAPI, mock JSON và test tích hợp trong cùng PR/chuỗi PR.

---

## 6. Checklist cần TV5 và TV1 xác nhận trước khi code tích hợp

- [ ] **TV5 (Huỳnh Vĩnh An):** Xác nhận path/payload `POST /internal/payments`, `POST /internal/payments/:paymentId/refund`, `GET /internal/payments/:paymentId`, `GET /internal/payments?bookingReference=...`, việc dùng `WEB_ORIGIN` cho `returnUrl` và quy tắc retry refund theo `attempt-<n>`.
- [ ] **TV5 (Huỳnh Vĩnh An):** Xác nhận webhook chỉ gồm `PAYMENT_SUCCEEDED` & `PAYMENT_FAILED` (không gửi `PAYMENT_REFUNDED`), chuỗi ký HMAC `${timestamp}.${eventId}.${rawBody}`, `X-Webhook-Event-Id === body.eventId`, và ký lại timestamp mới khi TV5 retry.
- [ ] **M02 · TV5:** Xác nhận ba schema template, scope, lưu key và ACK `202`, lỗi validation, dừng email Auth hết hạn và retry SMTP/Mailpit.
- [ ] **M02 · TV1/TV4:** Xác nhận key ổn định và ranh giới retry phía Core. TV1 duyệt hai payload Auth, TV4 duyệt snapshot vé, resend và xử lý timeout sau commit.
- [ ] **M03 · TV2/TV4/TV5:** TV2 duyệt giá thành phần 0 VND, TV4 duyệt guard tổng server trước khi tạo booking/payment, TV5 duyệt giới hạn dương và fixture hai phía.
- [ ] **TV1 (Võ Minh Khoa):** Xác nhận chuẩn `Service Token JWT (EdDSA/Ed25519)` (`iss`, `aud`, `scope`, `exp ≤ 60s`) và cặp khóa/env names trong `.env.example`. _(M06.2 mới triển khai nền tảng tracing & safe logging; xác thực internal thật và tích hợp HTTP client liên dịch vụ M06.5 vẫn đang chờ.)_
- [ ] **TV4 + TV5:** Xác nhận trang kết quả thanh toán (UI của TV5) chỉ hiển thị trạng thái bằng cách refetch `GET /api/v1/bookings/:bookingCode` từ Core API.
