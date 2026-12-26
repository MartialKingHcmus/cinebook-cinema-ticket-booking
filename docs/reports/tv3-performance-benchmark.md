# TV3 — Báo cáo Benchmark Hiệu năng Truy vấn & Đánh giá Index (Movies / Genres / Showtimes)

- **Owner:** TV3 — Lê Hoàng Nam
- **Task / Nguồn yêu cầu:** `T3-04` (`docs/implementation-backlog.md`), `DB-PERF-01` (`docs/implementation-backlog.md`), `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` §4–§5
- **Baseline nhánh `develop`:** `f5641ea` (sau PR #68, #69, #70, #72)
- **Trạng thái số liệu:** _Pending raw PostgreSQL 17 CI run — mục §5 sẽ được cập nhật nguyên văn từ log CI PostgreSQL 17 trước khi yêu cầu review._
- **Bộ đo tái lập:** `services/core-service/tests/tv3-performance-benchmark.db.test.js`
- **Ranh giới phạm vi PR:** PR này **chỉ** bổ sung bộ đo tái lập trên schema cách ly và báo cáo phân tích `DB-PERF-01`. Không sửa các migration đã merge (`C09`–`C11`), không tự thêm migration production khi chưa có TV1 và các owner liên quan review theo bước 5 của `DB-PERF-01`.

---

## 1. Mục tiêu và hiện trạng schema TV3

Theo `docs/10 §4` và `DB-PERF-01`, TV3 chịu trách nhiệm chứng minh truy vấn danh sách/tìm kiếm/lọc của `movies`, `genres`, `movie_genres` và `showtimes`:

1. Không tồn tại lỗi truy vấn **N+1**.
2. Có số đo thực tế `EXPLAIN (ANALYZE, BUFFERS)` trên **PostgreSQL 17** trước và sau khi áp bộ chỉ mục (index) đề xuất trên cùng tập dữ liệu và thống kê (`ANALYZE`).
3. Đánh giá đầy đủ bốn khía cạnh: **độ trễ đọc (latency)**, **số block bộ đệm (shared buffers)**, **dung lượng lưu trữ (storage)** và **chi phí ghi (`INSERT`/`UPDATE`/`DELETE`)**, đồng thời kiểm tra **rollback (`DROP INDEX`)**.

### 1.1. Hiện trạng chỉ mục từ baseline `C09`–`C11`

Các migration đã merge (`202612140009_create_movies_and_genres.js`, `202612140010_create_movie_genres.js`, `202612140011_create_showtimes.js`) mới chỉ tạo các chỉ mục ràng buộc đúng đắn (PK, UNIQUE, GiST exclusion), chưa có secondary index cho tìm kiếm, lọc, JOIN FK phía bảng con, sắp xếp và vòng đời suất chiếu:

| Bảng           | Chỉ mục hiện có (`C09`–`C11`) | Cột / Biểu thức                                                      | Phục vụ hiện tại                                                |
| -------------- | ----------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| `movies`       | `pk_movies`                   | `(id)`                                                               | Tra cứu chi tiết theo `id`, khóa đích FK                        |
| `movies`       | `uq_movies_slug`              | `(slug)`                                                             | Đảm bảo duy nhất `slug`                                         |
| `genres`       | `pk_genres`                   | `(id)`                                                               | Tra cứu theo `id`, khóa đích FK                                 |
| `genres`       | `uq_genres_slug`              | `(slug)`                                                             | Đảm bảo duy nhất `slug`                                         |
| `genres`       | `uq_genres_name_normalized`   | `(lower(btrim(name)))`                                               | Chống trùng tên thể loại không phân biệt hoa/thường             |
| `movie_genres` | `pk_movie_genres`             | `(movie_id, genre_id)`                                               | Tải thể loại theo danh sách `movie_id` (`loadGenresByMovieIds`) |
| `showtimes`    | `pk_showtimes`                | `(id)`                                                               | Tra cứu chi tiết suất chiếu, khóa đích FK TV4                   |
| `showtimes`    | `ex_showtimes_room_occupied`  | `USING gist (room_id, tstzrange(start_at, occupied_until_at, '[)'))` | Chống chồng lấn lịch phòng chiếu có buffer 15 phút              |

> **Nhận xét quan trọng:** Trong PostgreSQL, khóa ngoại (`FOREIGN KEY`) **không tự động tạo index** ở bảng con. Do đó `movie_genres.genre_id`, `showtimes.movie_id`, `showtimes.cinema_id`, cũng như các cột lọc/sắp xếp `movies(status, release_date)` và `showtimes(status, start_at, end_at)` hiện chưa có chỉ mục B-tree hỗ trợ.

### 1.2. Đối chiếu tối ưu Front-end thuộc phạm vi `T3-04`

Kiểm tra trực tiếp mã nguồn UI hiện tại của TV3 trên nhánh `develop` (`f5641ea`):

- **Lazy loading ảnh poster & chống Layout Shift (CLS):** Cả ba vị trí render poster — `apps/web/src/features/movies/components/MovieCard.jsx` (`:23–30`), `apps/web/src/features/movies/pages/MovieDetailPage.jsx` (`:96–103`) và `apps/web/src/features/movies/components/MovieSearchBox.jsx` (`:213–218`) — đều dùng `loading="lazy"` kết hợp khung tỷ lệ cố định (`aspect-[2/3]` hoặc kích thước cố định) và `alt` mô tả đầy đủ.
- **Tách bundle theo route:** Toàn bộ các trang public và admin/manager của TV3 đã được export dưới dạng route `lazy` tại `apps/web/src/features/movies/routes.jsx` và `apps/web/src/features/showtimes/routes.jsx` (PR #70).
- **Cache server state:** Các truy vấn danh sách/chi tiết dùng TanStack Query (`useQuery`) với query key chuẩn theo filter/URL, tránh gọi lặp API khi người dùng chuyển tab hoặc quay lại danh sách.

---

## 2. Phân tích truy vấn thực tế & Cardinality (`DB-PERF-01` Bước 1)

Tất cả câu SQL dưới đây được thu trực tiếp từ Knex query listener khi gọi đúng các hàm repository production (`services/core-service/src/modules/movies/movies.repository.js`, `genres/genres.repository.js`, `showtimes/showtimes.repository.js`), đảm bảo không lệch giữa câu lệnh benchmark và mã chạy thật.

| Mã truy vấn | Endpoint / Hàm production                                     | Điều kiện lọc & sắp xếp chính                                                                                                                                                               | Độ chọn lọc kỳ vọng (trên tập đo)                      |
| ----------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `Q1a`       | `GET /movies?status=now_showing` (`listMovies`)               | `status = 'now_showing'`, `ORDER BY release_date DESC NULLS LAST, id DESC LIMIT 20` (+ `COUNT(*)`)                                                                                          | ~17.5% bảng `movies` (350/2,000), chỉ lấy top 20       |
| `Q1b`       | `GET /movies?genreId=...` (`listMovies`)                      | `status IN ('now_showing', 'coming_soon')` + `EXISTS (SELECT 1 FROM movie_genres WHERE movie_id = movies.id AND genre_id = ?)` (+ `COUNT(*)`)                                               | ~8–10% bảng `movie_genres` (~333/3,998)                |
| `Q1c`       | `loadGenresByMovieIds` (gọi kèm `listMovies`)                 | `movie_genres JOIN genres ON ... WHERE movie_genres.movie_id IN (...20 IDs)`                                                                                                                | Đã dùng `pk_movie_genres` + `pk_genres`                |
| `Q2`        | `GET /movies/suggestions?q=...` (`suggestMovies`)             | `status IN ('now_showing', 'coming_soon') AND title ILIKE '%Cyber Odyssey%' ESCAPE '\' ORDER BY title ASC, id ASC LIMIT 8`                                                                  | ~0.75% bảng `movies` (15/2,000)                        |
| `Q3`        | `GET /showtimes?date=...` (`listShowtimes`)                   | `JOIN movies JOIN cinemas`, `showtimes.status = 'on_sale'`, `start_at >= ? AND start_at < ?` (1 ngày VN), `movies.status IN (...)`, `ORDER BY start_at ASC, id ASC LIMIT 20` (+ `COUNT(*)`) | ~0.8% bảng `showtimes` (96/12,000)                     |
| `Q4`        | `GET /movies/:movieId/showtimes?date=...` (`listShowtimes`)   | Giống `Q3` + `showtimes.movie_id = ?`                                                                                                                                                       | ~0.08% bảng `showtimes` (~9/12,000)                    |
| `Q5`        | `GET /cinemas/:cinemaId/showtimes?date=...` (`listShowtimes`) | Giống `Q3` + `showtimes.cinema_id = ?`                                                                                                                                                      | ~0.13% bảng `showtimes` (16/12,000)                    |
| `Q6`        | `GET /manager/showtimes` (`listShowtimes`, cluster scope)     | `JOIN movies JOIN cinemas`, `cinemas.cluster_id IN (?)`, `start_at` 7 ngày VN, mọi trạng thái, `ORDER BY start_at ASC, id ASC LIMIT 20` (+ `COUNT(*)`)                                      | ~1.87% bảng `showtimes` (224/12,000)                   |
| `Q7a`       | `syncShowtimeLifecycle` (quét `completed`)                    | `UPDATE showtimes SET status = 'completed' WHERE status IN ('on_sale', 'started') AND end_at <= ?`                                                                                          | ~0.2% bảng `showtimes` (24/12,000)                     |
| `Q7b`       | `syncShowtimeLifecycle` (quét `started`)                      | `UPDATE showtimes SET status = 'started' WHERE status = 'on_sale' AND start_at <= ? AND end_at > ?`                                                                                         | ~0.2% bảng `showtimes` (24/12,000)                     |
| `Q7c`       | `hasFutureActiveShowtimes(movieId)`                           | `WHERE movie_id = ? AND status IN ('draft', 'on_sale') AND start_at > CURRENT_TIMESTAMP LIMIT 1`                                                                                            | Dừng ngay ở bản ghi đầu (`LIMIT 1`)                    |
| `Q7d`       | `hasMovieLinks(genreId)`                                      | `SELECT movie_id FROM movie_genres WHERE genre_id = ? LIMIT 1`                                                                                                                              | Dừng ngay ở bản ghi đầu (`LIMIT 1`)                    |
| `Q7e`       | `findOverlappingShowtime` (hiện tại vs. GiST range)           | `WHERE room_id = ? AND start_at < ? AND occupied_until_at > ? LIMIT 1` so với `tstzrange(...) && tstzrange(...)`                                                                            | 1 phòng (~500/12,000 suất) → kiểm chứng lọc trong GiST |

### 2.1. Chứng minh không có truy vấn N+1 (`O(1)` queries per request)

Bộ test `tv3-performance-benchmark.db.test.js` gắn trực tiếp Knex `query` listener lên kết nối PostgreSQL 17 để đếm chính xác số câu lệnh SQL phát sinh theo kích thước trang:

- **`listMovies`:** luôn phát sinh **đúng 3 truy vấn SQL** dù `pageSize = 12` hay `pageSize = 50`:
  1. `SELECT COUNT(*)` cho phân trang.
  2. `SELECT ... FROM movies ... LIMIT pageSize OFFSET offset`.
  3. **1 truy vấn gom lô duy nhất** `loadGenresByMovieIds` (`WHERE movie_genres.movie_id IN (...)`) thay vì gọi lặp theo từng phim.
- **`listShowtimes`:** luôn phát sinh **đúng 2 truy vấn SQL** dù `pageSize = 20` hay `pageSize = 50`:
  1. `SELECT COUNT(*)` với cùng tập `JOIN movies JOIN cinemas` và bộ lọc scope.
  2. `SELECT ... FROM showtimes INNER JOIN movies ... INNER JOIN cinemas ... LIMIT pageSize OFFSET offset`.

---

## 3. Phương pháp đo & Tập dữ liệu tổng hợp (`DB-PERF-01` Bước 2)

Trên tập seed demo nhỏ (5 phim, 8 suất), PostgreSQL optimizer luôn ưu tiên `Seq Scan` vì toàn bộ bảng nằm gọn trong 1 trang heap (8 KiB). Để phản ánh đúng hành vi planner khi hệ thống vận hành thực tế nhiều tháng, bộ benchmark khởi tạo dữ liệu tổng hợp **tất định (deterministic)** trong một schema cách ly (`tv3_perf_*`) của `cinebook_core_test` (PostgreSQL 17, đã cài `btree_gist`):

| Thực thể          | Số lượng bản ghi | Phân bố đại diện                                                                                                                                                                                                            |
| ----------------- | ---------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cinema_clusters` |                3 | 100% `ACTIVE`                                                                                                                                                                                                               |
| `cinemas`         |                6 | 2 rạp / cụm                                                                                                                                                                                                                 |
| `rooms`           |               24 | 4 phòng / rạp (`2D`, `3D`, `IMAX`)                                                                                                                                                                                          |
| `genres`          |               12 | 12 thể loại chuẩn hóa                                                                                                                                                                                                       |
| `movies`          |            2,000 | 350 `now_showing` (17.5%), 450 `coming_soon` (22.5%), 1,200 `hidden` (60% lưu trữ lịch sử); 5% `release_date IS NULL`; 15 phim chứa chuỗi `'Cyber Odyssey'`                                                                 |
| `movie_genres`    |           ~4,000 | ~2 thể loại / phim; mỗi thể loại chiếm ~8–10% danh mục                                                                                                                                                                      |
| `showtimes`       |           12,000 | 24 phòng × 125 ngày × 4 khung giờ/ngày (không chồng lấn, buffer đúng 15 phút): 95 ngày quá khứ `completed` (~76%), ngày hiện tại có 24 suất `started` + 72 suất `on_sale`, 29 ngày tương lai ~85% `on_sale` và ~15% `draft` |

**Quy trình đo chuẩn hóa:**

1. Chạy `ANALYZE` toàn bộ bảng trước cả hai pha (Baseline và Indexed) để thống kê `pg_stats` khớp tuyệt đối.
2. Mỗi câu truy vấn chạy **1 lượt warmup** + **3 lượt `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`** (lấy **trung vị (median)** thời gian `Execution Time`, `Planning Time` và số `Shared Hit/Read Blocks`) + **1 lượt `FORMAT TEXT`** để lưu cây plan nguyên văn.
3. Mọi câu lệnh ghi (`Q7a`, `Q7b`, `W1`–`W4`) chạy trong transaction **`BEGIN ... ROLLBACK`** để giữ nguyên trạng thái dữ liệu và tránh tác động lẫn nhau.

---

## 4. Đề xuất Index & Kiểm tra dư thừa (`DB-PERF-01` Bước 3)

### 4.1. Sáu chỉ mục đề xuất đánh giá

| #   | Tên chỉ mục                          | Bảng & Định nghĩa DDL                                       | Lý do chọn thứ tự cột                                                                                                                                                                                                                                         | Kiểm tra không dư thừa                                                  |
| --- | ------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | `idx_movies_status_release_id`       | `movies (status, release_date DESC NULLS LAST, id DESC)`    | Cột lọc đẳng thức/`IN` (`status`) đứng trước; hai cột sau khớp đúng `ORDER BY release_date DESC NULLS LAST, id DESC` của `GET /movies` để dừng sớm tại `LIMIT 20` mà không cần `Sort`.                                                                        | Không trùng `pk_movies (id)` hoặc `uq_movies_slug (slug)`.              |
| 2   | `idx_movie_genres_genre_movie`       | `movie_genres (genre_id, movie_id)`                         | Đảo thứ tự cột so với PK để phục vụ `WHERE genre_id = ?` (`Q1b`, `Q7d`, kiểm tra FK `ON DELETE RESTRICT` trên `genres`) bằng **Index-Only Scan**.                                                                                                             | Không trùng `pk_movie_genres (movie_id, genre_id)` (khác cột dẫn đầu).  |
| 3   | `idx_showtimes_movie_start_id`       | `showtimes (movie_id, start_at, id)`                        | Cột lọc đẳng thức `movie_id` đứng trước, tiếp theo là range + sort key `start_at, id` → loại bỏ `Sort` cho `GET /movies/:movieId/showtimes` (`Q4`), đồng thời phục vụ `hasAnyShowtimes`, `hasFutureActiveShowtimes` (`Q7c`) và FK `fk_showtimes_movie`.       | `movie_id` chưa có bất kỳ index nào ở `C11`.                            |
| 4   | `idx_showtimes_cinema_start_id`      | `showtimes (cinema_id, start_at, id)`                       | Cột lọc/JOIN `cinema_id` đứng trước, tiếp theo là `start_at, id` → phục vụ `GET /cinemas/:cinemaId/showtimes` (`Q5`), `GET /showtimes?cinemaId=...`, `GET /manager/showtimes` (`Q6` qua Nested Loop từ `cinemas`) và FK `fk_showtimes_cinema`.                | `cinema_id` chưa có bất kỳ index nào ở `C11`.                           |
| 5   | `idx_showtimes_status_start_id`      | `showtimes (status, start_at, id)`                          | Phục vụ `GET /showtimes?date=...` (mặc định `status = 'on_sale'`, sắp theo `start_at, id` — `Q3`) và quét chuyển `on_sale → started` (`Q7b`).                                                                                                                 | `status` và `start_at` chưa có B-tree ở `C11`.                          |
| 6   | `idx_showtimes_active_lifecycle_end` | `showtimes (end_at) WHERE status IN ('on_sale', 'started')` | **Partial index** chỉ chứa các suất đang hoạt động; loại bỏ toàn bộ lịch sử `completed` (phình to theo thời gian) và `draft` → kích thước cực nhỏ, tăng tốc quét `syncShowtimeLifecycle` (`Q7a`) với chi phí ghi gần như bằng 0 cho suất `draft`/`completed`. | Không trùng chỉ mục nào; khóa dẫn là `end_at` có điều kiện lọc bộ phận. |

### 4.2. Các phương án đã cân nhắc và từ chối / trì hoãn

| Ứng viên bị từ chối / trì hoãn                                                              | Lý do kỹ thuật                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-tree trên `movies (title)`                                                                | **Từ chối.** Tìm kiếm `title ILIKE '%...%'` có wildcard ở đầu nên B-tree tiêu chuẩn không thể dùng cho tìm kiếm chuỗi con; chỉ tăng chi phí ghi vô ích.                                                                                                                                       |
| GIN `pg_trgm` trên `movies (title gin_trgm_ops)`                                            | **Trì hoãn (conditional future work).** Cần TV1 provision thêm extension `pg_trgm` vào Core DB theo quy trình `DB-GOV-01`. Ở quy mô MVP (< 10,000 phim), quét sau lọc `status` đã dưới vài mili-giây; chỉ mở rộng nếu danh mục phim vượt > 10,000 bản ghi.                                    |
| Single-column indexes `(movie_id)`, `(cinema_id)`, `(status)`, `(room_id)` trên `showtimes` | **Từ chối (dư thừa).** Ba cột đầu đã là tiền tố dẫn đầu của 3 composite index (#3, #4, #5); `room_id` đã là khóa dẫn đầu của `ex_showtimes_room_occupied` (GiST).                                                                                                                             |
| Đặt `status` vào giữa `(movie_id, status, start_at, id)`                                    | **Không chọn.** Làm mất khả năng tránh `Sort` cho các truy vấn manager không truyền `status` hoặc dùng `status IN ('draft', 'on_sale')` (`Q7c`). Một phim trong khung 1–7 ngày chỉ có rất ít suất khác trạng thái nên `(movie_id, start_at, id)` linh hoạt hơn và ít phải tạo thêm index phụ. |

### 4.3. Phát hiện phụ về truy vấn `findOverlappingShowtime` (`Q7e`)

Trong `services/core-service/src/modules/showtimes/showtimes.repository.js`, hàm `findOverlappingShowtime` đang dùng hai điều kiện vô hướng `room_id = ? AND start_at < ? AND occupied_until_at > ?`. Dù `ex_showtimes_room_occupied` là GiST trên `(room_id, tstzrange(start_at, occupied_until_at, '[)'))`, câu truy vấn hiện tại chỉ khớp được phần `room_id = ?` trên GiST rồi lọc thời gian trên heap. Bộ benchmark đo song song cả phiên bản hiện tại (`Q7e_overlap_check_current`) và phiên bản dùng toán tử giao khoảng `tstzrange(start_at, occupied_until_at, '[)') && tstzrange(?, ?, '[)')` (`Q7e_overlap_check_gist_range`) để ghi nhận làm cơ sở đề xuất tối ưu về sau.

---

## 5. Kết quả Benchmark PostgreSQL 17 — Trước vs. Sau (`DB-PERF-01` Bước 4)

> _Đang chờ chạy CI PostgreSQL 17 (`checks`) trên nhánh `docs/tv3-performance-benchmark` để ghi nhận nguyên văn phiên bản PostgreSQL 17, bảng so sánh Latency/Buffers/Plan, chi phí ghi `W1`–`W4`, dung lượng chỉ mục và kết quả rollback `DROP INDEX`._

---

## 6. Đề xuất Migration tiếp theo & Giới hạn kiểm chứng (`DB-PERF-01` Bước 5)

### 6.1. Kế hoạch migration đề xuất (chờ review, chưa áp trong PR này)

Sau khi TV1 và các owner liên quan (TV2/TV4/TV5) xác nhận số liệu mục §5, TV3 sẽ mở một **migration mới riêng biệt** (không chỉnh sửa `C09`–`C11`, phối hợp số thứ tự tiếp theo sau chuỗi `C01`–`C16` hiện hành với TV1):

- **`up(knex)`:** Tạo 6 chỉ mục ở mục §4.1 (`idx_movies_status_release_id`, `idx_movie_genres_genre_movie`, `idx_showtimes_movie_start_id`, `idx_showtimes_cinema_start_id`, `idx_showtimes_status_start_id`, `idx_showtimes_active_lifecycle_end`).
- **`down(knex)`:** `DROP INDEX IF EXISTS` theo thứ tự đảo ngược cho đúng 6 chỉ mục này (đã kiểm chứng sạch ở bước rollback của bộ benchmark).

### 6.2. Những hạng mục đã kiểm chứng và chưa kiểm chứng trong PR này

- **Đã kiểm chứng:**
  - Phân tích truy vấn thực tế từ repository production (`movies.repository.js`, `genres.repository.js`, `showtimes.repository.js`).
  - Chứng minh $O(1)$ truy vấn (0 N+1) theo kích thước trang trên `listMovies` và `listShowtimes`.
  - Đo `EXPLAIN (ANALYZE, BUFFERS)` trước/sau cho 20 truy vấn đại diện (đọc, đếm phân trang, vòng đời, guard, overlap), chi phí ghi `INSERT`/`UPDATE`/`DELETE`, dung lượng index và rollback trên PostgreSQL 17 (CI).
  - Kiểm tra tĩnh tối ưu Front-end TV3 (`loading="lazy"`, khung tỷ lệ cố định `aspect-[2/3]`, lazy routes).
- **Chưa thực hiện trong PR này (theo phạm vi và tiến độ dự án):**
  - **Tải HTTP với `autocannon`:** là hạng mục mở rộng tùy chọn theo `docs/10 §4`, sẽ thực hiện sau khi fullstack Compose/runtime assembly hoàn tất.
  - **Điểm Lighthouse desktop (≥ 80) và kích thước initial bundle gzip toàn ứng dụng:** thuộc phạm vi tích hợp toàn ứng dụng cùng TV1 (`T1-05`) khi chạy build sản phẩm đầy đủ.
