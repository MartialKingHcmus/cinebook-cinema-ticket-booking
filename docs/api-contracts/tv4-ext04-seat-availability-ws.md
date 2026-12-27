# EXT-04 — WebSocket Seat Availability Contract

- **Trạng thái:** Proposed / Needs TV1 Review
- **Owner nghiệp vụ:** TV4 — Trương Lê Vũ Hoàng
- **Hạ tầng / Upgrade / Origin / Shutdown:** TV1 — Võ Minh Khoa
- **Feature flag:** `ENABLE_TV4_SEAT_AVAILABILITY_WS` (mặc định `false`, chỉ bật sau khi TV1 duyệt hạ tầng runtime; yêu cầu bật `ENABLE_TV4_SEAT_RESERVATIONS=true`).

## 1. Phạm vi & kiến trúc

- **Single Core instance (MVP mở rộng):** Phát sự kiện thay đổi tồn kho ghế qua in-process event bus từ các thao tác commit trong `seat-reservations` và `bookings` (không thêm Redis; không tuyên bố multi-instance fanout nếu chưa có broker).
- **Authoritative source vẫn là PostgreSQL + REST API:** WebSocket **chỉ đẩy thông báo invalidation công khai** để UI làm mới `GET /api/v1/showtimes/:showtimeId/seats`. Không thay đổi REST contract giữ ghế, thứ tự khóa (`FOR SHARE` / `FOR UPDATE`), TTL `7` phút, `Idempotency-Key` hay cookie phiên khách.
- **Không coi sự kiện WebSocket là bằng chứng giữ ghế thành công.**

## 2. Endpoint & bảo mật kết nối

- **URL Upgrade:** `GET /ws/v1/showtimes/:showtimeId/seats`
- **Kiểm tra trước khi upgrade (`handleUpgrade`):**
  1. Path & `showtimeId` phải là UUID hợp lệ (`400`).
  2. Header `Origin` phải trùng khớp chính xác danh sách `allowedOrigins` (lấy từ `WEB_ORIGIN` của Core; từ chối `403` nếu thiếu hoặc khác origin).
  3. Giới hạn tài nguyên (fail-closed):
     - `maxTotalConnections` (mặc định `500` → `503`)
     - `maxConnectionsPerIp` (mặc định `10` → `429`)
     - `maxConnectionsPerShowtime` (mặc định `200` → `429`)
  4. Truy vấn Core (`checkShowtimeAccess(showtimeId)`) xác nhận suất chiếu tồn tại, phim ở trạng thái công khai (`now_showing` / `coming_soon`), `status === 'on_sale'` và `startAt > serverNow` (`404` / `409`).
- **Giới hạn frame & heartbeat:**
  - `maxPayload`: `1024` bytes (vượt mức đóng `1009`).
  - Client chỉ được gửi tin nhắn nhịp tim `{"type":"ping"}` (server trả `{"type":"pong"}`); frame sai định dạng hoặc không được phép bị đóng với mã `1008`.
  - Heartbeat server → client mỗi `30s` (timer có `.unref()`).
- **Graceful shutdown:** Đăng ký hook dọn dẹp qua `lifecycle.registerCleanupHook('core-seat-availability-ws', ...)` để đóng toàn bộ socket với mã `1001` khi service dừng.

## 3. Schema sự kiện (chỉ chứa dữ liệu công khai, tuyệt đối không lộ PII/bí mật)

### `seat_availability.connected` (gửi ngay sau khi upgrade)

```json
{
  "type": "seat_availability.connected",
  "version": 1,
  "showtimeId": "31000000-0000-4000-8000-000000000001",
  "serverTime": "2026-12-27T11:00:00.000Z"
}
```

### `seat_availability.changed` (chỉ phát sau khi DB transaction commit)

```json
{
  "type": "seat_availability.changed",
  "version": 1,
  "showtimeId": "31000000-0000-4000-8000-000000000001",
  "reason": "HOLD_CREATED",
  "seatIds": ["50000000-0000-4000-8000-000000000001"],
  "occurredAt": "2026-12-27T11:00:02.120Z",
  "seq": 1
}
```

Giá trị `reason` hợp lệ:

- `HOLD_CREATED` (sau `createSeatHold` không replay; bao gồm cả ghế mới giữ lẫn ghế vừa trả từ hold thay thế)
- `HOLD_RELEASED` (sau `releaseSeatHold` trả ghế)
- `HOLD_EXPIRED` (sau `sweeper.expireActiveSeatHolds`, checkout dọn hold hết hạn hoặc late payment)
- `BOOKING_CONFIRMED` (sau webhook `PAYMENT_SUCCEEDED` xác nhận đặt ghế)
- `PAYMENT_FAILED` (sau webhook `PAYMENT_FAILED` trả ghế)
- `BOOKING_EXPIRED` (sau `sweeper.expirePendingBookings` trả ghế)
- `BOOKING_CANCELLED` (sau hoàn tiền thành công cho đơn `CONFIRMED → CANCELLED`)

**Trường cấm tuyệt đối trên kênh WebSocket:** `bookingCode`, `holdId`, `holdToken`, `userId`, `guestName`, `guestEmail`, `guestPhone`, `paymentId`.

## 4. Hành vi phía Frontend (`SeatMapPage`)

- Khi nhận `seat_availability.changed` đúng `showtimeId`: xóa `etagRef.current` và `invalidateQueries` để tải lại snapshot chính thức từ REST.
- Khi mất kết nối: reconnect theo backoff có trần (`1s → 2s → 4s → 8s → 15s`); ngay khi kết nối lại thành công, xóa ETag và tải lại snapshot để không giữ dữ liệu cũ.
- Luôn giữ fallback polling **5 giây** (`SEAT_MAP_POLL_INTERVAL_MS = 5000`) trong suốt thời gian tab đang hiển thị.
