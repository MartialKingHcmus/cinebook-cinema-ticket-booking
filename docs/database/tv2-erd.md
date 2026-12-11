# TV2 – ERD cụm rạp, rạp, phòng chiếu, sơ đồ ghế, bảng giá và combo

- **Owner:** TV2 – Bùi Nhật Bảo.
- **Ngày soạn:** 02/12/2026.
- **Trạng thái:** Draft – thiết kế đề xuất để TV1/TV3/TV4 review; TV5 review điểm giao báo cáo khi liên quan.
- **Phạm vi:** phần ERD của TV2 trong **Core DB (`core_db`)**, đầu vào ERD tổng `RF-03`, contract `RF-04`, task `T2-01`–`T2-04`.
- **Đầu ra hiện tại:** sơ đồ Mermaid, từ điển dữ liệu, PK/FK, cardinality, constraint/index và thứ tự migration. Chưa tạo/chạy migration thực tế.

## 1. Căn cứ và mức độ quyết định

| Nguồn                                                                | Nội dung áp dụng                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [00 – Yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                | Quản trị rạp/phòng/ghế/giá/combo, index, ràng buộc toàn vẹn và không xóa dữ liệu lịch sử.                                |
| [02 – Phân công TV2](../02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md) | 8 bảng đề xuất (`cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`, `combo_items`). |
| [06 – Quy tắc nhóm](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md)    | Ownership, Core DB, `snake_case`, UUID, FK/index, thứ tự migration và transaction.                                       |
| [09 – Quyết định đã chốt](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md)  | UUID server tạo, `cinema_clusters` → `cinemas` → `rooms`, ghế đôi nguyên tử, `price_vnd` integer, `timestamptz` UTC.     |
| [Use cases TV2](../requirements/tv2-user-stories-use-cases.md)       | UC-TV2-01–08, BR-01–10 và các điểm mở `O-TV2-01`–`04`.                                                                   |
| `tv3-erd.md`, `tv4-booking-erd.md`                                   | Các FK từ `showtimes` (TV3), `showtime_seats` & `booking_combos` (TV4), `user_cluster_assignments` (TV1).                |

## 2. Các bảng và ownership

| Bảng                               | Owner | Vai trò trong ERD                                                                                                              |
| ---------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------ |
| `cinema_clusters`                  | TV2   | Cụm rạp (nhóm nhiều rạp; là đối tượng phân quyền cluster của TV1).                                                             |
| `cinemas`                          | TV2   | Rạp chiếu cụ thể thuộc một cụm rạp.                                                                                            |
| `rooms`                            | TV2   | Phòng chiếu thuộc một rạp, lưu định dạng màn hình và `layout_version`.                                                         |
| `seat_types`                       | TV2   | Danh mục loại ghế (`NORMAL`, `VIP`, `COUPLE`).                                                                                 |
| `seats`                            | TV2   | Ghế vật lý trong phòng chiếu (tọa độ, mã ghế, nhóm ghế đôi, trạng thái bảo trì).                                               |
| `pricing_rules`                    | TV2   | Quy tắc giá vé theo phạm vi, loại ghế, định dạng và thời gian hiệu lực.                                                        |
| `combos`                           | TV2   | Combo bắp nước và đơn giá bán hiện hành.                                                                                       |
| `combo_items`                      | TV2   | Thành phần sản phẩm con thuộc mỗi combo.                                                                                       |
| `user_cluster_assignments`         | TV1   | Consumer tham chiếu `cinema_clusters(id)`.                                                                                     |
| `showtimes`                        | TV3   | Consumer tham chiếu `cinemas(id)` và khóa ghép `rooms(id, cinema_id)`. TV2 tạo UNIQUE (id, cinema_id) trước FK của TV3 (D-06). |
| `showtime_seats`, `booking_combos` | TV4   | Consumer tham chiếu `seats(id)` và `combos(id)`.                                                                               |

Tất cả các bảng trên đều nằm trong `core_db`. Không có FK xuyên sang `payment_db` hoặc `notification_db`.

## 3. Sơ đồ ERD đề xuất

```mermaid
erDiagram
    cinema_clusters ||--o{ cinemas : contains
    cinema_clusters ||--o{ user_cluster_assignments : scopes
    cinemas ||--o{ rooms : contains
    rooms ||--o{ seats : has
    seat_types ||--o{ seats : classifies
    seat_types ||--o{ pricing_rules : prices
    combos ||--o{ combo_items : includes

    cinemas ||--o{ showtimes : hosts
    rooms ||--o{ showtimes : uses
    seats ||--o{ showtime_seats : referenced_by
    combos ||--o{ booking_combos : referenced_by

    cinema_clusters {
        uuid id PK
        text code UK
        text name
        text address
        text status
    }
    cinemas {
        uuid id PK
        uuid cluster_id FK
        text name
        text address
        text phone
        text status
    }
    rooms {
        uuid id PK
        uuid cinema_id FK
        text name
        text screen_type
        text_arr supported_formats
        integer total_rows
        integer total_cols
        integer layout_version
        text status
    }
    seat_types {
        uuid id PK
        text code UK
        text name
        text description
    }
    seats {
        uuid id PK
        uuid room_id FK
        uuid seat_type_id FK
        text row_label
        integer seat_number
        text seat_code
        integer display_order
        integer position_x
        integer position_y
        uuid seat_group_id
        text status
    }
    pricing_rules {
        uuid id PK
        text name
        text scope_type
        uuid scope_id
        uuid seat_type_id FK
        text format
        integer price_vnd
        timestamptz valid_from
        timestamptz valid_to
        integer priority
        text status
    }
    combos {
        uuid id PK
        text name UK
        text description
        integer price_vnd
        text image_url
        text status
    }
    combo_items {
        uuid id PK
        uuid combo_id FK
        text item_name
        integer quantity
    }
    user_cluster_assignments {
        uuid user_id PK, FK
        uuid cluster_id PK, FK
    }
    showtimes {
        uuid id PK
        uuid cinema_id FK
        uuid room_id FK
    }
    showtime_seats {
        uuid id PK
        uuid seat_id FK
    }
    booking_combos {
        uuid id PK
        uuid combo_id FK
    }
```

### 3.1. Cardinality và tính bắt buộc

| Quan hệ                        | Cardinality | Ý nghĩa                                                                                                 |
| ------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------- |
| `cinema_clusters` → `cinemas`  | 1–N         | Một cụm rạp có 0..N rạp; mỗi rạp bắt buộc thuộc đúng 1 cụm (`ON DELETE RESTRICT`).                      |
| `cinemas` → `rooms`            | 1–N         | Một rạp có 0..N phòng; mỗi phòng bắt buộc thuộc đúng 1 rạp (`ON DELETE RESTRICT`).                      |
| `rooms` → `seats`              | 1–N         | Một phòng có 0..N ghế vật lý; mỗi ghế thuộc đúng 1 phòng (`ON DELETE RESTRICT`).                        |
| `seat_types` → `seats`         | 1–N         | Mỗi ghế có đúng 1 loại ghế (`NORMAL`, `VIP`, `COUPLE`).                                                 |
| `seat_types` → `pricing_rules` | 1–N         | Mỗi quy tắc giá áp cho đúng 1 loại ghế.                                                                 |
| `combos` → `combo_items`       | 1–N         | Một combo có 1..N thành phần; khi xóa combo chưa tham chiếu có thể `ON DELETE CASCADE` ở `combo_items`. |

## 4. Từ điển dữ liệu phần TV2

Áp dụng [Database Design Baseline v1](system-erd-and-order.md). TV2 sở hữu 8 bảng. Ký hiệu NN, mặc định cột và FK theo ERD tổng. Provider/consumer review và kiểm chứng PostgreSQL còn chờ.

### 4.1. `cinema_clusters`

| Cột          | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                                 |
| ------------ | --------------- | ----------------------- | ------------------------------------------------------------------------------------------ |
| `id`         | `uuid`          | NN; UUID do service cấp | PK `pk_cinema_clusters`.                                                                   |
| `code`       | `text`          | NN                      | UNIQUE theo `lower(btrim(code))` (`uq_cinema_clusters_code`); `CHECK (btrim(code) <> '')`. |
| `name`       | `text`          | NN                      | `CHECK (btrim(name) <> '')`.                                                               |
| `address`    | `text`          | NULL                    | Địa chỉ khu vực/trụ sở cụm.                                                                |
| `status`     | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))`.                                                |
| `created_at` | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                                             |
| `updated_at` | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                                        |

### 4.2. `cinemas`

| Cột          | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                                          |
| ------------ | --------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| `id`         | `uuid`          | NN                      | PK `pk_cinemas`.                                                                                    |
| `cluster_id` | `uuid`          | NN                      | FK → `cinema_clusters(id) ON DELETE RESTRICT`.                                                      |
| `name`       | `text`          | NN                      | `CHECK (btrim(name) <> '')`; UNIQUE `(cluster_id, lower(btrim(name)))` (`uq_cinemas_cluster_name`). |
| `address`    | `text`          | NN                      | `CHECK (btrim(address) <> '')`.                                                                     |
| `phone`      | `text`          | NULL                    | Số điện thoại liên hệ rạp.                                                                          |
| `status`     | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))`.                                                         |
| `created_at` | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                                                      |
| `updated_at` | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                                                 |

### 4.3. `rooms`

| Cột                 | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                                                                                                                                                                                                                                                                               |
| ------------------- | --------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`          | NN                      | PK `pk_rooms`.                                                                                                                                                                                                                                                                                                                           |
| `cinema_id`         | `uuid`          | NN                      | FK → `cinemas(id) ON DELETE RESTRICT`; thêm UNIQUE `(id, cinema_id)` trước composite FK `(room_id, cinema_id)` theo D-06. TV2/TV3 review DDL.                                                                                                                                                                                            |
| `name`              | `text`          | NN                      | `CHECK (btrim(name) <> '')`; UNIQUE `(cinema_id, lower(btrim(name)))` (`uq_rooms_cinema_name`).                                                                                                                                                                                                                                          |
| `screen_type`       | `text`          | NN                      | `CHECK (screen_type IN ('2D', '3D', 'IMAX'))`.                                                                                                                                                                                                                                                                                           |
| `supported_formats` | `text[]`        | NN; service gán         | Tập định dạng phòng hỗ trợ. Service mặc định [screenType] khi tạo không gửi supportedFormats, chuẩn hóa danh sách không trùng, không NULL; `CHECK (supported_formats <@ ARRAY['2D','3D','IMAX']::text[] AND cardinality(supported_formats) >= 1 AND screen_type = ANY(supported_formats))`, giúp TV3 kiểm tra `ROOM_FORMAT_UNSUPPORTED`. |
| `total_rows`        | `integer`       | NN; `0`                 | `CHECK (total_rows >= 0 AND total_rows <= 50)`.                                                                                                                                                                                                                                                                                          |
| `total_cols`        | `integer`       | NN; `0`                 | `CHECK (total_cols >= 0 AND total_cols <= 50)`.                                                                                                                                                                                                                                                                                          |
| `layout_version`    | `integer`       | NN; `1`                 | `CHECK (layout_version >= 1)`; tăng +1 mỗi lần cập nhật layout ghế.                                                                                                                                                                                                                                                                      |
| `status`            | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))`.                                                                                                                                                                                                                                                                                              |
| `created_at`        | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                                                                                                                                                                                                                                                                                           |
| `updated_at`        | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                                                                                                                                                                                                                                                                                      |

### 4.4. `seat_types`

| Cột           | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                  |
| ------------- | --------------- | ----------------------- | --------------------------------------------------------------------------- |
| `id`          | `uuid`          | NN                      | PK `pk_seat_types`.                                                         |
| `code`        | `text`          | NN                      | UNIQUE `uq_seat_types_code`; `CHECK (code IN ('NORMAL', 'VIP', 'COUPLE'))`. |
| `name`        | `text`          | NN                      | Tên hiển thị tiếng Việt (vd: `Ghế thường`, `Ghế VIP`, `Ghế đôi`).           |
| `description` | `text`          | NULL                    | Mô tả loại ghế.                                                             |
| `created_at`  | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                              |
| `updated_at`  | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                         |

### 4.5. `seats`

| Cột             | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                        |
| --------------- | --------------- | ----------------------- | --------------------------------------------------------------------------------- |
| `id`            | `uuid`          | NN                      | PK `pk_seats`.                                                                    |
| `room_id`       | `uuid`          | NN                      | FK → `rooms(id) ON DELETE RESTRICT`.                                              |
| `seat_type_id`  | `uuid`          | NN                      | FK → `seat_types(id) ON DELETE RESTRICT`.                                         |
| `row_label`     | `text`          | NN                      | Nhãn hàng (`A`–`Z`, `AA`...); `CHECK (btrim(row_label) <> '')`.                   |
| `seat_number`   | `integer`       | NN                      | Số ghế trong hàng (`CHECK (seat_number > 0)`).                                    |
| `seat_code`     | `text`          | NN                      | Mã ghế hiển thị (vd `A01`); UNIQUE `(room_id, seat_code)` (`uq_seats_room_code`). |
| `display_order` | `integer`       | NN                      | Thứ tự hiển thị (`CHECK (display_order >= 0)`).                                   |
| `position_x`    | `integer`       | NN                      | Tọa độ cột trên lưới (`CHECK (position_x >= 0)`).                                 |
| `position_y`    | `integer`       | NN                      | Tọa độ hàng trên lưới (`CHECK (position_y >= 0)`).                                |
| `seat_group_id` | `uuid`          | NULL                    | UUID dùng chung cho đúng 2 ghế của 1 cặp `COUPLE`; `NULL` với `NORMAL`/`VIP`.     |
| `status`        | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))` — không có `HELD`/`BOOKED`.            |
| `created_at`    | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                                    |
| `updated_at`    | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                               |

- Ràng buộc bổ sung trên `seats`:
  - `UNIQUE (room_id, row_label, seat_number)` (`uq_seats_room_row_num`).
  - `UNIQUE (room_id, position_x, position_y)` (`uq_seats_room_position`).
  - Quy tắc trong transaction tại `seats.service.js`: `0 <= position_x < room.total_cols`, `0 <= position_y < room.total_rows`; ghế `NORMAL`/`VIP` bắt buộc `seat_group_id IS NULL`; mỗi `seat_group_id` của ghế `COUPLE` có đúng 2 ghế cùng `room_id`, cùng `row_label`, cùng `position_y`, liền kề (`|x1 - x2| = 1`) và cùng `status`; ghế đã có trong `showtime_seats` không được xóa cứng hoặc đổi `seat_type_id`/`seat_group_id` khi còn suất `draft`/`on_sale` tương lai (`409 SEAT_IN_USE`).

### 4.6. `pricing_rules`

| Cột            | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                                                                                                                                                                                                                                           |
| -------------- | --------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | `uuid`          | NN                      | PK `pk_pricing_rules`.                                                                                                                                                                                                                                                                               |
| `name`         | `text`          | NN                      | Tên quy tắc giá (`CHECK (btrim(name) <> '')`).                                                                                                                                                                                                                                                       |
| `scope_type`   | `text`          | NN                      | `CHECK (scope_type IN ('GLOBAL', 'CLUSTER', 'CINEMA'))`.                                                                                                                                                                                                                                             |
| `scope_id`     | `uuid`          | NULL                    | `NULL` khi `GLOBAL`; ID cluster hoặc cinema tương ứng; `CHECK ((scope_type = 'GLOBAL' AND scope_id IS NULL) OR (scope_type <> 'GLOBAL' AND scope_id IS NOT NULL))`. Vì `scope_id` đa hình (`cinema_clusters` hoặc `cinemas`), tính tồn tại được xác minh tại `pricing.service.js` trong transaction. |
| `seat_type_id` | `uuid`          | NN                      | FK → `seat_types(id) ON DELETE RESTRICT`.                                                                                                                                                                                                                                                            |
| `format`       | `text`          | NULL                    | `NULL` (mọi định dạng) hoặc `CHECK (format IN ('2D', '3D', 'IMAX'))`.                                                                                                                                                                                                                                |
| `price_vnd`    | `integer`       | NN                      | `CHECK (price_vnd >= 0)`. Với `COUPLE`, đây là giá của **cả cặp** (`groupPriceVnd`).                                                                                                                                                                                                                 |
| `valid_from`   | `timestamptz`   | NULL                    | Bắt đầu hiệu lực (UTC).                                                                                                                                                                                                                                                                              |
| `valid_to`     | `timestamptz`   | NULL                    | Kết thúc hiệu lực (`CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to > valid_from)`).                                                                                                                                                                                                       |
| `priority`     | `integer`       | NN; `0`                 | Độ ưu tiên phụ khi cùng `scope_type` và `format`.                                                                                                                                                                                                                                                    |
| `status`       | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))`.                                                                                                                                                                                                                                                          |
| `created_at`   | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                                                                                                                                                                                                                                                       |
| `updated_at`   | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                                                                                                                                                                                                                                                  |

### 4.7. `combos` và `combo_items`

**`combos`**

| Cột           | Kiểu PostgreSQL | Null / Default          | Khóa / Ràng buộc / Ý nghĩa                                                   |
| ------------- | --------------- | ----------------------- | ---------------------------------------------------------------------------- |
| `id`          | `uuid`          | NN                      | PK `pk_combos`.                                                              |
| `name`        | `text`          | NN                      | `CHECK (btrim(name) <> '')`; UNIQUE `lower(btrim(name))` (`uq_combos_name`). |
| `description` | `text`          | NULL                    | Mô tả combo.                                                                 |
| `price_vnd`   | `integer`       | NN                      | `CHECK (price_vnd >= 0)`.                                                    |
| `image_url`   | `text`          | NULL                    | URL ảnh minh họa combo.                                                      |
| `status`      | `text`          | NN; `'ACTIVE'`          | `CHECK (status IN ('ACTIVE', 'INACTIVE'))`.                                  |
| `created_at`  | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm tạo.                                                               |
| `updated_at`  | `timestamptz`   | NN; `CURRENT_TIMESTAMP` | Thời điểm cập nhật.                                                          |

**`combo_items`**

| Cột         | Kiểu PostgreSQL | Null / Default | Khóa / Ràng buộc / Ý nghĩa           |
| ----------- | --------------- | -------------- | ------------------------------------ |
| `id`        | `uuid`          | NN             | PK `pk_combo_items`.                 |
| `combo_id`  | `uuid`          | NN             | FK → `combos(id) ON DELETE CASCADE`. |
| `item_name` | `text`          | NN             | `CHECK (btrim(item_name) <> '')`.    |
| `quantity`  | `integer`       | NN             | `CHECK (quantity > 0)`.              |

TV2 khóa phòng rồi các suất bị ảnh hưởng trước khi đổi layout. Từ khi mở bán đến lúc suất kết thúc, giữ nguyên cấu trúc ảnh hưởng tập ghế của suất. Giữ FK bảo vệ ghế đã được tham chiếu. Với draft, TV3 kiểm lại tương thích phòng, format và layout trong transaction publish theo contract.

## 5. Unique và index đúng đắn

- Unique expression cho `lower(btrim(code))` của cụm, tên rạp chuẩn hóa trong cụm, tên phòng chuẩn hóa trong rạp và tên combo chuẩn hóa toàn hệ thống.
- Unique expression `(combo_id, lower(btrim(item_name)))` của `combo_items` chặn lặp tên thành phần trong cùng combo.
- UNIQUE cho code loại ghế và các bộ khóa danh tính/tọa độ ghế ở mục 4. UNIQUE `rooms(id, cinema_id)` là khóa đích của FK ghép TV3.
- Index hỗ trợ layout, pricing lookup, filter và JOIN theo [DB-PERF-01](../implementation-backlog.md#database-performance-optimization-db-perf-01).

## 6. Thứ tự Migration và phối hợp nhóm

1. **Migration 1 (TV2):** `cinema_clusters` (bắt buộc chạy **trước** migration `user_cluster_assignments` của TV1).
2. **Migration 2 (TV2):** `cinemas`, `rooms`, `seat_types`, `seats`.
3. **Migration 3 (TV2):** `pricing_rules`, `combos`, `combo_items`.
4. **Sau các migration trên:**
   - TV1 tạo FK `user_cluster_assignments.cluster_id → cinema_clusters(id)`.
   - TV3 tạo `showtimes` với FK → `cinemas(id)` và khóa ghép `rooms(id, cinema_id)`. TV2 tạo UNIQUE (id, cinema_id) trước FK của TV3 (D-06).
   - TV4 tạo `showtime_seats` với FK → `seats(id)` và `booking_combos` với FK → `combos(id)`.
