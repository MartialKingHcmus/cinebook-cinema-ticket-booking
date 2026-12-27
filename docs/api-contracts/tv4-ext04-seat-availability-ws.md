# EXT-04 — WebSocket Seat Availability Contract

- **Trạng thái:** Proposed / Needs TV1 Review
- **Owner nghiệp vụ:** TV4 — Trương Lê Vũ Hoàng
- **Hạ tầng / Upgrade / Origin / Shutdown:** TV1 — Võ Minh Khoa
- **Feature flag đồng bộ BE/FE (mặc định fail-closed tắt):**
  - Backend: `ENABLE_TV4_SEAT_AVAILABILITY_WS=false` (yêu cầu `ENABLE_TV4_SEAT_RESERVATIONS=true`).
  - Frontend: `VITE_SEAT_AVAILABILITY_WS_ENABLED=false` (khi tắt, `SeatMapPage` tuyệt đối không mở socket/reconnect mà chỉ dùng REST polling 5 giây).
  - Cấu hình cặp URL REST/WS khi chạy Docker Compose (`infra/docker/nginx.conf` hiện chỉ proxy `/ws/v1/`, **không** proxy `/api/v1/`):
    - Giữ **`VITE_API_BASE_URL=http://localhost:3001/api/v1`** trỏ thẳng Core để REST snapshot và polling fallback 5 giây luôn nhận JSON (cả khi WS bật lẫn khi WS tắt).
    - Đặt **`VITE_WS_BASE_URL=http://localhost:5173`** (origin frontend Nginx) để WebSocket upgrade đi qua route `location ^~ /ws/v1/` của Nginx.
    - **Không** đặt `VITE_API_BASE_URL=/api/v1` trừ khi TV1 đồng thời bổ sung route reverse proxy `/api/v1/` trong Nginx (nếu thiếu proxy REST, request `/api/v1/*` sẽ rơi vào SPA fallback `index.html` trả `200 text/html`).

## 1. Phạm vi & kiến trúc

- **Single Core instance (MVP mở rộng):** Phát sự kiện thay đổi tồn kho ghế qua in-process event bus từ các thao tác commit trong `seat-reservations` và `bookings` (không thêm Redis; không tuyên bố multi-instance fanout nếu chưa có broker).
- **Authoritative source vẫn là PostgreSQL + REST API:** WebSocket **chỉ đẩy thông báo invalidation công khai** để UI làm mới `GET /api/v1/showtimes/:showtimeId/seats`. Không thay đổi REST contract giữ ghế, thứ tự khóa (`FOR SHARE` / `FOR UPDATE`), TTL `7` phút, `Idempotency-Key` hay cookie phiên khách.
- **Cô lập lỗi hậu commit (best-effort):** `publishSeatAvailabilityChanged` và toàn bộ các call site (`seat-reservations`, `checkout`, `webhook`, `refund`, `sweeper`) bắt lỗi và log cảnh báo an toàn; sự cố validation/serialization/event bus không bao giờ làm HTTP request thất bại sau khi DB đã commit hay gián đoạn notification/refund.
- **Không coi sự kiện WebSocket là bằng chứng giữ ghế thành công.**

## 2. Endpoint, Reverse Proxy & bảo mật kết nối

- **URL Upgrade:** `GET /ws/v1/showtimes/:showtimeId/seats`
- **Nginx Reverse Proxy (`infra/docker/nginx.conf`, cần TV1 duyệt file hạ tầng dùng chung):**
  - Route `location ^~ /ws/v1/` với `resolver 127.0.0.11 valid=30s ipv6=off;`, `proxy_http_version 1.1`, `Upgrade`/`Connection` map, `proxy_set_header Host/X-Real-IP/X-Forwarded-For/X-Forwarded-Proto`, `proxy_connect_timeout 10s`, `proxy_read_timeout 75s`, `proxy_send_timeout 75s`, `proxy_buffering off`.
- **Trusted Proxy Policy cho per-IP cap (`WS_TRUSTED_PROXY_IPS`):**
  - Mặc định rỗng (`''` — fail-closed): bỏ qua hoàn toàn `X-Forwarded-For` / `X-Real-IP`, chỉ dùng `req.socket.remoteAddress` đã chuẩn hóa (bỏ tiền tố `::ffff:`).
  - Khi TV1 cấu hình chính xác IP proxy tin cậy (ví dụ IP Nginx trong mạng Docker): server duyệt `X-Forwarded-For` từ **phải sang trái**, bỏ qua các hop thuộc `WS_TRUSTED_PROXY_IPS` để lấy IP client đầu tiên không thuộc proxy, ngăn giả mạo prefix bên trái.
- **Kiểm tra trước khi upgrade (`handleUpgrade`):**
  1. Path & `showtimeId` phải là UUID hợp lệ (`400`).
  2. Header `Origin` phải trùng khớp chính xác danh sách `allowedOrigins` (lấy từ `WEB_ORIGIN` của Core; từ chối `403` nếu thiếu hoặc khác origin).
  3. Giới hạn tài nguyên (fail-closed):
     - `maxTotalConnections` (mặc định `500` → `503`)
     - `maxConnectionsPerIp` (mặc định `10` → `429`)
     - `maxConnectionsPerShowtime` (mặc định `200` → `429`)
  4. Truy vấn Core (`checkShowtimeAccess(showtimeId, { signal, timeoutMs })`) chỉ đọc metadata nhẹ `showtimes JOIN movies` (`readShowtimeAccessMetadata`, **không** JOIN `showtime_seats`/`seats`/`seat_types`) kèm `query.timeout(upgradeTimeoutMs, { cancel: true })` (mặc định `5000 ms`). Quota kiểm tra đang chạy (`inFlightChecksTotal`, `inFlightChecksByIp`, `inFlightChecksByShowtime`) được giữ **cho tới khi truy vấn DB thực sự settle** — không giải phóng sớm khi client ngắt kết nối hay timeout — để ngăn flood DB khi rapid disconnect; trả `503` khi timeout hoặc lỗi DB.
- **Vòng đời attach khi khởi động (`services/core-service/src/server.js`):** WebSocket gateway chỉ được gắn vào `started.server` **sau khi** `startServiceServer` hoàn tất khởi tạo `app` và bind port lắng nghe (không gắn trong `afterInit` trước khi server tồn tại). Nếu attach thất bại khi bật `ENABLE_TV4_SEAT_AVAILABILITY_WS`, service gọi `started.stop('ws_attach_failed')` fail-closed.
- **Giới hạn frame, backpressure & heartbeat:**
  - `maxPayload`: `1024` bytes (vượt mức đóng `1009`).
  - **Backpressure (`maxBufferedAmountBytes`, mặc định `65536` bytes / 64 KB):** kiểm tra `ws.bufferedAmount` trước khi gửi; slow consumer vượt ngưỡng hoặc gặp lỗi async `ws.send(data, cb)` sẽ được hủy đăng ký khỏi bus và `terminate()` ngay để không phình bộ nhớ, không ảnh hưởng subscriber khỏe.
  - Client chỉ được gửi tin nhắn nhịp tim `{"type":"ping"}` (server trả `{"type":"pong"}`); frame sai định dạng hoặc không được phép bị đóng với mã `1008`.
  - Heartbeat server → client mỗi `30s` (timer có `.unref()`).
- **Graceful shutdown:** Đăng ký hook dọn dẹp qua `lifecycle.registerCleanupHook('core-seat-availability-ws', ...)` để hủy timer pending upgrade, giải phóng reservation, và đóng toàn bộ socket với mã `1001` khi service dừng.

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

- Mặc định tắt khi `VITE_SEAT_AVAILABILITY_WS_ENABLED` khác `'true'`/`'1'`: không tạo kết nối WebSocket hay hẹn giờ reconnect, chỉ dùng REST polling **5 giây** (`SEAT_MAP_POLL_INTERVAL_MS = 5000`) và hiển thị trạng thái `Đồng bộ 5 giây`.
- Khi bật:
  - Ngay sau cả **kết nối lần đầu (`onConnected`)** lẫn **kết nối lại (`onReconnected`)**: xóa `etagRef.current` và `invalidateQueries` để tải lại snapshot chính thức từ REST (đóng khoảng trống race giữa lần tải đầu và lúc hoàn tất WS upgrade).
  - Chỉ chấp nhận `seat_availability.changed` khi khớp cả `version === 1` (`SEAT_AVAILABILITY_EVENT_VERSION`) và đúng `showtimeId` (đã chuẩn hóa chữ thường); sự kiện sai version hoặc khác suất chiếu bị bỏ qua.
  - Khi mất kết nối: reconnect theo backoff có trần (`1s → 2s → 4s → 8s → 15s`); vẫn giữ fallback polling **5 giây** trong suốt thời gian tab đang hiển thị.
