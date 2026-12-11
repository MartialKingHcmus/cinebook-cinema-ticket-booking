# Thiết kế ERD & Cơ sở dữ liệu – TV4 (Đặt vé, Giữ ghế, Vé điện tử & Check-in)

- **Status:** Draft (Pending Review)
- **Owner:** TV4 – Trương Lê Vũ Hoàng
- **Reviewers:** TV1 (Võ Minh Khoa), TV2 (Bùi Nhật Bảo), TV3 (Lê Hoàng Nam), TV5 (Huỳnh Vĩnh An)
- **Source:** [`04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), [`docs/database/README.md`](README.md), [`tv4-booking-use-cases.md`](../requirements/tv4-booking-use-cases.md), [`tv4-tv5-booking-payment-notification.md`](../api-contracts/tv4-tv5-booking-payment-notification.md)

---

## 1. Tổng quan sở hữu bảng & Ranh giới liên module

Toàn bộ **10 bảng** dưới đây nằm trong **`core_db`** (`Core Service`) và thuộc quyền sở hữu migration của **TV4**:

| Cụm                 | Bảng TV4 sở hữu                                                | Mục đích                                                                             |
| ------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Giữ ghế             | `showtime_seats`, `seat_holds`, `seat_hold_items`              | Trạng thái ghế theo từng suất chiếu, phiên giữ ghế TTL 7 phút, chi tiết ghế được giữ |
| Đặt vé & Snapshot   | `bookings`, `booking_seats`, `booking_combos`                  | Đơn đặt vé Customer/Guest, snapshot giá/ghế/combo và giờ chiếu                       |
| Vé & Check-in       | `tickets`                                                      | Vé điện tử, hash của QR token (`CBK.<base64url>`), trạng thái check-in               |
| Audit & Idempotency | `booking_events`, `payment_webhook_events`, `idempotency_keys` | Nhật ký chuyển trạng thái/đối soát, chống lặp webhook TV5, khóa idempotency API      |

### Điểm nối sang module khác (trong cùng `core_db`) & Ranh giới ngoài DB

| Bảng / Cột của TV4                                                                                    | Tham chiếu tới                           | Owner bảng đích     | Ràng buộc & Ghi chú                                 |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------- | --------------------------------------------------- |
| `seat_holds.user_id`, `bookings.user_id`, `tickets.checked_in_by`                                     | `users(id)`                              | TV1 – Võ Minh Khoa  | `ON DELETE RESTRICT`; `user_id` nullable cho Guest  |
| `showtime_seats.seat_id`                                                                              | `seats(id)`                              | TV2 – Bùi Nhật Bảo  | `ON DELETE RESTRICT`; ghế vật lý và `seat_group_id` |
| `booking_combos.combo_id`                                                                             | `combos(id)`                             | TV2 – Bùi Nhật Bảo  | `ON DELETE RESTRICT`                                |
| `showtime_seats.showtime_id`, `seat_holds.showtime_id`, `bookings.showtime_id`, `tickets.showtime_id` | `showtimes(id)`                          | TV3 – Lê Hoàng Nam  | `ON DELETE RESTRICT`                                |
| `bookings.payment_id`, `bookings.refund_id`                                                           | Payment Service (`payment_db`)           | TV5 – Huỳnh Vĩnh An | **Không có FK xuyên DB**; UUID reference qua API    |
| `bookings.notification_id`                                                                            | Notification Service (`notification_db`) | TV5 – Huỳnh Vĩnh An | **Không có FK xuyên DB**; UUID reference qua API    |

---

## 2. Sơ đồ quan hệ thực thể (ERD)

- **Sơ đồ tương tác (`dbdiagram.io`):** [Xem sơ đồ ERD TV4 trên dbdiagram.io](https://dbdiagram.io/d/cinema-booking-erd-6aa810ed36f99825648dc2f3) _(zoom & kéo thả từng cụm bảng trực tiếp)_.
- **Mã nguồn DBML:** Xem ở Mục 7 bên dưới để import/chỉnh sửa lại trên `dbdiagram.io`.

---

## 3. Chi tiết các bảng (PostgreSQL 17)

Quy ước chung: toàn bộ tên bảng/cột dùng `snake_case`, khóa chính `uuid` (`gen_random_uuid()`), mốc thời gian `timestamptz` (UTC), tiền VND dùng `integer`.

### 3.1. `showtime_seats` (Nguồn chân lý trạng thái ghế theo suất)

| Cột                  | Kiểu dữ liệu           | Ràng buộc / Mặc định                    | Mô tả                                                                                                       |
| -------------------- | ---------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `id`                 | `uuid`                 | `PK, DEFAULT gen_random_uuid()`         | Khóa chính                                                                                                  |
| `showtime_id`        | `uuid`                 | `NOT NULL, FK → showtimes(id) RESTRICT` | Suất chiếu                                                                                                  |
| `seat_id`            | `uuid`                 | `NOT NULL, FK → seats(id) RESTRICT`     | Ghế vật lý                                                                                                  |
| `status`             | `showtime_seat_status` | `NOT NULL, DEFAULT 'AVAILABLE'`         | `AVAILABLE`, `HELD`, `BOOKED`, `BLOCKED`                                                                    |
| `current_hold_id`    | `uuid`                 | `NULL`                                  | CAS khi nhả/reclaim ghế `HELD`; composite FK `(current_hold_id, showtime_id) → seat_holds(id, showtime_id)` |
| `hold_expires_at`    | `timestamptz`          | `NULL`                                  | Denormalize từ `seat_holds.expires_at` để đọc/reclaim không cần join `seat_holds`                           |
| `current_booking_id` | `uuid`                 | `NULL`                                  | CAS khi nhả ghế `BOOKED`; composite FK `(current_booking_id, showtime_id) → bookings(id, showtime_id)`      |
| `updated_at`         | `timestamptz`          | `NOT NULL, DEFAULT clock_timestamp()`   | Cập nhật mỗi lần đổi trạng thái                                                                             |

### 3.2. `seat_holds` & `seat_hold_items`

**`seat_holds`**

| Cột                | Kiểu dữ liệu       | Ràng buộc / Mặc định                    | Mô tả                                                          |
| ------------------ | ------------------ | --------------------------------------- | -------------------------------------------------------------- |
| `id`               | `uuid`             | `PK, DEFAULT gen_random_uuid()`         | Khóa chính; kèm `UNIQUE (id, showtime_id)`                     |
| `showtime_id`      | `uuid`             | `NOT NULL, FK → showtimes(id) RESTRICT` | Suất chiếu                                                     |
| `actor_type`       | `hold_actor_type`  | `NOT NULL`                              | `CUSTOMER` hoặc `GUEST`                                        |
| `user_id`          | `uuid`             | `NULL, FK → users(id) RESTRICT`         | `NOT NULL` nếu `CUSTOMER`, `NULL` nếu `GUEST`                  |
| `client_ip_hash`   | `varchar(64)`      | `NULL`                                  | Hash SHA-256 + server pepper của IP Guest (giới hạn 3 hold/IP) |
| `hold_key_version` | `smallint`         | `NOT NULL, DEFAULT 1`                   | Version của `HOLD_SECRET` dùng dẫn xuất `holdToken` HMAC       |
| `status`           | `seat_hold_status` | `NOT NULL, DEFAULT 'ACTIVE'`            | `ACTIVE`, `CONVERTED`, `RELEASED`, `EXPIRED`                   |
| `expires_at`       | `timestamptz`      | `NOT NULL`                              | `clock_timestamp() + INTERVAL '7 minutes'`                     |
| `created_at`       | `timestamptz`      | `NOT NULL, DEFAULT clock_timestamp()`   | Thời điểm tạo                                                  |
| `updated_at`       | `timestamptz`      | `NOT NULL, DEFAULT clock_timestamp()`   | Thời điểm cập nhật                                             |

**`seat_hold_items`**

| Cột           | Kiểu dữ liệu | Ràng buộc / Mặc định            | Mô tả                                                                                 |
| ------------- | ------------ | ------------------------------- | ------------------------------------------------------------------------------------- |
| `id`          | `uuid`       | `PK, DEFAULT gen_random_uuid()` | Khóa chính                                                                            |
| `hold_id`     | `uuid`       | `NOT NULL`                      | Composite FK `(hold_id, showtime_id) → seat_holds(id, showtime_id) ON DELETE CASCADE` |
| `showtime_id` | `uuid`       | `NOT NULL`                      | Composite FK `(showtime_id, seat_id) → showtime_seats(showtime_id, seat_id) RESTRICT` |
| `seat_id`     | `uuid`       | `NOT NULL`                      | `UNIQUE (hold_id, seat_id)`                                                           |

### 3.3. `bookings`, `booking_seats` & `booking_combos`

**`bookings`**

| Cột                          | Kiểu dữ liệu          | Ràng buộc / Mặc định                    | Mô tả                                                                                                          |
| ---------------------------- | --------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `id`                         | `uuid`                | `PK, DEFAULT gen_random_uuid()`         | Khóa chính; kèm `UNIQUE (id, showtime_id)`                                                                     |
| `booking_code`               | `varchar(16)`         | `UNIQUE, NOT NULL`                      | Mã đặt chỗ Base32 ngẫu nhiên entropy cao                                                                       |
| `hold_id`                    | `uuid`                | `UNIQUE, NOT NULL`                      | Composite FK `(hold_id, showtime_id) → seat_holds(id, showtime_id) RESTRICT`                                   |
| `user_id`                    | `uuid`                | `NULL, FK → users(id) RESTRICT`         | Customer sở hữu đơn (`NULL` với Guest)                                                                         |
| `guest_name`                 | `varchar(120)`        | `NULL`                                  | Bắt buộc khi `user_id IS NULL`                                                                                 |
| `guest_email`                | `varchar(255)`        | `NULL`                                  | Bắt buộc khi `user_id IS NULL`                                                                                 |
| `guest_phone`                | `varchar(20)`         | `NULL`                                  | SĐT liên hệ Guest                                                                                              |
| `showtime_id`                | `uuid`                | `NOT NULL, FK → showtimes(id) RESTRICT` | Suất chiếu                                                                                                     |
| `showtime_start_at`          | `timestamptz`         | `NOT NULL`                              | Snapshot giờ bắt đầu chiếu từ TV3 (cutoff 2h & check-in)                                                       |
| `showtime_end_at`            | `timestamptz`         | `NOT NULL`                              | Snapshot giờ kết thúc chiếu từ TV3                                                                             |
| `status`                     | `booking_status`      | `NOT NULL, DEFAULT 'PENDING_PAYMENT'`   | `PENDING_PAYMENT`, `CONFIRMED`, `PAYMENT_FAILED`, `EXPIRED`, `CANCELLED`                                       |
| `refund_status`              | `refund_status`       | `NOT NULL, DEFAULT 'NONE'`              | `NONE`, `PENDING`, `SUCCEEDED`, `FAILED`, `MANUAL_REVIEW`                                                      |
| `refund_attempt`             | `smallint`            | `NOT NULL, DEFAULT 0`                   | Số attempt (chưa refund là `0`, lần đầu là `1`: `attempt-1`)                                                   |
| `refund_requested_at`        | `timestamptz`         | `NULL`                                  | Mốc bắt đầu của attempt hiện tại (reset mỗi lần tăng attempt)                                                  |
| `refund_next_retry_at`       | `timestamptz`         | `NULL`                                  | Mốc hẹn sweeper retry refund (`NULL` nếu `NONE`/`SUCCEEDED`/`MANUAL_REVIEW`/`CONFIRMED+FAILED`)                |
| `refund_reason`              | `refund_reason`       | `NULL`                                  | `CUSTOMER_CANCELLED_BEFORE_CUTOFF`, `LATE_PAYMENT_AFTER_HOLD_EXPIRY`, `AMOUNT_MISMATCH`, `PAYMENT_ID_MISMATCH` |
| `refund_amount_vnd`          | `integer`             | `NULL`                                  | Số tiền thực thu khi mismatch (`NULL` = hoàn toàn bộ `total_vnd`)                                              |
| `refund_id`                  | `uuid`                | `NULL`                                  | Reference entity refund bên TV5; không có FK xuyên DB                                                          |
| `last_refund_error`          | `text`                | `NULL`                                  | Mã/thông báo lỗi refund gần nhất                                                                               |
| `notification_status`        | `notification_status` | `NOT NULL, DEFAULT 'NONE'`              | `NONE`, `QUEUED`, `SENT`, `FAILED`                                                                             |
| `notification_retry_count`   | `smallint`            | `NOT NULL, DEFAULT 0`                   | Số lần sweeper tự retry (tối đa 5)                                                                             |
| `notification_resend_count`  | `smallint`            | `NOT NULL, DEFAULT 0`                   | Số lần khách chủ động gọi `resend-email`                                                                       |
| `notification_next_retry_at` | `timestamptz`         | `NULL`                                  | Mốc hẹn sweeper gửi/đối soát email (`NULL` khi `SENT` hoặc hết 5 lần thử)                                      |
| `payment_id`                 | `uuid`                | `NULL`                                  | Reference entity payment bên TV5 (Partial Unique `WHERE payment_id IS NOT NULL`)                               |
| `payment_url`                | `text`                | `NULL`                                  | URL trang thanh toán mock của TV5                                                                              |
| `notification_id`            | `uuid`                | `NULL`                                  | Reference entity thông báo bên TV5; không có FK xuyên DB                                                       |
| `subtotal_vnd`               | `integer`             | `NOT NULL`                              | Tổng tiền trước điều chỉnh (`>= 0`)                                                                            |
| `total_vnd`                  | `integer`             | `NOT NULL`                              | Tổng tiền thanh toán (`> 0`, M03 TV1 đã chốt). Từng thành phần giá vẫn có thể bằng 0.                          |
| `expires_at`                 | `timestamptz`         | `NOT NULL`                              | Gán bằng `seat_holds.expires_at` (7 phút)                                                                      |
| `confirmed_at`               | `timestamptz`         | `NULL`                                  | Thời điểm xác nhận đơn                                                                                         |
| `cancelled_at`               | `timestamptz`         | `NULL`                                  | Thời điểm hoàn tất hủy đơn                                                                                     |
| `created_at`                 | `timestamptz`         | `NOT NULL, DEFAULT clock_timestamp()`   | Thời điểm tạo                                                                                                  |
| `updated_at`                 | `timestamptz`         | `NOT NULL, DEFAULT clock_timestamp()`   | Thời điểm cập nhật                                                                                             |

**`booking_seats`**

| Cột                  | Kiểu dữ liệu  | Ràng buộc / Mặc định            | Mô tả                                                                                 |
| -------------------- | ------------- | ------------------------------- | ------------------------------------------------------------------------------------- |
| `id`                 | `uuid`        | `PK, DEFAULT gen_random_uuid()` | Khóa chính; kèm `UNIQUE (id, booking_id)`                                             |
| `booking_id`         | `uuid`        | `NOT NULL`                      | Composite FK `(booking_id, showtime_id) → bookings(id, showtime_id) RESTRICT`         |
| `showtime_id`        | `uuid`        | `NOT NULL`                      | Composite FK `(showtime_id, seat_id) → showtime_seats(showtime_id, seat_id) RESTRICT` |
| `seat_id`            | `uuid`        | `NOT NULL`                      | `UNIQUE (booking_id, seat_id)`                                                        |
| `seat_code_snapshot` | `varchar(16)` | `NOT NULL`                      | Mã ghế lúc đặt (vd `F05`)                                                             |
| `seat_type_snapshot` | `varchar(32)` | `NOT NULL`                      | Loại ghế lúc đặt (`NORMAL`/`VIP`/`COUPLE`)                                            |
| `price_vnd`          | `integer`     | `NOT NULL`                      | Giá ghế lúc đặt (`>= 0`)                                                              |
| `pricing_rule_id`    | `uuid`        | NOT NULL                        | Snapshot rule ID từ TV2, reference logic giữ lịch sử.                                 |

**`booking_combos`**

| Cột              | Kiểu dữ liệu   | Ràng buộc / Mặc định                   | Mô tả                           |
| ---------------- | -------------- | -------------------------------------- | ------------------------------- |
| `id`             | `uuid`         | `PK, DEFAULT gen_random_uuid()`        | Khóa chính                      |
| `booking_id`     | `uuid`         | `NOT NULL, FK → bookings(id) RESTRICT` | `UNIQUE (booking_id, combo_id)` |
| `combo_id`       | `uuid`         | `NOT NULL, FK → combos(id) RESTRICT`   | Combo bên TV2                   |
| `name_snapshot`  | `varchar(120)` | `NOT NULL`                             | Tên combo lúc đặt               |
| `quantity`       | `integer`      | `NOT NULL`                             | Số lượng (`> 0`)                |
| `unit_price_vnd` | `integer`      | `NOT NULL`                             | Đơn giá lúc đặt (`>= 0`)        |

### 3.4. `tickets`

| Cột               | Kiểu dữ liệu    | Ràng buộc / Mặc định                    | Mô tả                                                                                 |
| ----------------- | --------------- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| `id`              | `uuid`          | `PK, DEFAULT gen_random_uuid()`         | Khóa chính; dùng tính `qrToken` HMAC                                                  |
| `booking_id`      | `uuid`          | `NOT NULL`                              | Composite FK `(booking_id, showtime_id) → bookings(id, showtime_id) RESTRICT`         |
| `booking_seat_id` | `uuid`          | `UNIQUE, NOT NULL`                      | Composite FK `(booking_seat_id, booking_id) → booking_seats(id, booking_id) RESTRICT` |
| `showtime_id`     | `uuid`          | `NOT NULL, FK → showtimes(id) RESTRICT` | Suất chiếu                                                                            |
| `ticket_code`     | `varchar(16)`   | `UNIQUE, NOT NULL`                      | Mã vé hiển thị                                                                        |
| `qr_token_hash`   | `varchar(64)`   | `UNIQUE, NOT NULL`                      | SHA-256 hex của `qrToken` (`CBK.<base64url>`)                                         |
| `qr_key_version`  | `smallint`      | `NOT NULL, DEFAULT 1`                   | Version secret HMAC để hỗ trợ xoay khóa                                               |
| `status`          | `ticket_status` | `NOT NULL, DEFAULT 'VALID'`             | `VALID`, `CHECKED_IN`, `CANCELLED`                                                    |
| `checked_in_at`   | `timestamptz`   | `NULL`                                  | Thời điểm check-in                                                                    |
| `checked_in_by`   | `uuid`          | `NULL, FK → users(id) RESTRICT`         | Staff thực hiện check-in                                                              |
| `created_at`      | `timestamptz`   | `NOT NULL, DEFAULT clock_timestamp()`   | Thời điểm phát hành vé                                                                |

### 3.5. `booking_events`, `payment_webhook_events` & `idempotency_keys`

- **`booking_events`:** `id (uuid PK)`, `booking_id (uuid NULL, FK → bookings(id) RESTRICT)`, `ticket_id (uuid NULL, FK → tickets(id) RESTRICT)`, `event_type (varchar(64) NOT NULL)`, `payload (jsonb NOT NULL)`, `created_at (timestamptz NOT NULL DEFAULT clock_timestamp())`.
- **`payment_webhook_events`:** `id (uuid PK)`, `event_id (uuid UNIQUE NOT NULL)`, `booking_id (uuid NULL, FK → bookings(id) RESTRICT)`, `payment_id (uuid NOT NULL)`, `booking_reference (varchar(16) NOT NULL)`, `amount_vnd (integer NOT NULL)`, `event_type (varchar(64) NOT NULL)`, `payload (jsonb NOT NULL)`, `processed_at (timestamptz NOT NULL DEFAULT clock_timestamp())`.
- **`idempotency_keys`:** `id (uuid PK)`, `actor_key (varchar(128) NOT NULL)`, `operation (idempotency_operation NOT NULL)`, `idempotency_key (varchar(128) NOT NULL)`, `request_hash (varchar(64) NOT NULL)`, `resource_id (uuid NOT NULL)`, `status_code (smallint NOT NULL)`, `created_at (timestamptz NOT NULL DEFAULT clock_timestamp())`, `expires_at (timestamptz NOT NULL)` — kèm `UNIQUE (actor_key, operation, idempotency_key)`.

---

## 4. Ràng buộc CHECK, Partial Index & Composite FK (Migration SQL chuẩn)

Các ràng buộc dưới đây bắt buộc được khai báo trực tiếp trong Knex migration của TV4:

```sql
-- 1. CHECK constraints (bảo toàn tiền, trạng thái & nghiệp vụ)
ALTER TABLE seat_holds ADD CONSTRAINT chk_seat_holds_actor
  CHECK (
    (actor_type = 'CUSTOMER' AND user_id IS NOT NULL)
    OR (actor_type = 'GUEST' AND user_id IS NULL)
  );

ALTER TABLE showtime_seats ADD CONSTRAINT chk_showtime_seats_cas_state
  CHECK (
    (status = 'HELD' AND current_hold_id IS NOT NULL AND hold_expires_at IS NOT NULL AND current_booking_id IS NULL)
    OR (status = 'BOOKED' AND current_booking_id IS NOT NULL AND current_hold_id IS NULL AND hold_expires_at IS NULL)
    OR (status IN ('AVAILABLE', 'BLOCKED') AND current_hold_id IS NULL AND hold_expires_at IS NULL AND current_booking_id IS NULL)
  );

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_amounts
  CHECK (subtotal_vnd >= 0 AND total_vnd > 0);

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_contact
  CHECK (user_id IS NOT NULL OR (guest_name IS NOT NULL AND guest_email IS NOT NULL AND guest_phone IS NOT NULL));

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_showtime_window
  CHECK (showtime_end_at > showtime_start_at);

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_refund_reason
  CHECK ((refund_status = 'NONE') = (refund_reason IS NULL));

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_refund_retry_schedule
  CHECK (
    (refund_status <> 'PENDING' OR refund_next_retry_at IS NOT NULL)
    AND (refund_status NOT IN ('NONE', 'SUCCEEDED', 'MANUAL_REVIEW') OR refund_next_retry_at IS NULL)
    AND (NOT (status = 'CONFIRMED' AND refund_status = 'FAILED') OR refund_next_retry_at IS NULL)
    AND (NOT (status IN ('EXPIRED', 'PAYMENT_FAILED') AND refund_status = 'FAILED') OR refund_next_retry_at IS NOT NULL)
  );

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_refund_amount
  CHECK (refund_amount_vnd IS NULL OR refund_amount_vnd > 0);

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_notify_retry_schedule
  CHECK (
    (NOT (status = 'CONFIRMED' AND notification_status = 'NONE') OR notification_next_retry_at IS NOT NULL)
    AND (notification_status NOT IN ('QUEUED', 'SENT') OR notification_next_retry_at IS NULL)
  );

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_confirmed_at
  CHECK (status <> 'CONFIRMED' OR confirmed_at IS NOT NULL);

ALTER TABLE bookings ADD CONSTRAINT chk_bookings_cancelled_at
  CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL);

ALTER TABLE booking_seats ADD CONSTRAINT chk_booking_seats_price
  CHECK (price_vnd >= 0);

ALTER TABLE booking_combos ADD CONSTRAINT chk_booking_combos_values
  CHECK (quantity > 0 AND unit_price_vnd >= 0);

ALTER TABLE tickets ADD CONSTRAINT chk_tickets_checked_in
  CHECK (
    (status = 'CHECKED_IN') = (checked_in_at IS NOT NULL)
    AND (status <> 'CHECKED_IN' OR checked_in_by IS NOT NULL)
  );

ALTER TABLE payment_webhook_events ADD CONSTRAINT chk_webhook_amount
  CHECK (amount_vnd > 0);

-- 2. Partial Unique & Partial Indexes (tối ưu truy vấn & sweeper)
CREATE UNIQUE INDEX uq_seat_holds_user_showtime_active
  ON seat_holds (user_id, showtime_id)
  WHERE status = 'ACTIVE' AND user_id IS NOT NULL;

CREATE UNIQUE INDEX uq_bookings_payment_id
  ON bookings (payment_id)
  WHERE payment_id IS NOT NULL;

CREATE INDEX idx_showtime_seats_held_exp
  ON showtime_seats (hold_expires_at)
  WHERE status = 'HELD';

CREATE INDEX idx_showtime_seats_hold
  ON showtime_seats (current_hold_id)
  WHERE current_hold_id IS NOT NULL;

CREATE INDEX idx_showtime_seats_booking
  ON showtime_seats (current_booking_id)
  WHERE current_booking_id IS NOT NULL;

CREATE INDEX idx_seat_holds_active_exp
  ON seat_holds (expires_at)
  WHERE status = 'ACTIVE';

CREATE INDEX idx_seat_holds_guest_ip_active
  ON seat_holds (client_ip_hash)
  WHERE status = 'ACTIVE' AND actor_type = 'GUEST';

CREATE INDEX idx_bookings_pending_exp
  ON bookings (expires_at)
  WHERE status = 'PENDING_PAYMENT';

CREATE INDEX idx_bookings_refund_sweeper
  ON bookings (refund_next_retry_at)
  WHERE refund_next_retry_at IS NOT NULL;

CREATE INDEX idx_bookings_notify_sweeper
  ON bookings (notification_next_retry_at)
  WHERE notification_next_retry_at IS NOT NULL;
```

---

## 5. Kỹ thuật xử lý DB chống Race Condition & Deadlock

1. **Khởi tạo dòng `showtime_seats`:** Luồng hold khóa suất rồi upsert ghế cần dùng theo seat ID ổn định, sau đó khóa hàng ghế theo showtime_seats.id tăng dần. Sắp thứ tự trong mỗi lớp cho cả nhóm ghế cũ/mới.
2. **Reclaim hold hết hạn của chính user khi `CREATE_HOLD`:** Vì có `uq_seat_holds_user_showtime_active`, nếu Customer tạo hold mới trên cùng suất chiếu trong khi hold cũ vẫn mang `status = 'ACTIVE'` (kể cả đã quá hạn nhưng sweeper chưa quét), transaction `POST /seat-holds` khóa và chuyển hold cũ của `user_id` đó sang `EXPIRED`/`RELEASED` trước khi insert hold mới.
3. **Thứ tự khóa:** `rooms` → `showtimes` → `showtime_seats` (id ASC) → `seat_holds` → `bookings` → `tickets`. Chỉ lấy lớp cần, kiểm lại scope/state sau khóa. Không lấy khóa lớp sớm hơn khi đã có lớp sau. Nếu tập khóa thay đổi thì rollback, retry hữu hạn. Check-in và bước yêu cầu refund có thể chỉ khóa booking → ticket. Bước mở lại ghế khóa ghế trước booking.
4. **Dùng `clock_timestamp()` sau khi lấy lock:** Mọi phép kiểm tra `expires_at` / cutoff 2h / cửa sổ check-in sau `FOR UPDATE` dùng `clock_timestamp()`, không dùng `NOW()`.
5. **Sweeper:** Quét ID ứng viên theo lô. Nhánh expiry có ghế phải lấy khóa theo thứ tự trên. `SKIP LOCKED` chỉ dùng ở đúng lớp và phải bỏ mục nếu thiếu khóa. Claim retry có thể là transaction riêng chỉ chạm booking, không giữ qua HTTP.

---

## 6. Thứ tự Migration trong `core-service`

Theo [`docs/database/README.md`](README.md), mỗi migration phải có đủ `up` và `down` và không được sửa sau khi đã merge:

1. **Tiền điều kiện (chạy trước):**
   - TV1: `users`
   - TV2: `cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`
   - TV3: `genres`, `movies`, `showtimes`
2. **Thứ tự bảng của TV4 (chạy sau bước 1):**
   1. Tạo các Enum types (`showtime_seat_status`, `seat_hold_status`, `hold_actor_type`, `booking_status`, `refund_status`, `refund_reason`, `notification_status`, `ticket_status`, `idempotency_operation`).
   2. Tạo `seat_holds` (kèm `uq_seat_holds_id_showtime`, `uq_seat_holds_user_showtime_active`).
   3. Tạo `bookings` (kèm `uq_bookings_id_showtime`, `uq_bookings_payment_id`).
   4. Tạo `showtime_seats` (FK tới `seat_holds` và `bookings`).
   5. Tạo `seat_hold_items`, `booking_seats`, `booking_combos`.
   6. Tạo `tickets`.
   7. Tạo `booking_events`, `payment_webhook_events`, `idempotency_keys`.

---

## 7. Mã DBML gốc (`dbdiagram.io`)

<details>
<summary>Mở xem toàn bộ mã DBML dùng để vẽ lại trên dbdiagram.io</summary>

```dbml
Project Cinebook_TV4_Booking {
  database_type: 'PostgreSQL'
  Note: 'TV4 - Truong Le Vu Hoang: Seat Reservation, Booking, E-Ticket & Check-in (Core DB)'
}

Enum showtime_seat_status {
  AVAILABLE
  HELD
  BOOKED
  BLOCKED
}

Enum seat_hold_status {
  ACTIVE
  CONVERTED
  RELEASED
  EXPIRED
}

Enum hold_actor_type {
  CUSTOMER
  GUEST
}

Enum booking_status {
  PENDING_PAYMENT
  CONFIRMED
  PAYMENT_FAILED
  EXPIRED
  CANCELLED
}

Enum refund_status {
  NONE
  PENDING
  SUCCEEDED
  FAILED
  MANUAL_REVIEW
}

Enum refund_reason {
  CUSTOMER_CANCELLED_BEFORE_CUTOFF
  LATE_PAYMENT_AFTER_HOLD_EXPIRY
  AMOUNT_MISMATCH
  PAYMENT_ID_MISMATCH
}

Enum notification_status {
  NONE
  QUEUED
  SENT
  FAILED
}

Enum ticket_status {
  VALID
  CHECKED_IN
  CANCELLED
}

Enum idempotency_operation {
  CREATE_HOLD
  CREATE_BOOKING
}

Table users [headercolor: #6b7280, note: 'Owner: TV1 - Vo Minh Khoa'] {
  id uuid [pk]
}

Table seats [headercolor: #6b7280, note: 'Owner: TV2 - Bui Nhat Bao'] {
  id uuid [pk]
}

Table combos [headercolor: #6b7280, note: 'Owner: TV2 - Bui Nhat Bao'] {
  id uuid [pk]
}

Table showtimes [headercolor: #6b7280, note: 'Owner: TV3 - Le Hoang Nam'] {
  id uuid [pk]
}

Table showtime_seats [headercolor: #2563eb] {
  id uuid [pk, default: `gen_random_uuid()`]
  showtime_id uuid [not null]
  seat_id uuid [not null]
  status showtime_seat_status [not null, default: 'AVAILABLE']
  current_hold_id uuid [null]
  hold_expires_at timestamptz [null]
  current_booking_id uuid [null]
  updated_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    (showtime_id, seat_id) [unique, name: 'uq_showtime_seats_showtime_seat']
    (showtime_id, status) [name: 'idx_showtime_seats_availability']
    hold_expires_at [name: 'idx_showtime_seats_held_exp']
    current_hold_id [name: 'idx_showtime_seats_hold']
    current_booking_id [name: 'idx_showtime_seats_booking']
  }
}

Table seat_holds [headercolor: #2563eb] {
  id uuid [pk, default: `gen_random_uuid()`]
  showtime_id uuid [not null]
  actor_type hold_actor_type [not null]
  user_id uuid [null]
  client_ip_hash varchar(64) [null]
  hold_key_version smallint [not null, default: 1]
  status seat_hold_status [not null, default: 'ACTIVE']
  expires_at timestamptz [not null]
  created_at timestamptz [not null, default: `clock_timestamp()`]
  updated_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    (id, showtime_id) [unique, name: 'uq_seat_holds_id_showtime']
    expires_at [name: 'idx_seat_holds_active_exp']
    client_ip_hash [name: 'idx_seat_holds_guest_ip_active']
    (user_id, showtime_id) [name: 'idx_seat_holds_user_showtime_active']
  }
}

Table seat_hold_items [headercolor: #2563eb] {
  id uuid [pk, default: `gen_random_uuid()`]
  hold_id uuid [not null]
  showtime_id uuid [not null]
  seat_id uuid [not null]

  indexes {
    (hold_id, seat_id) [unique, name: 'uq_seat_hold_items_hold_seat']
    (showtime_id, seat_id) [name: 'idx_seat_hold_items_showtime_seat']
  }
}

Table bookings [headercolor: #059669] {
  id uuid [pk, default: `gen_random_uuid()`]
  booking_code varchar(16) [unique, not null]
  hold_id uuid [unique, not null]
  user_id uuid [null]
  guest_name varchar(120) [null]
  guest_email varchar(255) [null]
  guest_phone varchar(20) [null]
  showtime_id uuid [not null]
  showtime_start_at timestamptz [not null]
  showtime_end_at timestamptz [not null]
  status booking_status [not null, default: 'PENDING_PAYMENT']
  refund_status refund_status [not null, default: 'NONE']
  refund_attempt smallint [not null, default: 0]
  refund_requested_at timestamptz [null]
  refund_next_retry_at timestamptz [null]
  refund_reason refund_reason [null]
  refund_amount_vnd integer [null]
  refund_id uuid [null]
  last_refund_error text [null]
  notification_status notification_status [not null, default: 'NONE']
  notification_retry_count smallint [not null, default: 0]
  notification_resend_count smallint [not null, default: 0]
  notification_next_retry_at timestamptz [null]
  payment_id uuid [null]
  payment_url text [null]
  notification_id uuid [null]
  subtotal_vnd integer [not null]
  total_vnd integer [not null]
  expires_at timestamptz [not null]
  confirmed_at timestamptz [null]
  cancelled_at timestamptz [null]
  created_at timestamptz [not null, default: `clock_timestamp()`]
  updated_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    (id, showtime_id) [unique, name: 'uq_bookings_id_showtime']
    (user_id, created_at) [name: 'idx_bookings_user_history']
    expires_at [name: 'idx_bookings_pending_exp']
    refund_next_retry_at [name: 'idx_bookings_refund_sweeper']
    notification_next_retry_at [name: 'idx_bookings_notify_sweeper']
    showtime_id [name: 'idx_bookings_showtime']
    payment_id [name: 'idx_bookings_payment_id']
  }
}

Table booking_seats [headercolor: #059669] {
  id uuid [pk, default: `gen_random_uuid()`]
  booking_id uuid [not null]
  showtime_id uuid [not null]
  seat_id uuid [not null]
  seat_code_snapshot varchar(16) [not null]
  seat_type_snapshot varchar(32) [not null]
  price_vnd integer [not null]
  pricing_rule_id uuid [not null]

  indexes {
    (id, booking_id) [unique, name: 'uq_booking_seats_id_booking']
    (booking_id, seat_id) [unique, name: 'uq_booking_seats_booking_seat']
    (showtime_id, seat_id) [name: 'idx_booking_seats_showtime_seat']
  }
}

Table booking_combos [headercolor: #059669] {
  id uuid [pk, default: `gen_random_uuid()`]
  booking_id uuid [not null]
  combo_id uuid [not null]
  name_snapshot varchar(120) [not null]
  quantity integer [not null]
  unit_price_vnd integer [not null]

  indexes {
    (booking_id, combo_id) [unique, name: 'uq_booking_combos_booking_combo']
    booking_id [name: 'idx_booking_combos_booking']
  }
}

Table tickets [headercolor: #d97706] {
  id uuid [pk, default: `gen_random_uuid()`]
  booking_id uuid [not null]
  booking_seat_id uuid [unique, not null]
  showtime_id uuid [not null]
  ticket_code varchar(16) [unique, not null]
  qr_token_hash varchar(64) [unique, not null]
  qr_key_version smallint [not null, default: 1]
  status ticket_status [not null, default: 'VALID']
  checked_in_at timestamptz [null]
  checked_in_by uuid [null]
  created_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    booking_id [name: 'idx_tickets_booking']
    (showtime_id, status) [name: 'idx_tickets_showtime_status']
  }
}

Table booking_events [headercolor: #7c3aed] {
  id uuid [pk, default: `gen_random_uuid()`]
  booking_id uuid [null]
  ticket_id uuid [null]
  event_type varchar(64) [not null]
  payload jsonb [not null]
  created_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    (booking_id, created_at) [name: 'idx_booking_events_booking_created']
    ticket_id [name: 'idx_booking_events_ticket']
  }
}

Table payment_webhook_events [headercolor: #7c3aed] {
  id uuid [pk, default: `gen_random_uuid()`]
  event_id uuid [unique, not null]
  booking_id uuid [null]
  payment_id uuid [not null]
  booking_reference varchar(16) [not null]
  amount_vnd integer [not null]
  event_type varchar(64) [not null]
  payload jsonb [not null]
  processed_at timestamptz [not null, default: `clock_timestamp()`]

  indexes {
    (payment_id, event_type) [name: 'idx_webhook_events_payment_type']
    booking_id [name: 'idx_webhook_events_booking']
  }
}

Table idempotency_keys [headercolor: #7c3aed] {
  id uuid [pk, default: `gen_random_uuid()`]
  actor_key varchar(128) [not null]
  operation idempotency_operation [not null]
  idempotency_key varchar(128) [not null]
  request_hash varchar(64) [not null]
  resource_id uuid [not null]
  status_code smallint [not null]
  created_at timestamptz [not null, default: `clock_timestamp()`]
  expires_at timestamptz [not null]

  indexes {
    (actor_key, operation, idempotency_key) [unique, name: 'uq_idempotency_actor_op_key']
    expires_at [name: 'idx_idempotency_expires']
  }
}

Ref: seat_holds.showtime_id > showtimes.id [delete: restrict]
Ref: seat_holds.user_id > users.id [delete: restrict]
Ref: showtime_seats.showtime_id > showtimes.id [delete: restrict]
Ref: showtime_seats.seat_id > seats.id [delete: restrict]
Ref: bookings.user_id > users.id [delete: restrict]
Ref: bookings.showtime_id > showtimes.id [delete: restrict]
Ref: booking_combos.combo_id > combos.id [delete: restrict]
Ref: tickets.showtime_id > showtimes.id [delete: restrict]
Ref: tickets.checked_in_by > users.id [delete: restrict]

Ref: seat_hold_items.(showtime_id, seat_id) > showtime_seats.(showtime_id, seat_id) [delete: restrict]
Ref: seat_hold_items.(hold_id, showtime_id) > seat_holds.(id, showtime_id) [delete: cascade]
Ref: showtime_seats.(current_hold_id, showtime_id) > seat_holds.(id, showtime_id) [delete: restrict]
Ref: showtime_seats.(current_booking_id, showtime_id) > bookings.(id, showtime_id) [delete: restrict]
Ref: bookings.(hold_id, showtime_id) - seat_holds.(id, showtime_id) [delete: restrict]
Ref: booking_seats.(showtime_id, seat_id) > showtime_seats.(showtime_id, seat_id) [delete: restrict]
Ref: booking_seats.(booking_id, showtime_id) > bookings.(id, showtime_id) [delete: restrict]
Ref: tickets.(booking_seat_id, booking_id) - booking_seats.(id, booking_id) [delete: restrict]
Ref: tickets.(booking_id, showtime_id) > bookings.(id, showtime_id) [delete: restrict]

Ref: booking_combos.booking_id > bookings.id [delete: restrict]
Ref: booking_events.booking_id > bookings.id [delete: restrict]
Ref: booking_events.ticket_id > tickets.id [delete: restrict]
Ref: payment_webhook_events.booking_id > bookings.id [delete: restrict]

TableGroup External_References_TV1_TV2_TV3 [color: #6b7280] {
  users
  seats
  combos
  showtimes
}

TableGroup TV4_Seat_Reservation [color: #2563eb] {
  showtime_seats
  seat_holds
  seat_hold_items
}

TableGroup TV4_Booking_And_Snapshot [color: #059669] {
  bookings
  booking_seats
  booking_combos
}

TableGroup TV4_Tickets_And_Checkin [color: #d97706] {
  tickets
}

TableGroup TV4_Audit_Webhook_Idempotency [color: #7c3aed] {
  booking_events
  payment_webhook_events
  idempotency_keys
}
```

</details>
