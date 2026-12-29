# TV2 — Báo cáo Đánh giá Hiệu năng DB (`DB-PERF-01`) & Minh chứng Bảo vệ

- **Owner:** TV2 — Bùi Nhật Bảo (`@kioma1305`)
- **Phạm vi:** `cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`, `combo_items`
- **Đối chiếu yêu cầu:** `docs/implementation-backlog.md` (`T2-04`, `DB-PERF-01`), `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` (§4, §5)
- **Trạng thái số liệu:** **Verified on PostgreSQL 17.12 (GitHub Actions CI)** — CI run [#51982918139](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/51982918139) (commit `f442c87`, job `checks` `160723314409`, `GOV.1` PASS, `GOV.2` PASS)
- **Bộ đo tái lập:** `services/core-service/tests/tv2-performance-benchmark.db.test.js`

---

## 1. Kiểm kê chỉ mục hiện có (`C04`, `C06`, `C07`, `C08`)

| Bảng              | Chỉ mục / Ràng buộc hiện có                                                         | Định nghĩa                                                                                               | Ghi chú truy vấn                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `cinema_clusters` | `pk_cinema_clusters`, `uq_cinema_clusters_code`                                     | `(id)`, `(lower(btrim(code)))`                                                                           | Đủ cho lookup theo `id` và check trùng `code`.                                                                                           |
| `cinemas`         | `pk_cinemas`, `uq_cinemas_cluster_name`                                             | `(id)`, `(cluster_id, lower(btrim(name)))`                                                               | `cluster_id` đã có prefix index; public `GET /api/v1/cinemas` JOIN `cinema_clusters` lọc `cl.status = 'ACTIVE' AND c.status = 'ACTIVE'`. |
| `rooms`           | `pk_rooms`, `uq_rooms_id_cinema`, `uq_rooms_cinema_name`                            | `(id)`, `(id, cinema_id)`, `(cinema_id, lower(btrim(name)))`                                             | `cinema_id` đã có prefix index.                                                                                                          |
| `seat_types`      | `pk_seat_types`, `uq_seat_types_code`                                               | `(id)`, `(code)`                                                                                         | Bảng danh mục cố định 3 dòng (`NORMAL`, `VIP`, `COUPLE`).                                                                                |
| `seats`           | `pk_seats`, `uq_seats_room_code`, `uq_seats_room_row_num`, `uq_seats_room_position` | `(id)`, `(room_id, seat_code)`, `(room_id, row_label, seat_number)`, `(room_id, position_x, position_y)` | `listSeatsByRoom` lọc `room_id` và `ORDER BY display_order ASC, seat_number ASC, id ASC` (phát sinh `Sort` ở baseline).                  |
| `pricing_rules`   | `pk_pricing_rules`                                                                  | `(id)`                                                                                                   | Chưa có secondary index; cần theo dõi khi số dòng tăng lớn.                                                                              |
| `combos`          | `pk_combos`, `uq_combos_name`                                                       | `(id)`, `(lower(btrim(name)))`                                                                           | `GET /api/v1/combos` lọc `status = 'ACTIVE' ORDER BY name, id`.                                                                          |
| `combo_items`     | `pk_combo_items`, `uq_combo_items_combo_name`                                       | `(id)`, `(combo_id, lower(btrim(item_name)))`                                                            | `combo_id` đã là cột đầu của unique index → `WHERE combo_id IN (...)` dùng index trực tiếp.                                              |

---

## 2. Chứng minh không có lỗi N+1

Bộ test `tv2-performance-benchmark.db.test.js` đếm trực tiếp số câu SQL phát sinh qua sự kiện `query` của Knex trên PostgreSQL 17.12:

| Repository method                   | Số SQL (`pageSize` nhỏ)                                                                                                     | Số SQL (`pageSize` lớn)                                     | Kết luận  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------- |
| `cinemasRepository.listCinemas`     | `2` (`COUNT` + `SELECT`)                                                                                                    | `2` (`pageSize=30`)                                         | **0 N+1** |
| `roomsRepository.listRoomsByCinema` | `2` (`COUNT` + `SELECT`)                                                                                                    | `2`                                                         | **0 N+1** |
| `seatsRepository.listSeatsByRoom`   | `1` (`JOIN seat_types`)                                                                                                     | `1`                                                         | **0 N+1** |
| `combosRepository.listCombos`       | Hằng số (`<= 6`, gồm `REPEATABLE READ` tx + `COUNT` + `SELECT combos` + batch `SELECT combo_items WHERE combo_id IN (...)`) | Bằng đúng số SQL ở `pageSize=10` khi tăng lên `pageSize=50` | **0 N+1** |

---

## 3. Số liệu `EXPLAIN (ANALYZE, BUFFERS)` thực tế trên PostgreSQL 17.12

Tập dữ liệu tổng hợp tất định trong `tv2-performance-benchmark.db.test.js` (schema cô lập `tv2_perf_*`, `VACUUM ANALYZE` trên 8 bảng TV2 giữa hai pha): **10** `cinema_clusters`, **30** `cinemas`, **120** `rooms`, **3,600** `seats` (đủ cặp `COUPLE`), **1,200** `pricing_rules`, **200** `combos`, **600** `combo_items`.

| Truy vấn                                                                                      | Actual Rows | Baseline Exec (ms) | Indexed Exec (ms) | Baseline → Indexed Buffers | Node Type (Baseline → Indexed)         |
| --------------------------------------------------------------------------------------------- | ----------: | -----------------: | ----------------: | -------------------------: | -------------------------------------- |
| `Q1_cinemas_active_list` (`JOIN cinema_clusters`, `cl.status='ACTIVE' AND c.status='ACTIVE'`) |          20 |            `0.100` |           `0.123` |                  `2` → `2` | `Limit` → `Limit`                      |
| `Q2_rooms_by_cinema_active` (`cinema_id = ? AND status = 'ACTIVE'`)                           |           4 |            `0.040` |           `0.053` |                  `3` → `3` | `Limit` → `Limit`                      |
| `Q3_seats_by_room_ordered` (`ORDER BY display_order, seat_number, id`)                        |          30 |            `0.110` |       **`0.091`** |                  `4` → `4` | **`Sort` → `Nested Loop`** (bỏ `Sort`) |
| `Q4_pricing_quote_candidates` (`CINEMA > CLUSTER > GLOBAL`, `2D`, `ACTIVE`)                   |         100 |            `0.174` |           `0.220` |                `24` → `27` | `Nested Loop` → `Nested Loop`          |
| `Q5_combos_active_list` (`status = 'ACTIVE' ORDER BY name, id`)                               |          20 |            `0.070` |           `0.072` |                  `3` → `3` | `Limit` → `Limit`                      |

---

## 4. Dung lượng 5 chỉ mục ứng viên, chi phí ghi & Quyết định

### 4.1. Dung lượng từng chỉ mục (`pg_relation_size`) — Tổng **336 KiB** (`344,064 bytes`)

| #   | Tên chỉ mục                           | Bảng            | DDL ứng viên                                                                                                                     |              Dung lượng |
| --- | ------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------: |
| 1   | `idx_pricing_rules_active_scope_seat` | `pricing_rules` | `CREATE INDEX idx_pricing_rules_active_scope_seat ON pricing_rules (scope_type, scope_id, seat_type_id) WHERE status = 'ACTIVE'` |   `32 KiB` (`32,768 B`) |
| 2   | `idx_seats_room_display_order`        | `seats`         | `CREATE INDEX idx_seats_room_display_order ON seats (room_id, display_order, seat_number, id)`                                   | `224 KiB` (`229,376 B`) |
| 3   | `idx_cinemas_status_name_id`          | `cinemas`       | `CREATE INDEX idx_cinemas_status_name_id ON cinemas (status, name, id)`                                                          |   `16 KiB` (`16,384 B`) |
| 4   | `idx_rooms_cinema_status_name_id`     | `rooms`         | `CREATE INDEX idx_rooms_cinema_status_name_id ON rooms (cinema_id, status, name, id)`                                            |   `32 KiB` (`32,768 B`) |
| 5   | `idx_combos_status_name_id`           | `combos`        | `CREATE INDEX idx_combos_status_name_id ON combos (status, name, id)`                                                            |   `32 KiB` (`32,768 B`) |

- **Rollback DDL (đã kiểm chứng khôi phục nguyên trạng `pg_indexes`):**
  `DROP INDEX idx_combos_status_name_id; DROP INDEX idx_rooms_cinema_status_name_id; DROP INDEX idx_cinemas_status_name_id; DROP INDEX idx_seats_room_display_order; DROP INDEX idx_pricing_rules_active_scope_seat;`

### 4.2. Chi phí ghi (rolled-back transactions trên PostgreSQL 17.12)

| Phép ghi                           | Baseline (ms) | Indexed (ms) |                     Chênh lệch |
| ---------------------------------- | ------------: | -----------: | -----------------------------: |
| `INSERT` 200 dòng `pricing_rules`  |       `6.374` |     `12.552` | `+6.178 ms` (`+0.031 ms/dòng`) |
| `UPDATE` 30 dòng `seats` (1 phòng) |       `2.579` |      `2.772` | `+0.193 ms` (`+0.006 ms/dòng`) |

### 4.3. Kết luận kỹ thuật (không thêm migration production)

- Ở quy mô MVP (30 rạp, 120 phòng, 3,600 ghế, 1,200 quy tắc giá, 200 combo), **các chỉ mục hiện có từ `C04/C06/C07/C08` đã rất nhanh (`0.040–0.174 ms`, `2–24` shared buffers) và đạt 0 N+1**.
- Duy nhất `idx_seats_room_display_order` loại bỏ được bước `Sort` ở `Q3` (`0.110 → 0.091 ms`, `+0.193 ms` khi update phòng); các chỉ mục còn lại chưa mang lại lợi ích rõ rệt ở quy mô bảng nhỏ và làm tăng chi phí ghi `pricing_rules`.
- **Khuyến nghị:** **Không tạo migration production mới lúc này**; chỉ cân nhắc áp dụng `idx_seats_room_display_order` và `idx_pricing_rules_active_scope_seat` khi dữ liệu thực tế vượt hàng chục nghìn dòng.

---

## 5. Tổng hợp minh chứng bảo vệ TV2 (`docs/10` §4–§5)

| Hạng mục                                                                        | Bằng chứng đã merge trên `develop`                                          |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Phase 1 Spec, ERD & API contracts                                               | PR #6 (`docs/tv2-cinema-phase1-spec`)                                       |
| DB Migrations `C04/C06/C07/C08`, seeds & constraint tests                       | PR #12 (`feat/tv2-db-migrations`)                                           |
| Cinema, Room & Seat Layout APIs + OpenAPI + PG17 concurrency/locking tests      | PR #17 (`feat/tv2-cinema-room-seat-api`)                                    |
| Pricing Rules, Server Quote (`COUPLE` odd-VND, `{ trx, atTime }`) & Combos APIs | PR #25 (`feat/tv2-pricing-combo-api`)                                       |
| Admin UI Features + Shared UI v1.0 Adoption + Route fragments (`/admin/*`)      | PR #31 (`feat/tv2-admin-cinema-ui`), PR #71 (`feat/tv2-shared-ui-adoption`) |
| DB Performance Benchmark & Module READMEs                                       | PR #83 (`docs/tv2-performance-benchmark-and-evidence`)                      |
