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
- **Header idempotency & quyền sở hữu Guest hold:**
  - `Idempotency-Key`: UUIDv4 do client sinh cho mỗi thao tác tạo mới (`POST /seat-holds`, `POST /bookings`).
  - `X-Hold-Token`: chuỗi `holdToken` HMAC định dạng `hld_v1.<base64url>` trả từ `POST /seat-holds`, bắt buộc cho **Guest** khi gọi `DELETE /seat-holds/:holdId` hoặc `POST /bookings` (`replaceHoldToken` truyền trong body `POST /seat-holds`). Guest giữ nguyên luồng Guest checkout cho hold đã tạo.
- **Quy ước lỗi sở hữu, phạm vi & Bảng mã `409 Conflict` chuẩn cho FE:**
  - IDOR / sai chủ sở hữu / sai `X-Hold-Token` trả **`404 Not Found`**; Staff ngoài `cluster` được gán trả **`403 Forbidden`**.
  - Mã đặt chỗ `bookingCode` sinh ngẫu nhiên tối thiểu `CBK` + 10 ký tự Base32 (≈ 50 bit entropy, vẫn gọn trong `varchar(16)`).
  - Các mã `409 Conflict` tách rạch ròi theo hành động FE: `SEAT_CONFLICT` (refetch sơ đồ ghế), `IDEMPOTENCY_CONFLICT` (sinh `Idempotency-Key` mới), `HOLD_EXPIRED` (chọn ghế lại), `HOLD_ALREADY_CONVERTED` (chuyển sang booking hiện có), `CANCELLATION_CUTOFF_PASSED` / `TICKET_ALREADY_CHECKED_IN` / `REFUND_IN_PROGRESS` / `REFUND_REJECTED`.

|   # | Method   | Path                                            | Quyền                           | UC liên quan |
| --: | -------- | ----------------------------------------------- | ------------------------------- | ------------ |
|   1 | `GET`    | `/api/v1/showtimes/:showtimeId/seats`           | Public                          | `UC-TV4-01A` |
|   2 | `POST`   | `/api/v1/showtimes/:showtimeId/seat-holds`      | Guest / Customer                | `UC-TV4-01B` |
|   3 | `DELETE` | `/api/v1/seat-holds/:holdId`                    | Chủ hold                        | `UC-TV4-01C` |
|   4 | `POST`   | `/api/v1/bookings`                              | Guest / Customer                | `UC-TV4-02A` |
|   5 | `GET`    | `/api/v1/bookings/:bookingCode`                 | Public (theo mã + che PII)      | `UC-TV4-03A` |
|   6 | `GET`    | `/api/v1/users/me/bookings`                     | Customer (`JWT`)                | `UC-TV4-03A` |
|   7 | `POST`   | `/api/v1/bookings/:bookingCode/cancel`          | Chủ booking / Guest (`email`)   | `UC-TV4-03C` |
|   8 | `POST`   | `/api/v1/bookings/:bookingCode/resend-email`    | Chủ booking / Guest (`email`)   | `UC-TV4-02C` |
|   9 | `GET`    | `/api/v1/tickets/:ticketCode`                   | Customer (`JWT`)                | `UC-TV4-03B` |
|  10 | `POST`   | `/api/v1/tickets/:ticketCode/access`            | Guest (`bookingCode` + `email`) | `UC-TV4-03B` |
|  11 | `GET`    | `/api/v1/staff/showtimes/:showtimeId/attendees` | Staff (`JWT` + cluster scope)   | `UC-TV4-04A` |
|  12 | `POST`   | `/api/v1/staff/check-ins`                       | Staff (`JWT` + cluster scope)   | `UC-TV4-04B` |

---

## 2. Chi tiết từng Endpoint & Mock JSON

### 2.1. `GET /api/v1/showtimes/:showtimeId/seats` — Sơ đồ ghế & trạng thái theo suất

- **Auth & Scope:** Public (`security: []`). Front-end khuyến nghị polling mỗi **4.000 ms** khi người dùng đang ở màn hình chọn ghế (có thể hỗ trợ `ETag` / `If-None-Match` trả `304 Not Modified` khi trạng thái ghế không đổi).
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
- **Headers:** `Idempotency-Key: <uuidv4>` (bắt buộc).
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

- **Lỗi khác:** `400` (param/JSON lỗi), `404` (`showtimeId`/`seatIds`/`replaceHoldId` không tồn tại hoặc sai `replaceHoldToken`), `429` (rate limit).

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
  - `acceptedTotalVnd`: `integer >= 0` — tổng tiền khách vừa xác nhận trên UI; server chỉ dùng để phát hiện giá thay đổi, không dùng làm nguồn tính tiền.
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
        "priceVnd": 115000
      },
      {
        "seatId": "01937640-4444-7000-8000-000000000103",
        "seatCode": "F06",
        "seatType": "VIP",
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

- **Giá thay đổi trước checkout:** Core lấy thời điểm tính giá từ server, tính lại giá ghế/combo và trả `409 PRICE_CHANGED` nếu khác `acceptedTotalVnd`. Không tạo booking/payment và không gia hạn hold; UI hiện tổng mới, yêu cầu khách xác nhận lại, sau đó gửi request mới với `Idempotency-Key` mới. Giá đã snapshot trong booking không đổi khi pricing rule cập nhật sau đó. TV2/TV4/TV5 phải review trường và mã lỗi này trước khi triển khai.

```json
{
  "error": {
    "code": "PRICE_CHANGED",
    "message": "Price has changed; please confirm the new total",
    "details": { "previousAcceptedTotalVnd": 295000, "currentTotalVnd": 305000 },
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

- **Lỗi:** `401 Unauthorized` (thiếu/sai JWT), `422` (`pageSize > 100` hoặc `sort` ngoài allowlist).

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

- **Response `202 Accepted` (Gọi TV5 refund bị timeout mạng — đơn giữ `refundStatus: "PENDING"`, client có thể bấm kiểm tra/retry sau 15–30s hoặc chờ sweeper):**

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

- **Lỗi mẫu `409 Conflict` (quá cutoff 2 giờ, đã check-in, đang `PENDING` < 15s, hoặc TV5 từ chối hoàn tiền):**

```json
{
  "error": {
    "code": "CANCELLATION_CUTOFF_PASSED",
    "message": "Bookings can only be cancelled at least 2 hours before showtime",
    "details": { "showtimeStartAt": "2026-11-29T13:00:00.000Z" },
    "requestId": "req_cancel_03"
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

- **Lỗi:** `404` (IDOR / sai email), `409` (đơn chưa `CONFIRMED`), `429` (rate limit).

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

- **Auth & Scope:** Staff (`Authorization: Bearer <JWT>`, kiểm tra rạp chứa suất chiếu thuộc `cluster` được gán cho Staff — sai cluster trả `403 Forbidden`).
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

- **Lỗi:** `401 Unauthorized`, `403 Forbidden` (ngoài cluster), `404 Not Found` (`showtimeId` không tồn tại).

---

### 2.11. `POST /api/v1/staff/check-ins` — Xác thực & Check-in vé QR

- **Auth & Scope:** Staff (`Authorization: Bearer <JWT>` + cluster scope).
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

- **Thứ tự kiểm tra & Mã lỗi chuẩn (`403` → `404` → `422` → `409`):**
  1. Sai/thiếu JWT → `401`; Staff ngoài cluster → `403 FORBIDDEN`.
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

## 3. Hợp đồng phụ thuộc cần TV1, TV2, TV3 xác nhận

| Provider                     | Dữ liệu / Middleware TV4 cần dùng                                        | Yêu cầu cụ thể                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TV1 (Auth/RBAC)**          | Middleware `authenticate`, `optionalAuth`, `authorize`, `scopeToCluster` | Chuẩn `req.user = { id, role, clusterIds }` và lỗi `401`/`403` thống nhất.                                                                                                                                        |
| **TV2 (Seat/Pricing/Combo)** | Bảng/Repository `seats`, `pricing_rules`, `combos`                       | Trường `seats.seat_group_id` (ghế đôi), `seats.status` (`ACTIVE`/`INACTIVE`), hàm/lookup tính giá ghế theo `room`/`cinema`/`format`/`seatType` (integer VND), và `combos.price_vnd` + `status`.                   |
| **TV3 (Showtime)**           | Bảng/Repository `showtimes`                                              | Trường `room_id`, `cinema_id`, `movie_id`, `start_at`, `end_at`, `format`, `status` (`on_sale`). Ràng buộc MVP: TV3 không hủy/xóa hoặc dời giờ suất chiếu đang có booking `CONFIRMED` hoặc `PENDING_PAYMENT`. |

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
