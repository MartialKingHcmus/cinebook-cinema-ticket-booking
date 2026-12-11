# TV3 – ERD phim, thể loại và suất chiếu

- **Owner:** TV3 – Lê Hoàng Nam.
- **Ngày soạn:** 02/12/2026.
- **Trạng thái:** Draft – thiết kế đề xuất để TV1/TV2/TV4 review; TV5 review điểm giao báo cáo/hủy suất khi liên quan.
- **Phạm vi:** phần ERD của TV3 trong Core DB, đầu vào ERD tổng `RF-03`, contract `RF-04`, task `T3-01`, `T3-02`, `T3-04`.
- **Đầu ra hiện tại:** sơ đồ, từ điển dữ liệu, PK/FK, cardinality, constraint/index và kế hoạch migration. Chưa tạo/chạy migration, chưa thay schema/API hoặc xác nhận thiết kế đã được nhóm duyệt.

## 1. Căn cứ và mức độ quyết định

| Nguồn                                                                                                                                                                                   | Nội dung áp dụng                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [00 – Yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                                                                                                                                   | Quản lý phim/suất; tìm kiếm/autocomplete/filter; phân quyền; index, phân trang và bảo vệ dữ liệu.                             |
| [03 – Phân công TV3](../03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md)                                                                                                                        | Bảng movies/genres/movie_genres/showtimes đề xuất; duration dương; FK cinema/room; overlap trong transaction; bảo vệ lịch sử. |
| [06 – Quy tắc nhóm](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md)                                                                                                                       | Owner bảng, Core DB dùng chung trong service, naming, FK/index/transaction, thứ tự migration và review.                       |
| [09 – Quyết định đã chốt](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md)                                                                                                                     | UUID server tạo, cluster → cinema → room, UTC/timestamptz, 3 DB riêng, manager theo cluster, giá server và giới hạn MVP.      |
| [08 – UI context](../08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md), [10 – Minh chứng](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md)                                                  | Giờ Việt Nam, bộ lọc, dữ liệu cung cấp UI; EXPLAIN, test overlap/filter/scope và minh chứng.                                  |
| [02 – TV2](../02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md), [01 – TV1](../01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md), [04 – TV4](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md) | Bảng rạp/phòng, người dùng và các FK từ booking/ghế theo suất; chỉ tham chiếu phần của owner khác.                            |
| [User stories/use cases TV3](../requirements/tv3-user-stories-use-cases.md)                                                                                                             | UC-TV3-01–13, BR-03–12 và các điểm mở O-01–O-09; UC-TV3-14/O-10 là mở rộng.                                                   |
| [Database foundation](README.md), [API contracts](../api-contracts/README.md)                                                                                                           | Chưa có schema nghiệp vụ đã duyệt; cần review ERD/contract trước tích hợp.                                                    |

**Đã chốt:** ownership, UUID, PostgreSQL 17, Core DB, snake_case, UTC, cluster scope, không FK xuyên DB, không xóa dữ liệu đang được tham chiếu, kiểm tra overlap phía server có chống race.

**Đề xuất trong bản này:** mô hình nhiều thể loại, kiểu/nullability cột cụ thể, natural key/slug, FK ghép room–cinema, cách lưu buffer, exclusion constraint và index. Các lựa chọn này có thiết kế cụ thể để review ở mục 10, chưa là quyết định Accepted. Không lấy field từ mock UI để coi là contract; không đổi lại quyết định nền của file 09.

## 2. Các bảng và ownership

| Bảng                                                    | Owner | Vai trò trong ERD                                                                           |
| ------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------- |
| `movies`                                                | TV3   | Catalog phim và thời lượng hiện hành.                                                       |
| `genres`                                                | TV3   | Danh mục thể loại.                                                                          |
| `movie_genres`                                          | TV3   | Bảng nối N–N, có điều kiện nhóm duyệt nhiều thể loại/phim (D-01).                           |
| `showtimes`                                             | TV3   | Phim chiếu trong phòng/rạp ở thời gian xác định; trạng thái vận hành và khoảng chiếm phòng. |
| `cinema_clusters`, `cinemas`, `rooms`                   | TV2   | Chỉ thể hiện khóa/quan hệ mà TV3 cần; TV2 thiết kế và tạo migration.                        |
| `users`, `user_cluster_assignments`                     | TV1   | Người tạo suất và scope manager; TV1 thiết kế/tạo migration.                                |
| `bookings`, `showtime_seats`, `seat_holds` nếu TV4 dùng | TV4   | Consumer tham chiếu showtime; TV4 tạo bảng/FK, TV3 không viết thay.                         |

Tất cả quan hệ vật lý được nêu ở đây nằm trong **Core DB**. Payment và Notification giữ DB riêng; không có FK từ TV3 sang các DB đó. Reports của TV5 nằm trong Core, có thể đọc dữ liệu phim/suất qua repository/public interface được review; Payment/Notification Service không được trực tiếp đọc Core DB.

Không thêm bảng `search` hoặc `autocomplete`: đây là truy vấn trên catalog/lịch, không phải entity bắt buộc mới. Không thêm ghế, giá cuối, booking/payment state vào `movies`/`showtimes`.

## 3. Sơ đồ ERD đề xuất

Sơ đồ thể hiện khóa và cột quan trọng; từ điển ở mục 4 mới liệt kê đầy đủ cột TV3 đề xuất. Bảng của TV1/TV2/TV4 chỉ có các cột tham chiếu, không phải định nghĩa lại toàn bộ schema của họ. `movie_genres` chỉ áp dụng nếu D-01 được duyệt.

Sơ đồ dùng Mermaid, có thể render bằng trình đọc hỗ trợ Mermaid. Bản `docs-site` hiện hiển thị khối mã Mermaid trong trang HTML tài liệu.

```mermaid
erDiagram
    movies ||--o{ movie_genres : has
    genres ||--o{ movie_genres : categorizes
    movies ||--o{ showtimes : schedules
    cinema_clusters ||--o{ cinemas : contains
    cinemas ||--o{ rooms : contains
    cinemas ||--o{ showtimes : hosts
    rooms ||--o{ showtimes : uses
    users ||--o{ showtimes : creates
    showtimes ||--o{ bookings : referenced_by
    showtimes ||--o{ showtime_seats : referenced_by

    movies {
        uuid id PK
        text title
        text slug UK
        integer duration_minutes
        text status
    }
    genres {
        uuid id PK
        text name
        text slug UK
    }
    movie_genres {
        uuid movie_id PK, FK
        uuid genre_id PK, FK
    }
    showtimes {
        uuid id PK
        uuid movie_id FK
        uuid cinema_id FK
        uuid room_id FK
        text format
        timestamptz start_at
        timestamptz end_at
        integer buffer_minutes
        timestamptz occupied_until_at
        text status
        uuid created_by FK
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
    users {
        uuid id PK
    }
    bookings {
        uuid id PK
        uuid showtime_id FK
    }
    showtime_seats {
        uuid id PK
        uuid showtime_id FK
        uuid seat_id FK
    }
```

### 3.1. Cardinality và tính bắt buộc

| Quan hệ                           | Cardinality      | Ý nghĩa                                                                                                        |
| --------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| movies → movie_genres ← genres    | N–N qua bảng nối | Một phim có 0..N liên kết thể loại; một genre có 0..N phim. Mỗi dòng nối bắt buộc đúng một movie và một genre. |
| movies → showtimes                | 1–N              | Một phim có 0..N suất; mỗi suất bắt buộc thuộc đúng một phim.                                                  |
| cinema_clusters → cinemas → rooms | Mỗi bước 1–N     | Mỗi cinema thuộc đúng một cluster, mỗi room thuộc đúng một cinema; owner TV2 xác nhận chi tiết schema.         |
| cinemas → showtimes               | 1–N              | Mỗi suất bắt buộc có một cinema; cinema đó phải trùng cinema của room đã chọn.                                 |
| rooms → showtimes                 | 1–N              | Một room có nhiều suất ở các khoảng không chồng lấn theo policy; mỗi suất dùng một room.                       |
| users → showtimes                 | 1–N theo D-05    | Một user có thể tạo 0..N suất; bản đề xuất yêu cầu mỗi suất có một người tạo tồn tại.                          |
| showtimes → bookings              | 1–N              | Suất có 0..N booking; mỗi booking tham chiếu một suất theo thiết kế TV4 được review.                           |
| showtimes → showtime_seats        | 1–N              | Suất có 0..N dòng trạng thái ghế; unique `(showtime_id, seat_id)` do TV4 tạo.                                  |

Không dùng cardinality 1..N để ép mọi phim phải có genre hoặc suất. Nếu nghiệp vụ yêu cầu tối thiểu một genre khi công khai phim, service kiểm tra trong transaction; hai FK của bảng nối không tự bảo đảm điều đó. D-01 cần chốt quy tắc này.

## 4. Từ điển dữ liệu phần TV3

`NN` = `NOT NULL`; `NULL` = được để trống. Mọi kiểu, default và tên constraint dưới đây là thiết kế đề xuất để review, không phải migration đã chạy. Dùng `text` để chưa tự đặt giới hạn ký tự ngoài contract; độ dài vẫn phải được Zod/body limit giới hạn khi triển khai.

### 4.1. movies

| Cột                | PostgreSQL    | Null/default đề xuất             | Khóa / ràng buộc / ý nghĩa                                                                                                                          |
| ------------------ | ------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | `uuid`        | NN; server sinh                  | PK `pk_movies`; không dùng title/slug làm định danh liên module.                                                                                    |
| `title`            | `text`        | NN                               | `CHECK (btrim(title) <> '')`; không UNIQUE vì các phim khác nhau có thể trùng tên.                                                                  |
| `slug`             | `text`        | NN                               | UNIQUE `uq_movies_slug`; không rỗng, chuẩn hóa chữ thường/trim trước lưu, CHECK tương ứng. D-02 cần duyệt sinh/đổi slug.                            |
| `synopsis`         | `text`        | NULL                             | Mô tả; xử lý như dữ liệu không tin cậy ở UI. Required khi public nếu contract yêu cầu.                                                              |
| `duration_minutes` | `integer`     | NN                               | `CHECK (duration_minutes > 0)`; không tự áp một giới hạn phút tối đa chưa chốt.                                                                     |
| `director`         | `text`        | NULL                             | Tên đạo diễn dạng nội dung; chưa tạo entity người/đạo diễn riêng ngoài phạm vi.                                                                     |
| `cast_names`       | `text[]`      | NN; mảng rỗng                    | Danh sách tên diễn viên đề xuất để lưu nội dung; cấm phần tử rỗng/null bằng validation. Đây là thay cách đặt cột gợi ý `cast`, cần D-02/DTO review. |
| `poster_url`       | `text`        | NULL                             | URL poster; Zod kiểm URL/scheme theo contract, không coi regex DB là bộ kiểm URL đầy đủ.                                                            |
| `trailer_url`      | `text`        | NULL                             | URL trailer; validate như poster. Không thêm upload/media service vào ERD này.                                                                      |
| `age_rating`       | `text`        | NULL                             | Mã phân loại; tập giá trị/required theo D-02, chưa tự chọn enum.                                                                                    |
| `release_date`     | `date`        | NULL                             | Ngày phát hành theo lịch, không phải timestamp; required/range theo contract.                                                                       |
| `status`           | `text`        | NN; không gán default chưa duyệt | Danh sách cho đang chiếu/sắp chiếu/ngừng hiển thị theo D-02; CHECK tập giá trị sau review.                                                          |
| `created_at`       | `timestamptz` | NN; `CURRENT_TIMESTAMP`          | Thời điểm tạo.                                                                                                                                      |
| `updated_at`       | `timestamptz` | NN; `CURRENT_TIMESTAMP` khi tạo  | Service cập nhật khi sửa; default không tự chạy lại trên UPDATE.                                                                                    |

**Bắt buộc để lưu nháp trong bản đề xuất:** id, title, slug, duration, status và timestamps. Nullability mô tả/poster/tuổi/ngày không tự cho phép công khai phim thiếu thông tin; điều kiện publish/hiển thị phải theo D-02 và use cases O-01/O-04.

Không dùng `CHECK (release_date >= CURRENT_DATE)` vì phim đã phát hành vẫn phải tồn tại hợp lệ. Không suy status chỉ từ ngày phát hành nếu contract chưa chốt.

### 4.2. genres

| Cột          | PostgreSQL    | Null/default đề xuất            | Khóa / ràng buộc / ý nghĩa                                                                                                       |
| ------------ | ------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | `uuid`        | NN; server sinh                 | PK `pk_genres`.                                                                                                                  |
| `name`       | `text`        | NN                              | Không rỗng sau trim; UNIQUE theo `lower(btrim(name))` đề xuất ở D-02 để tránh trùng khác hoa/thường. Không tự bỏ dấu tiếng Việt. |
| `slug`       | `text`        | NN                              | UNIQUE `uq_genres_slug`, không rỗng, chuẩn hóa chữ thường/trim.                                                                  |
| `created_at` | `timestamptz` | NN; `CURRENT_TIMESTAMP`         | Thời điểm tạo.                                                                                                                   |
| `updated_at` | `timestamptz` | NN; `CURRENT_TIMESTAMP` khi tạo | Service cập nhật khi sửa.                                                                                                        |

Unique tên chuẩn hóa là **unique expression index**, không phải UNIQUE nguyên cột name; quy tắc collation/so khớp phải được review. Không thêm `deleted_at`/status genre trước khi chốt archive policy D-07.

### 4.3. movie_genres – có điều kiện D-01

| Cột        | PostgreSQL | Null/default | Khóa / ràng buộc           |
| ---------- | ---------- | ------------ | -------------------------- |
| `movie_id` | `uuid`     | NN           | PK ghép; FK → `movies.id`. |
| `genre_id` | `uuid`     | NN           | PK ghép; FK → `genres.id`. |

- PK `pk_movie_genres (movie_id, genre_id)` đồng thời chống gán trùng cùng thể loại cho cùng phim; không cần thêm UUID `id` hoặc UNIQUE trùng bộ khóa này.
- Cả hai FK dùng `ON DELETE RESTRICT`, `ON UPDATE RESTRICT` trong bản đề xuất: không cascade xóa liên kết ngoài thao tác được duyệt.
- Gán/bỏ nhiều genre phải được service kiểm tra và cập nhật trong một transaction; không dùng mảng genre IDs trên movies thay cho FK.
- Nếu nhóm chỉ duyệt một genre/phim, bỏ bảng nối và thiết kế lại bằng `movies.genre_id` sau review. Không tạo đồng thời cả hai mô hình; sơ đồ hiện tại chỉ mô tả phương án N–N để review.

### 4.4. showtimes

| Cột                 | PostgreSQL    | Null/default đề xuất            | Khóa / ràng buộc / ý nghĩa                                                                                             |
| ------------------- | ------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`        | NN; server sinh                 | PK `pk_showtimes`; ID ổn định để TV4 tham chiếu.                                                                       |
| `movie_id`          | `uuid`        | NN                              | FK → `movies.id`, bảo vệ phim đã có lịch.                                                                              |
| `cinema_id`         | `uuid`        | NN                              | FK → `cinemas.id`; cùng room_id tham gia FK ghép mục 5.2.                                                              |
| `room_id`           | `uuid`        | NN                              | Thành phần FK ghép `(room_id, cinema_id)` → `rooms(id, cinema_id)`; ràng buộc cả tồn tại phòng và phòng thuộc rạp.     |
| `format`            | `text`        | NN; không default               | CHECK trong `2D`, `3D`, `IMAX` là cách biểu diễn đề xuất; điều kiện tương thích phòng/DTO cần TV2/TV4 review.          |
| `start_at`          | `timestamptz` | NN                              | Thời điểm bắt đầu; hữu hạn; server kiểm thời gian được phép lập/bán theo policy.                                       |
| `end_at`            | `timestamptz` | NN                              | **Đề xuất D-04:** giờ phim kết thúc, server tính từ start + duration tại thời điểm lập/cập nhật hợp lệ; lớn hơn start. |
| `buffer_minutes`    | `integer`     | NN; do service gán              | D-04: snapshot 15 phút cho MVP, CHECK (= 15).                                                                          |
| `occupied_until_at` | `timestamptz` | NN; server tính                 | **Cột bổ sung đề xuất D-04:** cuối khoảng chiếm phòng sau buffer; ≥end_at; nhất quán với buffer bằng CHECK mục 6.      |
| `status`            | `text`        | NN; service tạo draft           | CHECK IN (draft, on_sale, started, completed). Không có state cancelled trong MVP.                                     |
| `created_by`        | `uuid`        | NN theo D-05                    | FK → `users.id`; lấy từ user được server xác thực, không cho client tự nhận người tạo.                                 |
| `created_at`        | `timestamptz` | NN; `CURRENT_TIMESTAMP`         | Thời điểm tạo record.                                                                                                  |
| `updated_at`        | `timestamptz` | NN; `CURRENT_TIMESTAMP` khi tạo | Service cập nhật khi sửa.                                                                                              |

Không lưu `cluster_id` trên showtimes: suy ra qua cinema; không dùng `created_by` để giới hạn manager vì manager có thể vận hành suất do người khác tạo trong cùng cluster. Scope đi qua `cinemas.cluster_id` và assignment TV1.

Không tự thêm `price_vnd`, `available_seats`, trạng thái hold/booking, số tiền payment vào showtimes. TV2 sở hữu pricing, TV4 tính giá/availability và snapshot booking theo contract. Nếu có quy tắc giá riêng cho suất phải được chốt với TV2/TV4 trước khi thêm cột/FK.

## 5. PK/FK, quan hệ phòng–rạp và bảo vệ lịch sử

### 5.1. Danh mục khóa ngoại đề xuất

Tất cả FK dưới đây đề xuất `ON UPDATE RESTRICT`, ID không đổi sau tạo. Cột bắt buộc là NN nên không thể dùng NULL để bỏ qua FK. Các FK consumer TV4 là yêu cầu bàn giao để TV4 review, không phải migration của TV3.

| Tên đề xuất                 | Bảng/cột nguồn → đích                                  | ON DELETE        | Owner tạo FK / điều kiện                                        |
| --------------------------- | ------------------------------------------------------ | ---------------- | --------------------------------------------------------------- |
| `fk_movie_genres_movie`     | movie_genres.movie_id → movies.id                      | RESTRICT         | TV3; D-01.                                                      |
| `fk_movie_genres_genre`     | movie_genres.genre_id → genres.id                      | RESTRICT         | TV3; D-01.                                                      |
| `fk_showtimes_movie`        | showtimes.movie_id → movies.id                         | RESTRICT         | TV3; movies tạo trước.                                          |
| `fk_showtimes_cinema`       | showtimes.cinema_id → cinemas.id                       | RESTRICT         | TV3; cinema UUID do TV2 xác nhận.                               |
| `fk_showtimes_room_cinema`  | showtimes.(room_id, cinema_id) → rooms.(id, cinema_id) | RESTRICT         | TV3; cần UNIQUE đích do TV2 tạo sau D-06.                       |
| `fk_showtimes_created_by`   | showtimes.created_by → users.id                        | RESTRICT         | TV3; TV1 duyệt NN/lịch sử user tại D-05.                        |
| Theo convention TV4         | bookings.showtime_id → showtimes.id                    | RESTRICT đề nghị | TV4 tạo/review; bảo vệ suất có booking mọi trạng thái.          |
| Theo convention TV4         | showtime_seats.showtime_id → showtimes.id              | RESTRICT đề nghị | TV4 tạo/review; không tự cascade xóa trạng thái ghế.            |
| Theo mô hình TV4 được duyệt | seat_holds.showtime_id → showtimes.id nếu có           | RESTRICT đề nghị | TV4 quyết định có bảng này và FK; không ép thành bảng bắt buộc. |

Phòng/rạp có suất sẽ bị FK chặn xóa cứng; phim có suất bị FK chặn xóa cứng; suất có booking/ghế/hold sẽ được FK TV4 bảo vệ. “Chưa có booking” không có nghĩa là không có tham chiếu khác. Lệnh xóa qua service còn phải theo policy D-07, không coi việc DB cho xóa là quyền nghiệp vụ được phép.

### 5.2. Vì sao cần FK ghép room–cinema

Hai FK riêng tới `cinemas.id` và `rooms.id` chỉ xác nhận mỗi ID tồn tại; vẫn có thể ghép room của rạp B với cinema A. Vì bản đề xuất giữ cinema_id trên showtimes phục vụ lọc/scope, cần bảo vệ sự trùng khớp ở DB.

```sql
-- Minh họa ràng buộc để review, không phải migration được phép chạy.
-- Bảng rooms thuộc TV2: TV2 tạo UNIQUE này bằng migration của mình.
UNIQUE (id, cinema_id)

-- Bảng showtimes thuộc TV3: tạo sau khi khóa đích tồn tại.
FOREIGN KEY (room_id, cinema_id)
  REFERENCES rooms (id, cinema_id)
  ON DELETE RESTRICT ON UPDATE RESTRICT
```

FK ghép phải trỏ tới bộ cột có PK/UNIQUE phù hợp; không dùng CHECK đọc rooms để thay FK. Đây là cơ chế từ [PostgreSQL 17 – Constraints](https://www.postgresql.org/docs/17/ddl-constraints.html), còn lựa chọn giữ cinema_id/FK ghép là đề xuất thiết kế TV3.

TV3 không tự thêm UNIQUE vào bảng rooms. TV1 chọn giữ `cinema_id` và FK ghép D-06. TV2 và TV3 cần xác nhận DDL/thứ tự trước migration. Không âm thầm bỏ FK ghép mà vẫn tuyên bố DB bảo đảm room–cinema.

## 6. Ràng buộc thời gian, overlap và race condition

### 6.1. Thời gian của suất – đề xuất D-04

- `end_at` được chốt thành giá trị của suất khi lập/cập nhật hợp lệ; không derive động mỗi lần đọc từ duration hiện tại trong movies.
- `end_at - start_at` chính là thời lượng snapshot bằng khoảng thời gian; bản này chưa thêm cột snapshot duration thứ hai gây dư thừa.
- `buffer_minutes` là snapshot khoảng dọn phòng của suất; `occupied_until_at` được service tính và lưu cùng transaction.
- Đề xuất khoảng chiếm phòng nửa mở `[start_at, occupied_until_at)`. Suất bắt đầu đúng occupied_until của suất trước không overlap; buffer cố định 15 phút theo baseline TV1.
- Sửa duration phim không tự kéo dài/thu ngắn suất cũ. Tác động lên suất tương lai/suất đã bán phải theo D-08 và O-09 của use cases; nếu cập nhật giờ suất thì kiểm tra overlap lại.

| Constraint đề xuất                | Điều kiện                                                                 |
| --------------------------------- | ------------------------------------------------------------------------- |
| `ck_showtimes_time_finite`        | `isfinite(start_at) AND isfinite(end_at) AND isfinite(occupied_until_at)` |
| `ck_showtimes_end_after_start`    | `end_at > start_at`                                                       |
| `ck_showtimes_buffer_mvp`         | `buffer_minutes = 15`                                                     |
| `ck_showtimes_occupied_after_end` | `occupied_until_at >= end_at`                                             |
| `ck_showtimes_buffer_consistent`  | `occupied_until_at - end_at = buffer_minutes * INTERVAL '1 minute'`       |

NN phải đi kèm CHECK; CHECK không thay NN. Không dùng CHECK chứa thời điểm “bây giờ” để quyết định còn được bán, hoặc CHECK đọc duration/role/room từ bảng khác; các kiểm tra động này thuộc service/transaction. Tham khảo giới hạn CHECK trong [PostgreSQL 17 – Constraints](https://www.postgresql.org/docs/17/ddl-constraints.html).

### 6.2. Chống chồng lấn ở DB – đề xuất D-09

Bản đề xuất ưu tiên transaction service và **exclusion constraint** làm lớp bảo vệ DB. PostgreSQL hỗ trợ constraint không giao nhau trên range; `btree_gist` có operator class cho UUID để ghép điều kiện cùng room. Tham khảo [Range constraints](https://www.postgresql.org/docs/17/rangetypes.html#RANGETYPES-CONSTRAINT) và [btree_gist](https://www.postgresql.org/docs/17/btree-gist.html).

```sql
-- Chỉ minh họa phương án cần TV1 review khả năng môi trường/migration.
-- Không chạy lệnh này trong task thiết kế ERD.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE showtimes
  ADD CONSTRAINT ex_showtimes_room_occupied
  EXCLUDE USING gist (
    room_id WITH =,
    tstzrange(start_at, occupied_until_at, '[)') WITH &&
  );
```

**Giả định của bản đề xuất:** mọi dòng showtime trong MVP đều đại diện một khoảng chiếm phòng, kể cả chưa mở bán, started/completed. Constraint trên không có predicate theo status. Nếu duyệt draft không chiếm phòng hoặc thêm cancelled để giải phóng lịch, D-03/D-09 phải chốt tập status/predicate rồi sửa thiết kế; không tự thêm cancelled hoặc tự bỏ completed khỏi constraint.

Điều kiện giao nhau tương ứng: `new_start < old_occupied_until AND new_occupied_until > old_start`. UNIQUE `(room_id, start_at)` không đủ vì hai suất có giờ bắt đầu khác nhau vẫn có thể chồng lấn. Cũng không dùng CHECK theo từng dòng để thay constraint liên dòng.

### 6.3. Transaction và trường hợp không dùng extension

Luồng service đề xuất sau khi policy được review:

1. Xác minh auth/role; bắt đầu transaction Core; khi sửa thì đọc/khóa suất và kiểm tra scope, trường được sửa/booking theo protocol đã thống nhất TV4.
2. Xác minh phim, room/cinema/cluster, format, thời gian; tính end/buffer/occupied_until trên server.
3. Kiểm tra overlap để trả thông báo nghiệp vụ; INSERT/UPDATE cùng transaction. Exclusion constraint vẫn chặn được request cạnh tranh lọt qua bước kiểm tra.
4. Commit; map lỗi exclusion đúng constraint thành 409 lịch trùng, không lộ SQL. Lỗi deadlock/retry cần contract, không coi mọi lỗi DB là 409.
5. Khi sửa giữ nguyên ID; cập nhật query/cache/consumer theo contract. Không giữ DB transaction qua HTTP Payment/Notification.

Nếu hạ tầng không cho `btree_gist`, phương án thay thế phải được duyệt: dùng `READ COMMITTED`, khóa **row phòng tồn tại** trong rooms (`FOR UPDATE`) trước khi truy vấn overlap bằng statement tiếp theo; mọi đường tạo/sửa/chuyển trạng thái làm thay đổi khoảng chiếm phòng phải theo cùng protocol. Khi chuyển phòng, khóa phòng cũ/mới theo thứ tự UUID ổn định và thống nhất thứ tự khóa với TV2/TV4. Không chỉ khóa các suất đã tìm thấy, vì phòng chưa có suất thì không có row suất nào để khóa. Cần TV2 review giao thức khóa bảng họ sở hữu. Cơ chế khóa transaction dựa trên [PostgreSQL 17 – Explicit Locking](https://www.postgresql.org/docs/17/explicit-locking.html).

Phương án khóa ở service không bảo vệ writer bỏ qua protocol. Chỉ chọn nó sau review và test cạnh tranh DB; không kết luận đã đạt chống overlap khi mới vẽ ERD. Bản này không chạy/install extension hoặc khóa dữ liệu thật.

### 6.4. Ngày Việt Nam và bộ lọc

Không thêm cột `show_date` chỉ để sao chép ngày từ start_at, tránh lệch giữa UTC và ngày Việt Nam. Server chuyển ngày lịch Việt Nam thành cận UTC và query start_at theo semantics được duyệt. Ví dụ ngày 02/12/2026 là `[2026-12-01T17:00:00Z, 2026-12-02T17:00:00Z)` nếu lọc theo ngày bắt đầu; suất qua nửa đêm/khung giờ theo use cases O-05.

Đây là đề xuất query theo range, không chốt mọi bộ lọc về kiểu start_at nếu consumer chưa review. Trạng thái `on_sale` một mình không đủ bảo đảm còn được đặt: server vẫn kiểm thời gian/điều kiện bán hiện hành với TV4. FK và CHECK enum không thực thi vòng đời on_sale → started → completed; service/transition contract làm việc đó.

## 7. Unique, index và truy vấn cần phục vụ

### 7.1. Ràng buộc duy nhất

| Tên đề xuất                              | Cột/biểu thức           | Tác dụng / giới hạn                                                                                   |
| ---------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `pk_movies`, `pk_genres`, `pk_showtimes` | id trên từng bảng       | UUID duy nhất và không NULL.                                                                          |
| `pk_movie_genres`                        | (movie_id, genre_id)    | Không trùng cặp; không có id phụ.                                                                     |
| `uq_movies_slug`, `uq_genres_slug`       | slug của bảng tương ứng | Đề xuất duy nhất toàn bảng kể cả phim ẩn; không tự tái sử dụng slug sau archive. D-02/D-07 cần duyệt. |
| `uq_genres_name_normalized`              | lower(btrim(name))      | Unique expression index; chỉ sau review D-02.                                                         |
| TV2 đặt tên                              | rooms.(id, cinema_id)   | Khóa đích cho FK ghép; chỉ TV2 tạo. Không thay PK rooms.id.                                           |

PK/UNIQUE đã có index bảo vệ; FK không tự tạo index ở phía con, cần đánh giá index riêng. Xem [PostgreSQL 17 – Foreign keys](https://www.postgresql.org/docs/17/ddl-constraints.html#DDL-CONSTRAINTS-FK).

### 7.2. Index bổ sung đề xuất, cần EXPLAIN trước khi chốt

| Tên đề xuất                    | Bảng/cột                           | Truy vấn được phục vụ                                                                                      |
| ------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ix_movie_genres_genre_movie`  | movie_genres(genre_id, movie_id)   | Lọc phim theo genre; PK đã phục vụ chiều movie → genre, không tạo lại index movie_id đơn trùng tiền tố.    |
| `ix_movies_status_release_id`  | movies(status, release_date, id)   | Tab/trạng thái và phân trang với sort phù hợp. NULL release_date phải có thứ tự được contract xác định.    |
| `ix_showtimes_movie_start_id`  | showtimes(movie_id, start_at, id)  | Lịch theo phim/ngày và các tham chiếu movie.                                                               |
| `ix_showtimes_cinema_start_id` | showtimes(cinema_id, start_at, id) | Lịch rạp/ngày, filter scope.                                                                               |
| `ix_showtimes_room_start_id`   | showtimes(room_id, start_at, id)   | Lịch theo phòng, hỗ trợ kiểm tra FK/phòng và phương án overlap. GiST exclusion có vai trò khác B-tree này. |
| `ix_showtimes_created_by`      | showtimes(created_by)              | Kiểm tra FK user/audit nếu truy vấn cần.                                                                   |
| Có điều kiện D-10              | movies GIN(title gin_trgm_ops)     | Nếu duyệt search `ILIKE '%q%'` và dữ liệu/EXPLAIN chứng minh cần pg_trgm.                                  |

Không tạo index status/format riêng chỉ vì các cột này xuất hiện trong filter; nếu EXPLAIN cho thấy có ích thì bổ sung migration sau. Không tạo sẵn mọi tổ hợp filter. Filter thời gian toàn hệ thống có thể cần index start_at-leading riêng, TV3/TV5 xác nhận bằng truy vấn thật. Unique `(showtime_id, seat_id)` và index FK booking/hold do TV4 sở hữu.

Search/autocomplete vẫn là truy vấn có binding, sort allowlist và pagination/giới hạn. B-tree tên thông thường không được coi là đủ cho mọi tìm chuỗi con. `pg_trgm` hỗ trợ LIKE/ILIKE qua GIN/GiST; chuỗi không có trigram hữu ích có thể vẫn quét rộng. Không tự thêm bỏ dấu/fuzzy search từ quyết định index. Xem [PostgreSQL 17 – pg_trgm index support](https://www.postgresql.org/docs/17/pgtrgm.html#PGTRGM-INDEX).

## 8. Phân quyền và các ràng buộc thuộc service

| Bất biến                                        | DB bảo vệ                                  | Service/contract phải làm thêm                                                                                             |
| ----------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Phim/genre/room/cinema/user tồn tại             | PK/FK, NN                                  | Kiểm quyền đọc/ghi, trạng thái active/hidden và thông báo an toàn.                                                         |
| Room thuộc đúng cinema                          | FK ghép D-06, TV2/TV3 review DDL           | TV2 xác minh room có thể dùng/format tương thích; scope cinema → cluster → assignment TV1.                                 |
| Manager chỉ quản lý cluster được gán            | FK chỉ bảo vệ tham chiếu, không biết actor | Auth/role/scope cả nguồn/đích khi đổi phòng, không dựa vào created_by/client cinemaId.                                     |
| Duration dương, end sau start, buffer nhất quán | CHECK + NN                                 | Tính theo duration/policy server, tránh sửa lịch đã bán trái D-08.                                                         |
| Không overlap cùng phòng                        | Exclusion nếu D-09 duyệt                   | Transaction, guard thay đổi, thông báo 409 và test concurrency. Nếu dùng fallback thì protocol khóa là điều kiện bắt buộc. |
| Mã trạng thái/format hợp lệ                     | CHECK tập giá trị sau review               | Guard chuyển trạng thái, thời điểm mở bán/bắt đầu/kết thúc và quyền actor.                                                 |
| Giá/ghế đúng theo suất                          | Bảng/constraint TV2/TV4                    | TV4 xác minh seat thuộc room và tính giá server, snapshot booking. Không thêm booked lên bảng seats TV2 hoặc movies TV3.   |
| Dữ liệu lịch sử không mất                       | RESTRICT FK và không cascade               | Archive/hủy theo policy, không trực tiếp xóa/thay trạng thái booking/payment của owner khác.                               |

TV4 phải phối hợp race giữa **sửa room/thời gian suất** và **tạo hold/booking**: không đủ chỉ kiểm tra “chưa có booking” bằng SELECT rời rạc. D-08 cần chung protocol khóa/guard suất hoặc chính sách bất biến sau publish phù hợp; bản ERD này không tự chốt lựa chọn đó.

## 9. Thứ tự migration/seed khi thiết kế được duyệt

Không tạo file migration trong task này. Tên cụ thể dùng timestamp/convention chung; mỗi bước do owner thực hiện, migration đã merge không sửa.

| Bước | Owner               | Đầu ra / phụ thuộc                                                                                                                                   |
| ---- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | TV2                 | cinema_clusters → cinemas → rooms; D-06 UNIQUE rooms(id, cinema_id) trước FK TV3.                                                                    |
| 2    | TV1                 | users; user_cluster_assignments sau cinema_clusters. FK created_by chỉ phụ thuộc users, scope còn phụ thuộc assignment.                              |
| 3    | TV3                 | movies, genres và constraint/index nội bộ; có thể làm độc lập bước 1/2 sau review phần này.                                                          |
| 4    | TV3                 | movie_genres sau movies/genres, chỉ nếu D-01 được duyệt.                                                                                             |
| 5    | TV1 điều phối + TV3 | Xác minh quyền/có extension btree_gist trên môi trường nếu chọn D-09; migration extension theo quy ước được review, không tự sửa Compose/dependency. |
| 6    | TV3                 | showtimes sau movies/cinemas/rooms/users và khóa đích D-06; CHECK/EXCLUDE/index được duyệt.                                                          |
| 7    | TV4                 | showtime_seats, hold nếu có, bookings và FK tới showtimes/ghế/user theo ERD tổng TV4.                                                                |
| 8    | Các owner           | Seed user/admin/assignment + rạp/phòng → phim/genre/liên kết → suất → dữ liệu demo booking/payment theo contract. Không PII thật.                    |

`down` thực hiện ngược phụ thuộc trong DB test; phải gỡ FK consumer trước khi drop showtimes. TV3 không tự drop bảng TV4/TV2, không drop extension dùng chung hoặc reset volume để migration pass. Migrate từ DB trống, seed lặp theo hướng dẫn và thử rollback chỉ trong môi trường kiểm thử được phép.

## 10. Các lựa chọn thiết kế cần review

| ID   | Đề xuất cụ thể trong bản ERD                                                                                                              | Liên hệ use cases / reviewer                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| D-01 | Dùng movie_genres N–N, PK ghép; chưa ép phim tối thiểu một genre ở DB.                                                                    | O-01; TV3/TV1 xác nhận cardinality và required khi public.                         |
| D-02 | Cột/type/nullability/default; slug unique toàn bảng, name genre unique chuẩn hóa; cast_names text[]; text + CHECK enum sau khi chốt.      | O-01/O-04/O-06; TV3 chuẩn bị, TV1 convention; TV4/TV5 review consumer nếu đổi DTO. |
| D-03 | State ban đầu và full enum phim/suất, tập suất chiếm phòng; mở bán lặp, draft/cancelled nếu có. Không default draft hay on_sale tự động.  | O-02/O-07; TV3/TV4, TV1 review.                                                    |
| D-04 | end_at = kết thúc phim; end_at lưu cố định cho suất; buffer_minutes snapshot + occupied_until_at; range nửa mở. TV1 chốt 15 phút.         | O-03/O-05/O-09; TV3/TV2/TV4.                                                       |
| D-05 | created_by NN, FK users RESTRICT; seed cần admin tồn tại; cơ chế giữ lịch sử user và cập nhật updated_at do service.                      | TV1/TV3 review; không tự thêm user hệ thống hoặc cho NULL.                         |
| D-06 | Giữ cinema_id + FK ghép để DB bảo vệ room/cinema; TV2 thêm UNIQUE đích qua migration của TV2.                                             | O-01/O-08; TV2/TV3/TV1; consumer TV4 xác nhận ID/quan hệ.                          |
| D-07 | RESTRICT mọi FK đề xuất; không cascade hoặc thêm soft-delete ngầm; policy xóa/archive, tái sử dụng slug/genre cần chốt.                   | O-04; TV3/TV4; TV1/TV2 khi liên quan.                                              |
| D-08 | Sửa phim/duration/room/time/status có booking; protocol đồng thời với hold/booking và bảo vệ lịch sử.                                     | O-09; TV3/TV4, TV2/TV5 nếu ảnh hưởng.                                              |
| D-09 | Ưu tiên EXCLUDE GiST + btree_gist trên mọi row lịch MVP; fallback row phòng lock chỉ sau review. Predicate thay đổi nếu state policy đổi. | O-02/O-03; TV1 môi trường, TV2 room lock, TV3/TV4 integration.                     |
| D-10 | Danh sách index ứng viên, search pg_trgm có điều kiện; semantics filter/giới hạn/sort và null ordering.                                   | O-05/O-06; TV3, TV1 shared/môi trường, TV5 query reports.                          |

Tất cả D-* hiện **chờ review**, không giả định đã có approval/PR. Nếu nhóm đổi quan hệ/constraint/field, cập nhật ERD, OpenAPI/Zod, mock, test và consumer cùng đợt triển khai. Quyết định mới ảnh hưởng kiến trúc đi qua ADR theo [quy tắc ADR](../adr/README.md), không tạo ADR chọn lại UUID/UTC/ownership.

Hủy suất có booking vẫn là mở rộng UC-TV3-14/O-10, không thêm bảng/refund state vào ERD MVP. Nếu triển khai phải review lại state, exclusion predicate, lịch sử booking và quy trình TV3/TV4/TV5; không suy policy hủy suất từ cutoff hủy booking 2 giờ.

## 11. Kịch bản kiểm chứng ERD trước khi nghiệm thu migration

Các dòng là kế hoạch, chưa phải test đã pass.

| ID      | Kiểm chứng                                                                                                  | Cơ chế cần chứng minh                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ERD-T01 | UUID trùng, PK/field NN rỗng, title/name trắng, duration ≤0.                                                | PK/NN/CHECK; schema service kiểm field theo contract.                   |
| ERD-T02 | Slug trùng; genre trùng theo chuẩn hóa đã duyệt; phim cùng tên nhưng khác ID.                               | Unique đúng phạm vi, không UNIQUE title.                                |
| ERD-T03 | Gán trùng genre/movie, FK không tồn tại, đổi nhiều genre gặp lỗi.                                           | PK ghép/FK và transaction không lưu dở dang.                            |
| ERD-T04 | Cinema A + room của cinema B; xóa/di chuyển room đã có suất.                                                | FK ghép RESTRICT; không chỉ kiểm mỗi ID tồn tại.                        |
| ERD-T05 | User tạo suất không tồn tại, xóa user đã tạo suất.                                                          | created_by FK/policy D-05; role thật kiểm ở service.                    |
| ERD-T06 | end trước/bằng start; buffer khác 15; occupied_until sai buffer, timestamp vô hạn.                          | NN + CHECK thời gian, buffer nhất quán.                                 |
| ERD-T07 | Suất cùng phòng overlap, cùng giờ khác phòng, update không tự trùng, biên liền nhau đúng occupied_until_at. | Exclusion hoặc fallback duyệt, không dùng UNIQUE start để thay overlap. |
| ERD-T08 | Hai transaction tạo suất overlap trong room chưa có suất; sửa suất đổi room đồng thời.                      | Test concurrency trên PostgreSQL test, không chỉ unit tính khoảng.      |
| ERD-T09 | Sửa duration phim không tự đổi giờ suất cũ; update suất đã có booking và race với hold.                     | Snapshot khoảng thời gian và protocol chung TV4 theo D-08.              |
| ERD-T10 | Xóa phim/genre/suất đang được tham chiếu; lỗi giữa transaction.                                             | Không cascade mất lịch sử; rollback đúng, không thay bảng owner khác.   |
| ERD-T11 | Manager A sửa suất/rạp/room B; state/format sai và mở bán sai thời điểm.                                    | FK không thay authorization/transition; service chặn ở server.          |
| ERD-T12 | Ngày Việt Nam/qua nửa đêm; query movie/cinema/genre, phân trang/sort, EXPLAIN.                              | UTC nhất quán, index phù hợp, tránh N+1; số đo thật với dataset demo.   |
| ERD-T13 | Migrate DB trống, seed, down/up theo thứ tự không phá phụ thuộc.                                            | Owner/order FK/extension được review, không reset DB chung.             |

## 12. Review và điều kiện bàn giao

- [ ] TV3 xác nhận bảng/cột/khóa và liên kết với use cases, hoàn thiện D-* cho phần chuẩn bị code.
- [ ] TV2 xác nhận cinema/room/cluster, FK ghép và UNIQUE đích; TV3 không tự tạo migration bảng TV2.
- [ ] TV1 xác nhận users/created_by, scope, convention, extension/môi trường và thứ tự ERD tổng; review link mục lục/database chung trước merge.
- [ ] TV4 xác nhận showtime ID, FK booking/ghế/hold, state/time, sửa suất có booking và protocol concurrency.
- [ ] TV5 xác nhận field/filter phim–suất phục vụ reports; hủy/refund chỉ nếu làm mở rộng.
- [ ] Đưa phần TV3 vào ERD tổng Core/Payment/Notification, thể hiện ranh giới API thay vì FK xuyên DB.
- [ ] Contract/OpenAPI/schema/mock của cặp phụ thuộc được duyệt trước tích hợp; ERD Draft không thay contract.
- [ ] Khi triển khai migration, gắn PR/test output/EXPLAIN và reviewer theo file 10; không đánh dấu RF-03/RF-04/T3-01–04 Done từ tài liệu này.

Bản này chỉ thiết kế phần TV3 và ghi rõ các thay đổi đề nghị owner khác review. Không có bảng, constraint, extension hoặc index nào được áp dụng vào database trong task thiết kế.
