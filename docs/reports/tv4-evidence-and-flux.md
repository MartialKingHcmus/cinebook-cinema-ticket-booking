# TV4 — Bằng chứng Bảo vệ Đồ án & Kiến trúc Luồng Dữ liệu Flux

- **Owner:** TV4 — Trần Lê Vũ Hoàng
- **Baseline nhánh `develop`:** `e0ff540`
- **Tài liệu đối chiếu:** `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`, `docs/04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`
- **Mục tiêu:** Tập hợp sơ đồ Flux thực tế của luồng đặt vé TV4, bảng phân loại quản lý state theo `docs/08`, sổ cái PR đã merge/đang mở và danh mục kiểm chứng bảo mật/concurrency để phục vụ bảo vệ đồ án.

---

## 1. Kiến trúc Flux / Unidirectional Data Flow của phân hệ Đặt vé (`apps/web/src/features/booking/`)

Toàn bộ state tạm thời của luồng giữ ghế → checkout nằm **thuần trong bộ nhớ React** (`BookingProvider` dùng `useReducer` — tuyệt đối không lưu `holdToken`, `accessToken` hay `selectedSeatIds` vào `localStorage`/`sessionStorage`).

```mermaid
flowchart TD
    UI["SeatMapPage / CheckoutPage"] -->|"dispatch(action)"| REDUCER["bookingReducer (booking-context.js)"]
    REDUCER -->|"nextState"| CTX["BookingContext.Provider (in-memory)"]
    CTX -->|"useBooking()"| UI
    UI -->|"useQuery / useMutation"| TQ["TanStack Query (Server State)"]
    TQ -->|"GET /seats, POST /seat-holds, POST /bookings"| API["Core Service API (Server-Authoritative)"]
    API -->|"ETag/304, 409 PRICE_CHANGED, Hold DTO"| TQ
    TQ -->|"HOLD_CREATED / HOLD_CLEARED / invalidateQueries"| REDUCER
    URL["URL Params (:showtimeId, ?page, ?status)"] -->|"useParams / useSearchParams"| UI
```

### Các action thực tế trong `bookingReducer` (`apps/web/src/features/booking/booking-context.js`)

| Action type           | Tác động lên state                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `INIT_SHOWTIME`       | Reset về `initialState` khi chuyển sang suất chiếu khác (`state.showtimeId !== action.showtimeId`)      |
| `SET_SELECTED_SEATS`  | Cập nhật `selectedSeatIds`, xóa `holdIdempotencyKey` và `holdRequestFingerprint`, tùy chọn ghi `notice` |
| `HOLD_CREATED`        | Lưu `activeHold`, đồng bộ `selectedSeatIds`, reset cả hold và checkout idempotency keys                 |
| `HOLD_CLEARED`        | Xóa `activeHold` và `comboQuantities`, giữ/bỏ `selectedSeatIds` tùy `keepSelection`, reset toàn bộ keys |
| `SET_COMBO_QUANTITY`  | Cập nhật số lượng combo (xóa key nếu `<= 0`), reset `checkoutIdempotencyKey`                            |
| `ENSURE_HOLD_KEY`     | Tạo hoặc tái sử dụng UUIDv4 `Idempotency-Key` theo `holdRequestFingerprint`                             |
| `ROTATE_HOLD_KEY`     | Hủy key cũ khi đổi ý định thao tác giữ ghế                                                              |
| `ENSURE_CHECKOUT_KEY` | Tạo hoặc tái sử dụng UUIDv4 `Idempotency-Key` theo `checkoutRequestFingerprint`                         |
| `ROTATE_CHECKOUT_KEY` | Hủy key cũ khi cần retry checkout mới (ví dụ sau khi người dùng xác nhận giá mới `409 PRICE_CHANGED`)   |
| `SET_NOTICE`          | Hiển thị thông báo ngữ cảnh (hết hạn giữ ghế, ghế chuyển sang `BLOCKED`, v.v.)                          |
| `RESET`               | Đưa toàn bộ booking context về `initialState`                                                           |

### Ma trận phân loại State theo `docs/08`

| Loại state                 | Công cụ sử dụng                             | Ví dụ cụ thể trong TV4                                                                                                 |
| -------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Server State**           | TanStack Query (`useQuery` / `useMutation`) | `bookingQueryKeys.showtimeSeats(showtimeId)`, `bookingQueryKeys.activeCombos()`, `bookingLookupQueryKeys.detail(code)` |
| **Cross-component State**  | React Context + `useReducer`                | `BookingProvider` (`activeHold`, `selectedSeatIds`, `comboQuantities`, `hold/checkoutIdempotencyKey`)                  |
| **Shareable Filter / Nav** | React Router URL Params / Query             | `:showtimeId`, `:bookingCode`, `:ticketCode`, `?page`, `?status` trên `MyBookingsPage` / `ManagerBookingsPage`         |
| **Local UI State**         | `useState` cục bộ                           | Trạng thái mở `<Dialog>` góc nhìn 3D (`SeatPovPreview`), góc nhìn hover ghế, hộp thoại xác nhận hủy/check-in           |

---

## 2. Sổ cái Pull Request thuộc phạm vi TV4

| PR  | Nhánh / Nội dung                                                                      | Trạng thái trên `develop` (`e0ff540`) | Ghi chú chính                                                               |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| #23 | Seat Reservations API (`GET /seats`, `POST /seat-holds`, `DELETE /holds`)             | **Merged**                            | Guest bootstrap vs ETag/304, atomic `COUPLE`, advisory locks, 7m hold TTL   |
| #38 | Bookings Checkout, Pricing, Webhook HMAC, Refund & Sweeper (`T4-02/03`)               | **Merged**                            | Server-authoritative pricing, `409 PRICE_CHANGED`, immutable email snapshot |
| #37 | Booking Lookup, Customer History, Ticket QR & Staff Check-in (`T4-04`)                | **Merged**                            | Masking PII, cluster scope, `checkInTicketAtomically`                       |
| #39 | Manager Scoped Queries & Admin Operational Cancel (`T4-05`)                           | **Merged**                            | `REPEATABLE READ READ ONLY`, shared `refundService`                         |
| #61 | Frontend SeatMap, 3D POV Preview & Checkout (`booking/`)                              | **Merged** (`39d85a0`)                | Shared UI v1.0, `<Dialog>` POV, `CURRENT_HOLD`/`BLOCKED`, refresh reconcile |
| #62 | Frontend Booking Lookup (`booking-lookup/`)                                           | **Merged** (`3e0230c`)                | Tra cứu công khai, guest access, cancel flow                                |
| #63 | Frontend Customer History & Ticket Detail (`tickets/`)                                | **Merged** (`96e5df7`)                | Token `--ticket-*` / `--qr-*`, phân trang URL                               |
| #64 | Frontend Staff Check-in & Attendees (`staff-check-in/`)                               | **Merged** (`5f81d16`)                | Cluster scope, xác nhận check-in qua `ConfirmDialog`                        |
| #65 | Frontend Manager & Admin Bookings (`admin-bookings/`)                                 | **Merged** (`727bd27`)                | Lọc vận hành, operational cancel, responsive table                          |
| #78 | Seed `showtime_seats` cho 6 suất demo `on_sale` (`feat/tv4-showtime-seats-demo-seed`) | **Open** (chờ duyệt merge)            | Idempotent seed, không ghi đè ghế đã giữ/đặt (`3/3 CI PASS`)                |

---

## 3. Danh sách kiểm chứng Bảo mật, Concurrency & Độ tin cậy

- **Chống đặt trùng / race giữ ghế:** Thứ tự khóa thống nhất `movies (FOR SHARE) → rooms (FOR SHARE) → showtimes (FOR SHARE) → showtime_seats (FOR UPDATE, sorted) → seat_holds (FOR UPDATE) → bookings (FOR UPDATE)`, kết hợp PostgreSQL advisory locks cho quota giữ ghế của guest/customer và `uq_seat_holds_user_showtime_active`.
- **Chống double check-in:** `checkInTicketAtomically` khóa và chuyển trạng thái nguyên tử trên `tickets` (`CHECKED_IN`), trả `409 TICKET_ALREADY_USED` kèm metadata lần check-in trước.
- **Tính giá server-authoritative:** Checkout đọc lại giá ghế (gồm `COUPLE`) và combo từ TV2; lệch tổng so với `acceptedTotalVnd` trả `409 PRICE_CHANGED`; tổng `<= 0` trả `422 CHECKOUT_TOTAL_ZERO`.
- **Bảo vệ PII & Bí mật:** Không lưu access token hoặc hold token trong persistent storage; không lưu raw QR token trong DB (chỉ lưu `qr_token_hash` SHA-256); immutable snapshot `BOOKING_TICKETS_EMAIL_SNAPSHOT` không chứa raw QR và không expose qua API DTO/log; mask PII trên API tra cứu công khai.
- **Fail-closed RBAC & S2S:** Header `Authorization` không xác thực trả `401`; Manager/Staff truy cập ngoài cụm rạp trả `404`/`403`; Webhook yêu cầu raw JSON body + chữ ký HMAC hợp lệ trong cửa sổ `±300s`; `bookings` router & cờ S2S `M065-D09-01`/`M065-PAY-01` giữ cô lập fail-closed trong `runtime-assembly.js` cho tới khi TV4/TV5 đóng các gate liên quan.

---

## 4. Ranh giới trạng thái kiểm chứng (Verified vs Pending)

### Đã xác minh trên `develop`

- Các unit/route/component tests thuộc TV4 trong `services/core-service/tests/`: `seat-reservations.{domain,tokens,api,db}.test.js`, `bookings.{domain,api,db}.test.js`, `tv4-booking-db.test.js`, `booking-tickets.{domain,api,db}.test.js`, `admin-bookings.{domain,api,db}.test.js` (và `tv4-showtime-seats-seed.db.test.js` tại PR #78 đang mở).
- **Benchmark `DB-PERF-01` trên PostgreSQL 17.12:** Đã xác minh tại PR #82 (head commit `c93d4d4`, CI run [#51962219191](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/51962219191), job `checks` `160657832582`): `tv4-performance-benchmark.db.test.js` đạt **5/5 PASS** (`Q1_seat_map = 0.206 ms < 100 ms`, cả 8 candidate indexes được PG 17.12 planner sử dụng thay cho `Seq Scan` trên `Q2`–`Q9`, rollback `34 → 26` PASS; full workspace 118/118 files & 1,116/1,116 tests PASS).
- Các Vitest suites frontend TV4 trong `apps/web/src/features/`: `BookingFlow.test.jsx`, `BookingLookupPage.test.jsx`, `TicketsPages.test.jsx`, `StaffCheckInPages.test.jsx`, `AdminBookingsPages.test.jsx`.

### Chưa hoàn tất / Chờ bước tích hợp cuối

- **Full-stack E2E & Video demo toàn luồng:** Chờ TV1 hoàn tất mounting route & TV5 hoàn tất HTTP S2S routers (`/internal/payments`, `/internal/notifications`) cùng quyết định `M065-D09-01` / `M065-PAY-01`.
- **GOV-D06 PII retention routine:** Đang tắt theo quyết định governance cho tới khi TV1/TV4/TV5 triển khai tại PR governance riêng.
