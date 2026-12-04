# ERD tổng, ownership và thứ tự migration/seed

**Owner tổng hợp:** TV1 Võ Minh Khoa. **Trạng thái:** Proposed; TV2–TV5 phải duyệt bảng của mình và FK liên module. Nguồn: [TV1](../01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md), [TV2 ERD](tv2-erd.md), [TV3 ERD](tv3-erd.md), [TV4 ERD](tv4-booking-erd.md), [TV5](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md), [quyết định 09](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md). Bảng ở đây là bản tổng hợp, từ điển chi tiết owner ở các file nguồn; **chưa có migration nghiệp vụ nào được triển khai/duyệt**.

## 1. Ranh giới ba database

```mermaid
flowchart LR
  SPA[React SPA] --> Core[Core Service]
  Core --> CoreDB[(core_db: TV1–TV4 + Reports TV5)]
  Core -- API key: create/lookup/refund --> Payment[Payment Service]
  Payment --> PaymentDB[(payment_db: TV5)]
  Payment -- HMAC webhook --> Core
  Core -- Ed25519 service token: email --> Notify[Notification Service]
  Notify --> NotifyDB[(notification_db: TV5)]
  Core -- Ed25519 service token: facts batch --> Payment
```

`bookings.payment_id/refund_id/notification_id` là **UUID reference logic**, không có FK xuyên database. Payment dùng `booking_reference` để đối soát Core, Notification dùng `bookingId`/`ticketId` trong payload, không truy cập Core DB. Reports là module TV5 **trong Core Service**, đọc Core DB qua repository và hỏi Payment facts qua API.

## 2. Core DB – quan hệ chính

```mermaid
erDiagram
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : grants
  users ||--o{ user_cluster_assignments : assigned
  cinema_clusters ||--o{ user_cluster_assignments : scopes
  users ||--o{ refresh_token_families : owns
  refresh_token_families ||--o{ refresh_tokens : rotates
  users ||--o{ email_verification_tokens : verifies
  users ||--o{ password_reset_tokens : resets
  cinema_clusters ||--o{ cinemas : contains
  cinemas ||--o{ rooms : contains
  rooms ||--o{ seats : contains
  seat_types ||--o{ seats : classifies
  seat_types ||--o{ pricing_rules : prices
  combos ||--o{ combo_items : contains
  movies ||--o{ movie_genres : has
  genres ||--o{ movie_genres : categorizes
  movies ||--o{ showtimes : schedules
  rooms ||--o{ showtimes : hosts
  showtimes ||--o{ showtime_seats : has
  seats ||--o{ showtime_seats : snapshots
  showtimes ||--o{ seat_holds : holds
  seat_holds ||--o{ seat_hold_items : contains
  seat_holds ||--o| bookings : converts
  bookings ||--o{ booking_seats : contains
  bookings ||--o{ booking_combos : contains
  booking_seats ||--o| tickets : issues
  bookings ||--o{ booking_events : audits
  bookings ||--o{ payment_webhook_events : receives
```

`showtimes` còn có FK tới `cinemas` và `users.created_by`; `booking_combos` tới `combos`, `booking_seats` tới `seats`; `tickets.checked_in_by` tới `users`. Bảng TV4 có FK ngược nullable từ `showtime_seats.current_hold_id/current_booking_id` tới `seat_holds/bookings`: tạo bảng trước, **thêm FK ngược bằng ALTER TABLE sau khi bảng đích tồn tại**. Không bỏ FK hoặc tắt constraint để lách vòng. FK ghép room–cinema của TV3 cần TV2 tạo unique `(id, cinema_id)` trước; xem D-06 chờ review.

### Data dictionary rút gọn Core DB

`PK uuid` trừ bảng nối có PK ghép; `NN` = NOT NULL, `?` = nullable. Tất cả timestamp dùng `timestamptz` UTC, tiền `integer` VND. Constraint/index chưa có migration thực tế vẫn là Draft của owner.

| Bảng                        | Owner | PK / FK quan trọng                                                                                         | UQ, index và cột thiết yếu                                                                                                                                                                                                                                                                                             |
| --------------------------- | ----- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                     | TV1   | `id uuid`; không FK                                                                                        | `email text NN` unique theo lower(trim); `password_hash text?` chỉ NULL khi tài khoản mời còn `PENDING_VERIFICATION`, `full_name text NN`, `phone text?`, `status text NN`, `email_verified_at timestamptz?`; CHECK `(password_hash IS NOT NULL OR status = 'PENDING_VERIFICATION')`, index status/email. **Proposed** |
| `roles`                     | TV1   | `id uuid`                                                                                                  | `code text NN UNIQUE` (`customer/staff/manager/admin`), `name text NN`; seed cố định. **Proposed**                                                                                                                                                                                                                     |
| `user_roles`                | TV1   | PK `(user_id,role_id)`; FK users/roles RESTRICT                                                            | Unique từ PK; không lưu `guest`. **Proposed**                                                                                                                                                                                                                                                                          |
| `user_cluster_assignments`  | TV1   | PK `id uuid`; FK `user_id→users`, `cluster_id→cinema_clusters` RESTRICT                                    | Unique `(user_id,cluster_id,assignment_role)`; `assignment_role text NN`, `active boolean NN`; index `(cluster_id,active)`. **Proposed**, TV2 review FK                                                                                                                                                                |
| `refresh_token_families`    | TV1   | `id uuid`; FK `user_id→users`                                                                              | `revoked_at?`, `reuse_detected_at?`; index user/active. **Proposed**                                                                                                                                                                                                                                                   |
| `refresh_tokens`            | TV1   | `id uuid`; FK `family_id→refresh_token_families`, `replaced_by_id→refresh_tokens?`                         | `token_hash text NN UNIQUE`, `expires_at NN`, `used_at?`, `revoked_at?`; index family/expiry. **Proposed**                                                                                                                                                                                                             |
| `email_verification_tokens` | TV1   | `id uuid`; FK `user_id→users`                                                                              | `token_hash text NN UNIQUE`, `purpose text NN` (`VERIFY_EMAIL` hoặc `ACCOUNT_ACTIVATION`), `expires_at NN`, `used_at?`; index user/purpose/expiry. **Proposed**                                                                                                                                                        |
| `password_reset_tokens`     | TV1   | `id uuid`; FK `user_id→users`                                                                              | `token_hash text NN UNIQUE`, `expires_at NN`, `used_at?`; index user/expiry. **Proposed**                                                                                                                                                                                                                              |
| `cinema_clusters`           | TV2   | `id uuid`                                                                                                  | `code` unique normalized; `status ACTIVE/INACTIVE`; index status. TV2 ERD Draft                                                                                                                                                                                                                                        |
| `cinemas`                   | TV2   | `id uuid`; `cluster_id→cinema_clusters` NN                                                                 | Unique name per cluster; index cluster/status. TV2 ERD Draft                                                                                                                                                                                                                                                           |
| `rooms`                     | TV2   | `id uuid`; `cinema_id→cinemas` NN                                                                          | Unique name per cinema; `screen_type`, `supported_formats`, `layout_version`; unique `(id,cinema_id)` nếu D-06 duyệt. TV2 ERD Draft                                                                                                                                                                                    |
| `seat_types`                | TV2   | `id uuid`                                                                                                  | `code` unique (`NORMAL/VIP/COUPLE`); TV2 ERD Draft                                                                                                                                                                                                                                                                     |
| `seats`                     | TV2   | `id uuid`; `room_id→rooms`, `seat_type_id→seat_types` NN                                                   | Unique `(room_id,seat_code)` và tọa độ; `seat_group_id uuid?`, `status ACTIVE/INACTIVE`; index room/status. TV2 ERD Draft                                                                                                                                                                                              |
| `pricing_rules`             | TV2   | `id uuid`; `seat_type_id→seat_types` NN; scope ID nullable theo scope                                      | `valid_from?`, `valid_to?`, `priority`, `price_vnd integer NN`; index `(status,seat_type_id,scope_type,scope_id,format)`; rule tie-breaker theo contract. TV2 ERD Draft                                                                                                                                                |
| `combos`                    | TV2   | `id uuid`                                                                                                  | Unique normalized name; `price_vnd integer NN`, status; TV2 ERD Draft                                                                                                                                                                                                                                                  |
| `combo_items`               | TV2   | `id uuid`; `combo_id→combos` NN                                                                            | Unique normalized item per combo; TV2 ERD Draft                                                                                                                                                                                                                                                                        |
| `movies`                    | TV3   | `id uuid`                                                                                                  | Unique slug; `duration_minutes >0`, status; index public/search theo query. TV3 ERD Draft                                                                                                                                                                                                                              |
| `genres`                    | TV3   | `id uuid`                                                                                                  | Unique slug/name normalized; TV3 ERD Draft                                                                                                                                                                                                                                                                             |
| `movie_genres`              | TV3   | PK `(movie_id,genre_id)`; FK movies/genres                                                                 | Theo D-01 chờ review; không thêm bảng trùng.                                                                                                                                                                                                                                                                           |
| `showtimes`                 | TV3   | `id uuid`; FK movie/cinema/room/user `created_by` NN                                                       | `start_at/end_at/occupied_until_at timestamptz NN`, status, format; GiST exclusion overlap đề xuất; FK ghép room–cinema chờ D-06. TV3 ERD Draft                                                                                                                                                                        |
| `showtime_seats`            | TV4   | `id uuid`; FK showtime/seat NN; `current_hold_id?`, `current_booking_id?` FK ngược sau                     | Unique `(showtime_id,seat_id)`; status AVAILABLE/HELD/BOOKED/BLOCKED; index showtime/status. TV4 ERD Draft                                                                                                                                                                                                             |
| `seat_holds`                | TV4   | `id uuid`; FK showtime NN, user?                                                                           | Unique `(id,showtime_id)`; status, expires_at NN; index expiry/active. TV4 ERD Draft                                                                                                                                                                                                                                   |
| `seat_hold_items`           | TV4   | `id uuid`; FK hold/showtime/seat NN                                                                        | Unique `(hold_id,seat_id)`; TV4 ERD Draft                                                                                                                                                                                                                                                                              |
| `bookings`                  | TV4   | `id uuid`; FK hold unique NN, showtime NN, user?; payment/refund/notification UUID references **không FK** | Unique `booking_code`, partial unique payment_id; status, snapshots, total_vnd integer NN, expires_at NN. TV4 ERD Draft                                                                                                                                                                                                |
| `booking_seats`             | TV4   | `id uuid`; FK booking/showtime/seat NN                                                                     | Unique `(booking_id,seat_id)`; price snapshot integer NN. TV4 ERD Draft                                                                                                                                                                                                                                                |
| `booking_combos`            | TV4   | `id uuid`; FK booking/combo NN                                                                             | Unique `(booking_id,combo_id)`; quantity/price snapshot. TV4 ERD Draft                                                                                                                                                                                                                                                 |
| `tickets`                   | TV4   | `id uuid`; FK booking/booking_seat/showtime NN, checked_in_by user?                                        | Unique booking_seat/ticket_code/qr_token_hash; status VALID/CHECKED_IN/CANCELLED. TV4 ERD Draft                                                                                                                                                                                                                        |
| `booking_events`            | TV4   | `id uuid`; FK booking? theo owner                                                                          | Audit transition; index booking/time. TV4 ERD Draft                                                                                                                                                                                                                                                                    |
| `payment_webhook_events`    | TV4   | `id uuid`; FK booking?; payment_id UUID reference                                                          | `event_id uuid UNIQUE`, payload hash/body, processed_at; TV4 ERD Draft                                                                                                                                                                                                                                                 |
| `idempotency_keys`          | TV4   | `id uuid`; resource_id UUID (logic)                                                                        | Unique `(actor_key,operation,idempotency_key)`, request_hash, expiry; TV4 ERD Draft                                                                                                                                                                                                                                    |

### Payment DB (TV5, chưa có ERD chi tiết được duyệt)

```mermaid
erDiagram
  payment_transactions ||--o{ payment_events : emits
  payment_events ||--o{ webhook_deliveries : delivered
  payment_transactions ||--o{ payment_refunds : refunds
```

| Bảng                   | PK/FK, UQ và cột tối thiểu đề xuất                                                                                                                                                                              | Review                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `payment_transactions` | `id uuid PK`; `booking_reference varchar(16) NN`, `amount_vnd integer NN`, `currency='VND'`, `status`, `idempotency_key text NN UNIQUE`, `provider_reference text?`, timestamps; index booking_reference/status | TV5 xác nhận uniqueness khi retry/attempt     |
| `payment_events`       | `id uuid PK`, `event_id uuid UNIQUE NN`, `transaction_id uuid FK NN`, `event_type`, `payload_hash`, `processed_at`; index transaction/time                                                                      | TV5 xác nhận event schema                     |
| `webhook_deliveries`   | `id uuid PK`, `event_id uuid FK NN`, target, attempt_count, next_retry_at?, status; unique `(event_id,target)`, index retry                                                                                     | TV5 xác nhận retry/backoff                    |
| `payment_refunds`      | **Bảng bổ sung đề xuất**, `id uuid PK`, `payment_id uuid FK NN`, `amount_vnd integer NN`, status, idempotency_key UNIQUE, timestamps; cần net revenue/refundId ổn định                                          | TV5 + TV4 review; chưa có trong phân công ERD |

### Notification DB (TV5, chưa có ERD chi tiết được duyệt)

```mermaid
erDiagram
  notification_templates ||--o{ notification_messages : renders
  notification_messages ||--o{ notification_attempts : retries
```

| Bảng                     | PK/FK, UQ và cột tối thiểu đề xuất                                                                                                                                                    | Review                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `notification_templates` | `id uuid PK`, `code text NN`, `version integer NN`, subject/body, active; unique `(code,version)`                                                                                     | TV5 review template version |
| `notification_messages`  | `id uuid PK`, `template_id uuid? FK`, type, recipient, status, `idempotency_key text UNIQUE`, provider_message_id?, created_at/sent_at?; booking/ticket UUID chỉ là reference payload | TV5 review privacy/TTL      |
| `notification_attempts`  | `id uuid PK`, `notification_id uuid FK NN`, attempt_number NN, error_code?, attempted_at NN; unique `(notification_id,attempt_number)`                                                | TV5 review retry            |

## 3. Migration dependency order

Mỗi owner tạo migration cho **bảng của mình**; TV1 chỉ tổng hợp dependency. Các service có migration chain độc lập. Migration đã merge không sửa lại; thêm migration mới. Bảng sau là thứ tự topo, các bảng cùng bậc có thể chạy trong cùng migration owner nếu FK đã sẵn. Không chạy migration TV4 trước TV2/TV3.

| Order | Table                                                                                                                      | Owner | Dependencies                                                                | Migration responsibility            |
| ----: | -------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------- | ----------------------------------- |
|     1 | `users`, `roles`                                                                                                           | TV1   | Không                                                                       | TV1 tạo schema/index                |
|     2 | `user_roles`, `refresh_token_families`, `email_verification_tokens`, `password_reset_tokens`                               | TV1   | users/roles                                                                 | TV1                                 |
|     3 | `refresh_tokens`                                                                                                           | TV1   | refresh families; self-FK `replaced_by_id` thêm sau nếu cần                 | TV1                                 |
|     4 | `cinema_clusters`, `seat_types`, `combos`                                                                                  | TV2   | Không hoặc TV2 enum                                                         | TV2                                 |
|     5 | `user_cluster_assignments`                                                                                                 | TV1   | users + cinema_clusters                                                     | TV1 tạo FK sau TV2 cluster          |
|     6 | `cinemas`, `combo_items`                                                                                                   | TV2   | clusters/combos                                                             | TV2                                 |
|     7 | `rooms`, `pricing_rules`                                                                                                   | TV2   | cinemas/seat_types; scope ref theo TV2                                      | TV2                                 |
|     8 | `seats`                                                                                                                    | TV2   | rooms/seat_types                                                            | TV2                                 |
|     9 | `movies`, `genres`                                                                                                         | TV3   | Không                                                                       | TV3                                 |
|    10 | `movie_genres`                                                                                                             | TV3   | movies/genres, D-01                                                         | TV3                                 |
|    11 | `showtimes`                                                                                                                | TV3   | movies, rooms, cinemas, users; TV2 unique room/cinema nếu D-06              | TV3; TV2 cung cấp unique đích       |
|    12 | `showtime_seats`, `seat_holds`                                                                                             | TV4   | showtimes, seats, users; **chưa** gắn FK ngược current_hold/current_booking | TV4                                 |
|    13 | `seat_hold_items`, `bookings`                                                                                              | TV4   | holds, showtime_seats, users, showtimes                                     | TV4                                 |
|    14 | `booking_seats`, `booking_combos`, `booking_events`, `payment_webhook_events`, `idempotency_keys`                          | TV4   | bookings, seats, combos, showtime_seats                                     | TV4                                 |
|    15 | `tickets` và FK ngược nullable trên `showtime_seats`                                                                       | TV4   | booking_seats/bookings/users/holds                                          | TV4 ALTER TABLE có constraint/index |
|    P1 | Payment DB: `payment_transactions` → `payment_events` → `webhook_deliveries`; `payment_refunds` sau transactions nếu duyệt | TV5   | Chỉ trong payment_db                                                        | TV5                                 |
|    N1 | Notification DB: `notification_templates` → `notification_messages` → `notification_attempts`                              | TV5   | Chỉ trong notification_db                                                   | TV5                                 |

**Vòng phụ thuộc cần kiểm bằng migration test:** `showtime_seats.current_hold_id` → `seat_holds`, `showtime_seats.current_booking_id` → `bookings`, trong khi hold/booking lại dùng showtime seat. Tách phần FK ngược ra order 15; không tạo vòng trong migration 12. `tickets.checked_in_by` dùng users đã ở order 1. Migration của TV1 bảng assignment ở order 5 không thể chạy tự động trước TV2 order 4; TV1 cần orchestrate migration Core theo file thứ tự hoặc giao ước prefix timestamp và CI chạy từ DB trống.

## 4. Seed order và dữ liệu demo

| Bậc | Seed                                                                 | Owner | Điều kiện                                                                             |
| --: | -------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------- |
|   1 | Role cố định, admin đã xác thực, customer demo                       | TV1   | Mật khẩu demo lấy từ env local/CI, bcrypt hash; không commit secret hoặc PII thật.    |
|   2 | Cluster                                                              | TV2   | Sau migration cluster; dùng mã giả `DEMO-HCM`.                                        |
|   3 | Manager/staff demo và cluster assignments                            | TV1   | Sau bậc 1–2; ACTIVE, email `example.test`; một cluster ngoài scope để test 403/404.   |
|   4 | Cinema → room → seat layout/seat types                               | TV2   | Có ghế thường/VIP/cặp, ghế INACTIVE, room supports format.                            |
|   5 | Pricing rules → combo/items                                          | TV2   | Có rule hiệu lực/hết hạn và giá cặp lẻ để test.                                       |
|   6 | Movies → genres → movie_genres                                       | TV3   | Có phim public/hidden, slug/genre giả.                                                |
|   7 | Showtimes                                                            | TV3   | Có admin/manager created_by, room/price hợp lệ, biên ngày Việt Nam.                   |
|   8 | Showtime seats/hold/booking/tickets **chỉ trong seed demo tùy chọn** | TV4   | Không seed vé đã thanh toán giả nếu Payment DB chưa có facts tương ứng.               |
|   9 | Payment/Notification demo references                                 | TV5   | Seed độc lập theo API/mock, không tạo FK xuyên DB; đối soát bookingReference nếu cần. |

Seed phải idempotent theo natural key/UUID cố định cho môi trường demo, không xóa dữ liệu người dùng khi chạy lại. Smoke test chạy trên DB **mới riêng**; không dùng `docker compose down -v` trên volume đang dùng. TV5 xác nhận hai ERD riêng và bảng `payment_refunds`; TV2/TV3/TV4 xác nhận FK/index của mình trước khi Accepted.
