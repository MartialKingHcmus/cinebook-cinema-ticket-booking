# Hợp đồng API – TV4 (Đặt vé, Giữ ghế, Vé điện tử & Check-in)

- **Status:** Draft (Pending Review)
- **Owner:** TV4 – Trương Lê Vũ Hoàng
- **Reviewers:** TV1 (Võ Minh Khoa), TV2 (Bùi Nhật Bảo), TV3 (Lê Hoàng Nam), TV5 (Huỳnh Vĩnh An)
- **Source:** [`04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [`06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md`](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md), [`08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`](../08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md), [`09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md), [`tv4-booking-use-cases.md`](../requirements/tv4-booking-use-cases.md), [`tv4-tv5-booking-payment-notification.md`](tv4-tv5-booking-payment-notification.md), [`tv4-booking-erd.md`](../database/tv4-booking-erd.md)

---

## 1. Quy ước chung & Danh sách Endpoint

- **Base path:** `/api/v1` (riêng webhook nội bộ `POST /internal/payment-events` xem tại [`tv4-tv5-booking-payment-notification.md`](tv4-tv5-booking-payment-notification.md)).
- **Định dạng:** JSON `camelCase`, timestamp ISO-8601 UTC (`...Z`), tiền VND dùng số nguyên (`integer`), mọi ID dùng `uuid`.
- **Response Envelope (theo `docs/06 §5.2`):**
  - Thành công đơn lẻ: `{ "data": { ... }, "meta": { "requestId": "..." } }`
  - Thành công danh sách: `{ "data": [ ... ], "meta": { "page": 1, "pageSize": 20, "totalItems": 0, "totalPages": 0, "requestId": "..." } }`
  - Lỗi: `{ "error": { "code": "...", "message": "...", "details": {}, "requestId": "..." } }`
- **Header idempotency, Guest session & quyền sở hữu Guest hold:**
  - `Idempotency-Key`: UUIDv4 do client sinh cho mỗi thao tác tạo mới (`POST /seat-holds`, `POST /bookings`).
  - `cbk_guest_sid` (`HttpOnly`, `SameSite=Lax`, `Path=/api/v1`, host-only, `Secure` ở production, TTL 24 giờ độc lập với TTL hold 7 phút): cookie phiên Guest được cấp khi gọi `GET /api/v1/showtimes/:showtimeId/seats` ở trạng thái chưa đăng nhập. Guest `POST /seat-holds` bắt buộc có `cbk_guest_sid` hợp lệ còn hạn để gắn idempotency ownership theo phiên (IP hash chỉ dùng cho quota/rate limit, không làm bằng chứng sở hữu; không gia hạn TTL hold 7 phút khi replay). Thiếu/sai/hết hạn trả `401 GUEST_SESSION_REQUIRED` — đây là lỗi vòng đời Guest riêng, FE **không** kích hoạt refresh access token hoặc logout và **không** tự replay mutation có kết quả chưa xác định bằng session mới.
  - `X-Hold-Token`: chuỗi `holdToken` HMAC định dạng `hld_v1.<base64url>` trả từ `POST /seat-holds`, bắt buộc cho **Guest** khi gọi `DELETE /seat-holds/:holdId` hoặc `POST /bookings` (`replaceHoldToken` truyền trong body `POST /seat-holds`). Guest giữ nguyên luồng Guest checkout cho hold đã tạo.
- **Quy ước lỗi sở hữu, phạm vi & Bảng mã `409 Conflict` chuẩn cho FE:**
  - IDOR / sai chủ sở hữu / sai `X-Hold-Token` trả **`404 Not Found`**; Staff ngoài `cluster` được gán trả **`403 Forbidden`**.
  - Mã đặt chỗ `bookingCode` sinh ngẫu nhiên tối thiểu `CBK` + 10 ký tự Base32 (≈ 50 bit entropy, vẫn gọn trong `varchar(16)`).
  - Các mã `409 Conflict` tách rạch ròi theo hành động FE: `SEAT_CONFLICT` (refetch sơ đồ ghế), `IDEMPOTENCY_CONFLICT` (sinh `Idempotency-Key` mới), `HOLD_EXPIRED` (chọn ghế lại), `HOLD_ALREADY_CONVERTED` (chuyển sang booking hiện có), `CANCELLATION_CUTOFF_PASSED` / `TICKET_ALREADY_CHECKED_IN` / `REFUND_IN_PROGRESS` / `REFUND_REJECTED`, và `REFUND_STATE_CONFLICT` (refresh trạng thái booking mới nhất từ server, không tự replay hủy hoặc tạo attempt mới).

- **Dual-provider Checkout (`GET /api/v1/bookings/payment-options` & `paymentProvider` tùy chọn trên `POST /api/v1/bookings`):**
  - `GET /api/v1/bookings/payment-options` (public, `Cache-Control: no-store`) trả `{ providers: ('MOCK' | 'VNPAY')[], defaultProvider: 'MOCK' | 'VNPAY' | null }`. Khi không có provider nào được bật, trả `providers: []` và `defaultProvider: null` (fail-closed, không tự fallback sang `MOCK`). Khi bật đồng thời cả hai trên `cloud-demo` (hoặc `dev`/`test`), `defaultProvider` là `'MOCK'`.
  - `POST /api/v1/bookings` chấp nhận trường tùy chọn `paymentProvider: 'MOCK' | 'VNPAY'`. Replay theo `Idempotency-Key` luôn được kiểm tra **trước** kiểm tra cờ provider hiện tại (để retry an toàn sau khi tắt cờ Core cho đơn mới); đổi `paymentProvider` trên cùng `Idempotency-Key` trả `409 IDEMPOTENCY_CONFLICT`.
  - Chỉ với booking mới: provider chưa bật trả `422 PAYMENT_PROVIDER_UNAVAILABLE` (hoặc `503 PAYMENT_PROVIDER_UNAVAILABLE` nếu cả hai đều tắt); đơn `VNPAY` có `totalVnd` tính phía server `< 5.000đ` bị từ chối `422 VALIDATION_ERROR` **trước khi tạo booking/tiêu thụ hold** (hold vẫn `ACTIVE`, không tạo payment).

|   # | Method   | Path                                            | Quyền                                                                | UC liên quan |
| --: | -------- | ----------------------------------------------- | -------------------------------------------------------------------- | ------------ |
|   1 | `GET`    | `/api/v1/showtimes/:showtimeId/seats`           | Public                                                               | `UC-TV4-01A` |
|   2 | `POST`   | `/api/v1/showtimes/:showtimeId/seat-holds`      | Guest / Customer                                                     | `UC-TV4-01B` |
|   3 | `DELETE` | `/api/v1/seat-holds/:holdId`                    | Chủ hold                                                             | `UC-TV4-01C` |
|   4 | `POST`   | `/api/v1/bookings`                              | Guest / Customer                                                     | `UC-TV4-02A` |
|  4a | `GET`    | `/api/v1/bookings/payment-options`              | Public (`no-store`)                                                  | `UC-TV4-02A` |
|   5 | `GET`    | `/api/v1/bookings/:bookingCode`                 | Public (theo mã + che PII)                                           | `UC-TV4-03A` |
|   6 | `GET`    | `/api/v1/users/me/bookings`                     | Customer (`JWT`)                                                     | `UC-TV4-03A` |
|   7 | `POST`   | `/api/v1/bookings/:bookingCode/cancel`          | Chủ booking / Guest (`email`)                                        | `UC-TV4-03C` |
|   8 | `POST`   | `/api/v1/bookings/:bookingCode/resend-email`    | Chủ booking / Guest (`email`)                                        | `UC-TV4-02C` |
|   9 | `GET`    | `/api/v1/tickets/:ticketCode`                   | Customer (`JWT`)                                                     | `UC-TV4-03B` |
|  10 | `POST`   | `/api/v1/tickets/:ticketCode/access`            | Guest (`bookingCode` + `email`)                                      | `UC-TV4-03B` |
|  11 | `GET`    | `/api/v1/staff/showtimes/:showtimeId/attendees` | Staff / Manager / Admin (`JWT` + cluster scope; Admin toàn hệ thống) | `UC-TV4-04A` |
|  12 | `POST`   | `/api/v1/staff/check-ins`                       | Staff / Manager / Admin (`JWT` + cluster scope; Admin toàn hệ thống) | `UC-TV4-04B` |
| 12a | `POST`   | `/api/v1/staff/check-ins/verify`                | Staff / Manager / Admin (`JWT` + cluster scope; Admin toàn hệ thống) | `UC-TV4-04B` |

---

## 2. Chi tiết từng Endpoint & Mock JSON

### 2.1. `GET /api/v1/showtimes/:showtimeId/seats` — Sơ đồ ghế & trạng thái theo suất

- **Auth & Scope:** Public (`security: []`). Front-end khuyến nghị polling mỗi **5.000 ms** (5 giây, đồng bộ UI.1/UI.2) khi người dùng đang ở màn hình chọn ghế và tab hiển thị, đồng thời refetch ngay sau thao tác hold/release.
- **Guest session bootstrap & Cache (`cbk_guest_sid`):** Khi người gọi là Guest (chưa đăng nhập và chưa có `cbk_guest_sid` hợp lệ còn hạn), server cấp cookie `cbk_guest_sid` ở response `200 OK` với `Cache-Control: private, no-store` (không trả `304` ở lần bootstrap). Các lần polling hợp lệ sau dùng `Cache-Control: private, no-cache`, bảo toàn `Vary` (`Cookie, Authorization`) và hỗ trợ `ETag` / `If-None-Match` (`304 Not Modified`).
- **Quy ước giá ghế đôi (`COUPLE`):** `groupPriceVnd` là giá của cả cặp (`220000`), còn `priceVnd` trên mỗi ghế của cặp là đơn giá phân bổ (`groupPriceVnd / 2 = 110000`; nếu lẻ 1đ cộng phần dư vào ghế đầu của cặp) để tổng `booking_seats.price_vnd` luôn khớp tuyệt đối `subtotalVnd`.
- **Path Params:** `showtimeId` (`uuid`).
- **Response `200 OK`:**

```json
{
  "data": {
    "showtime": {
      "id": "01937650-1111-7000-8000-000000000001",
      "cinemaId": "01937640-2222-7000-8000-000000000002",
      "roomId": "01937640-3333-7000-8000-000000000003",
      "roomName": "Phong 02",
      "format": "2D",
      "startAt": "2026-11-29T13:00:00.000Z",
      "endAt": "2026-11-29T15:25:00.000Z",
      "status": "on_sale"
    },
    "seatMap": {
      "rows": 10,
      "columns": 12,
      "seats": [
        {
          "seatId": "01937640-4444-7000-8000-000000000101",
          "seatCode": "F05",
          "rowLabel": "F",
          "seatNumber": 5,
          "positionX": 5,
          "positionY": 6,
          "seatType": "VIP",
          "seatGroupId": null,
          "physicalStatus": "ACTIVE",
          "priceVnd": 115000,
          "status": "AVAILABLE",
          "holdExpiresAt": null
        },
        {
          "seatId": "01937640-4444-7000-8000-000000000102",
          "seatCode": "J01",
          "rowLabel": "J",
          "seatNumber": 1,
          "positionX": 1,
          "positionY": 10,
          "seatType": "COUPLE",
          "seatGroupId": "01937640-5555-7000-8000-000000000099",
          "physicalStatus": "ACTIVE",
          "priceVnd": 110000,
          "groupPriceVnd": 220000,
          "status": "HELD",
          "holdExpiresAt": "2026-11-29T09:24:10.000Z"
        }
      ]
    }
  },
  "meta": { "requestId": "req_seats_01" }
}
```

- **Lỗi mẫu (`404 Not Found` / `409 Conflict` khi suất không tồn tại hoặc không `on_sale`):**

```json
{
  "error": {
    "code": "SHOWTIME_NOT_ON_SALE",
    "message": "Showtime is not available for booking",
    "details": { "showtimeId": "01937650-1111-7000-8000-000000000001", "status": "completed" },
    "requestId": "req_seats_02"
  }
}
```

---

### 2.2. `POST /api/v1/showtimes/:showtimeId/seat-holds` — Giữ ghế nguyên tử

- **Auth & Scope:** Guest hoặc Customer (`Authorization: Bearer <JWT>` tùy chọn). Rate limit theo IP (và `userId` nếu đăng nhập).
- **Guard dưới khóa:** Kiểm lại suất `on_sale`, `start_at` còn ở tương lai và ghế thuộc tập đã publish, còn khả dụng cho actor theo guard hiện tại. Kiểm nguyên cặp COUPLE, quy tắc không chừa 1 ghế trống lẻ giữa hai ghế đã chọn/giữ/đặt (`422 ORPHAN_SEAT_NOT_ALLOWED`, tách block tại lối đi/`BLOCKED`), và áp cùng thứ tự khóa khi replace/reclaim.
- **Headers & Cookie:** `Idempotency-Key: <uuidv4>` (bắt buộc). Nếu là Guest (không có `Authorization: Bearer <JWT>`), bắt buộc kèm cookie `cbk_guest_sid` hợp lệ còn hạn (lấy từ `GET /showtimes/:showtimeId/seats`); thiếu/sai/hết hạn trả `401 GUEST_SESSION_REQUIRED`. Quota `guestMaxActiveHolds` và rate limit vẫn tính theo `client_ip_hash`, tách biệt khỏi ownership phiên `cbk_guest_sid`.
- **Request Body (Zod):**
  - `seatIds`: `array(uuid).min(1).max(8)` (không trùng lặp).
  - `replaceHoldId` & `replaceHoldToken`: tùy chọn cho Guest muốn đổi ghế nguyên tử; nếu truyền cái này phải có cái kia.

```json
{
  "seatIds": ["01937640-4444-7000-8000-000000000101", "01937640-4444-7000-8000-000000000103"],
  "replaceHoldId": null,
  "replaceHoldToken": null
}
```

- **Response `201 Created` (hoặc `200 OK` khi replay cùng `Idempotency-Key` & cùng payload — trả kèm `status` hiện tại của hold):**

```json
{
  "data": {
    "holdId": "01937651-0001-7000-8000-000000000010",
    "showtimeId": "01937650-1111-7000-8000-000000000001",
    "status": "ACTIVE",
    "seatIds": ["01937640-4444-7000-8000-000000000101", "01937640-4444-7000-8000-000000000103"],
    "holdToken": "hld_v1.ZGV0ZXJtaW5pc3RpYy1obWFjLXNoYTI1Ng",
    "expiresAt": "2026-11-29T09:25:00.000Z"
  },
  "meta": { "requestId": "req_hold_01" }
}
```

_(Lưu ý: `holdToken` chỉ trả về cho phiên Guest; Customer trả `holdToken: null` vì xác thực bằng JWT.)_

- **Lỗi mẫu `409 Conflict` (`SEAT_CONFLICT` khi ghế đang giữ/đã đặt và `IDEMPOTENCY_CONFLICT` khi trùng `Idempotency-Key` khác payload):**

```json
{
  "error": {
    "code": "SEAT_CONFLICT",
    "message": "One or more selected seats are no longer available",
    "details": {
      "conflictSeatIds": ["01937640-4444-7000-8000-000000000103"]
    },
    "requestId": "req_hold_02"
  }
}
```

```json
{
  "error": {
    "code": "IDEMPOTENCY_CONFLICT",
    "message": "Idempotency-Key already used with a different payload",
    "details": {},
    "requestId": "req_hold_02b"
  }
}
```

- **Lỗi mẫu `422 Unprocessable Entity` (chọn nửa cặp ghế đôi, cặp ghế đôi có 1 ghế hỏng/blocked, ghế thuộc phòng khác, hoặc > 8 ghế):**

```json
{
  "error": {
    "code": "COUPLE_SEAT_INCOMPLETE",
    "message": "Couple seats must be selected together as an active pair",
    "details": {
      "seatGroupId": "01937640-5555-7000-8000-000000000099",
      "requiredSeatIds": [
        "01937640-4444-7000-8000-000000000102",
        "01937640-4444-7000-8000-000000000104"
      ]
    },
    "requestId": "req_hold_03"
  }
}
```

- **Lỗi khác:** `400` (param/header `Idempotency-Key` không đúng UUIDv4/JSON lỗi), `401` (`UNAUTHORIZED` khi header `Authorization` không xác thực được hoặc `GUEST_SESSION_REQUIRED` khi Guest thiếu/sai/hết hạn cookie `cbk_guest_sid`), `404` (`showtimeId`/`seatIds`/`replaceHoldId` không tồn tại hoặc sai `replaceHoldToken`), `409` (`SHOWTIME_NOT_SELLABLE`, `SEAT_CONFLICT`, `IDEMPOTENCY_CONFLICT`, `HOLD_ALREADY_CONVERTED`), `429` (`GUEST_HOLD_LIMIT_REACHED`).

---

### 2.3. `DELETE /api/v1/seat-holds/:holdId` — Chủ động nhả giữ ghế

- **Auth & Scope:** Customer (`Authorization: Bearer <JWT>`) hoặc Guest (`X-Hold-Token: <holdToken>`).
- **Response `204 No Content`** (không body; trả `204` cả khi hold đã `RELEASED`/`EXPIRED` của chính chủ sở hữu nếu không đụng ghế người khác).
- **Lỗi mẫu `404 Not Found` (sai `X-Hold-Token` hoặc không phải chủ hold) / `409 Conflict` (hold đã `CONVERTED` sang booking):**

```json
{
  "error": {
    "code": "HOLD_ALREADY_CONVERTED",
    "message": "Seat hold has already been converted to a booking",
    "details": { "holdId": "01937651-0001-7000-8000-000000000010" },
    "requestId": "req_hold_del_01"
  }
}
```

---

### 2.4. `POST /api/v1/bookings` — Tạo Booking & Khởi tạo Payment

- **Auth & Scope:** Customer (`Authorization: Bearer <JWT>`) hoặc Guest (`X-Hold-Token: <holdToken>` + thông tin liên hệ).
- **Headers:** `Idempotency-Key: <uuidv4>` (bắt buộc); `X-Hold-Token: <holdToken>` (bắt buộc nếu Guest).
- **Request Body (Zod):**
  - `holdId`: `uuid`
  - `comboItems`: `array({ comboId: uuid, quantity: int.min(1).max(20) }).default([])`
  - `acceptedTotalVnd`: số nguyên từ 0 đến 2.147.483.647 — tổng tiền khách vừa xác nhận trên UI; server chỉ dùng để phát hiện giá thay đổi.
  - `contact`: bắt buộc khi Guest (`{ guestName: string(2..120), guestEmail: email, guestPhone: string(9..20) }`); bỏ qua khi Customer (lấy từ hồ sơ user).

```json
{
  "holdId": "01937651-0001-7000-8000-000000000010",
  "acceptedTotalVnd": 295000,
  "comboItems": [
    {
      "comboId": "01937640-6666-7000-8000-000000000005",
      "quantity": 1
    }
  ],
  "contact": {
    "guestName": "Nguyen Van A",
    "guestEmail": "khachhang@example.com",
    "guestPhone": "0901234567"
  }
}
```

- **Response `201 Created` (hoặc `200 OK` khi replay cùng `Idempotency-Key` & cùng payload — trả đúng trạng thái hiện tại của booking như `PENDING_PAYMENT`, `CONFIRMED`, `EXPIRED`):**

```json
{
  "data": {
    "bookingId": "01937651-8f2a-7c10-9a11-445566778899",
    "bookingCode": "CBK9F4K2M8",
    "status": "PENDING_PAYMENT",
    "showtimeId": "01937650-1111-7000-8000-000000000001",
    "seats": [
      {
        "seatId": "01937640-4444-7000-8000-000000000101",
        "seatCode": "F05",
        "seatType": "VIP",
        "ruleId": "60000000-0000-4000-8000-000000000002",
        "priceVnd": 115000
      },
      {
        "seatId": "01937640-4444-7000-8000-000000000103",
        "seatCode": "F06",
        "seatType": "VIP",
        "ruleId": "60000000-0000-4000-8000-000000000002",
        "priceVnd": 115000
      }
    ],
    "combos": [
      {
        "comboId": "01937640-6666-7000-8000-000000000005",
        "name": "Combo Bap Nuoc 1",
        "quantity": 1,
        "unitPriceVnd": 65000
      }
    ],
    "subtotalVnd": 295000,
    "totalVnd": 295000,
    "expiresAt": "2026-11-29T09:25:00.000Z",
    "payment": {
      "paymentId": "01937651-9100-7b3a-9d22-112233445566",
      "paymentUrl": "http://localhost:5173/payment/mock?paymentId=01937651-9100-7b3a-9d22-112233445566"
    }
  },
  "meta": { "requestId": "req_book_01" }
}
```

- **Lỗi mẫu `409 Conflict` (Hold hết hạn, `holdId` đã dùng tạo booking khác, hoặc trùng `Idempotency-Key` khác payload):**

```json
{
  "error": {
    "code": "HOLD_EXPIRED",
    "message": "Seat hold has expired, please select seats again",
    "details": { "holdId": "01937651-0001-7000-8000-000000000010" },
    "requestId": "req_book_02"
  }
}
```

- **M03 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract.** `acceptedTotalVnd` là số nguyên từ 0 đến 2.147.483.647. Số âm, số lẻ hoặc vượt giới hạn PostgreSQL `integer` trả `422 VALIDATION_ERROR`. Khi tạo booking mới, Core kiểm lại dưới khóa rằng suất còn mở bán và chưa đến giờ, actor sở hữu hold, hold còn ACTIVE và chưa hết hạn, các ghế vẫn do hold đó giữ. Sau đó tính lại giá ghế/combo bằng thời điểm server. Replay của booking đã tạo theo snapshot và cùng idempotency contract. Tổng server bằng 0 trả `422 CHECKOUT_TOTAL_ZERO` (kiểm trước so sánh giá), không tạo booking/payment và không gia hạn hold. Tổng server âm, lẻ hoặc vượt giới hạn là lỗi dữ liệu/nội bộ, trả `500 INTERNAL_ERROR`, ghi cảnh báo nội bộ và không ghi booking/gọi Payment.
- **Giá thay đổi trước checkout:** Với tổng server hợp lệ và dương, nếu khác `acceptedTotalVnd` trả `409 PRICE_CHANGED`. Không tạo booking/payment và không gia hạn hold. Response tạo booking trả breakdown ghế/combo và ruleId cho từng ghế. Khi PRICE_CHANGED, details trả previousAcceptedTotalVnd, currentTotalVnd và breakdown ghế/combo hiện tại có ruleId. Số tiền phân bổ cho ghế đôi cộng lại đúng giá nhóm. Lưu pricing_rule_id cùng giá từng ghế. UI hiện tổng/breakdown mới, chờ khách xác nhận rồi gửi request mới với key mới. Khi cùng key/payload đã tạo booking, replay dùng snapshot đã ghi. Cùng key khác payload giữ quy tắc `409 IDEMPOTENCY_CONFLICT`. Xem [fixture M03](examples/merge-readiness-examples.json). TV2/TV4/TV5 cùng review trước khi triển khai.

```json
{
  "error": {
    "code": "PRICE_CHANGED",
    "message": "Price has changed; please confirm the new total",
    "details": {
      "previousAcceptedTotalVnd": 295000,
      "currentTotalVnd": 305000,
      "seats": [
        {
          "seatId": "01937640-4444-7000-8000-000000000101",
          "priceVnd": 120000,
          "ruleId": "60000000-0000-4000-8000-000000000002"
        },
        {
          "seatId": "01937640-4444-7000-8000-000000000103",
          "priceVnd": 120000,
          "ruleId": "60000000-0000-4000-8000-000000000002"
        }
      ],
      "combos": [
        { "comboId": "01937640-6666-7000-8000-000000000005", "quantity": 1, "unitPriceVnd": 65000 }
      ]
    },
    "requestId": "req_book_price_01"
  }
}
```

- **Lỗi mẫu `503 Service Unavailable` (Core đã commit `PENDING_PAYMENT` nhưng gọi TV5 Payment Service bị timeout/5xx):**

```json
{
  "error": {
    "code": "PAYMENT_INITIATION_UNAVAILABLE",
    "message": "Payment service temporarily unavailable; please retry with the same Idempotency-Key",
    "details": {
      "bookingCode": "CBK9F4K2M8",
      "expiresAt": "2026-11-29T09:25:00.000Z"
    },
    "requestId": "req_book_03"
  }
}
```

- **Lỗi khác:** `404` (IDOR / sai `X-Hold-Token`), `422` (combo ngừng bán, thiếu thông tin liên hệ Guest).

---

### 2.5. `GET /api/v1/bookings/:bookingCode` — Tra cứu đơn & Refetch kết quả thanh toán

- **Auth & Scope:** Public theo mã đặt chỗ + Rate limit theo IP và `bookingCode` (cho phép tối thiểu ~30 req/phút cho Payment Result polling). **DTO bắt buộc che PII và tuyệt đối không trả `qrToken`.** Nếu `status === "PENDING_PAYMENT"` và chưa hết hạn, trả kèm `paymentUrl` để khách tiếp tục thanh toán nếu refresh trang. (Trang Payment Result của TV5 cũng gọi API này để đọc trạng thái thật từ Core.)
- **Response `200 OK`:**

```json
{
  "data": {
    "bookingCode": "CBK9F4K2M8",
    "status": "CONFIRMED",
    "refundStatus": "NONE",
    "paymentUrl": null,
    "showtime": {
      "id": "01937650-1111-7000-8000-000000000001",
      "movieTitle": "Dune: Part Two",
      "cinemaName": "Cinebook Nguyen Du",
      "roomName": "Phong 02",
      "startAt": "2026-11-29T13:00:00.000Z",
      "endAt": "2026-11-29T15:25:00.000Z"
    },
    "contactMasked": {
      "name": "N*** A",
      "email": "kh***@example.com",
      "phone": "******4567"
    },
    "seats": [
      { "seatCode": "F05", "seatType": "VIP", "priceVnd": 115000 },
      { "seatCode": "F06", "seatType": "VIP", "priceVnd": 115000 }
    ],
    "combos": [{ "name": "Combo Bap Nuoc 1", "quantity": 1, "unitPriceVnd": 65000 }],
    "totalVnd": 295000,
    "tickets": [
      { "ticketCode": "TK7M9P2Q8X", "seatCode": "F05", "status": "VALID" },
      { "ticketCode": "TK3N8R5W2Z", "seatCode": "F06", "status": "VALID" }
    ],
    "canCancel": true,
    "expiresAt": "2026-11-29T09:25:00.000Z",
    "confirmedAt": "2026-11-29T09:19:10.000Z"
  },
  "meta": { "requestId": "req_lookup_01" }
}
```

- **Lỗi mẫu `404 Not Found` / `429 Too Many Requests`:**

```json
{
  "error": {
    "code": "BOOKING_NOT_FOUND",
    "message": "Booking not found",
    "details": {},
    "requestId": "req_lookup_02"
  }
}
```

---

### 2.6. `GET /api/v1/users/me/bookings` — Lịch sử đặt vé của Customer

- **Auth & Scope:** Customer (`Authorization: Bearer <JWT>`).
- **Query Params:** `page` (mặc định `1`), `pageSize` (mặc định `20`, tối đa `100`), `status` (tùy chọn; lọc theo **trạng thái hiệu lực** — đơn `PENDING_PAYMENT` quá `expiresAt` được tính là `EXPIRED`), `sort` (allowlist: `createdAt`, `showtimeStartAt`), `order` (`asc` | `desc`, mặc định `desc`).
- **Response `200 OK`:**

```json
{
  "data": [
    {
      "bookingId": "01937651-8f2a-7c10-9a11-445566778899",
      "bookingCode": "CBK9F4K2M8",
      "status": "CONFIRMED",
      "refundStatus": "NONE",
      "paymentUrl": null,
      "movieTitle": "Dune: Part Two",
      "cinemaName": "Cinebook Nguyen Du",
      "roomName": "Phong 02",
      "showtimeStartAt": "2026-11-29T13:00:00.000Z",
      "seatCodes": ["F05", "F06"],
      "totalVnd": 295000,
      "createdAt": "2026-11-29T09:18:05.000Z"
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_my_bookings_01"
  }
}
```

- **Lỗi:** `401 Unauthorized` (thiếu/sai JWT), `400 INVALID_REQUEST` (`pageSize > 100` hoặc `sort`/`status` ngoài allowlist).

---

### 2.7. `POST /api/v1/bookings/:bookingCode/cancel` — Hủy toàn bộ booking & Hoàn tiền

- **Auth & Scope:** Customer chủ đơn (`JWT`) hoặc Guest (bắt buộc truyền `{ "email": "..." }` khớp `guest_email`).
- **Request Body:** `{}` với Customer, hoặc `{ "email": "khachhang@example.com" }` với Guest.
- **Response `200 OK` (TV5 xác nhận `REFUNDED`):**

```json
{
  "data": {
    "bookingCode": "CBK9F4K2M8",
    "status": "CANCELLED",
    "refundStatus": "SUCCEEDED",
    "refundedAmountVnd": 295000,
    "cancelledAt": "2026-11-29T09:30:00.000Z"
  },
  "meta": { "requestId": "req_cancel_01" }
}
```

- **Response `202 Accepted` (Gọi TV5 refund chưa xác định hoặc vượt SLA/conflict):**
  - `refundStatus: "PENDING"`: đang chờ/tự thử lại, client có thể kiểm tra lại sau 15–30s hoặc chờ sweeper (`message: "Refund is being processed, please check back shortly"`).
  - `refundStatus: "MANUAL_REVIEW"`: đã **dừng retry tự động** để đối soát thủ công với TV5, giữ nguyên trạng thái `CONFIRMED` + ghế `BOOKED` và chặn check-in (`message: "Refund requires manual reconciliation; automatic retry has stopped"`).

```json
{
  "data": {
    "bookingCode": "CBK9F4K2M8",
    "status": "CONFIRMED",
    "refundStatus": "PENDING",
    "message": "Refund is being processed, please check back shortly"
  },
  "meta": { "requestId": "req_cancel_02" }
}
```

- **Lỗi mẫu `409 Conflict` (quá cutoff 2 giờ, đã check-in, đang `PENDING` < 15s, TV5 từ chối hoàn tiền `REFUND_REJECTED`, hoặc trạng thái hoàn tiền thay đổi đồng thời `REFUND_STATE_CONFLICT` — FE refresh trạng thái booking hiện tại, không tự replay hủy hoặc tạo attempt mới):**

```json
{
  "error": {
    "code": "CANCELLATION_CUTOFF_PASSED",
    "message": "Bookings can only be cancelled at least 2 hours before showtime",
    "details": { "showtimeStartAt": "2026-11-29T13:00:00.000Z" },
    "requestId": "01937651-8f2a-7c10-9a11-000000000105"
  }
}
```

- **Ví dụ `409 REFUND_STATE_CONFLICT` (dùng chung cho cả Customer/Guest §2.7 và Admin §2.12 — FE tải lại trạng thái authoritative của đơn, không tự gửi lại yêu cầu hủy hoặc tạo attempt mới):**

```json
{
  "error": {
    "code": "REFUND_STATE_CONFLICT",
    "message": "Refund state changed concurrently; please refresh booking status",
    "details": {},
    "requestId": "01937651-8f2a-7c10-9a11-000000000107"
  }
}
```

- **Lỗi khác:** `404` (IDOR / sai `bookingCode` hoặc `email` Guest), `429` (rate limit).

---

### 2.8. `POST /api/v1/bookings/:bookingCode/resend-email` — Gửi lại email vé QR

- **Auth & Scope:** Customer chủ đơn (`JWT`) hoặc Guest (`{ "email": "..." }` trong body). Áp dụng rate limit chặt theo IP và `bookingCode`/`email`.
- **Response `202 Accepted`:**

```json
{
  "data": {
    "bookingCode": "CBK9F4K2M8",
    "notificationStatus": "QUEUED"
  },
  "meta": { "requestId": "req_resend_01" }
}
```

- **Lỗi:** `404` (IDOR / sai email), `409` (đơn chưa `CONFIRMED`, hoặc `409 BOOKING_PII_REDACTED` nếu chủ sở hữu đã xác minh gọi sau khi PII đơn đặt chỗ đã được ẩn danh theo chính sách `GOV-D06`), `429` (rate limit).

> **Chính sách Retention PII Booking (`GOV-D06` — TV1 Final Approved):** PII liên hệ khách (`guest_*` và recipient trong `BOOKING_TICKETS_EMAIL_SNAPSHOT`) chỉ đủ điều kiện ẩn danh hóa sang `NULL` + đánh dấu `pii_anonymized_at` sau **lifecycle completion + 90 ngày** (`CONFIRMED`: `max(showtime_end_at, confirmed_at)`; `CANCELLED`: `cancelled_at`; `EXPIRED`: `expires_at` hoặc sự kiện hết hạn có thẩm quyền muộn hơn; `PAYMENT_FAILED`: sự kiện lỗi kết thúc có thẩm quyền; late refund thành công: `max(mốc hoàn tất gốc, mốc hoàn tất refund)`; **không dùng `updated_at` làm fallback tự động**). Chặn redaction nếu còn payment/refund/notification/reconciliation/dispute chưa kết thúc, bản ghi chưa rõ ràng hoặc có retention exception đã duyệt còn hiệu lực (thời hạn hữu hạn). Luôn giữ nguyên định danh tài chính, `user_id`, vé và audit events không chứa PII; `cb_core_app` không có `UPDATE`/`DELETE` trên `booking_events`. **Core redact job tiếp tục bị vô hiệu hóa cho đến khi cơ chế retention exception được triển khai và kiểm chứng.** Hậu-redaction: Guest không chứng minh được ownership trả **`404`**; **`409 BOOKING_PII_REDACTED`** chỉ trả sau khi ownership đã được xác minh (ví dụ Customer JWT).

---

### 2.9. `GET /api/v1/tickets/:ticketCode` (Customer) & `POST /api/v1/tickets/:ticketCode/access` (Guest)

- **Auth & Scope:**
  - `GET /api/v1/tickets/:ticketCode`: Customer (`JWT`, kiểm tra `booking.user_id === currentUser.id`).
  - `POST /api/v1/tickets/:ticketCode/access`: Guest gửi `{ "bookingCode": "CBK9F4K2M8", "email": "khachhang@example.com" }` trong body JSON (**không đưa email/token lên query string**), có rate limit.
- **Response `200 OK` (chỉ cấp `qrToken` khi `booking.status === 'CONFIRMED'`):**

```json
{
  "data": {
    "ticketCode": "TK7M9P2Q8X",
    "bookingCode": "CBK9F4K2M8",
    "status": "VALID",
    "seatCode": "F05",
    "seatType": "VIP",
    "qrToken": "CBK.dGhpcy1pcy1hLWRldGVybWluaXN0aWMtaG1hYy10b2tlbg",
    "showtime": {
      "movieTitle": "Dune: Part Two",
      "cinemaName": "Cinebook Nguyen Du",
      "roomName": "Phong 02",
      "startAt": "2026-11-29T13:00:00.000Z"
    },
    "checkedInAt": null
  },
  "meta": { "requestId": "req_ticket_01" }
}
```

- **Lỗi:** `404 Not Found` (sai mã vé, sai `bookingCode`/`email`, hoặc IDOR), `429` (rate limit).

---

### 2.10. `GET /api/v1/staff/showtimes/:showtimeId/attendees` — Danh sách khách theo suất

- **Auth & Scope:** Staff / Manager / Admin (`Authorization: Bearer <JWT>`). Staff và Manager chỉ được thao tác trong cụm rạp được phân quyền tương ứng; Admin có quyền toàn hệ thống.
- **Query Params:** `page`, `pageSize` (≤ 100), `q` (tìm theo `bookingCode`, `ticketCode`, tên khách, mã ghế), `status` (allowlist: `VALID`, `CHECKED_IN`, `CANCELLED`).
- **Response `200 OK` (`qrToken` & `qr_token_hash` tuyệt đối không xuất hiện):**

```json
{
  "data": [
    {
      "ticketCode": "TK7M9P2Q8X",
      "bookingCode": "CBK9F4K2M8",
      "bookingStatus": "CONFIRMED",
      "ticketStatus": "VALID",
      "seatCode": "F05",
      "seatType": "VIP",
      "customerName": "Nguyen Van A",
      "checkedInAt": null
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_attendees_01"
  }
}
```

- **Lỗi:** `401 UNAUTHENTICATED` (chưa xác thực hoặc token không hợp lệ), `403 FORBIDDEN` (đã xác thực nhưng không có role `STAFF` / `MANAGER` / `ADMIN`), `404 SHOWTIME_NOT_FOUND` (`showtimeId` không tồn tại hoặc nằm ngoài cluster scope của Staff/Manager — anti-IDOR).

---

### 2.11. `POST /api/v1/staff/check-ins` — Xác thực & Check-in vé QR

- **Auth & Scope:** Staff / Manager / Admin (`Authorization: Bearer <JWT>`). Staff và Manager chỉ được thao tác trong cụm rạp được phân quyền tương ứng; Admin có quyền toàn hệ thống.
- **Request Body:** `{ "showtimeId": "01937650-1111-7000-8000-000000000001", "qrToken": "CBK.dGhpcy1pcy1hLWRldGVybWluaXN0aWMtaG1hYy10b2tlbg" }`
- **Response `200 OK`:**

```json
{
  "data": {
    "ticketCode": "TK7M9P2Q8X",
    "bookingCode": "CBK9F4K2M8",
    "seatCode": "F05",
    "customerName": "Nguyen Van A",
    "status": "CHECKED_IN",
    "checkedInAt": "2026-11-29T12:35:00.000Z"
  },
  "meta": { "requestId": "req_checkin_01" }
}
```

- **Thứ tự kiểm tra & Mã lỗi chuẩn (`401` → `403` → `404` → `422` → `409`):**
  1. Sai/thiếu JWT → `401 UNAUTHENTICATED`; không có role `STAFF` / `MANAGER` / `ADMIN` → `403 FORBIDDEN`; `showtimeId` không tồn tại hoặc nằm ngoài cluster scope của Staff/Manager → `404 SHOWTIME_NOT_FOUND` (anti-IDOR).
  2. Sai định dạng `CBK.<base64url>` hoặc không tìm thấy `qr_token_hash` → `404 TICKET_NOT_FOUND`.
  3. Vé không thuộc `showtimeId` → `422 TICKET_WRONG_SHOWTIME`.
  4. Ngoài cửa sổ 60 phút trước `showtimeStartAt` đến `showtimeEndAt` → `422 CHECKIN_WINDOW_CLOSED`.
  5. Sau khi khóa `bookings FOR UPDATE`:
     - `booking.status === 'CANCELLED'` hoặc `ticket.status === 'CANCELLED'` → `409 TICKET_CANCELLED`
     - `booking.status !== 'CONFIRMED'` → `409 BOOKING_NOT_CONFIRMED`
     - `booking.refund_status NOT IN ('NONE', 'FAILED')` → `409 REFUND_IN_PROGRESS`
     - CAS `WHERE id = :ticketId AND status = 'VALID'` cập nhật 0 dòng → `409 TICKET_ALREADY_USED`

```json
{
  "error": {
    "code": "TICKET_ALREADY_USED",
    "message": "Ticket has already been checked in",
    "details": {
      "ticketCode": "TK7M9P2Q8X",
      "checkedInAt": "2026-11-29T12:35:00.000Z"
    },
    "requestId": "req_checkin_02"
  }
}
```

---

### 2.11a. `POST /api/v1/staff/check-ins/verify` — Kiểm tra vé QR trước khi check-in (read-only)

- **Auth & Scope:** Staff / Manager / Admin (`Authorization: Bearer <JWT>`). Staff và Manager chỉ được thao tác trong cụm rạp được phân quyền tương ứng; Admin có quyền toàn hệ thống.
- **Tính chất:** **Chỉ đọc (read-only)** — không bao giờ thay đổi `tickets.status` hoặc `checked_in_at` trước khi gọi `POST /api/v1/staff/check-ins`.
- **Request Body:** Giống §2.11 (`{ "showtimeId": "<uuid>", "qrToken": "CBK.<base64url>" }`).
- **Response `200 OK` (`Cache-Control: no-store`):**
  - Hợp lệ để xác nhận check-in: `{ "eligible": true, "status": "PENDING_CONFIRMATION", "ticketCode", "bookingCode", "seatCode", "customerName", "showtimeId", "showtimeStartAt", "showtimeEndAt" }`.
  - Sai suất chiếu nhưng **cùng cụm rạp được phân quyền**: `{ "eligible": false, "status": "WRONG_SHOWTIME", "reasonCode": "TICKET_WRONG_SHOWTIME", "targetShowtimeId", "showtimeStartAt", "showtimeEndAt", "ticketCode", "bookingCode", "seatCode", "customerName" }`.
- **Mã lỗi:** `401 UNAUTHENTICATED`, `403 FORBIDDEN` (đã xác thực nhưng không có role `STAFF` / `MANAGER` / `ADMIN`), `404 SHOWTIME_NOT_FOUND` (`showtimeId` không tồn tại hoặc nằm ngoài cluster scope của Staff/Manager — anti-IDOR), `404 TICKET_NOT_FOUND` (sai định dạng/không tồn tại/HMAC lệch), `422 TICKET_WRONG_SHOWTIME` (suất chiếu khác **ngoài cụm rạp** — không tiết lộ `targetShowtimeId`), `422 CHECKIN_WINDOW_CLOSED`, `409 TICKET_CANCELLED` / `BOOKING_NOT_CONFIRMED` / `REFUND_IN_PROGRESS` / `TICKET_ALREADY_USED`, `503 QR_SIGNING_UNAVAILABLE`.

---

### 2.12. Danh sách, chi tiết và hủy đặt chỗ qua màn hình vận hành

**M04 · TV1 đã chốt phương án; provider/consumer chờ xác nhận contract.** TV4 sở hữu API/UI, TV1 review xác thực, role và scope, TV5 xác nhận tái sử dụng refund. Tham chiếu quyền admin/manager trong [yêu cầu gốc §2.1](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md).

| Endpoint                                         | Quyền và kết quả                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/manager/bookings`                   | Manager xem đơn trong các cụm được gán, admin xem toàn hệ thống. `200` với `data: BookingOpsSummary[]` và metadata phân trang.                                                                                                                                                                                                                                                                                                    |
| `GET /api/v1/manager/bookings/{bookingId}`       | Cùng quyền đọc. `bookingId` phải là UUID. `200` với `data: BookingOpsDetail`.                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/admin/bookings/{bookingId}/cancel` | Chỉ admin. UUID path, body `{ reason: "CUSTOMER_REQUEST" \| "OPERATIONAL_ISSUE" }`. Tái sử dụng kết quả hủy ở §2.7: `200` (`CANCELLED` / `SUCCEEDED`), `202` (`PENDING` chờ retry hoặc `MANUAL_REVIEW` dừng tự retry), `409 REFUND_REJECTED` (kể cả khi attempt stale trả về sau khi trạng thái đã lưu là `FAILED`), `409 REFUND_STATE_CONFLICT` (FE tải lại trạng thái authoritative, không tự replay hủy hoặc tạo attempt mới). |

- **Query:** `page` mặc định 1, `pageSize` mặc định 20/tối đa 100, tùy chọn `cinemaId`, `showtimeId`, `status`, `bookingCode` khớp chính xác và `createdFrom`/`createdTo` UTC (nửa mở, có thể truyền từng biên). Sort cố định `createdAt DESC, id DESC`. Kiểm schema path/query, lọc assignment và scope trước count/pagination. Manager không có assignment và không lọc tài nguyên cụ thể nhận danh sách rỗng. Filter ID hợp lệ nhưng không tồn tại hoặc ngoài cụm trả `404 RESOURCE_NOT_FOUND`, giống truy cập chi tiết ngoài scope. Lỗi role `403 FORBIDDEN`, chưa xác thực `401 UNAUTHENTICATED`.
- **Quyền tài nguyên:** Resolve booking → showtime → cinema → cluster tại server. Manager chỉ đọc theo active assignment, admin được đọc toàn hệ thống và gọi thao tác hủy. Quyền sở hữu customer và chứng minh guest tại §2.5–2.9 vẫn áp dụng cho route tương ứng. Booking code hoặc UUID không cấp quyền vào route vận hành.
- **DTO:** `BookingOpsSummary = { id, bookingCode, cinemaId, showtimeId, startAt, status, refundStatus, totalVnd, createdAt }`. `BookingOpsDetail` thêm `seatCodes[]` và `combos[]: { name, quantity, unitPriceVnd }`. Chỉ trả DTO allowlist, bỏ tên/điện thoại/email khách, QR, token và chi tiết Payment nội bộ. Response dùng `Cache-Control: no-store`.
- **Hủy vận hành:** `reason` là mã audit. Ghi actor admin và reason vào `booking_events` khi chấp nhận yêu cầu mới. TV4 dùng chung transaction, lock và refund workflow với §2.7, kiểm booking `CONFIRMED`, chưa check-in và cutoff 2 giờ ở lần đầu. TV5 nhận mã hiện tại `CUSTOMER_CANCELLED_BEFORE_CUTOFF` cho nhánh refund hủy đúng hạn, còn actor/lý do vận hành nằm trong Core audit. Nếu gọi lại khi đang chờ thì dùng guard và key refund theo attempt hiện tại. Chỉ chuyển `CANCELLED` và nhả ghế/vé sau khi xác nhận refund thành công. Đơn đã hủy trả kết quả đã lưu, không refund lại. Đơn trạng thái khác trả `409 BOOKING_NOT_CANCELLABLE`. Các conflict cutoff/đã check-in/đang refund/refund từ chối (`REFUND_REJECTED`)/trạng thái thay đổi đồng thời (`REFUND_STATE_CONFLICT` — không tự replay hủy hoặc tạo attempt mới) dùng mã §2.7. UUID không có trả `404 RESOURCE_NOT_FOUND`, body sai trả `422 VALIDATION_ERROR`.
- [ ] **TV4:** xác nhận DTO tối thiểu, filter, phạm vi hủy và dùng chung state transition/lock. **TV1:** xác nhận role, scope, 404 và redaction. **TV5:** xác nhận endpoint admin dùng nguyên refund key theo attempt.

[OpenAPI Draft](tv4-tv5-openapi.draft.json) và [mock M04](examples/merge-readiness-examples.json) mô tả phần bổ sung để review.

## 3. Hợp đồng phụ thuộc cần TV1, TV2, TV3 xác nhận

| Provider                     | Dữ liệu / Middleware TV4 cần dùng                                        | Yêu cầu cụ thể                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TV1 (Auth/RBAC)**          | Middleware `authenticate`, `optionalAuth`, `authorize`, `scopeToCluster` | Chuẩn `req.user = { id, role, clusterIds }` và lỗi `401`/`403` thống nhất.                                                                                                                                                                                                                                                                                                                                       |
| **TV2 (Seat/Pricing/Combo)** | Bảng/Repository `seats`, `pricing_rules`, `combos`                       | Trường `seats.seat_group_id` (ghế đôi), `seats.status` (`ACTIVE`/`INACTIVE`), hàm/lookup tính giá ghế theo `room`/`cinema`/`format`/`seatType` (integer VND), và `combos.price_vnd` + `status`.                                                                                                                                                                                                                  |
| **TV3 (Showtime)**           | Bảng/Repository `showtimes`                                              | Trường `room_id`, `cinema_id`, `movie_id`, `start_at`, `end_at`, `format`, `status` (`on_sale`). Ràng buộc MVP: Sau on_sale, TV3 không đổi phim, phòng/rạp, giờ hoặc format dù chưa có booking. end_at là hết phim. TV4 không cộng buffer 15 phút vào check-in, hold hay cutoff hủy. TV4 cung cấp logic khởi tạo ghế theo suất trong transaction publish của TV3; hold chỉ khóa ghế đã có trong tập được mở bán. |

---

## 4. Versioning & Quy tắc tương thích ngược

- **Version hiện hành:** `/api/v1` (mọi endpoint TV4 triển khai theo bộ Zod schemas sẽ đăng ký vào OpenAPI 3.1 của `core-service`).
- **Non-breaking:** Chỉ được thêm trường tùy chọn trong response hoặc thêm error code mới sau khi cập nhật OpenAPI và thông báo Front-end/TV5.
- **Breaking:** Đổi path, đổi tên field bắt buộc, đổi enum trạng thái hoặc đổi quy tắc xác thực phải mở ADR/PR có owner liên quan review và cập nhật đồng bộ Front-end + tests.

---

## 5. Checklist cần nhóm xác nhận trước khi code tích hợp

- [ ] **TV1 (Võ Minh Khoa):** Xác nhận middleware auth/cluster scope và lỗi `403`/`404` thống nhất.
- [ ] **TV2 (Bùi Nhật Bảo):** Xác nhận schema `seats` (`seatGroupId`, `status: ACTIVE|INACTIVE`), phép chiếu `physicalStatus` trong SeatMap, quy tắc chia `priceVnd` từng ghế từ `groupPriceVnd` ghế đôi và DTO `combos`.
- [ ] **TV3 (Lê Hoàng Nam):** Xác nhận DTO `showtimes` (`startAt`, `endAt`, `status = 'on_sale'`).
- [ ] **TV5 (Huỳnh Vĩnh An):** Xác nhận màn hình Payment Result gọi `GET /api/v1/bookings/:bookingCode` của TV4 để hiển thị trạng thái thật.
- [ ] **Front-end (TV4 + TV1):** Xác nhận bộ JSON mẫu đủ để dựng `BookingContext` + `useReducer`, `SeatMap` (polling 4s), Guest lookup/ticket access và Staff check-in.
