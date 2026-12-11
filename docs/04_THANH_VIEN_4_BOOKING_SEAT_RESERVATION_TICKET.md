# TV4 – TRƯƠNG LÊ VŨ HOÀNG – BOOKING, SEAT RESERVATION, E-TICKET & CHECK-IN

> **Vai trò:** phụ trách nghiệp vụ lõi của sản phẩm: xem trạng thái ghế theo suất chiếu, giữ ghế, tạo booking, guest checkout/customer checkout, vé điện tử, tra cứu, hủy và check-in.
>
> Đây là module có rủi ro nghiệp vụ và đồng thời cao. Quyết định nền về trạng thái, TTL, ghế đôi, hủy và refund đã chốt ở `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`; endpoint, DTO và bảng chuyển trạng thái chi tiết vẫn phải được TV4/TV5 viết và review trước khi code tích hợp.

## 1. Mục tiêu và phạm vi

Đảm bảo khách hàng có thể chọn ghế, giữ ghế, chọn combo, tạo booking, thanh toán và nhận vé; nhân viên có thể xác thực vé và check-in một lần duy nhất.

### Phạm vi sở hữu

- Trạng thái ghế theo từng suất chiếu.
- Seat availability API.
- Seat hold/reservation và hết hạn giữ ghế.
- Booking cho customer và guest.
- Tính tổng tiền phía server và snapshot giá.
- Tích hợp luồng Payment Service của TV5.
- Ticket/QR code token, tra cứu, hủy theo policy.
- Danh sách khách theo suất chiếu và check-in.
- Front-end chọn ghế, chọn combo, xác nhận, vé điện tử, tra cứu, check-in.
- Context + `useReducer` cho draft luồng booking theo `08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`; trạng thái ghế, giá và booking thật luôn refetch/xác minh từ Core API.
- Kiểm thử concurrency, transaction, idempotency và các luồng nghiệp vụ.

### Không sở hữu

- Sơ đồ ghế vật lý/loại ghế: TV2.
- Phim/suất chiếu và thông tin lịch chiếu: TV3.
- Authentication/RBAC middleware: TV1.
- Payment database/gateway simulation/webhook implementation: TV5.
- Notification Service gửi email: TV5.
- Trang kết quả payment: TV5 sở hữu UI; TV4 cung cấp booking status/DTO và trang vé, không xác nhận vé từ browser redirect.

## 2. Công việc chi tiết

### 2.1. Thiết kế trạng thái và quy tắc nghiệp vụ

Cần thống nhất hai lớp dữ liệu:

1. **Ghế vật lý:** TV2 quản lý trong `rooms`/`seats` – mã ghế, loại ghế, vị trí, trạng thái có hoạt động hay không.
2. **Ghế theo suất chiếu:** TV4 quản lý – ghế đó đang trống, được giữ tạm thời hay đã đặt ở một suất chiếu cụ thể.

Trạng thái ghế theo quyết định nền (DTO và chuyển trạng thái chi tiết ở contract):

- `AVAILABLE`: có thể giữ.
- `HELD`: đang được giữ tạm thời, có thời hạn.
- `BOOKED`: đã được xác nhận sau thanh toán.
- `BLOCKED`: không bán cho suất chiếu đó nếu nghiệp vụ cần.

Trạng thái booking đã chốt:

- `PENDING_PAYMENT`.
- `CONFIRMED`.
- `PAYMENT_FAILED`.
- `EXPIRED`.
- `CANCELLED`.

Trạng thái ticket đã chốt:

- `VALID`.
- `CHECKED_IN`.
- `CANCELLED`.

Tên trạng thái nền đã chốt trong `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`; TV4/TV5 phải mô tả bảng chuyển trạng thái và DTO chi tiết trong contract, không để Front-end và Back-end tự đặt tên khác nhau.

### 2.2. Seat availability và giữ ghế

- API lấy sơ đồ ghế vật lý từ TV2 kết hợp trạng thái ghế theo suất chiếu của TV4.
- Khi khách chọn ghế, server kiểm tra ghế có thuộc room của showtime không.
- Kiểm tra ghế có active và có thể bán.
- Giữ ghế **7 phút** từ khi Core xác nhận hold; retry cùng idempotency key không gia hạn. Hết hạn phải lấy lại giá/trạng thái ghế trước checkout.
- Một request giữ nhiều ghế phải có tính nguyên tử: hoặc giữ đủ tất cả ghế được yêu cầu, hoặc không giữ ghế nào.
- Xử lý hai khách cùng giữ một ghế; chỉ một request được thành công.
- Khi hết hạn, ghế được giải phóng hoặc được coi là có thể giữ lại bằng thao tác nguyên tử.
- Không dựa vào trạng thái hiển thị ở trình duyệt để quyết định ghế còn trống.
- Dùng polling định kỳ để cập nhật trạng thái ghế trong MVP; WebSocket là tính năng mở rộng theo đề. Polling 5 giây khi đang chọn ghế và tab hiển thị, refetch sau hold/release.

### 2.3. Booking và checkout

- Customer checkout: lấy user từ Access Token, dùng hồ sơ đã xác thực.
- Guest checkout: không yêu cầu tài khoản; bắt buộc thông tin liên hệ cần thiết để gửi vé.
- Nhận showtime ID, seat IDs, combo IDs và thông tin liên hệ.
- Server truy vấn giá ghế từ dữ liệu do TV2 quản lý và combo hiện hành; không tin giá client gửi lên.
- Tính subtotal, discount nếu có, total; lưu snapshot giá/chi tiết tại thời điểm đặt.
- Tạo booking `PENDING_PAYMENT` và giữ ghế trong cùng transaction phù hợp.
- Tạo payment request sang TV5; dùng idempotency key cho thao tác có thể retry.
- Nhận kết quả payment đã được xác thực từ luồng server-to-server; không tin callback từ browser.
- Payment thành công: xác nhận booking, cập nhật ghế `BOOKED`, phát hành ticket.
- Payment thất bại/hết hạn: đánh dấu trạng thái tương ứng và giải phóng ghế.
- Xử lý webhook đến trễ, đến lặp hoặc không theo thứ tự; mọi cập nhật phải idempotent.

### 2.4. Vé điện tử, tra cứu và hủy

- Sinh mã đặt chỗ duy nhất.
- Tạo ticket cho từng ghế hoặc theo cấu trúc ticket đã thống nhất.
- Sinh QR token không chứa thông tin cá nhân nhạy cảm; token cần khó đoán và có thể xác minh phía server.
- Lưu trạng thái vé; không chỉ dựa vào nội dung QR phía client.
- API tra cứu bằng mã đặt chỗ; giới hạn rate, che bớt dữ liệu cá nhân.
- Hủy trước giờ chiếu **2 tiếng**; booking đã thanh toán được hoàn tiền giả lập toàn phần. Chỉ chuyển `CANCELLED`, hủy vé và mở lại ghế sau khi Payment xác nhận refund; nếu refund lỗi, giữ `CONFIRMED` để retry idempotent. Ghi chính sách này trong báo cáo.
- Khi hủy, đồng bộ trạng thái booking/ticket/seat/payment theo policy; không để ghế ở trạng thái sai.
- Gọi Notification Service để gửi email vé/QR sau khi booking xác nhận.

### 2.5. Staff check-in

- Staff chỉ xem suất chiếu ở các cinema thuộc cluster được gán.
- Lấy danh sách khách/vé theo suất chiếu.
- API xác minh QR/token ở server.
- Kiểm tra ticket hợp lệ, đúng suất chiếu, chưa hủy và chưa check-in.
- Check-in phải là thao tác atomic; hai lần quét đồng thời chỉ một lần thành công.
- Ghi nhận thời điểm check-in và nhân viên thực hiện.
- Trả thông báo rõ: hợp lệ, đã sử dụng, không hợp lệ, sai suất chiếu, đã hủy.

### 2.6. Front-end

- Trang chọn suất chiếu (dùng dữ liệu TV3).
- SeatMap: màu/trạng thái rõ cho AVAILABLE, HELD, BOOKED, BLOCKED.
- Cập nhật trạng thái khi đang chọn bằng polling; xử lý ghế bị chiếm hoặc hold hết hạn theo phản hồi server.
- Chọn combo.
- Trang xác nhận thông tin và giá cuối cùng.
- Trang kết quả thanh toán/đặt vé.
- Trang vé điện tử và QR.
- Trang tra cứu booking bằng mã đặt chỗ.
- Trang lịch sử booking cho customer.
- Giao diện staff scan/nhập mã QR và xem kết quả check-in.
- Không hiển thị giá cuối cùng dựa trên dữ liệu client nếu chưa được server xác nhận.

## 3. Thiết kế dữ liệu đề xuất

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `showtime_seats` | Trạng thái ghế theo suất chiếu | `id`, `showtime_id`, `seat_id`, `status`, `held_by_session`, `hold_expires_at`, `booking_id`, `updated_at` |
| `seat_holds` | Lịch sử/phiên giữ ghế nếu cần | `id`, `showtime_id`, `session_key_hash`, `expires_at`, `status` |
| `bookings` | Đơn đặt vé | `id`, `booking_code`, `user_id` nullable, `guest_name`, `guest_email`, `guest_phone`, `showtime_id`, `status`, `subtotal_vnd`, `total_vnd`, `expires_at`, `created_at` |
| `booking_seats` | Ghế và snapshot giá | `id`, `booking_id`, `seat_id`, `seat_code_snapshot`, `seat_type_snapshot`, `price_vnd` |
| `booking_combos` | Combo trong booking | `id`, `booking_id`, `combo_id`, `name_snapshot`, `quantity`, `unit_price_vnd` |
| `tickets` | Vé điện tử | `id`, `booking_id`, `booking_seat_id`, `ticket_code`, `qr_token_hash`, `status`, `checked_in_at`, `checked_in_by` |
| `booking_events` | Lịch sử chuyển trạng thái/audit theo quyết định Giai đoạn 1 | `id`, `booking_id`, `event_type`, `payload`, `created_at` |

### Constraint và index quan trọng

- Unique `(showtime_id, seat_id)` trong `showtime_seats`.
- Unique `booking_code`.
- Unique `ticket_code` và QR token hash theo thiết kế.
- Index `showtime_id`, `booking_id`, `status`, `hold_expires_at`, `created_at`.
- Không cho cùng ghế thuộc hai booking CONFIRMED trong cùng showtime.
- `total_vnd` và các trường giá là số nguyên.
- Không lưu card data hoặc dữ liệu thanh toán nhạy cảm.

## 4. Xử lý concurrency/transaction – phần bắt buộc phải hiểu

### 4.1. Nguyên tắc

- Chỉ server/database mới quyết định trạng thái ghế.
- Một nhóm ghế được giữ trong một transaction; nếu một ghế không thể giữ thì rollback cả nhóm.
- Sử dụng row-level lock (`SELECT ... FOR UPDATE`) hoặc atomic conditional update phù hợp với thiết kế.
- Kết hợp unique constraint để database là lớp bảo vệ cuối cùng.
- Không gọi dịch vụ thanh toán trong khi giữ transaction database mở quá lâu. Tạo booking/hold trước, commit, rồi gọi Payment Service; xử lý kết quả sau bằng API/webhook có xác thực.
- Mọi callback/webhook phải có idempotency để không xác nhận booking hai lần.

### 4.2. Pseudoflow giữ ghế

1. Validate showtime, seat IDs, session/customer.
2. Mở transaction Core DB.
3. Lock các record ghế theo thứ tự ID ổn định để giảm deadlock.
4. Kiểm tra ghế thuộc room của showtime và đang active.
5. Kiểm tra trạng thái: AVAILABLE hoặc HELD đã hết hạn.
6. Cập nhật tất cả ghế sang HELD, gán hold expiry.
7. Nếu số ghế cập nhật không bằng số ghế yêu cầu → rollback và trả 409.
8. Commit.
9. Trả hold ID/expiry cho client.

### 4.3. Pseudoflow xác nhận booking

1. Nhận kết quả payment qua kênh server-to-server đã xác thực.
2. Kiểm tra payment event chưa được xử lý.
3. Mở transaction.
4. Lock booking và showtime_seats liên quan.
5. Nếu booking còn PENDING_PAYMENT và hold còn hợp lệ, cập nhật booking CONFIRMED, ghế BOOKED, tạo ticket.
6. Ghi event đã xử lý.
7. Commit.
8. Gửi yêu cầu Notification Service sau commit; nếu gửi email lỗi, retry riêng, không rollback vé đã thanh toán.

### 4.4. Pseudoflow check-in

1. Staff gửi QR token.
2. Server xác thực staff và cluster scope của cinema chứa suất chiếu.
3. Tìm ticket theo hash/token đã xác minh.
4. Kiểm tra showtime/cinema, trạng thái VALID, chưa check-in.
5. Dùng conditional update hoặc transaction để đổi VALID → CHECKED_IN.
6. Chỉ request cập nhật thành công đầu tiên được trả kết quả thành công; request sau trả trạng thái đã sử dụng.

## 5. API đề xuất

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `GET` | `/showtimes/:showtimeId/seats` | Sơ đồ ghế + trạng thái theo suất | Public |
| `POST` | `/showtimes/:showtimeId/seat-holds` | Giữ nhiều ghế | Guest/Customer |
| `DELETE` | `/seat-holds/:holdId` | Giải phóng hold | Chủ hold/authorized |
| `POST` | `/bookings` | Tạo booking từ hold | Guest/Customer |
| `GET` | `/bookings/:bookingCode` | Tra cứu booking | Theo mã + verification policy |
| `GET` | `/users/me/bookings` | Lịch sử booking | Customer |
| `POST` | `/bookings/:bookingCode/cancel` | Hủy booking | Chủ booking/Guest verification |
| `POST` | `/internal/payment-events` | Nhận kết quả thanh toán nội bộ | Service authentication |
| `GET` | `/tickets/:ticketCode` | Chi tiết vé | Theo policy |
| `GET` | `/staff/showtimes/:showtimeId/attendees` | Danh sách khách | Staff trong scope |
| `POST` | `/staff/check-ins` | Check-in bằng QR/token | Staff trong scope |

Tên endpoint, body và response cần chốt trong API contract chung.

## 6. Kiểm thử bắt buộc và đề xuất

- Lấy sơ đồ ghế đúng suất chiếu.
- Ghế không thuộc phòng của suất chiếu bị từ chối.
- Giữ một ghế còn trống thành công.
- Giữ ghế đã BOOKED bị 409.
- Hai request đồng thời cùng giữ một ghế: chỉ một thành công.
- Giữ nhiều ghế: một ghế xung đột thì rollback toàn bộ.
- Hold hết hạn có thể được giữ lại.
- Hold chưa hết hạn không bị khách khác chiếm.
- Guest checkout thành công.
- Customer checkout thành công.
- Giá client bị sửa không ảnh hưởng giá server tính.
- Thanh toán thành công xác nhận booking đúng một lần.
- Webhook/payment event lặp không tạo ticket trùng.
- Thanh toán thất bại giải phóng ghế.
- Booking hết hạn giải phóng ghế.
- Hủy booking tuân theo cancellation policy.
- QR hợp lệ check-in thành công.
- QR đã dùng không thể check-in lần hai.
- Staff thuộc cluster A không check-in vé của cinema thuộc cluster B.
- Tra cứu không làm lộ dữ liệu cá nhân quá mức.

Ngoài ra:

- Unit test mỗi module ≥ 8 trường hợp.
- Integration test endpoint chính có ca thành công và lỗi.
- Playwright chạy các luồng đặt vé và check-in trên Docker Compose.
- Đo API trạng thái ghế theo mục hiệu năng; mục tiêu dưới 100 ms với dữ liệu mẫu.

## 7. Cấu trúc thư mục đề xuất

```text
services/core-service/src/modules/
├── seat-reservations/
│   ├── seat-reservations.routes.js
│   ├── seat-reservations.controller.js
│   ├── seat-reservations.service.js
│   ├── seat-reservations.repository.js
│   ├── seat-reservations.schema.js
│   ├── hold-expiration.js
│   └── seat-reservations.test.js
├── bookings/
│   ├── bookings.routes.js
│   ├── bookings.controller.js
│   ├── bookings.service.js
│   ├── bookings.repository.js
│   ├── bookings.schema.js
│   └── bookings.test.js
├── tickets/
│   ├── tickets.routes.js
│   ├── tickets.controller.js
│   ├── tickets.service.js
│   ├── tickets.repository.js
│   ├── qr-token.js
│   └── tickets.test.js
└── check-ins/
    ├── check-ins.routes.js
    ├── check-ins.controller.js
    ├── check-ins.service.js
    ├── check-ins.repository.js
    └── check-ins.test.js

apps/web/src/features/
├── booking/
│   ├── api/
│   ├── components/
│   │   ├── SeatMap/
│   │   ├── SeatLegend/
│   │   └── BookingSummary/
│   ├── hooks/
│   ├── pages/
│   └── schemas/
├── tickets/
├── booking-lookup/
└── staff-check-in/
```

## 8. Kết quả cần bàn giao

- API trạng thái ghế và giữ ghế an toàn trước concurrency.
- Booking cho guest và customer.
- Tích hợp thanh toán giả lập với TV5.
- Vé điện tử có QR, email được gửi qua TV5.
- Tra cứu/hủy vé theo policy.
- Staff check-in có chống sử dụng vé nhiều lần.
- Giao diện hoàn chỉnh cho luồng đặt vé và check-in.
- Migration/seed, OpenAPI, test, README.
- Báo cáo test concurrency và các trường hợp 409.

## 9. Tài liệu tham khảo

- PostgreSQL 17: https://www.postgresql.org/docs/17/
- PostgreSQL Transactions: https://www.postgresql.org/docs/17/tutorial-transactions.html
- PostgreSQL Explicit Locking: https://www.postgresql.org/docs/17/explicit-locking.html
- PostgreSQL Constraints: https://www.postgresql.org/docs/17/ddl-constraints.html
- Knex Transactions: https://knexjs.org/guide/transactions.html
- Express 5: https://expressjs.com/en/5x/api.html
- Zod: https://zod.dev/
- Playwright: https://playwright.dev/docs/intro
- React Testing Library: https://testing-library.com/docs/react-testing-library/intro/
- OWASP Transaction Authorization Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html

## 10. Checklist hoàn thành

- [ ] Chốt trạng thái booking/seat/ticket với cả nhóm.
- [ ] Chốt hợp đồng tích hợp Payment với TV5.
- [ ] Chốt API showtime/room/seat với TV2 và TV3.
- [ ] Transaction giữ ghế hoạt động.
- [ ] Có test race condition.
- [ ] Booking guest và customer hoạt động.
- [ ] Payment event idempotent.
- [ ] QR không thể check-in hai lần.
- [ ] Hủy vé theo policy rõ ràng.
- [ ] Có E2E test trên Docker Compose.
- [ ] OpenAPI, README, báo cáo được cập nhật.
- [ ] PR được review và CI xanh.

## Đầu ra Giai đoạn 1 trước khi code tích hợp

- **User stories/use cases:** customer/guest chọn ghế–combo–thanh toán–nhận vé, guest tra cứu/hủy, staff check-in; có ca hai khách giữ cùng ghế, hold hết hạn, callback lặp/trễ, refund lỗi và QR đã dùng.
- **ERD:** showtime seat state/hold, booking, booking items, tickets, event/audit; PK/FK/unique/index tới ghế TV2, suất TV3 và user TV1.
- **Contract:** seat availability/hold, booking status, guest lookup/cancel, ticket/check-in; cùng TV5 viết bảng chuyển trạng thái, request payment, event HMAC, idempotency và notification payload; có OpenAPI success/error.
- **Mock data:** JSON ghế AVAILABLE/HELD/BOOKED/BLOCKED, booking PENDING_PAYMENT/CONFIRMED/EXPIRED, vé QR không chứa PII, lỗi 409 và event payment success/failure/lặp.
- **Review:** TV2 xác nhận ghế/giá/combo; TV3 xác nhận suất; TV5 xác nhận payment/notification/reports event; TV1 xác nhận auth/scope và hỗ trợ review race condition. TV4 vẫn là owner nghiệp vụ.

Trước khi demo/bảo vệ, đối chiếu phần TV4 trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; lưu PR, test race/idempotency/E2E, sơ đồ Flux và số đo thực tế để trả lời.

### Bàn giao kỹ thuật từ TV1 (Proposed, cần TV4 review)

- **Owner/bảng:** `showtime_seats`, `seat_holds`, `seat_hold_items`, `bookings`, `booking_seats`, `booking_combos`, `tickets`, `booking_events`, `payment_webhook_events`, `idempotency_keys`; xem [ERD tổng](database/system-erd-and-order.md). Migration sau TV1 user, TV2 seat/combo, TV3 showtime; FK ngược nullable trên showtime_seats thêm sau bảng holds/bookings.
- **API cung cấp/tiêu thụ:** 12 public/staff route + webhook ở [registry](api-contracts/endpoint-registry.md). Tiêu thụ TV2 price/physical seat, TV3 showtime `startAt/endAt`, TV5 payment/refund/notification và [Auth middleware TV1](api-contracts/tv1-auth-api.md). Customer ownership dùng `requireOwner`; Guest dùng proof riêng; staff dùng `scopeToCinema(...,{outsideScopeStatus:403})` theo contract TV4, kiểm cluster từ showtime/ticket trong DB.
- **Có thể bắt đầu:** seat map/hold nguyên tử, test hai khách giữ cùng ghế và TTL bằng mock TV2/TV3. Checkout/payment, refund và email cần TV2/TV3/TV5 review contract; TV1 hỗ trợ khóa transaction/scope, không nhận ownership nghiệp vụ. UI checkout dùng Context+useReducer chỉ cho draft, server là nguồn giá/ghế.
- **Acceptance/test:** price change 409 trước payment, hold retry không gia hạn, webhook trễ/lặp không cấp vé hai lần, refund lỗi giữ ghế/vé, check-in CAS một lần, QR không PII, auth/IDOR/cluster tests và E2E qua service boundary.

### Bàn giao quản lý đặt chỗ vận hành (M04, TV1 đã chốt; chờ review contract)

TV4 sở hữu API/UI danh sách và chi tiết booking. Admin đọc toàn hệ thống và có thể yêu cầu hủy theo policy chung. Manager chỉ đọc trong cụm được gán. TV1 review Auth/RBAC/scope và TV5 review refund. Xem [UC-TV4-06](requirements/tv4-booking-use-cases.md), [API Draft](api-contracts/tv4-booking-api.md) và task T4-05 trong [backlog](implementation-backlog.md).
