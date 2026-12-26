# TV4 — Báo cáo Benchmark Hiệu năng Truy vấn & Đánh giá Index (Booking / Seat Holds / Tickets)

- **Owner:** TV4 — Trần Lê Vũ Hoàng
- **Task / Nguồn yêu cầu:** `DB-PERF-01` (`docs/implementation-backlog.md`), `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` §4–§5
- **Baseline nhánh `develop`:** `e0ff540`
- **Trạng thái số liệu:** **Pending GitHub Actions PG17 CI Run** — Môi trường local chưa cấu hình `CORE_TEST_DATABASE_URL`, do đó bộ test `tv4-performance-benchmark.db.test.js` tự skip DB suite cục bộ và sẽ chạy đầy đủ trên PostgreSQL 17 ở GitHub Actions CI sau khi mở PR. Tài liệu này **không** chứa số liệu độ trễ hay buffer giả lập; sau khi CI run hoàn tất, bảng kết quả đo thực tế (`executionTimeMs`, `totalBufferBlocks`, `nodes`, `writeProbeMs`) sẽ được dán trực tiếp từ CI log ở bản cập nhật kế tiếp.
- **Bộ đo tái lập:** `services/core-service/tests/tv4-performance-benchmark.db.test.js`
- **Ranh giới phạm vi PR:** PR này **chỉ** bổ sung bộ đo tái lập trên schema cách ly (`tv4_perf_*`) và báo cáo phân tích `DB-PERF-01`. Không sửa các migration đã merge (`C12`–`C16`), không tự thêm migration production khi chưa có TV1 và các owner liên quan duyệt.

---

## 1. Hiện trạng chỉ mục baseline từ `C12`–`C16`

Kiểm tra trực tiếp các migration `202612140012`–`202612140016` cho thấy TV4 hiện **chỉ có** các chỉ mục phục vụ khóa chính, khóa duy nhất và 2 partial unique index bảo toàn tính đúng đắn nghiệp vụ:

| Bảng                     | Chỉ mục hiện có (`C12`–`C16`)                                                                                                   | Mục đích hiện tại                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `showtime_seats`         | `showtime_seats_pkey`, `uq_showtime_seats_showtime_seat`                                                                        | Tra cứu/CAS theo `(showtime_id, seat_id)`                   |
| `seat_holds`             | `seat_holds_pkey`, `uq_seat_holds_id_showtime`, `uq_seat_holds_user_showtime_active`                                            | Đảm bảo tối đa 1 `ACTIVE` hold mỗi `(user_id, showtime_id)` |
| `seat_hold_items`        | `seat_hold_items_pkey`, `uq_seat_hold_items_hold_seat`                                                                          | Đảm bảo không trùng ghế trong cùng một hold                 |
| `bookings`               | `bookings_pkey`, `bookings_booking_code_unique`, `bookings_hold_id_unique`, `uq_bookings_id_showtime`, `uq_bookings_payment_id` | Tra cứu theo mã đơn, hold và payment duy nhất               |
| `booking_seats`          | `booking_seats_pkey`, `uq_booking_seats_id_booking`, `uq_booking_seats_booking_seat`                                            | Ràng buộc duy nhất ghế trong đơn                            |
| `booking_combos`         | `booking_combos_pkey`, `uq_booking_combos_booking_combo`                                                                        | Ràng buộc duy nhất combo trong đơn                          |
| `payment_webhook_events` | `payment_webhook_events_pkey`, `payment_webhook_events_event_id_unique`                                                         | Idempotency webhook theo `event_id`                         |
| `idempotency_keys`       | `idempotency_keys_pkey`, `uq_idempotency_actor_op_key`                                                                          | Idempotency replay cho hold và booking                      |
| `tickets`                | `tickets_pkey`, `tickets_booking_seat_id_unique`, `tickets_ticket_code_unique`, `tickets_qr_token_hash_unique`                  | Quét QR & tra cứu theo `ticket_code`                        |
| `booking_events`         | `booking_events_pkey`                                                                                                           | Khóa chính bảng audit append-only                           |

> **Khoảng trống chỉ mục:** Chưa có secondary/partial index nào phục vụ lịch sử đơn hàng khách (`bookings.user_id`), lọc đơn theo suất/trạng thái cho Manager/Admin, 4 hàng đợi quét nền của sweeper (`PENDING_PAYMENT` quá hạn, `ACTIVE` hold quá hạn, `refund_next_retry_at`, `notification_next_retry_at`), danh sách vé theo đơn (`tickets.booking_id`), và truy xuất immutable snapshot `BOOKING_TICKETS_EMAIL_SNAPSHOT` trong `booking_events`.

---

## 2. Quy mô dữ liệu tổng hợp & ràng buộc toàn vẹn

Tập dữ liệu trong `tv4-performance-benchmark.db.test.js` được sinh tất định (deterministic UUID/hash), thỏa mãn đầy đủ mọi `CHECK`, `UNIQUE`, `FOREIGN KEY` và reverse FK trên `C01`–`C16`:

| Thực thể          | Số lượng | Ghi chú phân bố                                                                                       |
| ----------------- | -------: | ----------------------------------------------------------------------------------------------------- |
| `users`           |      201 | 1 admin/creator + 200 customers (`ACTIVE`)                                                            |
| `cinema_clusters` |        2 | 100% `ACTIVE`                                                                                         |
| `cinemas`         |        4 | 2 rạp / cụm                                                                                           |
| `rooms`           |        8 | 2 phòng / rạp, 8×10 ghế (`NORMAL`)                                                                    |
| `seats`           |      640 | 80 ghế / phòng                                                                                        |
| `showtimes`       |       80 | 10 suất / phòng, cách ngày không chồng lấn (`buffer_minutes = 15`, `on_sale`)                         |
| `showtime_seats`  |    6,400 | 80 ghế / suất (gồm `AVAILABLE`, `HELD`, `BOOKED`)                                                     |
| `seat_holds`      |    3,000 | 2,400 `CONVERTED` + 400 `ACTIVE` (80 quá hạn) + 200 `RELEASED` (`TTL = 7 phút`)                       |
| `bookings`        |    2,400 | 1,800 `CONFIRMED` + 60 retry email + 420 `CANCELLED` + 60 retry refund + 60 `PENDING_PAYMENT` quá hạn |
| `booking_seats`   |    2,400 | 1 dòng ghế / đơn                                                                                      |
| `tickets`         |    2,340 | Phát hành cho 2,340 đơn `CONFIRMED`/`CANCELLED` (`VALID`, `CHECKED_IN`, `CANCELLED`)                  |
| `booking_events`  |    2,400 | Gồm `BOOKING_TICKETS_EMAIL_SNAPSHOT`, `BOOKING_CANCELLED`, `BOOKING_CREATED`                          |

---

## 3. Danh mục truy vấn `Q1`–`Q10`

| Mã    | Repository / Tác vụ                                                                     | Mục tiêu kiểm chứng                                                           |
| ----- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Q1`  | `getSeatMapData(showtimeId)`                                                            | Sơ đồ ghế suất chiếu (`< 100 ms`), tận dụng `uq_showtime_seats_showtime_seat` |
| `Q2`  | `listCustomerBookings(userId, ...)`                                                     | Lịch sử đặt vé khách hàng theo `created_at DESC, id DESC`                     |
| `Q3`  | `listOperationsBookings({ cluster, showtime, status })`                                 | Lọc đơn vận hành Manager/Admin trong cụm rạp                                  |
| `Q4`  | `findExpiredPendingBookingIds(25)`                                                      | Sweeper thu hồi đơn `PENDING_PAYMENT` quá hạn                                 |
| `Q5`  | `findExpiredActiveHoldIds(25)`                                                          | Sweeper giải phóng `seat_holds` `ACTIVE` quá hạn                              |
| `Q6`  | `findRefundRetryCandidateIds(25)`                                                       | Sweeper retry hoàn tiền theo `refund_next_retry_at`                           |
| `Q7`  | `findNotificationRetryCandidateIds(25)`                                                 | Sweeper retry thông báo theo `notification_next_retry_at`                     |
| `Q8`  | `tickets WHERE booking_id = ? AND status = 'VALID'`                                     | Lọc danh sách vé còn hiệu lực của một đơn                                     |
| `Q9`  | `booking_events WHERE booking_id = ? AND event_type = 'BOOKING_TICKETS_EMAIL_SNAPSHOT'` | Đọc immutable email snapshot để retry gửi mail                                |
| `Q10` | `findTicketByQrHash(qrTokenHash)`                                                       | Quét QR check-in (đối chứng index unique `C15` sẵn có)                        |

---

## 4. Tám chỉ mục đề xuất (`CANDIDATE_INDEXES`)

| #   | Tên index                                 | DDL                                                                                                                                           | Trade-off / Lưu ý                                     |
| --- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | `idx_bookings_user_created_id`            | `CREATE INDEX idx_bookings_user_created_id ON bookings (user_id, created_at DESC, id DESC) WHERE user_id IS NOT NULL`                         | Partial index bỏ qua đơn guest → giảm kích thước      |
| 2   | `idx_bookings_showtime_status_created`    | `CREATE INDEX idx_bookings_showtime_status_created ON bookings (showtime_id, status, created_at DESC, id DESC)`                               | Tăng nhẹ chi phí insert/update status trên `bookings` |
| 3   | `idx_bookings_pending_expires_at`         | `CREATE INDEX idx_bookings_pending_expires_at ON bookings (expires_at ASC) WHERE status = 'PENDING_PAYMENT'`                                  | Rất nhỏ khi phần lớn đơn ở trạng thái kết thúc        |
| 4   | `idx_bookings_refund_next_retry`          | `CREATE INDEX idx_bookings_refund_next_retry ON bookings (refund_next_retry_at ASC) WHERE refund_next_retry_at IS NOT NULL`                   | Gần như rỗng ở trạng thái ổn định                     |
| 5   | `idx_bookings_notification_next_retry`    | `CREATE INDEX idx_bookings_notification_next_retry ON bookings (notification_next_retry_at ASC) WHERE notification_next_retry_at IS NOT NULL` | Phục vụ quét retry thông báo O(log N)                 |
| 6   | `idx_seat_holds_active_expires_at`        | `CREATE INDEX idx_seat_holds_active_expires_at ON seat_holds (expires_at ASC) WHERE status = 'ACTIVE'`                                        | Bỏ qua toàn bộ hold `CONVERTED`/`RELEASED`/`EXPIRED`  |
| 7   | `idx_tickets_booking_id_status`           | `CREATE INDEX idx_tickets_booking_id_status ON tickets (booking_id, status)`                                                                  | Tăng tốc lấy vé theo đơn & đếm trạng thái             |
| 8   | `idx_booking_events_booking_type_created` | `CREATE INDEX idx_booking_events_booking_type_created ON booking_events (booking_id, event_type, created_at DESC)`                            | Truy xuất snapshot retry nhanh, không cần quét bảng   |

**Kế hoạch rollback:** Tất cả 8 chỉ mục đều được `DROP INDEX IF EXISTS <name>` ngay trong cùng bài test để xác nhận không phá vỡ schema gốc. Nếu sau này đưa vào migration production (PR riêng được TV1 duyệt), `down()` chỉ cần drop ngược thứ tự 8 tên index này.

---

## 5. Kết quả đo thực tế (`EXPLAIN (ANALYZE, BUFFERS)`)

> **Pending GitHub Actions PG17 CI Run** — Chưa có số liệu đo thực tế. Sau khi PR chạy xong workflow CI trên PostgreSQL 17, điền bảng `baselineMs`, `baselineBlocks`, `baselineNodes`, `indexedMs`, `indexedBlocks`, `indexedNodes` và `writeProbeMs` từ JSON output `TV4_DB_PERF_01` trong log job `checks`.

---

## 6. Cách tái lập cục bộ & trên CI

```powershell
# Kiểm tra invariant dữ liệu & 8 index đề xuất (không cần DB/Docker)
npx --workspace @cinebook/core-service vitest run tests/tv4-performance-benchmark.db.test.js

# Chạy đầy đủ benchmark trên PostgreSQL 17 (xem docs/database/test-infrastructure.md)
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
npx --workspace @cinebook/core-service vitest run tests/tv4-performance-benchmark.db.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL
```

Trên GitHub Actions (`process.env.CI === 'true'`), suite PostgreSQL 17 tự động thực thi cùng các gate `checks`, `GOV.1` và `GOV.2`.
