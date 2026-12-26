# TV2 — Báo cáo Đánh giá Hiệu năng DB (`DB-PERF-01`) & Minh chứng Bảo vệ

- **Owner:** TV2 — Bùi Nhật Bảo (`@kioma1305`)
- **Phạm vi:** `cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`, `combo_items`
- **Đối chiếu yêu cầu:** `docs/implementation-backlog.md` (`T2-04`, `DB-PERF-01`), `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` (§4, §5)
- **Bộ đo tái lập:** `services/core-service/tests/tv2-performance-benchmark.db.test.js`

---

## 1. Kiểm kê chỉ mục hiện có (`C04`, `C06`, `C07`, `C08`)

| Bảng              | Chỉ mục / Ràng buộc hiện có                                                         | Định nghĩa                                                                                               | Ghi chú truy vấn                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `cinema_clusters` | `pk_cinema_clusters`, `uq_cinema_clusters_code`                                     | `(id)`, `(lower(btrim(code)))`                                                                           | Đủ cho lookup theo `id` và check trùng `code`.                                                                                  |
| `cinemas`         | `pk_cinemas`, `uq_cinemas_cluster_name`                                             | `(id)`, `(cluster_id, lower(btrim(name)))`                                                               | `cluster_id` đã có prefix index; public `GET /api/v1/cinemas` lọc `status = 'ACTIVE' ORDER BY name, id` chưa có chỉ mục hỗ trợ. |
| `rooms`           | `pk_rooms`, `uq_rooms_id_cinema`, `uq_rooms_cinema_name`                            | `(id)`, `(id, cinema_id)`, `(cinema_id, lower(btrim(name)))`                                             | `cinema_id` đã có prefix index; `ORDER BY name, id` khi lọc `status` vẫn cần `Sort`.                                            |
| `seat_types`      | `pk_seat_types`, `uq_seat_types_code`                                               | `(id)`, `(code)`                                                                                         | Bảng danh mục cố định 3 dòng (`NORMAL`, `VIP`, `COUPLE`).                                                                       |
| `seats`           | `pk_seats`, `uq_seats_room_code`, `uq_seats_room_row_num`, `uq_seats_room_position` | `(id)`, `(room_id, seat_code)`, `(room_id, row_label, seat_number)`, `(room_id, position_x, position_y)` | `listSeatsByRoom` lọc `room_id` và `ORDER BY display_order ASC, seat_number ASC, id ASC` cần `Sort` nếu phòng lớn.              |
| `pricing_rules`   | `pk_pricing_rules`                                                                  | `(id)`                                                                                                   | **Chưa có secondary index.** Mọi yêu cầu `POST /api/v1/pricing/quote` (`findCandidateQuoteRules`) quét toàn bảng (`Seq Scan`).  |
| `combos`          | `pk_combos`, `uq_combos_name`                                                       | `(id)`, `(lower(btrim(name)))`                                                                           | `GET /api/v1/combos` lọc `status = 'ACTIVE' ORDER BY name, id` chưa có chỉ mục hỗ trợ.                                          |
| `combo_items`     | `pk_combo_items`, `uq_combo_items_combo_name`                                       | `(id)`, `(combo_id, lower(btrim(item_name)))`                                                            | `combo_id` đã là cột đầu của unique index → `WHERE combo_id = ANY(?)` dùng index trực tiếp.                                     |

---

## 2. Chứng minh không có lỗi N+1

Bộ test `tv2-performance-benchmark.db.test.js` đếm trực tiếp số câu SQL phát sinh qua sự kiện `query` của Knex trên PostgreSQL 17:

| Repository method                   | Số SQL (`pageSize` nhỏ)                                                                                                     | Số SQL (`pageSize` lớn)                                     | Kết luận  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------- |
| `cinemasRepository.listCinemas`     | `2` (`COUNT` + `SELECT`)                                                                                                    | `2` (`pageSize=30`)                                         | **0 N+1** |
| `roomsRepository.listRoomsByCinema` | `2` (`COUNT` + `SELECT`)                                                                                                    | `2`                                                         | **0 N+1** |
| `seatsRepository.listSeatsByRoom`   | `1` (`JOIN seat_types`)                                                                                                     | `1`                                                         | **0 N+1** |
| `combosRepository.listCombos`       | Hằng số (`<= 6`, gồm `REPEATABLE READ` tx + `COUNT` + `SELECT combos` + batch `SELECT combo_items WHERE combo_id IN (...)`) | Bằng đúng số SQL ở `pageSize=10` khi tăng lên `pageSize=50` | **0 N+1** |

---

## 3. Quy mô tập đo tất định & 5 truy vấn đại diện

Tập dữ liệu tổng hợp tất định trong `tv2-performance-benchmark.db.test.js` (chạy trên schema cô lập `tv2_perf_*`, chạy `VACUUM ANALYZE` trên 8 bảng TV2 giữa pha Baseline và pha Indexed):

- **10** `cinema_clusters`, **30** `cinemas`, **120** `rooms`, **3,600** `seats` (gồm `NORMAL`, `VIP` và đầy đủ cặp `COUPLE` có `seat_group_id`), **1,200** `pricing_rules` (`GLOBAL`/`CLUSTER`/`CINEMA`, `2D`/`3D`/`IMAX`, `ACTIVE`/`INACTIVE`), **200** `combos` và **600** `combo_items`.
- 5 truy vấn đại diện đo `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`:
  - `Q1_cinemas_active_list`: `GET /api/v1/cinemas` (`JOIN cinema_clusters cl ON cl.id = c.cluster_id WHERE cl.status = 'ACTIVE' AND c.status = 'ACTIVE' ORDER BY c.name ASC, c.id ASC LIMIT 20`).
  - `Q2_rooms_by_cinema_active`: `GET /api/v1/cinemas/:cinemaId/rooms` (`cinema_id = ? AND status = 'ACTIVE' ORDER BY name ASC, id ASC LIMIT 20`).
  - `Q3_seats_by_room_ordered`: `GET /api/v1/rooms/:roomId/seats` (`JOIN seat_types WHERE room_id = ? ORDER BY display_order ASC, seat_number ASC, id ASC`).
  - `Q4_pricing_quote_candidates`: `POST /api/v1/pricing/quote` (`findCandidateQuoteRules` cho `CINEMA > CLUSTER > GLOBAL`, `format`, `status = 'ACTIVE'`, `[valid_from, valid_to)`).
  - `Q5_combos_active_list`: `GET /api/v1/combos` (`status = 'ACTIVE' ORDER BY name ASC, id ASC LIMIT 20`).

---

## 4. Đề xuất 5 chỉ mục ứng viên (chưa thêm vào migration production)

Toàn bộ chỉ mục đề xuất đều nằm trên bảng thuộc quyền sở hữu của TV2, không sửa các migration đã merge (`C04`, `C06`, `C07`, `C08`), và được kiểm chứng rollback `DROP INDEX` khôi phục nguyên trạng danh sách `pg_indexes` trong suite benchmark:

| #   | Tên chỉ mục                           | Bảng            | DDL đề xuất                                                                                                                      | Tác dụng chính                                                                   |
| --- | ------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | `idx_pricing_rules_active_scope_seat` | `pricing_rules` | `CREATE INDEX idx_pricing_rules_active_scope_seat ON pricing_rules (scope_type, scope_id, seat_type_id) WHERE status = 'ACTIVE'` | Tránh `Seq Scan` trên hot-path `POST /api/v1/pricing/quote` và checkout `T4-02`. |
| 2   | `idx_seats_room_display_order`        | `seats`         | `CREATE INDEX idx_seats_room_display_order ON seats (room_id, display_order, seat_number, id)`                                   | Loại bỏ `Sort` khi tải sơ đồ ghế theo `display_order, seat_number, id`.          |
| 3   | `idx_cinemas_status_name_id`          | `cinemas`       | `CREATE INDEX idx_cinemas_status_name_id ON cinemas (status, name, id)`                                                          | Hỗ trợ `GET /api/v1/cinemas` public không cần `Sort`.                            |
| 4   | `idx_rooms_cinema_status_name_id`     | `rooms`         | `CREATE INDEX idx_rooms_cinema_status_name_id ON rooms (cinema_id, status, name, id)`                                            | Hỗ trợ `GET /api/v1/cinemas/:cinemaId/rooms` theo trạng thái và tên.             |
| 5   | `idx_combos_status_name_id`           | `combos`        | `CREATE INDEX idx_combos_status_name_id ON combos (status, name, id)`                                                            | Hỗ trợ `GET /api/v1/combos` public không cần `Sort`.                             |

- **Rollback DDL:** `DROP INDEX idx_combos_status_name_id; DROP INDEX idx_rooms_cinema_status_name_id; DROP INDEX idx_cinemas_status_name_id; DROP INDEX idx_seats_room_display_order; DROP INDEX idx_pricing_rules_active_scope_seat;`
- **Đo dung lượng index & chi phí ghi (`TV2_DB_PERF_01`):** Suite `tv2-performance-benchmark.db.test.js` đo trực tiếp `pg_relation_size(index::regclass)` cho cả 5 chỉ mục ứng viên và chi phí ghi trước/sau chỉ mục trong transaction rollback (INSERT 200 `pricing_rules`, UPDATE 30 `seats` của 1 phòng), in JSON đầy đủ `baseline`, `indexed`, `indexSizesBytes`, `writeCosts` trong log CI PostgreSQL 17.12 để đối chiếu trước khi mở PR migration riêng.

---

## 5. Tổng hợp minh chứng bảo vệ TV2 (`docs/10` §4–§5)

| Hạng mục                                                                        | Bằng chứng đã merge trên `develop`                                          |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Phase 1 Spec, ERD & API contracts                                               | PR #6 (`docs/tv2-cinema-phase1-spec`)                                       |
| DB Migrations `C04/C06/C07/C08`, seeds & constraint tests                       | PR #12 (`feat/tv2-db-migrations`)                                           |
| Cinema, Room & Seat Layout APIs + OpenAPI + PG17 concurrency/locking tests      | PR #17 (`feat/tv2-cinema-room-seat-api`)                                    |
| Pricing Rules, Server Quote (`COUPLE` odd-VND, `{ trx, atTime }`) & Combos APIs | PR #25 (`feat/tv2-pricing-combo-api`)                                       |
| Admin UI Features + Shared UI v1.0 Adoption + Route fragments (`/admin/*`)      | PR #31 (`feat/tv2-admin-cinema-ui`), PR #71 (`feat/tv2-shared-ui-adoption`) |
| DB Performance Benchmark & Module READMEs                                       | PR hiện tại (`docs/tv2-performance-benchmark-and-evidence`)                 |
