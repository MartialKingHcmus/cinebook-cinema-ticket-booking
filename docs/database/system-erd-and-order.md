# Database Design Baseline v1 — ERD tổng và thứ tự migration

**TV1 Võ Minh Khoa chọn baseline v1 ngày 11/12/2026.** Owner/consumer review và formal approval GitHub còn chờ. Các bảng dưới đây là thiết kế triển khai, trạng thái schema đã triển khai phải theo migration thực tế từng nhánh. Chưa chạy migration hoặc kiểm thử PostgreSQL cho baseline này.

Ownership trong ERD là trách nhiệm thiết kế và migration. Vai trò sở hữu object PostgreSQL, matrix 37 bảng và cách áp migration trên shared database theo [chính sách quản trị database và AI](database-governance-and-security.md).

## 1. Ranh giới và ownership

| Database         | Owner                  | Bảng thuộc owner                                                                                                                                                            | Từ điển và DDL thiết kế                                     |
| ---------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Core (30)        | TV1 Võ Minh Khoa       | `users`, `roles`, `user_roles`, `user_cluster_assignments`, `refresh_token_families`, `refresh_tokens`, `email_verification_tokens`, `password_reset_tokens`                | [TV1 Auth](tv1-auth-erd.md)                                 |
| Core (30)        | TV2 Bùi Nhật Bảo       | `cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`, `combo_items`                                                                      | [TV2 Catalog/Pricing](tv2-erd.md)                           |
| Core (30)        | TV3 Lê Hoàng Nam       | `movies`, `genres`, `movie_genres`, `showtimes`                                                                                                                             | [TV3 Movies/Showtimes](tv3-erd.md)                          |
| Core (30)        | TV4 Trương Lê Vũ Hoàng | `showtime_seats`, `seat_holds`, `seat_hold_items`, `bookings`, `booking_seats`, `booking_combos`, `tickets`, `booking_events`, `payment_webhook_events`, `idempotency_keys` | [TV4 Booking/Ticket](tv4-booking-erd.md)                    |
| Payment (4)      | TV5 Huỳnh Vĩnh An      | `payment_transactions`, `payment_events`, `webhook_deliveries`, `payment_refunds`                                                                                           | [TV5 Payment/Notification](tv5-payment-notification-erd.md) |
| Notification (3) | TV5 Huỳnh Vĩnh An      | `notification_templates`, `notification_messages`, `notification_attempts`                                                                                                  | [TV5 Payment/Notification](tv5-payment-notification-erd.md) |

Reports của TV5 đọc dữ liệu theo contract Core và Payment; baseline không tạo bảng Reports. Cột bắt buộc dùng NOT NULL, không có DB default khi từ điển không nêu. Cột nullable mặc định NULL nếu từ điển không ghi khác. UUID do service/seed cấp trừ các cột có DB default được nêu rõ. Mặc định FK trong cả ba DB là **ON UPDATE NO ACTION, ON DELETE RESTRICT**, ID không đổi. Ngoại lệ DELETE gồm `refresh_tokens.replaced_by_id` SET NULL, `combo_items.combo_id` và FK ghép từ `seat_hold_items` đến `seat_holds` CASCADE. UUID/reference dùng xuyên service chỉ là dữ liệu. Enum và CHECK theo từ điển module.

## 2. Sơ đồ theo database

### Core DB

```mermaid
erDiagram
    users {
        uuid id PK
    }
    roles {
        uuid id PK
    }
    user_roles {
        uuid user_id PK,FK
        uuid role_id PK,FK
    }
    user_cluster_assignments {
        uuid id PK
        uuid user_id FK
        uuid cluster_id FK
    }
    refresh_token_families {
        uuid id PK
        uuid user_id FK
    }
    refresh_tokens {
        uuid id PK
        uuid family_id FK
        uuid replaced_by_id FK
    }
    email_verification_tokens {
        uuid id PK
        uuid user_id FK
    }
    password_reset_tokens {
        uuid id PK
        uuid user_id FK
    }
    cinema_clusters {
        uuid id PK
    }
    cinemas {
        uuid id PK
        uuid cluster_id FK
    }
    rooms {
        uuid id PK
        uuid cinema_id FK
    }
    seat_types {
        uuid id PK
    }
    seats {
        uuid id PK
        uuid room_id FK
        uuid seat_type_id FK
    }
    pricing_rules {
        uuid id PK
        uuid seat_type_id FK
        uuid scope_id
    }
    combos {
        uuid id PK
    }
    combo_items {
        uuid id PK
        uuid combo_id FK
    }
    movies {
        uuid id PK
    }
    genres {
        uuid id PK
    }
    movie_genres {
        uuid movie_id PK,FK
        uuid genre_id PK,FK
    }
    showtimes {
        uuid id PK
        uuid movie_id FK
        uuid room_id FK
        uuid cinema_id FK
        uuid created_by FK
    }
    showtime_seats {
        uuid id PK
        uuid showtime_id FK
        uuid seat_id FK
        uuid current_hold_id FK
        uuid current_booking_id FK
    }
    seat_holds {
        uuid id PK
        uuid showtime_id FK
        uuid user_id FK
    }
    seat_hold_items {
        uuid id PK
        uuid hold_id FK
        uuid showtime_id FK
        uuid seat_id FK
    }
    bookings {
        uuid id PK
        uuid hold_id FK
        uuid showtime_id FK
        uuid user_id FK
        uuid payment_id
    }
    booking_seats {
        uuid id PK
        uuid booking_id FK
        uuid showtime_id FK
        uuid seat_id FK
    }
    booking_combos {
        uuid id PK
        uuid booking_id FK
        uuid combo_id FK
    }
    tickets {
        uuid id PK
        uuid booking_id FK
        uuid booking_seat_id FK
        uuid showtime_id FK
        uuid checked_in_by FK
    }
    booking_events {
        uuid id PK
        uuid booking_id FK
        uuid ticket_id FK
    }
    payment_webhook_events {
        uuid id PK
        uuid booking_id FK
        uuid event_id UK
        uuid payment_id
    }
    idempotency_keys {
        uuid id PK
        uuid resource_id
    }
    users ||--o{ user_roles : user_id
    roles ||--o{ user_roles : role_id
    users ||..o{ user_cluster_assignments : user_id
    cinema_clusters ||..o{ user_cluster_assignments : cluster_id
    users ||..o{ refresh_token_families : user_id
    refresh_token_families ||..o{ refresh_tokens : family_id
    refresh_tokens o|..o{ refresh_tokens : replaced_by_id
    users ||..o{ email_verification_tokens : user_id
    users ||..o{ password_reset_tokens : user_id
    cinema_clusters ||..o{ cinemas : cluster_id
    cinemas ||..o{ rooms : cinema_id
    rooms ||..o{ seats : room_id
    seat_types ||..o{ seats : seat_type_id
    seat_types ||..o{ pricing_rules : seat_type_id
    combos ||..o{ combo_items : combo_id
    movies ||--o{ movie_genres : movie_id
    genres ||--o{ movie_genres : genre_id
    movies ||..o{ showtimes : movie_id
    cinemas ||..o{ showtimes : cinema_id
    rooms ||..o{ showtimes : room_and_cinema
    users ||..o{ showtimes : created_by
    showtimes ||..o{ showtime_seats : showtime_id
    seats ||..o{ showtime_seats : seat_id
    showtimes ||..o{ seat_holds : showtime_id
    users o|..o{ seat_holds : user_id
    seat_holds ||..o{ seat_hold_items : hold_and_showtime
    showtime_seats ||..o{ seat_hold_items : showtime_and_seat
    seat_holds o|..o{ showtime_seats : current_hold_and_showtime
    bookings o|..o{ showtime_seats : current_booking_and_showtime
    seat_holds ||..o| bookings : hold_and_showtime
    showtimes ||..o{ bookings : showtime_id
    users o|..o{ bookings : user_id
    bookings ||..o{ booking_seats : booking_and_showtime
    showtime_seats ||..o{ booking_seats : showtime_and_seat
    bookings ||..o{ booking_combos : booking_id
    combos ||..o{ booking_combos : combo_id
    bookings ||..o{ tickets : booking_and_showtime
    booking_seats ||..o| tickets : booking_seat_and_booking
    showtimes ||..o{ tickets : showtime_id
    users o|..o{ tickets : checked_in_by
    bookings o|..o{ booking_events : booking_id
    tickets o|..o{ booking_events : ticket_id
    bookings o|..o{ payment_webhook_events : booking_id
```

Các cạnh trong Core là FK thật. Nét liền biểu thị FK nằm trong PK bảng con, nét đứt biểu thị FK ngoài PK. Các nhãn chứa `and` biểu thị FK ghép. Mỗi hold có tối đa một booking, mỗi booking seat có tối đa một ticket. Ticket giữ dấu check-in tùy chọn ngay trên hàng vé. Các trường `pricing_rules.scope_id`, `booking_seats.pricing_rule_id`, `bookings.payment_id`, `bookings.refund_id`, `bookings.notification_id` và `idempotency_keys.resource_id` là reference do service kiểm tra. Mỗi guest hold/booking có thể không có user; ownership dùng credential/guest token của contract TV4. Admin và Manager resolve scope qua booking → showtime → cinema → cluster; quyền sửa/hủy dùng cùng state machine như contract Booking.

### Payment DB

```mermaid
erDiagram
    payment_transactions {
        uuid id PK
        uuid booking_id UK
    }
    payment_events {
        uuid event_id PK
        uuid transaction_id FK
    }
    webhook_deliveries {
        uuid id PK
        uuid event_id FK
    }
    payment_refunds {
        uuid id PK
        uuid payment_id FK
    }
    payment_transactions ||..o{ payment_events : transaction_id
    payment_transactions ||..o{ payment_refunds : payment_id
    payment_events ||..o{ webhook_deliveries : event_id
```

### Notification DB

```mermaid
erDiagram
    notification_templates {
        uuid id PK
    }
    notification_messages {
        uuid id PK
        uuid template_id FK
        timestamptz terminal_at
        timestamptz pii_anonymized_at
        integer fingerprint_key_version
        integer fingerprint_format_version
    }
    notification_attempts {
        uuid id PK
        uuid notification_id FK
    }
    notification_templates ||..o{ notification_messages : template_id
    notification_messages ||..o{ notification_attempts : notification_id
```

### Liên kết logic qua API

```mermaid
flowchart LR
    C["Core DB · bookings / tickets / users"]
    P["Payment DB · transactions / events / refunds"]
    N["Notification DB · messages"]
    C -->|"Create / refund / facts batch: bookingReference và ID tương ứng"| P
    P -->|"Webhook: eventId, paymentId, bookingReference"| C
    C -->|"Verify/reset hoặc ticket QR: templateCode, payload, idempotency key"| N
    N -->|"ACK 202: notificationId"| C
```

Không có FK hoặc JOIN SQL giữa các database. Đồng bộ và truy vết dùng ID ổn định, request ID, idempotency, webhook và API kiểm tra trạng thái theo [contract TV4–TV5](../api-contracts/tv4-tv5-booking-payment-notification.md).

## 3. Constraint và index thuộc baseline

PostgreSQL tạo index cho PK, UNIQUE và exclusion constraint. Các FK ghép cần bộ cột PK hoặc UNIQUE tương ứng ở đích; ví dụ `rooms(id, cinema_id)` cần thiết cho FK ghép dù đã có PK `id`. Không tạo thêm index trùng. Chi tiết từng cột, enum và tên constraint theo từ điển.

| Owner / DB         | Ràng buộc/index đúng đắn                                                                                                                                                                                                                                                                                           | Tác dụng                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| TV1 / Core         | Unique email chuẩn hóa, role code, token hash, assignment bộ user/cluster/role; PK ghép user_roles                                                                                                                                                                                                                 | Chống trùng tài khoản, token và quyền.                                                                                    |
| TV2 / Core         | Unique code cụm chuẩn hóa, tên rạp theo cụm, tên phòng theo rạp, seat type code, tọa độ/nhãn ghế trong phòng, tên combo chuẩn hóa và tên item chuẩn hóa theo combo; UNIQUE rooms(id, cinema_id)                                                                                                                    | Không trùng danh mục, tọa độ layout hay khóa đích phòng/rạp.                                                              |
| TV3 / Core         | Unique slug phim/thể loại và tên thể loại chuẩn hóa; PK ghép movie_genres; GiST exclusion theo phòng và khoảng chiếm phòng                                                                                                                                                                                         | Chống trùng genre và lịch phòng khi ghi đồng thời.                                                                        |
| TV4 / Core         | Unique ghế theo suất, cặp ID/suất của hold và booking, cặp ID/booking của booking seat, ghế theo hold/booking, combo theo booking, hold_id và booking_code, booking_seat_id/ticket_code/qr_token_hash, webhook event_id, bộ actor/operation/key; partial UNIQUE hold ACTIVE theo user/suất và payment_id khác NULL | Khóa đích FK ghép, quyền chiếm ghế hiện tại, booking/vé duy nhất, dedup. Lịch sử cùng ghế qua nhiều booking vẫn được lưu. |
| TV5 / Payment      | Unique booking ID và code, idempotency key theo giao dịch/hoàn tiền, bộ event type theo giao dịch, delivery theo event/target, số attempt theo payment; partial UNIQUE refund theo payment khi PENDING hoặc REFUNDED                                                                                               | Chống tạo lại payment, phát lặp event/delivery, hoàn tiền kép.                                                            |
| TV5 / Notification | Unique code/version, partial unique một template active theo code, unique idempotency key và attempt number theo message                                                                                                                                                                                           | Chống trùng template đang dùng và enqueue lặp.                                                                            |

Chỉ mục cho tìm kiếm, filter, JOIN, sort, pagination, sweeper và Reports theo [DB-PERF-01](../implementation-backlog.md#database-performance-optimization-db-perf-01) sau khi có SQL và dữ liệu thực tế. Phần này không chặn baseline hoặc PR technical alignment.

## 4. Phân bổ invariant

| Nghiệp vụ                    | DB                                                                                                 | Transaction service / API                                                                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ghế đôi và chống đặt trùng   | Một hàng `showtime_seats` trên mỗi cặp suất/ghế, CHECK trạng thái/owner, FK ghép bảo vệ đúng suất. | Chuẩn hóa đủ cặp, khóa hai ghế và chuyển cả hai trong cùng transaction. TV2 bảo vệ đúng hai ghế kề cùng nhóm. API không nhận giá từ client.                                                       |
| Hold 7 phút                  | CHECK expiry bằng created_at + 7 phút, partial UNIQUE hold customer ACTIVE.                        | Một mốc clock_timestamp sau lock. Retry cùng key không kéo dài. Service kiểm clock, reclaim/CAS và quota guest.                                                                                   |
| Lịch chiếu, buffer, format   | FK ghép room/cinema, CHECK buffer/giờ, exclusion GiST cùng phòng trên khoảng nửa mở đã gồm buffer. | Server tính end và occupied_until, xác nhận format thuộc room, map overlap thành 409; khóa phòng trước suất khi ghi.                                                                              |
| Snapshot và checkout         | CHECK snapshot giá không âm, tổng booking/payment dương.                                           | Chọn rule bằng giờ server, khóa và chốt giá/nội dung; 409 PRICE_CHANGED hoặc 422 CHECKOUT_TOTAL_ZERO trước ghi.                                                                                   |
| Payment, webhook và refund   | Unique booking/payment key, eventId, refund guard; amounts dương.                                  | Đối chiếu ID/code/amount và payload hash. Core ghi dedup/state một transaction, ACK sau commit, xử lý thu muộn/refund ngoài transaction đang giữ khóa. Payment giữ captured_at khi refund.        |
| Check-in và scope            | Một ticket/booking seat, CHECK hai cột check-in theo trạng thái, FK staff user.                    | Verify quyền/cluster và QR, chuyển VALID → CHECKED_IN nguyên tử, cùng thứ tự khóa với hủy. API kiểm ownership/IDOR trước trả dữ liệu.                                                             |
| Revenue và occupancy lịch sử | `captured_at`, `refunded_at`, snapshot giá, `showtimes.sellable_seat_count`.                       | Tổng thu và hoàn theo thời điểm tương ứng. TV3 chụp mẫu số sau khi khởi tạo ghế theo suất lúc publish, TV4 giữ lịch sử vé. TV5 lấy facts theo batch và xử lý mẫu số 0/NULL theo Reports contract. |
| Notification                 | Unique key, template/version, attempt; payload/token được bảo vệ theo từ điển.                     | ACK sau enqueue bền vững, retry theo policy và dùng lại cùng key. Không gọi SMTP trong transaction khóa job.                                                                                      |

## 5. Migration order

Chốt thứ tự timestamp Core theo bảng dưới trước khi nhập nhánh. Owner viết migration bảng mình, có thể viết song song; test trên DB sạch theo dependency thật. FK không liệt kê ở dòng ALTER được tạo cùng bảng nguồn. Mỗi file có up/down; rollback theo chiều ngược lại, tháo FK vòng trước khi drop bảng. Migration đã merge chỉ được sửa bằng migration tiếp nối.

### Core DB

| Bậc | Owner | Tạo / ALTER                                                                                  | Tiền điều kiện                                                                                     |
| --- | ----- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| C01 | TV1   | `users`, `roles`                                                                             | DB sạch                                                                                            |
| C02 | TV1   | `user_roles`, `refresh_token_families`, `email_verification_tokens`, `password_reset_tokens` | C01                                                                                                |
| C03 | TV1   | `refresh_tokens` và self-FK replaced_by_id                                                   | C02                                                                                                |
| C04 | TV2   | `cinema_clusters`, `seat_types`, `combos`                                                    | DB có chain tới C03                                                                                |
| C05 | TV1   | `user_cluster_assignments`                                                                   | users C01 và **cinema_clusters thật** C04                                                          |
| C06 | TV2   | `cinemas`, `combo_items`                                                                     | C04                                                                                                |
| C07 | TV2   | `rooms` và UNIQUE đích (id, cinema_id), `pricing_rules`                                      | C04, C06                                                                                           |
| C08 | TV2   | `seats`                                                                                      | C04, C07                                                                                           |
| C09 | TV3   | `movies`, `genres`                                                                           | Độc lập về FK                                                                                      |
| C10 | TV3   | `movie_genres`                                                                               | C09                                                                                                |
| C11 | TV3   | `showtimes` và exclusion                                                                     | C01, C06, C07, C09. TV1 provision `btree_gist` ở Core trước C11. TV3 kiểm extension và constraint. |
| C12 | TV4   | Các enum của TV4, `showtime_seats`, `seat_holds`                                             | C01, C08, C11. Chưa thêm hai FK ngược từ showtime_seats.                                           |
| C13 | TV4   | `seat_hold_items`, `bookings`                                                                | C01, C11, C12                                                                                      |
| C14 | TV4   | `booking_seats`, `booking_combos`, `payment_webhook_events`, `idempotency_keys`              | C04, C12, C13                                                                                      |
| C15 | TV4   | `tickets`                                                                                    | C01, C11, C13, C14                                                                                 |
| C16 | TV4   | `booking_events`; ALTER `showtime_seats` thêm hai FK ghép current_hold và current_booking    | C12, C13, C15                                                                                      |

Hai FK ở C16 dùng `(current_hold_id, showtime_id) → seat_holds(id, showtime_id)` và `(current_booking_id, showtime_id) → bookings(id, showtime_id)`. Dùng mặc định MATCH SIMPLE để ID NULL không tạo reference. Bảng booking_events chỉ tạo sau tickets. Khi rollback extension, TV3 chỉ gỡ extension nếu migration sở hữu và không còn consumer.

### Payment DB

| Bậc | Owner | Tạo                                 | Tiền điều kiện  |
| --- | ----- | ----------------------------------- | --------------- |
| P01 | TV5   | `payment_transactions`              | Payment DB sạch |
| P02 | TV5   | `payment_events`, `payment_refunds` | P01             |
| P03 | TV5   | `webhook_deliveries`                | P02             |

### Notification DB

| Bậc | Owner | Tạo                                 | Tiền điều kiện       |
| --- | ----- | ----------------------------------- | -------------------- |
| N01 | TV5   | `notification_templates`            | Notification DB sạch |
| N02 | TV5   | `notification_messages`             | N01                  |
| N03 | TV5   | `notification_attempts`             | N02                  |
| N04 | TV5   | `notification_messages` (retention) | N03, ADR-0001        |

### Seed order

| DB / bậc        | Owner | Seed và dependency                                                                                                                                                                  |
| --------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core 01         | TV1   | Role cố định → admin/customer demo đã xác minh → user_roles; hash mật khẩu lấy từ env local/CI.                                                                                     |
| Core 02         | TV2   | Cluster → cinema → room; seat_types trước seats. Có đủ cặp COUPLE và ghế INACTIVE cho thử nghiệm.                                                                                   |
| Core 03         | TV1   | Manager/staff demo → user_roles → assignments tới cluster thật; có cluster ngoài scope.                                                                                             |
| Core 04         | TV2   | Pricing sau scope xác định và seat_types; combos trước combo_items.                                                                                                                 |
| Core 05         | TV3   | Movies và genres trước movie_genres; showtimes sau movie, room/cinema, user. TV3 phối hợp TV4 tạo showtime_seats và snapshot sức chứa cùng transaction khi publish suất demo.       |
| Core 06         | TV4   | Dùng showtime_seats từ bậc 05, tạo holds/items → bookings/seats/combos → tickets/events nếu cần demo. Luồng demo trả tiền dùng reference khớp dữ liệu Payment; ưu tiên tạo qua API. |
| Payment 01      | TV5   | Không cần seed production. Scenario demo có transaction → event/refund → delivery, đối chiếu booking ID/reference với Core nếu dùng chung kịch bản.                                 |
| Notification 01 | TV5   | Seed một phiên bản active cho VERIFY_EMAIL, PASSWORD_RESET, BOOKING_TICKETS_QR; demo tùy chọn message trước attempts, dùng địa chỉ giả.                                             |

Seed idempotent theo UUID hoặc natural key cố định, không xóa dữ liệu người dùng. Kiểm chứng up/down/up trên DB thử riêng. TV1 điều phối tên migration và thứ tự nhập. Owner review FK/schema của mình; thay đổi xuyên module cần PR cập nhật ERD, contract liên quan và migration tương ứng.
