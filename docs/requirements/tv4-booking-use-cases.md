# Đặc tả Use Case – TV4 (Đặt vé, Giữ ghế, Vé điện tử & Check-in)

- **Status:** Draft (Pending Review)
- **Owner:** TV4 – Trương Lê Vũ Hoàng
- **Reviewers:** TV1 (Võ Minh Khoa), TV2 (Bùi Nhật Bảo), TV3 (Lê Hoàng Nam), TV5 (Huỳnh Vĩnh An)
- **Source:** [`04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), [`10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md)

---

## Nguyên tắc dùng chung cho toàn bộ Use Case TV4

- **Thứ tự khóa:** `rooms` → `showtimes` → `showtime_seats` (id ASC) → `seat_holds` → `bookings` → `tickets`. Chỉ lấy khóa cần thiết, đọc lại guard sau khóa. Không khóa booking rồi quay lại ghế. Nếu cần lấy lớp sớm hơn, rollback và retry hữu hạn.
- **Đồng bộ thời gian:** Mọi phép so sánh hết hạn (`expires_at <= clock_timestamp()`) và cutoff hủy vé sau khi lấy row lock đều dùng **`clock_timestamp()`** của PostgreSQL (không dùng `NOW()` vì `NOW()` đóng băng tại lúc `BEGIN`).
- **Quy ước lỗi sở hữu & phạm vi:** Sai chủ sở hữu / IDOR ở phía Customer hoặc Guest trả **`404 Not Found`**; Staff truy cập ngoài `cluster` được gán trả **`403 Forbidden`**.

---

## Danh mục Use Case của TV4

| Mã UC       | UC con      | Tên Use Case                                         | Actor chính     | Phụ thuộc chính                                   |
| ----------- | ----------- | ---------------------------------------------------- | --------------- | ------------------------------------------------- |
| `UC-TV4-01` | `01A`–`01C` | Xem sơ đồ ghế, giữ ghế & chủ động nhả ghế            | Guest, Customer | TV2 (ghế/ghế đôi/giá), TV3 (suất)                 |
| `UC-TV4-02` | `02A`–`02C` | Tạo booking, xử lý payment webhook & phát hành vé QR | Guest, Customer | TV2 (giá/combo), TV3 (suất), TV5 (Payment/Notify) |
| `UC-TV4-03` | `03A`–`03C` | Tra cứu booking, xem vé QR, lịch sử & hủy vé         | Guest, Customer | TV1 (auth), TV5 (refund)                          |
| `UC-TV4-04` | `04A`–`04B` | Danh sách khách theo suất & check-in vé QR           | Staff           | TV1 (cluster scope), TV3 (suất)                   |
| `UC-TV4-05` | `—`         | Job nền (Sweeper dọn hạn, retry refund/email)        | Hệ thống (Core) | TV5 (Payment/Notify)                              |
| `UC-TV4-06` | `—`         | Xem và quản lý đặt chỗ vận hành (M04 đã chốt hướng)  | Admin, Manager  | TV1 (role/scope), TV5 (refund)                    |

---

## `UC-TV4-01` – Xem sơ đồ ghế, giữ ghế & chủ động nhả ghế

### `UC-TV4-01A` – Xem sơ đồ ghế theo suất chiếu

- **Actor:** Guest hoặc Customer.
- **Tiền điều kiện:** Suất chiếu tồn tại, đang mở bán (`on_sale`) và chưa quá giờ chiếu (dữ liệu TV3); phòng chiếu có sơ đồ ghế vật lý và bảng giá hợp lệ (dữ liệu TV2).
- **Luồng chính:**
  1. Người dùng mở màn hình chọn ghế của suất chiếu (`GET /api/v1/showtimes/:showtimeId/seats`).
  2. Server ghép sơ đồ ghế vật lý từ TV2 với trạng thái ghế theo suất chiếu từ TV4 (`AVAILABLE`, `HELD`, `BOOKED`, `BLOCKED`) cùng đơn giá tham chiếu theo loại ghế.
  3. Ghế đang gắn với hold `ACTIVE` hoặc hold `CONVERTED` (booking `PENDING_PAYMENT`) nhưng đã quá hạn (`hold_expires_at <= clock_timestamp()`) được server trả về như `AVAILABLE`, không phụ thuộc cron xóa tay.
  4. Front-end giữ lựa chọn nháp trong `BookingContext` + `useReducer` (Flux) và polling định kỳ để cập nhật trạng thái ghế mới nhất.
- **Luồng lỗi & ngoại lệ:**
  - Suất chiếu không tồn tại: `404 Not Found`.
  - Suất chiếu chưa mở bán, đã hủy hoặc đã kết thúc (không phải `on_sale`): `409 Conflict`.
- **Hậu điều kiện:** Không làm thay đổi trạng thái ghế hay booking trong DB.
- **Tiêu chí nghiệm thu:** Trả đúng sơ đồ ghế vật lý của phòng thuộc suất chiếu; hold/booking chờ thanh toán quá 7 phút hiển thị `AVAILABLE` ngay lập tức; thời gian phản hồi mục tiêu `< 100 ms` trên dữ liệu mẫu.

### `UC-TV4-01B` – Tạo giữ ghế nguyên tử (Seat Hold)

- **Actor:** Guest hoặc Customer (định danh qua `userId` trong Access JWT).
- **Tiền điều kiện:**
  - Suất chiếu đang `on_sale` và chưa bắt đầu; có ít nhất 1 ghế `AVAILABLE`.
  - Giới hạn **tối đa 8 ghế mỗi lần giữ**. Với Customer, tối đa **1 hold `ACTIVE` trên mỗi suất** (tạo hold mới tự động release hold cũ của cùng `userId` trong cùng transaction). Với Guest muốn đổi ghế khi đang có hold, gửi kèm `replaceHoldId` + `replaceHoldToken` để server xác minh và release hold cũ nguyên tử trong cùng transaction (nếu nhóm ghế mới bận thì rollback để Guest không mất hold cũ).
  - Áp dụng rate limit theo IP (lưu `client_ip_hash` trên `seat_holds` để giới hạn tối đa 3 hold `ACTIVE` đồng thời theo IP cho Guest) và theo `userId` để chống giữ khóa toàn bộ phòng chiếu (seat-hogging DoS).
- **Luồng chính:**
  1. Client gửi `seatIds`, `idempotencyKey` (và tùy chọn `replaceHoldId`, `replaceHoldToken` nếu Guest đổi ghế) tới `POST /api/v1/showtimes/:showtimeId/seat-holds`.
  2. Server kiểm tra `idempotencyKey` theo phạm vi `(actor, operation)`: nếu trùng key + trùng payload thì trả lại thông tin hold cũ **kèm `status` hiện tại** (`ACTIVE`/`RELEASED`/`EXPIRED`, không gia hạn TTL 7 phút; với Guest tính lại `holdToken` HMAC tất định để replay an toàn); nếu trùng key + khác payload thì trả `409 Conflict`.
  3. Server khóa suất để kiểm lại khả năng bán. Xác định hợp ghế cũ/mới trong tập đã tạo khi publish, khóa các hàng `showtime_seats` theo id tăng dần rồi khóa hold cũ. Đọc lại tình trạng hold/ghế sau khóa. Nếu tập ghế thay đổi thì rollback và retry hữu hạn.
  4. Server kiểm tra toàn bộ `seatIds` thuộc đúng `room_id` của suất chiếu, đang active (`BLOCKED`/inactive bị từ chối), và nếu có ghế đôi thì **toàn bộ các ghế thuộc cùng `seat_group_id` đều phải có mặt và đều khả dụng** (nếu 1 ghế trong cặp bị `BLOCKED`/inactive thì chặn cả cặp).
  5. Server kiểm tra từng ghế trên `showtime_seats` (sau khi đã lock, đối chiếu bằng `clock_timestamp()`): ghế phải ở trạng thái `AVAILABLE` hoặc đang `HELD` với `hold_expires_at <= clock_timestamp()`. Khi reclaim ghế quá hạn, chỉ **ghi đè trực tiếp `current_hold_id = newHoldId` và `hold_expires_at = newExpiresAt` trên `showtime_seats`**, **không khóa/cập nhật ngược lên `bookings` cũ** để tránh deadlock (`bookings` và `seat_holds` cũ tự chuyển `EXPIRED` qua sweeper hoặc khi tra cứu/webhook chạm tới).
  6. Server tạo bản ghi `seat_holds` mới (`ACTIVE`, **TTL 7 phút** theo `clock_timestamp()`), cập nhật `showtime_seats` sang `HELD`, commit và trả `holdId`, `expiresAt`.
  7. **Với Guest:** Server trả kèm `holdToken` dẫn xuất tất định theo `HMAC-SHA256(HOLD_SECRET, holdId + ":" + keyVersion)` định dạng gọn `hld_v1.<base64url>` (không cần lưu bản rõ hay hash trong DB; server tự tính lại và so sánh constant-time khi verify qua header `X-Hold-Token` hoặc replay `idempotencyKey`). Guest giữ nguyên luồng Guest checkout cho hold đã tạo (không chuyển giao hold Guest sang Customer nếu đăng nhập giữa chừng ở MVP).
- **Luồng lỗi & ngoại lệ:**
  - **2 khách bấm giữ cùng 1 ghế (race condition):** chỉ request khóa/cập nhật đầu tiên thành công; request sau rollback toàn bộ nhóm ghế và trả `409 Conflict` kèm danh sách ghế xung đột để UI refetch.
  - **Giữ nhiều ghế nhưng 1 ghế đã `BOOKED`, `HELD` còn hạn hoặc `BLOCKED`:** rollback nguyên tử cả nhóm (không giữ một phần), trả `409 Conflict`.
  - **Chọn nửa cặp ghế đôi, cặp ghế đôi có 1 bên bị `BLOCKED`/inactive, vượt quá 8 ghế hoặc ghế thuộc phòng khác:** trả `422 Unprocessable Entity` (`404` nếu suất/ghế không tồn tại).
  - **Vượt ngưỡng tạo hold liên tiếp:** trả `429 Too Many Requests`.
- **Hậu điều kiện:** Nếu thành công, nhóm ghế chuyển sang `HELD` trong 7 phút cho đúng `holdId` và actor sở hữu; nếu thất bại, DB giữ nguyên như trước giao dịch.
- **Tiêu chí nghiệm thu:** Hai request đồng thời giữ cùng ghế chỉ có đúng 1 request thành công; cặp ghế đôi có 1 ghế hỏng bị chặn cả cặp; thao tác trễ của hold cũ không bao giờ giải phóng nhầm ghế đã thuộc về `holdId` mới.

### `UC-TV4-01C` – Chủ động giải phóng giữ ghế

- **Actor:** Guest hoặc Customer (chủ hold).
- **Luồng chính:**
  1. Khi người dùng bấm quay lại đổi suất/đổi ghế hoặc hủy thao tác chọn ghế, client gọi `DELETE /api/v1/seat-holds/:holdId` (Guest gửi kèm header `X-Hold-Token`).
  2. Server xác thực quyền sở hữu (`userId` trong JWT đối với Customer, hoặc đối chiếu `X-Hold-Token` đối với Guest).
  3. Trong transaction theo thứ tự khóa `showtime_seats` (id ASC) → `seat_holds`, nếu hold đang `ACTIVE` server chuyển `seat_holds` sang `RELEASED` và giải phóng `showtime_seats` về `AVAILABLE` bằng điều kiện Compare-and-Swap (`WHERE status = 'HELD' AND current_hold_id = :holdId`, xóa `current_hold_id` & `hold_expires_at`); nếu hold đã `RELEASED` hoặc `EXPIRED` thì trả `204` idempotent (no-op).
- **Luồng lỗi & ngoại lệ:**
  - Không phải chủ hold / sai `holdToken` / hold không tồn tại: `404 Not Found`.
  - Hold đã `CONVERTED` thành booking: từ chối `409 Conflict`.
  - Hold đã `EXPIRED` và bị khách khác chiếm (`current_hold_id != :holdId`): CAS đảm bảo không giải phóng nhầm ghế của khách mới.
- **Hậu điều kiện:** `seat_holds.status` là `RELEASED` và các ghế tương ứng (nếu vẫn trỏ `holdId` này) trở về `AVAILABLE`.
- **Tiêu chí nghiệm thu:** Hủy hold chủ động giải phóng ngay toàn bộ ghế về `AVAILABLE`; `DELETE` trễ không ảnh hưởng ghế đang thuộc về `holdId` khác.

---

## `UC-TV4-02` – Tạo booking, xử lý payment webhook & phát hành vé QR

### `UC-TV4-02A` – Tạo Booking & Khởi tạo Payment

- **Actor:** Guest hoặc Customer.
- **Tiền điều kiện:**
  - Đang có `holdId` ở trạng thái `ACTIVE` và chưa hết hạn (`expires_at > clock_timestamp()`), kèm quyền sở hữu (`userId` hoặc `holdToken`).
  - Suất chiếu bên TV3 vẫn đang ở trạng thái mở bán (`on_sale`) và chưa bắt đầu.
  - Các combo được chọn đang active ở phía TV2; nếu là Guest phải cung cấp đủ họ tên, email, SĐT.
- **Luồng chính:**
  1. Client gửi `holdId`, `comboItems`, `acceptedTotalVnd` đã được khách xác nhận và thông tin liên hệ (nếu Guest) lên `POST /api/v1/bookings` kèm header `Idempotency-Key` (và `X-Hold-Token` nếu Guest).
  2. Server kiểm tra `Idempotency-Key` của client theo phạm vi `(actor, operation)` và xử lý đủ 3 trường hợp:
     - _Cùng `Idempotency-Key` + cùng payload:_ trả về booking theo **trạng thái hiện tại** (có thể là `PENDING_PAYMENT`, `CONFIRMED` hoặc `EXPIRED`); nếu vẫn `PENDING_PAYMENT` và lần trước gọi TV5 bị timeout/5xx (chưa có `paymentId`) thì tiếp tục gọi lại TV5 bằng key tất định `payment:booking:<bookingId>`.
     - _Cùng `Idempotency-Key` + khác payload:_ từ chối `409 Conflict` (`IDEMPOTENCY_CONFLICT`).
     - _Khác `Idempotency-Key` nhưng `holdId` đã chuyển đổi:_ từ chối `409 Conflict` (bảo vệ bằng `UNIQUE(bookings.hold_id)`).
  3. Trong transaction, khóa suất, ghế thuộc hold theo ID tăng dần, rồi hold. Kiểm lại scope, on_sale, giờ bắt đầu, trạng thái/TTL và quyền giữ từng ghế. Chọn rule/giá combo theo giờ server. Tổng 0 trả 422 CHECKOUT_TOTAL_ZERO, giữ hạn hold cũ. Tổng dương lệch giá trả 409 PRICE_CHANGED kèm breakdown và ruleId. Cả hai trường hợp không tạo booking/payment.
  4. Trong transaction trên, sau các guard mới insert `bookings`: chuyển `seat_holds.status` từ `ACTIVE → CONVERTED`, tạo `bookings` (`PENDING_PAYMENT`, đặt `bookings.expires_at = seat_holds.expires_at`, lưu **snapshot `showtime_start_at`, `showtime_end_at`** từ TV3), lưu snapshot `booking_seats` và `booking_combos`, ghi `booking_events` rồi **commit DB trước khi gọi mạng**. (Nếu khách bỏ ngang không thanh toán ở trang Payment, giữ ghế tối đa hết TTL 7 phút rồi tự `EXPIRED`).
  5. Core gọi Payment Service (TV5) qua API nội bộ (API key + `Idempotency-Key: payment:booking:<bookingId>`) để tạo giao dịch `PENDING` với `bookingReference` và `amountVnd`, sau đó chạy `UPDATE bookings SET payment_id = COALESCE(payment_id, :pid), payment_url = COALESCE(payment_url, :purl) WHERE id = :id` và đối chiếu lại `payment_id === :pid` (nếu lệch do webhook bất thường thì ghi audit cảnh báo), rồi trả về cho client.
- **Luồng lỗi & ngoại lệ:**
  - Sai `holdToken` / hold không phải của actor / không tồn tại: `404 Not Found`.
  - Hold đã hết hạn (`expires_at <= clock_timestamp()`) hoặc suất chiếu vừa ngừng bán/đã bắt đầu: chuyển hold quá hạn sang `EXPIRED` + nhả ghế CAS, **commit phần dọn dẹp đó rồi mới trả `409 Conflict`**.
  - Combo không tồn tại/ngừng bán hoặc thông tin liên hệ sai định dạng: `422 Unprocessable Entity`.
  - Gọi Payment Service (TV5) timeout hoặc `5xx`: booking vẫn ở `PENDING_PAYMENT`, trả thông báo để client retry bằng cùng `idempotencyKey` trong thời hạn `expires_at` còn lại.
- **Hậu điều kiện:** `seat_holds` chuyển `CONVERTED`, có đúng 1 `bookings` ở `PENDING_PAYMENT` lưu snapshot giá từ server và phiên thanh toán tương ứng bên TV5 (khi gọi TV5 thành công).
- **Tiêu chí nghiệm thu:** Giá lưu DB khớp giá server từ TV2 dù client sửa payload; gửi 2 request với cùng `holdId` nhưng khác `idempotencyKey` chỉ tạo đúng 1 booking.

**M03 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract.** Giá thành phần 0 VND hợp lệ. Khi tổng server bằng 0, Core trả `422 CHECKOUT_TOTAL_ZERO` và giữ hạn hold cũ. Tổng dương khớp giá mới được snapshot/tạo payment. Input tổng sai kiểu/phạm vi trả `422 VALIDATION_ERROR`. Tổng server ngoài phạm vi hợp lệ trả 500 và không ghi booking. Xem [fixture M03](../api-contracts/examples/merge-readiness-examples.json).

### `UC-TV4-02B` – Xử lý Payment Webhook

- **Actor:** Payment Service (TV5) gọi server-to-server (`POST /internal/payment-events`).
- **Luồng chính:**
  1. Core xác minh chữ ký **HMAC trên raw body** (`X-Webhook-Event-Id === body.eventId`) và timestamp (lệch ≤ 5 phút; TV5 phải ký lại timestamp mới cho mỗi lần retry).
  2. Core mở transaction theo thứ tự `showtime_seats` (id ASC) → `seat_holds` → `bookings` → `tickets`:
     - Đọc `bookingReference` để tìm ID ghế/hold/booking. Lấy khóa theo thứ tự trên rồi đọc lại booking/hold và guard.
     - Chèn `eventId` vào `payment_webhook_events` (`INSERT ... ON CONFLICT (event_id) DO NOTHING`) **ngay trong cùng transaction DB** (nếu chèn 0 dòng tức là trùng `eventId` → trả `200 OK` idempotent; nếu lỗi DB tạm thời trước khi commit, rollback và trả `5xx` để TV5 retry).
     - Kiểm tra `booking` tồn tại, đối soát `webhook.paymentId` (nếu `bookings.payment_id` đã có phải khớp; nếu rỗng thì gán bổ sung) và `amountVnd === bookings.totalVnd`.
  3. **Nếu payment `SUCCEEDED`, booking đang `PENDING_PAYMENT`, `expires_at > clock_timestamp()` và toàn bộ `showtime_seats` của đơn vẫn đang `status = 'HELD' AND current_hold_id = bookings.hold_id`:** chuyển booking sang `CONFIRMED` (`notification_status = NONE`, đặt `notification_next_retry_at = clock_timestamp() + INTERVAL '60 seconds'` để chống crash trước khi gửi email), ghế `showtime_seats` sang `BOOKED` (gán `current_booking_id = booking.id`, **xóa cả `current_hold_id = NULL` và `hold_expires_at = NULL`**), ghi `booking_events`, phát hành vé (`UC-TV4-02C`) và commit DB.
  4. **Nếu payment `FAILED` và booking đang `PENDING_PAYMENT`:** chuyển booking sang `PAYMENT_FAILED`, chuyển `seat_holds` sang `EXPIRED`, giải phóng ghế về `AVAILABLE` bằng CAS (`WHERE status = 'HELD' AND current_hold_id = :holdId`, xóa `current_hold_id = NULL` và `hold_expires_at = NULL`), commit DB.
- **Luồng lỗi & ngoại lệ:**
  - **JSON sai cú pháp hoặc thiếu trường bắt buộc của schema:** trả `400 Bad Request` (`422` nếu JSON hợp lệ nhưng sai định dạng/giá trị).
  - **Sai HMAC hoặc timestamp quá 5 phút:** trả `401 Unauthorized` (tách riêng mã `INVALID_WEBHOOK_SIGNATURE` và `STALE_TIMESTAMP` để TV5 biết đường ký lại timestamp mới khi retry).
  - **Webhook lặp cùng `eventId` hoặc webhook `PAYMENT_SUCCEEDED` thứ 2 khác `eventId` nhưng cùng `paymentId` (khi đơn đã `CONFIRMED`, `CANCELLED` hoặc đã có `refund_status IN ('PENDING', 'SUCCEEDED', 'MANUAL_REVIEW')`):** trả `200 OK` idempotent, không cấp thêm vé và không hoàn tiền lần 2 (nếu đơn `EXPIRED`/`PAYMENT_FAILED` đang ở `refund_status = FAILED`, cho phép kích hoạt lại `PENDING` để retry refund).
  - **`bookingReference` không tồn tại:** ghi `payment_webhook_events` (`booking_id = NULL`) + `booking_events` ở transaction riêng sau rollback để ops/TV5 xử lý và trả `404 Not Found`.
  - **Lệch `eventId` header/body:** trả `422 Unprocessable Entity`.
  - **Webhook `SUCCEEDED` nhưng `amountVnd !== totalVnd` hoặc `paymentId` không khớp `bookings.payment_id`:** rollback transaction chính (đảm bảo đã nhả hết lock trước khi mở transaction mới để tránh self-deadlock); trong **transaction riêng**, ghi `booking_events` + `payment_webhook_events`, đặt `refund_status = MANUAL_REVIEW` (`refund_reason = AMOUNT_MISMATCH` hoặc `PAYMENT_ID_MISMATCH`, `refund_next_retry_at = NULL`, lưu số tiền thực thu vào `refund_amount_vnd` & `booking_events.payload`), cảnh báo ops và trả `422 Unprocessable Entity`.
  - **Webhook `FAILED` đến muộn khi booking đã `CONFIRMED` hoặc `CANCELLED`:** State machine guard bỏ qua không lùi trạng thái, ghi audit và trả `200 OK`.
  - **Tiền đã thu (`SUCCEEDED`) nhưng đến khi booking `PENDING_PAYMENT` đã quá `expires_at` / ghế đã bị chiếm, hoặc booking đã `EXPIRED` / `PAYMENT_FAILED`:** Core **không cấp vé**, đặt/giữ booking ở trạng thái kết thúc tương ứng (`EXPIRED` nếu đang quá hạn `PENDING_PAYMENT`, hoặc giữ nguyên `EXPIRED`/`PAYMENT_FAILED`), đặt `refund_status = PENDING`, ghi dấu đối soát, giải phóng ghế bằng CAS nếu còn giữ rồi commit và **trả `200 OK` trước khi gọi TV5 refund bất đồng bộ** (`refund:booking:{bookingId}:attempt-{n}`, kèm sweeper nền dự phòng).
  - **Browser redirect từ trang Payment result:** tuyệt đối không xác nhận đơn; UI chỉ refetch trạng thái từ Core API.
- **Hậu điều kiện:** Booking chuyển sang `CONFIRMED` (ghế `BOOKED`), `PAYMENT_FAILED` (ghế `AVAILABLE`), hoặc `EXPIRED` (kèm `refund_status = PENDING` nếu tiền đã thu trễ); `eventId` được ghi nhận duy nhất trong transaction.
- **Tiêu chí nghiệm thu:** Webhook lặp `eventId` không sinh thêm vé; webhook `FAILED` đến trễ không ghi đè `CONFIRMED`; webhook `SUCCEEDED` đến khi hold đã hết hạn hoặc đơn đã `EXPIRED`/`PAYMENT_FAILED` tuyệt đối không cấp vé và phải kích hoạt hoàn tiền toàn phần; đơn `CANCELLED` nhận webhook trùng `paymentId` trả `200` không hoàn tiền lần 2.

### `UC-TV4-02C` – Phát hành vé QR & Gửi email thông báo

- **Actor:** Hệ thống Core Service phối hợp Notification Service (TV5).
- **Luồng chính:**
  1. Trong cùng transaction chuyển booking sang `CONFIRMED`, ứng dụng sinh sẵn `ticketId` (UUID) cho từng ghế trước khi `INSERT` bản ghi `tickets` (`VALID`, `ticketCode` ngẫu nhiên entropy cao, `qrKeyVersion`).
  2. Giá trị `qrToken` được tính tất định theo công thức `HMAC-SHA256(QR_SECRET[qrKeyVersion], ticketId + ":" + qrKeyVersion)` với định dạng gọn `CBK.<base64url>` (không chứa PII; `qrKeyVersion` ánh xạ tới bộ secret theo version để hỗ trợ xoay khóa mà không làm hỏng vé cũ). DB chỉ lưu `qr_token_hash = SHA256(qrToken)` có `UNIQUE INDEX` để tra cứu $O(1)$.
  3. Sau khi commit DB thành công, Core gọi Notification Service (TV5) bằng **JWT dịch vụ ký EdDSA/Ed25519** (`aud`, `scope`, hạn 60 giây) để gửi email xác nhận kèm ảnh QR (email của Customer lấy từ `users.email`, của Guest lấy từ `bookings.guest_email`).
- **Luồng lỗi & ngoại lệ:**
  - **Notification Service lỗi/timeout hoặc Mailpit tạm gián đoạn:** **không rollback** booking `CONFIRMED` và vé đã cấp. Nếu TV5 nhận `202 Accepted` thì đặt `notification_status = QUEUED` và **`notification_next_retry_at = NULL`** (coi `QUEUED` là bàn giao xong phía Core; TV5 tự retry SMTP nội bộ); nếu HTTP call từ Core lỗi/timeout thì ghi `notification_status = FAILED` để sweeper nền (tối đa `maxRetries = 5`, hết lượt đặt `notification_next_retry_at = NULL`) tự retry bằng cùng `Idempotency-Key`; đồng thời hỗ trợ `POST /api/v1/bookings/:bookingCode/resend-email` dùng cột riêng `notification_resend_count` (`notify:booking-resend:<bookingId>:<resendAttempt>`) có rate limit theo IP và mã/email.
- **Hậu điều kiện:** Mỗi ghế của booking `CONFIRMED` có đúng 1 bản ghi `tickets` trạng thái `VALID` kèm `qr_token_hash`; trạng thái gửi email được lưu ở `notification_status`.
- **Tiêu chí nghiệm thu:** Email lỗi không làm mất booking/vé đã thanh toán; `qr_token_hash` trong DB không chứa bản rõ `qrToken` và không chứa PII; khách vẫn xem được QR trên web và nhận được mail khi retry.

---

## `UC-TV4-03` – Tra cứu booking, xem vé QR, lịch sử & hủy vé

### `UC-TV4-03A` – Tra cứu Booking (Guest) & Lịch sử vé (Customer)

- **Actor:** Guest hoặc Customer.
- **Luồng chính:**
  1. **Customer (`GET /api/v1/users/me/bookings`):** xác thực Access JWT, trả danh sách booking của chính `userId` (phân trang `page`, `pageSize ≤ 100`). Nếu có booking `PENDING_PAYMENT` đã quá `expires_at`, **tính trạng thái hiệu lực khi đọc** để hiển thị `EXPIRED` trong DTO trả về (không khóa `FOR UPDATE` hàng loạt trong API đọc; việc ghi chuyển sang `EXPIRED` giao cho sweeper/webhook).
  2. **Guest (`GET /api/v1/bookings/:bookingCode`):** `bookingCode` có entropy cao (sinh từ `crypto.randomBytes`, tiền tố `CBK` + 10 ký tự Base32 ngẫu nhiên ≈ 50 bit entropy, không nhầm `O/0/I/1`), áp dụng rate limit theo IP và `bookingCode` (vẫn đủ cho Payment Result polling ~1 req/2s), trả trạng thái đơn, `paymentUrl` nếu đang `PENDING_PAYMENT` còn hạn, thông tin suất/ghế và thông tin liên hệ **đã che PII** — **tuyệt đối không trả `qrToken` hay thông tin đủ để check-in hộ**.
- **Luồng lỗi & ngoại lệ:** Sai `bookingCode` trả `404 Not Found` (thông báo trung tính, chống dò mã); vượt ngưỡng gọi trả `429 Too Many Requests`.
- **Hậu điều kiện:** Chỉ đọc dữ liệu (khi đọc `GET /users/me/bookings`, lọc theo trạng thái hiệu lực và hiển thị `EXPIRED` cho đơn `PENDING_PAYMENT` đã quá `expires_at` mà không khóa `FOR UPDATE`).
- **Tiêu chí nghiệm thu:** Tra cứu bằng `bookingCode` không lộ PII đầy đủ và không trả `qrToken`.

### `UC-TV4-03B` – Xem vé & mã QR chi tiết

- **Actor:** Customer hoặc Guest (chủ đơn).
- **Luồng chính:**
  1. **Customer (`GET /api/v1/tickets/:ticketCode`):** xác thực Access JWT và kiểm tra `booking.userId === currentUser.id`; nếu booking là `CONFIRMED`, Core tính lại `qrToken` từ `QR_SECRET[qrKeyVersion]` + `ticketId` + `qrKeyVersion` để trả về cho UI render QR.
  2. **Guest (`POST /api/v1/tickets/:ticketCode/access`):** Guest gửi `{ bookingCode, email }` trong **request body JSON** (không đưa email hay token lên URL query string) kèm rate limit theo IP, `ticketCode` và `email`; server xác thực khớp đơn trước khi tính lại và trả `qrToken`.
- **Luồng lỗi & ngoại lệ:**
  - Customer xem vé của người khác (IDOR) hoặc Guest sai `bookingCode`/`email` hoặc vé chưa được cấp: trả `404 Not Found`.
  - Vượt ngưỡng thử sai: `429 Too Many Requests`.
- **Hậu điều kiện:** Không làm thay đổi trạng thái vé; trả `qrToken` hợp lệ cho đúng chủ đơn.
- **Tiêu chí nghiệm thu:** Không rò rỉ PII trên URL; Guest không biết đúng email đặt vé không thể lấy `qrToken`.

### `UC-TV4-03C` – Hủy Booking & Hoàn tiền

- **Actor:** Customer (chủ đơn) hoặc Guest (`bookingCode` + `email` đặt vé).
- **Chính sách chốt:** **Chỉ hỗ trợ hủy toàn bộ booking** (hoàn tiền toàn bộ `totalVnd` gồm cả giá vé và combo), không hủy lẻ từng ghế trong đơn. Chỉ cho hủy khi booking đang `CONFIRMED`, chưa có vé nào `CHECKED_IN`, và thời điểm hủy còn cách giờ bắt đầu suất chiếu đã snapshot **ít nhất 2 giờ** (`clock_timestamp() <= bookings.showtime_start_at - INTERVAL '2 hours'`).
- **Luồng chính:**
  1. Client gửi yêu cầu hủy (`POST /api/v1/bookings/:bookingCode/cancel`); nếu là Guest phải gửi kèm `email` đã dùng đặt vé trong body JSON.
  2. Core mở transaction ngắn theo thứ tự khóa `bookings` → `tickets`, xác minh quyền sở hữu, kiểm tra `status === 'CONFIRMED'` và không có ticket nào `CHECKED_IN`, thỏa một trong hai nhánh:
     - _Khởi tạo hủy mới (Nhánh 1):_ `refund_status IN ('NONE', 'FAILED')` **và** còn cách giờ chiếu ít nhất 2 giờ (`clock_timestamp() <= bookings.showtime_start_at - INTERVAL '2 hours'`). Tăng `refund_attempt` thêm 1 (mặc định ban đầu là `0`, lần đầu hủy dùng `attempt = 1`: `refund:booking:{bookingId}:attempt-1`), reset `refund_requested_at = clock_timestamp()` và đặt `refund_next_retry_at = clock_timestamp() + INTERVAL '20 seconds'`.
     - _Retry đối soát giao dịch timeout (Nhánh 2):_ `refund_status === 'PENDING'` **và** đã quá ngưỡng chờ ngắn 15–30 giây kể từ `refund_requested_at` (không áp lại cutoff 2h vì lệnh hủy đã hợp lệ từ trước). **Giữ nguyên `refund_attempt` và `refund_requested_at`**, chỉ dời `refund_next_retry_at = clock_timestamp() + INTERVAL '20 seconds'`.
  3. Core cập nhật nguyên tử `refund_status = PENDING` rồi **commit ngay** (khóa luồng hủy song song và chặn Staff check-in trong lúc chờ hoàn tiền).
  4. Core gọi Payment Service (TV5) thực hiện hoàn tiền toàn phần với `idempotencyKey` tất định `refund:booking:{bookingId}:attempt-{n}`.
  5. Khi Payment xác nhận `REFUNDED`, Core mở transaction theo thứ tự khóa `showtime_seats` (id ASC) → `bookings` → `tickets`: chuyển `bookings.status = CANCELLED`, `refund_status = SUCCEEDED`, `refund_next_retry_at = NULL`, giải phóng `showtime_seats` về `AVAILABLE` bằng CAS (`WHERE status = 'BOOKED' AND current_booking_id = booking.id`, xóa `current_booking_id = NULL`), chuyển toàn bộ ticket sang `CANCELLED`, ghi `booking_events` và commit.
- **Luồng lỗi & ngoại lệ:**
  - **Guest sai `bookingCode`/`email` hoặc Customer hủy đơn người khác (IDOR):** `404 Not Found`.
  - **Quá cutoff 2 giờ, đơn đã hủy/hết hạn, hoặc đã có vé check-in:** từ chối **`409 Conflict`**.
  - **Request hủy thứ 2 gửi tới trong lúc `refund_status = PENDING` chưa quá ngưỡng timeout:** trả `409 Conflict` báo yêu cầu hủy đang được xử lý.
  - **Kết quả gọi TV5 chưa xác định, gồm timeout, conflict chưa đối soát hoặc Core crash giữa bước 4 và bước 5:** giữ `refund_status = PENDING` (không đổi `attempt`), sweeper nền nhẹ tự động tra cứu/retry lại TV5 với cùng `refund:booking:{bookingId}:attempt-{n}` và **hoàn tất bước 5** (`CANCELLED`, hủy vé, mở ghế) nếu TV5 đã hoàn tiền thành công. Nếu `PENDING` kéo dài quá SLA (ví dụ > 5 phút tính từ `refund_requested_at` hiện tại hoặc hết `maxRetries`), chuyển sang trạng thái cảnh báo `MANUAL_REVIEW` (`refund_next_retry_at = NULL`) để đối soát thủ công thay vì treo khách vô thời hạn.
  - **TV5 trả REFUND_REJECTED cho đúng attempt theo §4.3 của [contract](../api-contracts/tv4-tv5-booking-payment-notification.md):** đặt `refund_status = FAILED` và **`refund_next_retry_at = NULL`**; booking giữ nguyên `CONFIRMED`, **không hủy vé và không mở ghế**, sweeper không tự động retry đơn `CONFIRMED` này — khách có thể chủ động bấm hủy lại (tăng `refund_attempt + 1`) hoặc vẫn dùng vé đi xem bình thường. (Riêng với đơn `EXPIRED` / `PAYMENT_FAILED` do callback trễ bị `FAILED`, đặt lịch `refund_next_retry_at` để sweeper nền tự động tăng `refund_attempt + 1` và retry tới `maxRetries`, quá giới hạn chuyển `MANUAL_REVIEW` và đặt `refund_next_retry_at = NULL`).
- **Hậu điều kiện:** Nếu refund thành công: `bookings.status = CANCELLED`, `refund_status = SUCCEEDED`, mọi ticket chuyển `CANCELLED` và ghế trở về `AVAILABLE`; nếu refund lỗi: giữ `CONFIRMED`, vé và ghế không đổi.
- **Tiêu chí nghiệm thu:** Hủy sau cutoff bị từ chối; refund lỗi không mở ghế; 2 request hủy đồng thời hoặc 1 request hủy + 1 request check-in đồng thời không bao giờ tạo ra trạng thái vừa hoàn tiền vừa check-in thành công.

---

## `UC-TV4-04` – Danh sách khách theo suất & Check-in vé QR

### `UC-TV4-04A` – Xem danh sách khách theo suất chiếu

- **Actor:** Staff.
- **Luồng chính:**
  1. Staff mở danh sách khách của suất chiếu (`GET /api/v1/staff/showtimes/:showtimeId/attendees`, hỗ trợ phân trang `page`, `pageSize ≤ 100` và tìm kiếm theo `bookingCode`/tên/mã ghế).
  2. Server xác thực Access JWT, role và **cluster scope** (kiểm tra suất chiếu thuộc rạp nằm trong cluster được gán cho Staff).
  3. Trả danh sách vé thuộc các booking `CONFIRMED` (`VALID`, `CHECKED_IN`) và cho phép lọc thêm vé thuộc đơn `CANCELLED` để đối soát (không hiển thị đơn `PENDING_PAYMENT`, `EXPIRED`, `PAYMENT_FAILED`; tên khách Customer lấy từ `users` qua join `bookings.user_id`). **DTO tuyệt đối không trả `qrToken` hay `qr_token_hash`.**
- **Luồng lỗi & ngoại lệ:**
  - Suất chiếu không tồn tại: `404 Not Found`.
  - Staff truy cập suất chiếu thuộc rạp ngoài cluster được gán: `403 Forbidden`.
- **Hậu điều kiện:** Không làm thay đổi dữ liệu trong DB.
- **Tiêu chí nghiệm thu:** Staff cluster A bị từ chối `403` khi xem danh sách khách của rạp thuộc cluster B; response không lộ `qrToken` hoặc `qr_token_hash`.

### `UC-TV4-04B` – Xác thực & Check-in vé QR

- **Actor:** Staff.
- **Tiền điều kiện:** Staff thuộc đúng cluster chứa rạp của suất chiếu; suất chiếu đang nằm trong **cửa sổ thời gian cho phép check-in** (từ **60 phút trước `startAt`** đến hết **`endAt`** của suất chiếu).
- **Luồng chính (theo đúng thứ tự kiểm tra để thông báo nhất quán):**
  1. Staff quét hoặc nhập `qrToken` kèm `showtimeId` gửi lên `POST /api/v1/staff/check-ins`.
  2. Server xác thực Access JWT, role và **cluster scope** của rạp chứa `showtimeId` (`403 Forbidden` nếu ngoài cluster).
  3. Server kiểm tra định dạng token (`CBK.<base64url>`), băm `SHA256(qrToken)` để tìm bản ghi trong `tickets` theo `qr_token_hash` (`404 Not Found` nếu sai định dạng/không tồn tại, kèm rate limit).
  4. Kiểm tra ticket thuộc đúng `showtimeId` (`422 Unprocessable Entity`: `"Vé không thuộc suất chiếu này"`).
  5. Kiểm tra thời gian hiện tại (`clock_timestamp()`) nằm trong cửa sổ check-in dựa trên giờ đã snapshot (`bookings.showtime_start_at - INTERVAL '60 minutes'` đến `bookings.showtime_end_at`) (`422 Unprocessable Entity`: `"Chưa tới giờ hoặc đã quá giờ check-in"`).
  6. Trong transaction, server **khóa bản ghi `bookings` (`SELECT ... FOR UPDATE`)** (đồng bộ khóa với luồng hủy vé `UC-TV4-03C`) và kiểm tra lần lượt:
     - `booking.status === 'CANCELLED'` hoặc `ticket.status === 'CANCELLED'` → `409 Conflict` (`"Vé đã bị hủy"`).
     - `booking.status !== 'CONFIRMED'` → `409 Conflict` (`"Đơn đặt vé không ở trạng thái hợp lệ"`).
     - `booking.refund_status NOT IN ('NONE', 'FAILED')` (tức là `PENDING` hoặc `MANUAL_REVIEW`) → `409 Conflict` (`"Đơn đang trong quá trình hoàn tiền hoặc đối soát"`).
  7. Server thực hiện cập nhật nguyên tử (CAS): `UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = clock_timestamp(), checked_in_by = :staffId WHERE id = :ticketId AND status = 'VALID'`. Nếu cập nhật 0 dòng → `409 Conflict` (`"Vé đã được sử dụng"` kèm `checkedInAt`).
  8. Commit transaction và trả kết quả check-in thành công (mã vé, ghế, tên khách tối thiểu, thời điểm check-in).
- **Hậu điều kiện:** Ticket chuyển từ `VALID` sang `CHECKED_IN`, lưu vết `checked_in_at` và `checked_in_by`.
- **Tiêu chí nghiệm thu:** Hai request check-in đồng thời cùng 1 `qrToken` chỉ có 1 request thành công; một vé không bao giờ vừa được hoàn tiền thành công vừa check-in thành công; Staff ngoài cluster luôn bị chặn `403`.

---

## `UC-TV4-05` – Job nền (Sweeper dọn hạn, Retry Refund & Email)

- **Actor:** Hệ thống Core Service (`setInterval` sweeper siêu nhẹ trong `core-service`).
- **Quy tắc chung:** Quét ID ứng viên theo lô nhỏ. Với job chạm ghế, chỉ dùng `SKIP LOCKED` ở đúng lớp và bỏ cả mục nếu không lấy đủ khóa. Pha claim retry chỉ chạm booking có thể commit riêng trước HTTP.
- **Các tác vụ định kỳ:**
  1. **Dọn hold & booking quá hạn:**
     - Quét `bookings` có `status = 'PENDING_PAYMENT' AND expires_at <= clock_timestamp()` (khóa `showtime_seats` (id ASC) → `seat_holds` → `bookings`): chuyển `bookings` và `seat_holds` sang `EXPIRED`, nhả ghế bằng CAS `status = 'HELD' AND current_hold_id = :holdId` (xóa `current_hold_id = NULL`, `hold_expires_at = NULL`).
     - Quét `seat_holds` có `status = 'ACTIVE' AND expires_at <= clock_timestamp()`: khóa ghế rồi hold, chuyển sang `EXPIRED` và nhả ghế tương ứng bằng CAS.
  2. **Sweeper Refund (`WHERE refund_next_retry_at IS NOT NULL AND refund_next_retry_at <= clock_timestamp()`):**
     - Với `refund_status = 'PENDING'`: gọi lại TV5 với đúng `refund:booking:{bookingId}:attempt-{n}`. Nếu `REFUNDED` → hoàn tất `CANCELLED` (nếu đơn đang `CONFIRMED`) hoặc giữ `EXPIRED`/`PAYMENT_FAILED`, đặt `refund_status = 'SUCCEEDED'`, `refund_next_retry_at = NULL`. Nếu vẫn timeout quá SLA (> 5 phút từ `refund_requested_at`) → chuyển `MANUAL_REVIEW` và đặt `refund_next_retry_at = NULL`.
     - Với `refund_status = 'FAILED'` của đơn `EXPIRED`/`PAYMENT_FAILED` (tuyệt đối **không** quét đơn `CONFIRMED + FAILED`): tăng `refund_attempt + 1`, reset `refund_requested_at = clock_timestamp()` và gọi lại TV5; quá `maxRetries` chuyển `MANUAL_REVIEW` (`refund_next_retry_at = NULL`).
  3. **Sweeper Notification (`WHERE notification_next_retry_at IS NOT NULL AND notification_next_retry_at <= clock_timestamp()`):**
     - Chỉ quét đơn `CONFIRMED` có `notification_status IN ('NONE', 'FAILED')` và `notification_retry_count < 5`: gọi lại `POST /internal/notifications/email` với cùng `Idempotency-Key: notify:booking-confirmed:<bookingId>`. Khi nhận `202 Accepted` thì đặt `notification_status = QUEUED` và `notification_next_retry_at = NULL`; nếu hết 5 lần vẫn lỗi HTTP thì đặt `notification_next_retry_at = NULL`.
  4. **Dọn `idempotency_keys` quá hạn:** xóa định kỳ các bản ghi có `expires_at <= clock_timestamp()`.
- **Hậu điều kiện:** Không để booking/hold/refund/email rơi vào trạng thái treo vĩnh viễn khi xảy ra lỗi mạng hoặc process crash.
- **Tiêu chí nghiệm thu:** Chạy sweeper song song trên 2 worker không xử lý trùng cùng 1 bản ghi; booking `CONFIRMED + FAILED` không bị sweeper tự động hoàn tiền.

---

## `UC-TV4-06` – Xem và quản lý đặt chỗ vận hành

**M04 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract.** TV4 triển khai theo [API vận hành](../api-contracts/tv4-booking-api.md). TV1 review role và phạm vi, TV5 review refund.

1. Manager mở danh sách, lọc theo rạp/suất/trạng thái và mở chi tiết trong cụm được gán. Admin xem được toàn hệ thống. Core lọc scope trước count và chỉ trả DTO vận hành.
2. Admin chọn lý do hủy cho đơn đã xác nhận, chưa check-in và còn trong cutoff 2 giờ. Core gọi lại cùng nghiệp vụ hủy/refund, ghi audit actor/lý do. Refund chờ hoặc lỗi thì vẫn giữ đơn, vé và ghế. Refund thành công mới hủy.
3. Thiếu/sai quyền trả 401/403. Manager truy cập ID ngoài cụm trả 404 như không tồn tại. Manager không được hủy qua route admin.

**Nghiệm thu:** danh sách/tổng số của manager không lộ cụm khác, chi tiết ngoài cụm trả 404, admin đọc toàn hệ thống, manager hủy bị 403, admin hủy quá hạn hoặc vé đã check-in bị 409, retry không hoàn tiền lần hai, DTO không lộ thông tin liên hệ/QR.

## Phạm vi ngoài MVP (phụ thuộc TV2 / TV3 / Vận hành)

- **Hủy suất chiếu, dời giờ chiếu hoặc khóa ghế vật lý sau khi đã có booking `CONFIRMED`:** Theo quyết định tại [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), nghiệp vụ hủy suất đã có vé nằm ngoài đường đi bắt buộc của MVP; TV2/TV3 không xóa cứng, dời giờ hoặc khóa suất/ghế đang có booking hiệu lực. Nếu nhóm mở rộng tính năng này ở giai đoạn sau, TV3/TV4/TV5 sẽ bổ sung quy trình hủy hàng loạt và hoàn tiền riêng qua ADR.
- **Giao diện đối soát `MANUAL_REVIEW`:** Các ca refund bị treo vượt SLA (`refund_status = MANUAL_REVIEW`) được nhân viên vận hành/admin đối soát trực tiếp với Payment DB/log và cập nhật qua công cụ vận hành nội bộ ngoài luồng tự động MVP (hoặc bổ sung endpoint admin sau khi 5 luồng chính ổn định).
