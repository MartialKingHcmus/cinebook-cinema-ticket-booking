# Đặc tả Use Case – TV4 (Đặt vé, Giữ ghế, Vé điện tử & Check-in)

> **Owner:** TV4 – Trương Lê Vũ Hoàng  
> **Trạng thái:** Bản hoàn chỉnh Giai đoạn 1 (`RF-03`) chờ TV1, TV2, TV3, TV5 review.  
> **Căn cứ:** [`04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [`10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md).

---

## Nguyên tắc dùng chung cho toàn bộ Use Case TV4

- **Thứ tự khóa toàn cục (chống deadlock):** Mọi transaction DB của TV4 phải khóa bản ghi theo đúng thứ tự: `bookings` → `seat_holds` → `showtime_seats` (`ORDER BY id ASC`) → `tickets`.
- **Đồng bộ thời gian:** Mọi phép so sánh hết hạn (`expires_at <= NOW()`) và cutoff hủy vé đều dùng đồng hồ UTC của database (`NOW()`).
- **Quy ước lỗi sở hữu & phạm vi:** Sai chủ sở hữu / IDOR ở phía Customer hoặc Guest trả **`404 Not Found`**; Staff truy cập ngoài `cluster` được gán trả **`403 Forbidden`**.

---

## Danh mục Use Case của TV4

| Mã UC       | UC con      | Tên Use Case                                         | Actor chính     | Phụ thuộc chính                                   |
| ----------- | ----------- | ---------------------------------------------------- | --------------- | ------------------------------------------------- |
| `UC-TV4-01` | `01A`–`01C` | Xem sơ đồ ghế, giữ ghế & chủ động nhả ghế            | Guest, Customer | TV2 (ghế/ghế đôi/giá), TV3 (suất)                 |
| `UC-TV4-02` | `02A`–`02C` | Tạo booking, xử lý payment webhook & phát hành vé QR | Guest, Customer | TV2 (giá/combo), TV3 (suất), TV5 (Payment/Notify) |
| `UC-TV4-03` | `03A`–`03C` | Tra cứu booking, xem vé QR, lịch sử & hủy vé         | Guest, Customer | TV1 (auth), TV5 (refund)                          |
| `UC-TV4-04` | `04A`–`04B` | Danh sách khách theo suất & check-in vé QR           | Staff           | TV1 (cluster scope), TV3 (suất)                   |

---

## `UC-TV4-01` – Xem sơ đồ ghế, giữ ghế & chủ động nhả ghế

### `UC-TV4-01A` – Xem sơ đồ ghế theo suất chiếu

- **Actor:** Guest hoặc Customer.
- **Tiền điều kiện:** Suất chiếu tồn tại, đang mở bán (`on_sale`) và chưa quá giờ chiếu (dữ liệu TV3); phòng chiếu có sơ đồ ghế vật lý và bảng giá hợp lệ (dữ liệu TV2).
- **Luồng chính:**
  1. Người dùng mở màn hình chọn ghế của suất chiếu (`GET /api/v1/showtimes/:showtimeId/seats`).
  2. Server ghép sơ đồ ghế vật lý từ TV2 với trạng thái ghế theo suất chiếu từ TV4 (`AVAILABLE`, `HELD`, `BOOKED`, `BLOCKED`) cùng đơn giá tham chiếu theo loại ghế.
  3. Ghế đang gắn với hold `ACTIVE` hoặc hold `CONVERTED` (booking `PENDING_PAYMENT`) nhưng đã quá hạn (`expires_at <= NOW()`) được server trả về như `AVAILABLE`, không phụ thuộc cron xóa tay.
  4. Front-end giữ lựa chọn nháp trong `BookingContext` + `useReducer` (Flux) và polling định kỳ để cập nhật trạng thái ghế mới nhất.
- **Luồng lỗi & ngoại lệ:**
  - Suất chiếu không tồn tại: `404 Not Found`.
  - Suất chiếu chưa mở bán, đã hủy hoặc đã kết thúc (không phải `on_sale`): `409 Conflict`.
- **Tiêu chí nghiệm thu:** Trả đúng sơ đồ ghế vật lý của phòng thuộc suất chiếu; hold/booking chờ thanh toán quá 7 phút hiển thị `AVAILABLE` ngay lập tức; thời gian phản hồi mục tiêu `< 100 ms` trên dữ liệu mẫu.

### `UC-TV4-01B` – Tạo giữ ghế nguyên tử (Seat Hold)

- **Actor:** Guest (định danh qua `guestSessionId` hợp lệ) hoặc Customer (định danh qua `userId` trong Access JWT).
- **Tiền điều kiện:**
  - Suất chiếu đang `on_sale` và chưa bắt đầu; có ít nhất 1 ghế `AVAILABLE`.
  - Giới hạn **tối đa 8 ghế mỗi lần giữ** và **tối đa 1 hold `ACTIVE` cho mỗi actor trên một suất chiếu** (tạo hold mới trên cùng suất sẽ tự động release hold `ACTIVE` trước đó của chính actor đó).
  - Áp dụng rate limit theo IP và `guestSessionId`/`userId` để chống giữ khóa toàn bộ phòng chiếu (seat-hogging DoS).
- **Luồng chính:**
  1. Client gửi `seatIds` và `idempotencyKey` (`POST /api/v1/showtimes/:showtimeId/seat-holds`).
  2. Server kiểm tra `idempotencyKey` theo phạm vi `(actor, operation)`: nếu trùng key + trùng payload thì trả lại thông tin hold cũ (không gia hạn TTL 7 phút); nếu trùng key + khác payload thì trả `409 Conflict`.
  3. Server mở transaction, khởi tạo/khóa các bản ghi `seat_holds` (nếu giải phóng hold cũ của chính actor) và `showtime_seats` theo thứ tự `id ASC` (hỗ trợ tạo/khóa nguyên tử ngay cả khi ghế của suất đó chưa từng có bản ghi trạng thái trước đó).
  4. Server kiểm tra toàn bộ `seatIds` thuộc đúng `room_id` của suất chiếu, đang active (`BLOCKED`/inactive bị từ chối), và nếu có ghế đôi thì **toàn bộ các ghế thuộc cùng `seat_group_id` đều phải có mặt và đều khả dụng** (nếu 1 ghế trong cặp bị `BLOCKED`/inactive thì chặn cả cặp).
  5. Server kiểm tra từng ghế ở trạng thái `AVAILABLE` hoặc đang gắn với hold `ACTIVE`/`CONVERTED` (`PENDING_PAYMENT`) đã quá hạn (`expires_at <= NOW()`). Nếu reclaim hold quá hạn:
     - Chuyển `seat_holds` cũ sang `EXPIRED`; nếu hold cũ đang gắn với booking `PENDING_PAYMENT`, chuyển booking đó sang `EXPIRED`.
     - Ghi đè nguyên tử `current_hold_id = holdB` trên `showtime_seats` (Compare-and-Swap).
  6. Server tạo bản ghi `seat_holds` mới (`ACTIVE`, **TTL 7 phút** theo `NOW()` của DB), cập nhật `showtime_seats` sang `HELD`, commit và trả `holdId`, `expiresAt`.
  7. **Với Guest:** Server trả kèm `holdToken` dẫn xuất tất định theo `HMAC-SHA256(HOLD_SECRET, holdId + ":" + keyVersion)` (chỉ lưu hash trong DB để kiểm tra), giúp Guest vẫn nhận lại được `holdToken` hợp lệ khi retry cùng `idempotencyKey`.
- **Luồng lỗi & ngoại lệ:**
  - **2 khách bấm giữ cùng 1 ghế (race condition):** chỉ request khóa/cập nhật đầu tiên thành công; request sau rollback toàn bộ nhóm ghế và trả `409 Conflict` kèm danh sách ghế xung đột để UI refetch.
  - **Giữ nhiều ghế nhưng 1 ghế đã `BOOKED`, `HELD` còn hạn hoặc `BLOCKED`:** rollback nguyên tử cả nhóm (không giữ một phần), trả `409 Conflict`.
  - **Chọn nửa cặp ghế đôi, cặp ghế đôi có 1 bên bị `BLOCKED`/inactive, vượt quá 8 ghế hoặc ghế thuộc phòng khác:** trả `422 Unprocessable Entity` (`404` nếu suất/ghế không tồn tại).
  - **Vượt ngưỡng tạo hold liên tiếp:** trả `429 Too Many Requests`.
- **Tiêu chí nghiệm thu:** Hai request đồng thời giữ cùng ghế chỉ có đúng 1 request thành công; cặp ghế đôi có 1 ghế hỏng bị chặn cả cặp; thao tác trễ của hold cũ không bao giờ giải phóng nhầm ghế đã thuộc về `holdId` mới.

### `UC-TV4-01C` – Chủ động giải phóng giữ ghế

- **Actor:** Guest hoặc Customer (chủ hold).
- **Luồng chính:**
  1. Khi người dùng bấm quay lại đổi suất/đổi ghế hoặc hủy thao tác chọn ghế, client gọi `DELETE /api/v1/seat-holds/:holdId` (Guest gửi kèm `holdToken`).
  2. Server xác thực quyền sở hữu (`userId` trong JWT đối với Customer, hoặc đối chiếu `holdToken` đối với Guest).
  3. Trong transaction theo thứ tự khóa `seat_holds` → `showtime_seats`, server chuyển `seat_holds` từ `ACTIVE` sang `RELEASED` và giải phóng `showtime_seats` về `AVAILABLE` bằng điều kiện Compare-and-Swap (`WHERE current_hold_id = :holdId`).
- **Luồng lỗi & ngoại lệ:**
  - Không phải chủ hold / sai `holdToken` / hold không tồn tại: `404 Not Found`.
  - Hold đã `CONVERTED` thành booking: từ chối `409 Conflict`.
  - Hold đã `EXPIRED` và bị khách khác chiếm (`current_hold_id != :holdId`): CAS đảm bảo không giải phóng nhầm ghế của khách mới.
- **Tiêu chí nghiệm thu:** Hủy hold chủ động giải phóng ngay toàn bộ ghế về `AVAILABLE`; `DELETE` trễ không ảnh hưởng ghế đang thuộc về `holdId` khác.

---

## `UC-TV4-02` – Tạo booking, xử lý payment webhook & phát hành vé QR

### `UC-TV4-02A` – Tạo Booking & Khởi tạo Payment

- **Actor:** Guest hoặc Customer.
- **Tiền điều kiện:**
  - Đang có `holdId` ở trạng thái `ACTIVE` và chưa hết hạn (`expires_at > NOW()`), kèm quyền sở hữu (`userId` hoặc `holdToken`).
  - Suất chiếu bên TV3 vẫn đang ở trạng thái mở bán (`on_sale`) và chưa bắt đầu.
  - Các combo được chọn đang active ở phía TV2; nếu là Guest phải cung cấp đủ họ tên, email, SĐT.
- **Luồng chính:**
  1. Client gửi `holdId`, `holdToken` (nếu Guest), `comboItems`, thông tin liên hệ (nếu Guest) và `idempotencyKey` lên `POST /api/v1/bookings`.
  2. Server kiểm tra `idempotencyKey` theo phạm vi `(actor, operation)` và xử lý đủ 3 trường hợp:
     - _Cùng `idempotencyKey` + cùng payload:_ trả về booking `PENDING_PAYMENT` đã tạo; nếu lần trước gọi TV5 bị timeout/5xx (chưa có `paymentId`) thì tiếp tục gọi lại TV5 bằng đúng `idempotencyKey` đó.
     - _Cùng `idempotencyKey` + khác payload:_ từ chối `409 Conflict`.
     - _Khác `idempotencyKey` nhưng `holdId` đã chuyển đổi:_ từ chối `409 Conflict` (bảo vệ bằng `UNIQUE(bookings.hold_id)`).
  3. Server xác minh quyền sở hữu `holdId`, kiểm tra lại trạng thái `on_sale` của suất chiếu (TV3), truy vấn giá ghế và combo hiện hành từ TV2 (**không tin giá client gửi**), tính `subtotalVnd`, `totalVnd` (integer VND). (Nếu bảng giá thay đổi từ lúc chọn ghế, tổng tiền chính thức luôn tính theo giá hiện hành tại bước tạo booking và hiển thị rõ cho khách trước khi thanh toán).
  4. Server mở transaction theo thứ tự khóa `bookings` → `seat_holds`: chuyển `seat_holds.status` từ `ACTIVE → CONVERTED`, tạo `bookings` (`PENDING_PAYMENT`, đặt `bookings.expires_at = seat_holds.expires_at`), lưu snapshot `booking_seats` và `booking_combos`, ghi `booking_events` rồi **commit DB trước khi gọi mạng**.
  5. Core gọi Payment Service (TV5) qua API nội bộ (API key + `idempotencyKey` tất định) để tạo giao dịch `PENDING` với `bookingReference` và `amountVnd`, lưu `paymentId` / `paymentUrl` và trả về cho client.
- **Luồng lỗi & ngoại lệ:**
  - Sai `holdToken` / hold không phải của actor / không tồn tại: `404 Not Found`.
  - Hold đã hết hạn (`expires_at <= NOW()`) hoặc suất chiếu vừa ngừng bán/đã bắt đầu: `409 Conflict` (nếu hold quá hạn, chuyển hold sang `EXPIRED` và nhả ghế).
  - Combo không tồn tại/ngừng bán hoặc thông tin liên hệ sai định dạng: `422 Unprocessable Entity`.
  - Gọi Payment Service (TV5) timeout hoặc `5xx`: booking vẫn ở `PENDING_PAYMENT`, trả thông báo để client retry bằng cùng `idempotencyKey` trong thời hạn `expires_at` còn lại.
- **Tiêu chí nghiệm thu:** Giá lưu DB khớp giá server từ TV2 dù client sửa payload; gửi 2 request với cùng `holdId` nhưng khác `idempotencyKey` chỉ tạo đúng 1 booking.

### `UC-TV4-02B` – Xử lý Payment Webhook

- **Actor:** Payment Service (TV5) gọi server-to-server (`POST /internal/payment-events`).
- **Luồng chính:**
  1. Core xác minh chữ ký **HMAC trên raw body** và timestamp (lệch ≤ 5 phút; TV5 phải ký lại timestamp mới cho mỗi lần retry).
  2. Core mở transaction theo thứ tự `bookings` → `seat_holds` → `showtime_seats` → `tickets`:
     - Chèn `eventId` vào bảng theo dõi webhook (`UNIQUE(event_id)`) **ngay trong cùng transaction DB** (nếu lỗi DB tạm thời trước khi commit, rollback và trả `5xx` để TV5 retry, không "đốt" mất `eventId`).
     - Tìm và khóa `bookings` theo `bookingReference` (không phụ thuộc vào việc Core đã kịp lưu `paymentId` hay chưa; nếu `bookings.payment_id` còn rỗng thì cập nhật bổ sung từ event).
     - Đối soát `amountVnd === bookings.totalVnd`.
  3. **Nếu payment `SUCCEEDED`, booking đang `PENDING_PAYMENT` và `expires_at > NOW()`:** chuyển booking sang `CONFIRMED`, ghế `showtime_seats` sang `BOOKED`, ghi `booking_events`, phát hành vé (`UC-TV4-02C`) và commit DB.
  4. **Nếu payment `FAILED` và booking đang `PENDING_PAYMENT`:** chuyển booking sang `PAYMENT_FAILED`, chuyển `seat_holds` sang `EXPIRED`, giải phóng ghế về `AVAILABLE` bằng CAS (`WHERE current_hold_id = :holdId`), commit DB.
- **Luồng lỗi & ngoại lệ:**
  - **Sai HMAC hoặc timestamp quá 5 phút:** trả `401 Unauthorized`.
  - **Webhook lặp cùng `eventId`:** trả `200 OK` idempotent, không cập nhật lại DB và không sinh thêm vé.
  - **`bookingReference` không tồn tại:** trả `404 Not Found`; **`amountVnd` không khớp `totalVnd`:** rollback, ghi audit cảnh báo và trả `422 Unprocessable Entity`.
  - **Webhook `FAILED` đến muộn khi booking đã `CONFIRMED` hoặc `CANCELLED`:** State machine guard bỏ qua không lùi trạng thái, ghi audit và trả `200 OK`.
  - **Tiền đã thu (`SUCCEEDED`) nhưng đến khi booking `PENDING_PAYMENT` đã quá `expires_at`, hoặc booking đã `EXPIRED` / `PAYMENT_FAILED` / `CANCELLED`:** Core **không cấp vé**, đặt/giữ booking ở trạng thái kết thúc tương ứng (`EXPIRED` nếu đang quá hạn `PENDING_PAYMENT`, hoặc giữ nguyên `EXPIRED`/`PAYMENT_FAILED`/`CANCELLED`), đánh dấu `refund_status = PENDING`, ghi dấu đối soát và kích hoạt hoàn tiền toàn phần sang TV5 (`refund:booking:{bookingId}:attempt-{n}`). Nếu gọi TV5 lỗi/timeout, sweeper nền nhẹ tự động retry.
  - **Browser redirect từ trang Payment result:** tuyệt đối không xác nhận đơn; UI chỉ refetch trạng thái từ Core API.
- **Tiêu chí nghiệm thu:** Webhook lặp `eventId` không sinh thêm vé; webhook `FAILED` đến trễ không ghi đè `CONFIRMED`; webhook `SUCCEEDED` đến khi hold đã hết hạn hoặc đơn đã `EXPIRED`/`CANCELLED`/`PAYMENT_FAILED` tuyệt đối không cấp vé và phải kích hoạt hoàn tiền toàn phần.

### `UC-TV4-02C` – Phát hành vé QR & Gửi email thông báo

- **Actor:** Hệ thống Core Service phối hợp Notification Service (TV5).
- **Luồng chính:**
  1. Trong cùng transaction chuyển booking sang `CONFIRMED`, Core tạo bản ghi `tickets` cho từng ghế (`VALID`, `ticketCode` ngẫu nhiên entropy cao, `qrKeyVersion`).
  2. Giá trị `qrToken` được tính tất định theo công thức `HMAC-SHA256(QR_SECRET[qrKeyVersion], ticketId + ":" + qrKeyVersion)` với định dạng gọn `CBK.<base64url>` (không chứa PII; `qrKeyVersion` ánh xạ tới bộ secret theo version để hỗ trợ xoay khóa mà không làm hỏng vé cũ). DB chỉ lưu `qr_token_hash = SHA256(qrToken)` có `UNIQUE INDEX` để tra cứu $O(1)$.
  3. Sau khi commit DB thành công, Core gọi Notification Service (TV5) bằng **JWT dịch vụ ký EdDSA/Ed25519** (`aud`, `scope`, hạn 60 giây) để gửi email xác nhận kèm ảnh QR.
- **Luồng lỗi & ngoại lệ:**
  - **Notification Service lỗi/timeout hoặc Mailpit tạm gián đoạn:** **không rollback** booking `CONFIRMED` và vé đã cấp. Core ghi `notification_status = FAILED` để sweeper nền nhẹ (giới hạn `maxRetries`) tự retry bất đồng bộ; đồng thời hỗ trợ endpoint `POST /api/v1/bookings/:bookingCode/resend-email` có rate limit theo IP và mã/email (Customer dùng Access JWT; Guest gửi `{ bookingCode, email }` trong body).
- **Tiêu chí nghiệm thu:** Email lỗi không làm mất booking/vé đã thanh toán; `qr_token_hash` trong DB không chứa bản rõ `qrToken` và không chứa PII; khách vẫn xem được QR trên web và nhận được mail khi retry.

---

## `UC-TV4-03` – Tra cứu booking, xem vé QR, lịch sử & hủy vé

### `UC-TV4-03A` – Tra cứu Booking (Guest) & Lịch sử vé (Customer)

- **Actor:** Guest hoặc Customer.
- **Luồng chính:**
  1. **Customer (`GET /api/v1/users/me/bookings`):** xác thực Access JWT, trả danh sách booking của chính `userId` (phân trang `page`, `pageSize ≤ 100`). Nếu có booking `PENDING_PAYMENT` đã quá `expires_at`, hiển thị/cập nhật trạng thái nhất quán là `EXPIRED`.
  2. **Guest (`GET /api/v1/bookings/:bookingCode`):** `bookingCode` có entropy cao (sinh từ `crypto.randomBytes`, 8–10 ký tự Base32 không nhầm `O/0/I/1`), áp dụng rate limit theo IP và `bookingCode`, trả trạng thái đơn, thông tin suất/ghế và thông tin liên hệ **đã che PII** — **tuyệt đối không trả `qrToken` hay thông tin đủ để check-in hộ**.
- **Luồng lỗi & ngoại lệ:** Sai `bookingCode` trả `404 Not Found` (thông báo trung tính, chống dò mã); vượt ngưỡng gọi trả `429 Too Many Requests`.
- **Tiêu chí nghiệm thu:** Tra cứu bằng `bookingCode` không lộ PII đầy đủ và không trả `qrToken`.

### `UC-TV4-03B` – Xem vé & mã QR chi tiết

- **Actor:** Customer hoặc Guest (chủ đơn).
- **Luồng chính:**
  1. **Customer (`GET /api/v1/tickets/:ticketCode`):** xác thực Access JWT và kiểm tra `booking.userId === currentUser.id`; nếu booking là `CONFIRMED`, Core tính lại `qrToken` từ `QR_SECRET[qrKeyVersion]` + `ticketId` + `qrKeyVersion` để trả về cho UI render QR.
  2. **Guest (`POST /api/v1/tickets/:ticketCode/access`):** Guest gửi `{ bookingCode, email }` trong **request body JSON** (không đưa email hay token lên URL query string) kèm rate limit theo IP, `ticketCode` và `email`; server xác thực khớp đơn trước khi tính lại và trả `qrToken`.
- **Luồng lỗi & ngoại lệ:**
  - Customer xem vé của người khác (IDOR) hoặc Guest sai `bookingCode`/`email` hoặc vé chưa được cấp: trả `404 Not Found`.
  - Vượt ngưỡng thử sai: `429 Too Many Requests`.
- **Tiêu chí nghiệm thu:** Không rò rỉ PII trên URL; Guest không biết đúng email đặt vé không thể lấy `qrToken`.

### `UC-TV4-03C` – Hủy Booking & Hoàn tiền

- **Actor:** Customer (chủ đơn) hoặc Guest (`bookingCode` + `email` đặt vé).
- **Chính sách chốt:** **Chỉ hỗ trợ hủy toàn bộ booking** (hoàn tiền toàn bộ `totalVnd` gồm cả giá vé và combo), không hủy lẻ từng ghế trong đơn. Chỉ cho hủy khi booking đang `CONFIRMED`, chưa có vé nào `CHECKED_IN`, và thời điểm hủy còn cách giờ bắt đầu suất chiếu **ít nhất 2 giờ** (`NOW() <= showtime.start_time - INTERVAL '2 hours'`).
- **Luồng chính:**
  1. Client gửi yêu cầu hủy (`POST /api/v1/bookings/:bookingCode/cancel`); nếu là Guest phải gửi kèm `email` đã dùng đặt vé trong body JSON.
  2. Core mở transaction ngắn theo thứ tự khóa `bookings` → `tickets`, xác minh quyền sở hữu, kiểm tra `status === 'CONFIRMED'`, kiểm tra cutoff 2 giờ, kiểm tra không có ticket nào `CHECKED_IN`, và kiểm tra `refund_status`:
     - Cho phép đi tiếp nếu `refund_status` là `NONE`, `FAILED`, hoặc đang `PENDING` nhưng đã quá ngưỡng timeout ngắn (15–30 giây kể từ `refund_requested_at`).
     - Nếu `refund_status` là `FAILED`, tăng `refund_attempt` thêm 1 để tạo key mới `refund:booking:{bookingId}:attempt-{n+1}` (tránh TV5 trả lại kết quả lỗi đã cache của lần trước); nếu là `PENDING` do timeout, giữ nguyên `refund_attempt` hiện tại.
  3. Core cập nhật nguyên tử `refund_status = PENDING`, ghi `refund_requested_at` rồi **commit ngay** (khóa luồng hủy song song và chặn Staff check-in trong lúc chờ hoàn tiền).
  4. Core gọi Payment Service (TV5) thực hiện hoàn tiền toàn phần với `idempotencyKey` tất định `refund:booking:{bookingId}:attempt-{n}`.
  5. Khi Payment xác nhận `REFUNDED`, Core mở transaction theo thứ tự khóa `bookings` → `showtime_seats` → `tickets`: chuyển `bookings.status = CANCELLED`, `refund_status = SUCCEEDED`, chuyển toàn bộ ticket sang `CANCELLED`, giải phóng `showtime_seats` về `AVAILABLE`, ghi `booking_events` và commit.
- **Luồng lỗi & ngoại lệ:**
  - **Guest sai `bookingCode`/`email` hoặc Customer hủy đơn người khác (IDOR):** `404 Not Found`.
  - **Quá cutoff 2 giờ, đơn đã hủy/hết hạn, hoặc đã có vé check-in:** từ chối `409 Conflict` / `422 Unprocessable Entity`.
  - **Request hủy thứ 2 gửi tới trong lúc `refund_status = PENDING` chưa quá ngưỡng timeout:** trả `409 Conflict` báo yêu cầu hủy đang được xử lý.
  - **Gọi TV5 refund bị timeout hoặc Core crash giữa bước 4 và bước 5:** giữ `refund_status = PENDING` (không đổi `attempt`), sweeper nền nhẹ tự động tra cứu/retry lại TV5 với cùng `refund:booking:{bookingId}:attempt-{n}` và **hoàn tất bước 5** (`CANCELLED`, hủy vé, mở ghế) nếu TV5 đã hoàn tiền thành công. Nếu `PENDING` kéo dài quá SLA (ví dụ > 5 phút / hết `maxRetries`), chuyển sang trạng thái cảnh báo `MANUAL_REVIEW` để đối soát thủ công thay vì treo khách vô thời hạn.
  - **TV5 trả lỗi xác định (chưa hoàn tiền được):** đặt `refund_status = FAILED`; booking giữ nguyên `CONFIRMED`, **không hủy vé và không mở ghế**, khách có thể thử hủy lại hoặc vẫn dùng vé đi xem bình thường.
- **Tiêu chí nghiệm thu:** Hủy sau cutoff bị từ chối; refund lỗi không mở ghế; 2 request hủy đồng thời hoặc 1 request hủy + 1 request check-in đồng thời không bao giờ tạo ra trạng thái vừa hoàn tiền vừa check-in thành công.

---

## `UC-TV4-04` – Danh sách khách theo suất & Check-in vé QR

### `UC-TV4-04A` – Xem danh sách khách theo suất chiếu

- **Actor:** Staff.
- **Luồng chính:**
  1. Staff mở danh sách khách của suất chiếu (`GET /api/v1/staff/showtimes/:showtimeId/attendees`, hỗ trợ phân trang `page`, `pageSize ≤ 100` và tìm kiếm theo `bookingCode`/tên/mã ghế).
  2. Server xác thực Access JWT, role và **cluster scope** (kiểm tra suất chiếu thuộc rạp nằm trong cluster được gán cho Staff).
  3. Trả danh sách vé thuộc các booking `CONFIRMED` (`VALID`, `CHECKED_IN`) và cho phép lọc thêm vé thuộc đơn `CANCELLED` để đối soát (không hiển thị đơn `PENDING_PAYMENT`, `EXPIRED`, `PAYMENT_FAILED`). **DTO tuyệt đối không trả `qrToken` hay `qr_token_hash`.**
- **Luồng lỗi & ngoại lệ:**
  - Suất chiếu không tồn tại: `404 Not Found`.
  - Staff truy cập suất chiếu thuộc rạp ngoài cluster được gán: `403 Forbidden`.
- **Tiêu chí nghiệm thu:** Staff cluster A bị từ chối `403` khi xem danh sách khách của rạp thuộc cluster B; response không lộ `qrToken` hoặc `qr_token_hash`.

### `UC-TV4-04B` – Xác thực & Check-in vé QR

- **Actor:** Staff.
- **Tiền điều kiện:** Staff thuộc đúng cluster chứa rạp của suất chiếu; suất chiếu đang nằm trong **cửa sổ thời gian cho phép check-in** (từ **60 phút trước `startTime`** đến hết **`endTime`** của suất chiếu).
- **Luồng chính (theo đúng thứ tự kiểm tra để thông báo nhất quán):**
  1. Staff quét hoặc nhập `qrToken` kèm `showtimeId` gửi lên `POST /api/v1/staff/check-ins`.
  2. Server xác thực Access JWT, role và **cluster scope** của rạp chứa `showtimeId` (`403 Forbidden` nếu ngoài cluster).
  3. Server kiểm tra định dạng token (`CBK.<base64url>`), băm `SHA256(qrToken)` để tìm bản ghi trong `tickets` theo `qr_token_hash` (`404 Not Found` nếu sai định dạng/không tồn tại, kèm rate limit).
  4. Kiểm tra ticket thuộc đúng `showtimeId` (`422 Unprocessable Entity`: `"Vé không thuộc suất chiếu này"`).
  5. Kiểm tra thời gian hiện tại (`NOW()`) nằm trong cửa sổ check-in của suất chiếu (`422 Unprocessable Entity`: `"Chưa tới giờ hoặc đã quá giờ check-in"`).
  6. Trong transaction, server **khóa bản ghi `bookings` (`SELECT ... FOR UPDATE`)** (đồng bộ khóa với luồng hủy vé `UC-TV4-03C`) và kiểm tra lần lượt:
     - `booking.status === 'CANCELLED'` hoặc `ticket.status === 'CANCELLED'` → `409 Conflict` (`"Vé đã bị hủy"`).
     - `booking.status !== 'CONFIRMED'` → `409 Conflict` (`"Đơn đặt vé không ở trạng thái hợp lệ"`).
     - `booking.refund_status === 'PENDING'` → `409 Conflict` (`"Đơn đang trong quá trình hoàn tiền"`).
  7. Server thực hiện cập nhật nguyên tử (CAS): `UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = NOW(), checked_in_by = :staffId WHERE id = :ticketId AND status = 'VALID'`. Nếu cập nhật 0 dòng → `409 Conflict` (`"Vé đã được sử dụng"` kèm `checkedInAt`).
  8. Commit transaction và trả kết quả check-in thành công (mã vé, ghế, tên khách tối thiểu, thời điểm check-in).
- **Tiêu chí nghiệm thu:** Hai request check-in đồng thời cùng 1 `qrToken` chỉ có 1 request thành công; một vé không bao giờ vừa được hoàn tiền thành công vừa check-in thành công; Staff ngoài cluster luôn bị chặn `403`.

---

## Phạm vi ngoài MVP (phụ thuộc TV2 / TV3)

- **Hủy suất chiếu hoặc khóa ghế vật lý sau khi đã có booking `CONFIRMED`:** Theo quyết định tại [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), nghiệp vụ hủy suất đã có vé nằm ngoài đường đi bắt buộc của MVP; TV2/TV3 không xóa cứng hoặc khóa suất/ghế đang có booking hiệu lực. Nếu nhóm mở rộng tính năng này ở giai đoạn sau, TV3/TV4/TV5 sẽ bổ sung quy trình hủy hàng loạt và hoàn tiền riêng qua ADR.
