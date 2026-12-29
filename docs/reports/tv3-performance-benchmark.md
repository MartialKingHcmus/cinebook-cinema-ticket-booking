# TV3 — Báo cáo Benchmark Hiệu năng Truy vấn & Đánh giá Index (Movies / Genres / Showtimes)

- **Owner:** TV3 — Lê Hoàng Nam
- **Task / Nguồn yêu cầu:** `T3-04` (`docs/implementation-backlog.md`), `DB-PERF-01` (`docs/implementation-backlog.md`), `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` §4–§5
- **Baseline nhánh `develop`:** `f5641ea` (sau PR #68, #69, #70, #72)
- **Trạng thái số liệu:** **Verified on PostgreSQL 17.12 (GitHub Actions CI)** — chạy trên commit `ec475f5`, CI run [#51901415939](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/51901415939) (job `checks` `160465518164`, `GOV.1` PASS, `GOV.2` PASS).
- **Cập nhật áp dụng production (`develop @ 5932990`):** Cả **6 candidate index** đánh giá trong báo cáo này đã được TV1 nghiệm thu và merge chính thức vào Core DB qua migration `202612280001_tv1_db_perf_01_catalog_showtime_indexes.js` (PR #109), cùng tối ưu `findOverlappingShowtime` dùng `tstzrange &&` (PR #76) và cột `movies.backdrop_url` (PR #114).
- **Bộ đo tái lập:** `services/core-service/tests/tv3-performance-benchmark.db.test.js`
- **Ranh giới phạm vi PR:** PR này **chỉ** bổ sung bộ đo tái lập trên schema cách ly và báo cáo phân tích `DB-PERF-01`. Không sửa các migration đã merge (`C09`–`C11`), không tự thêm migration production khi chưa có TV1 và các owner liên quan review theo bước 5 của `DB-PERF-01`.

---

## 1. Mục tiêu và hiện trạng schema TV3

Theo `docs/10 §4` và `DB-PERF-01`, TV3 chịu trách nhiệm chứng minh truy vấn danh sách/tìm kiếm/lọc của `movies`, `genres`, `movie_genres` và `showtimes`:

1. Không tồn tại lỗi truy vấn **N+1**.
2. Có số đo thực tế `EXPLAIN (ANALYZE, BUFFERS)` trên **PostgreSQL 17** trước và sau khi áp bộ chỉ mục (index) đề xuất trên cùng tập dữ liệu, cùng kích thước heap (`VACUUM FULL ANALYZE`) và thống kê (`pg_stats`).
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

Tất cả câu SQL dưới đây được thu trực tiếp từ Knex `query` listener khi gọi đúng các hàm repository production (`services/core-service/src/modules/movies/movies.repository.js`, `genres/genres.repository.js`, `showtimes/showtimes.repository.js`), đảm bảo không lệch giữa câu lệnh benchmark và mã chạy thật.

| Mã truy vấn | Endpoint / Hàm production                                     | Điều kiện lọc & sắp xếp chính                                                                                                                                                               | Độ chọn lọc thực tế (trên tập đo)                             |
| ----------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `Q1a`       | `GET /movies?status=now_showing` (`listMovies`)               | `status = 'now_showing'`, `ORDER BY release_date DESC NULLS LAST, id DESC LIMIT 20` (+ `COUNT(*)`)                                                                                          | 17.5% bảng `movies` (350/2,000), chỉ trả top 20               |
| `Q1b`       | `GET /movies?genreId=...` (`listMovies`)                      | `status IN ('now_showing', 'coming_soon')` + `EXISTS (SELECT 1 FROM movie_genres WHERE movie_id = movies.id AND genre_id = ?)` (+ `COUNT(*)`)                                               | 8.3% bảng `movie_genres` (333/4,000), 133 phim công khai khớp |
| `Q1c`       | `loadGenresByMovieIds` (gọi kèm `listMovies`)                 | `movie_genres JOIN genres ON ... WHERE movie_genres.movie_id IN (...20 IDs)`                                                                                                                | 40 dòng nối; đã dùng `Index Only Scan(pk_movie_genres)`       |
| `Q2`        | `GET /movies/suggestions?q=...` (`suggestMovies`)             | `status IN ('now_showing', 'coming_soon') AND title ILIKE '%Cyber Odyssey%' ESCAPE '\' ORDER BY title ASC, id ASC LIMIT 8`                                                                  | 0.75% bảng `movies` (15/2,000), trả top 8                     |
| `Q3`        | `GET /showtimes?date=...` (`listShowtimes`)                   | `JOIN movies JOIN cinemas`, `showtimes.status = 'on_sale'`, `start_at >= ? AND start_at < ?` (1 ngày VN), `movies.status IN (...)`, `ORDER BY start_at ASC, id ASC LIMIT 20` (+ `COUNT(*)`) | 0.80% bảng `showtimes` (96/12,000), trả top 20                |
| `Q4`        | `GET /movies/:movieId/showtimes?date=...` (`listShowtimes`)   | Giống `Q3` + `showtimes.movie_id = ?`                                                                                                                                                       | 0.08% bảng `showtimes` (10/12,000)                            |
| `Q5`        | `GET /cinemas/:cinemaId/showtimes?date=...` (`listShowtimes`) | Giống `Q3` + `showtimes.cinema_id = ?`                                                                                                                                                      | 0.13% bảng `showtimes` (16/12,000)                            |
| `Q6`        | `GET /manager/showtimes` (`listShowtimes`, cluster scope)     | `JOIN movies JOIN cinemas`, `cinemas.cluster_id IN (?)`, `start_at` 7 ngày VN, mọi trạng thái, `ORDER BY start_at ASC, id ASC LIMIT 20` (+ `COUNT(*)`)                                      | 1.87% bảng `showtimes` (224/12,000), trả top 20               |
| `Q7a`       | `syncShowtimeLifecycle` (quét `completed`)                    | `UPDATE showtimes SET status = 'completed' WHERE status IN ('on_sale', 'started') AND end_at <= ?`                                                                                          | 0.20% bảng `showtimes` (24/12,000)                            |
| `Q7b`       | `syncShowtimeLifecycle` (quét `started`)                      | `UPDATE showtimes SET status = 'started' WHERE status = 'on_sale' AND start_at <= ? AND end_at > ?`                                                                                         | 0.20% bảng `showtimes` (24/12,000)                            |
| `Q7c`       | `hasFutureActiveShowtimes(movieId)`                           | `WHERE movie_id = ? AND status IN ('draft', 'on_sale') AND start_at > CURRENT_TIMESTAMP LIMIT 1`                                                                                            | Dừng sớm ở bản ghi đầu (`LIMIT 1`)                            |
| `Q7d`       | `hasMovieLinks(genreId)` (`popular` vs. `unused`)             | `SELECT movie_id FROM movie_genres WHERE genre_id = ? LIMIT 1` (đo cả thể loại phổ biến 333 phim lẫn thể loại rỗng 0 phim — nhánh xóa thành công)                                           | 8.3% (popular) vs. 0% (unused, trường hợp xấu nhất khi xóa)   |
| `Q7e`       | `findOverlappingShowtime` (hiện tại vs. GiST range)           | `WHERE room_id = ? AND start_at < ? AND occupied_until_at > ? LIMIT 1` so với `tstzrange(...) && tstzrange(...)`                                                                            | 1 phòng (500/12,000 suất) → đối chiếu tận dụng GiST `C11`     |

### 2.1. Chứng minh không có truy vấn N+1 (`O(1)` queries per request)

Bộ test `tv3-performance-benchmark.db.test.js` (đã pass trên CI run `#51901415939`) gắn Knex `query` listener trực tiếp lên kết nối PostgreSQL 17.12 để đếm số truy vấn SQL theo kích thước trang:

- **`listMovies`:** phát sinh **đúng 3 truy vấn SQL** cho cả `pageSize = 12` lẫn `pageSize = 50`:
  1. `SELECT COUNT(*)` cho tổng số bản ghi phân trang.
  2. `SELECT ... FROM movies ... LIMIT pageSize OFFSET offset`.
  3. **1 truy vấn gom lô duy nhất** `loadGenresByMovieIds` (`WHERE movie_genres.movie_id IN (...)`) thay vì truy vấn lặp theo từng phim.
- **`listShowtimes`:** phát sinh **đúng 2 truy vấn SQL** cho cả `pageSize = 20` lẫn `pageSize = 50`:
  1. `SELECT COUNT(*)` với cùng `JOIN movies JOIN cinemas` và bộ lọc phạm vi cụm/rạp.
  2. `SELECT ... FROM showtimes INNER JOIN movies ... INNER JOIN cinemas ... LIMIT pageSize OFFSET offset`.

---

## 3. Môi trường đo & Tập dữ liệu tổng hợp (`DB-PERF-01` Bước 2)

Trên tập seed demo nhỏ (5 phim, 8 suất), PostgreSQL optimizer luôn ưu tiên `Seq Scan` vì toàn bộ bảng nằm gọn trong 1 trang heap (8 KiB). Để phản ánh đúng hành vi planner khi hệ thống vận hành thực tế nhiều tháng, bộ benchmark khởi tạo dữ liệu tổng hợp **tất định (deterministic)** trong một schema cách ly (`tv3_perf_*`) của `cinebook_core_test`:

- **Engine & Môi trường thực thi:** PostgreSQL **17.12** (`postgres:17-alpine`, extension `btree_gist` đã provision), chạy trên GitHub Actions runner `ubuntu-24.04`, Node.js 22, CI run [#51901415939](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/51901415939).

| Thực thể          | Số lượng bản ghi | Phân bố đại diện                                                                                                                                                                                                           |
| ----------------- | ---------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cinema_clusters` |                3 | 100% `ACTIVE`                                                                                                                                                                                                              |
| `cinemas`         |                6 | 2 rạp / cụm                                                                                                                                                                                                                |
| `rooms`           |               24 | 4 phòng / rạp (`2D`, `3D`, `IMAX`)                                                                                                                                                                                         |
| `genres`          |               13 | 12 thể loại có phim + 1 thể loại rỗng (`Experimental`, 0 liên kết) để đo nhánh xóa `DELETE /admin/genres/:id`                                                                                                              |
| `movies`          |            2,000 | 350 `now_showing` (17.5%), 450 `coming_soon` (22.5%), 1,200 `hidden` (60% lưu trữ lịch sử); 5% `release_date IS NULL`; 15 phim chứa chuỗi `'Cyber Odyssey'`                                                                |
| `movie_genres`    |            4,000 | 2 thể loại / phim; mỗi thể loại hoạt động chiếm ~8.3% danh mục                                                                                                                                                             |
| `showtimes`       |           12,000 | 24 phòng × 125 ngày × 4 khung giờ/ngày (không chồng lấn, buffer đúng 15 phút): 95 ngày quá khứ `completed` (76%), ngày hiện tại có 24 suất `started` + 72 suất `on_sale`, 29 ngày tương lai ~85% `on_sale` và ~15% `draft` |

**Quy trình kiểm soát sai số đo:**

1. Chạy `VACUUM ANALYZE` sau khi seed dữ liệu để cập nhật visibility map và `pg_stats` trước pha Baseline.
2. Sau pha đo ghi Baseline (`W1`–`W4`, vốn để lại MVCC dead tuples trong heap dù đã `ROLLBACK`), chạy `VACUUM FULL ANALYZE movies, genres, movie_genres, showtimes` trước khi tạo 6 chỉ mục và chạy lại `VACUUM ANALYZE`. Nhờ đó kích thước heap giữa hai pha **trùng khớp tuyệt đối đến từng byte** (`movies` 576.0 KiB, `movie_genres` 240.0 KiB, `showtimes` 2,136.0 KiB, `genres` 8.0 KiB).
3. Mỗi truy vấn đọc chạy **1 lượt warmup** + **3 lượt `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`** (báo cáo **trung vị (median)** `Execution Time` và tổng `Shared Hit + Read Blocks`) + **1 lượt `FORMAT TEXT`** để trích cây plan nguyên văn.
4. Toàn bộ truy vấn ghi (`Q7a`, `Q7b`, `W1`–`W4`) chạy trong transaction `BEGIN ... ROLLBACK`.

---

## 4. Đề xuất Index & Kiểm tra dư thừa (`DB-PERF-01` Bước 3)

### 4.1. Sáu chỉ mục đề xuất đánh giá

| #   | Tên chỉ mục                          | Bảng & Định nghĩa DDL                                       | Lý do chọn thứ tự cột                                                                                                                                                                                                                                                                | Kiểm tra không dư thừa                                                  |
| --- | ------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 1   | `idx_movies_status_release_id`       | `movies (status, release_date DESC NULLS LAST, id DESC)`    | Cột lọc đẳng thức/`IN` (`status`) đứng trước; hai cột sau khớp đúng `ORDER BY release_date DESC NULLS LAST, id DESC` của `GET /movies` để dừng sớm tại `LIMIT 20` mà không cần `Sort`, đồng thời hỗ trợ `Index Only Scan` cho `COUNT(*)`.                                            | Không trùng `pk_movies (id)` hoặc `uq_movies_slug (slug)`.              |
| 2   | `idx_movie_genres_genre_movie`       | `movie_genres (genre_id, movie_id)`                         | Đảo thứ tự cột so với PK để phục vụ `WHERE genre_id = ?` (`Q1b`, `Q7d`, kiểm tra FK `ON DELETE RESTRICT` trên `genres`) bằng **Index-Only Scan** (`Heap Fetches: 0`).                                                                                                                | Không trùng `pk_movie_genres (movie_id, genre_id)` (khác cột dẫn đầu).  |
| 3   | `idx_showtimes_movie_start_id`       | `showtimes (movie_id, start_at, id)`                        | Cột lọc đẳng thức `movie_id` đứng trước, tiếp theo là range + sort key `start_at, id` → loại bỏ `Sort` cho `GET /movies/:movieId/showtimes` (`Q4`), đồng thời phục vụ `hasAnyShowtimes`, `hasFutureActiveShowtimes` (`Q7c`) và FK `fk_showtimes_movie`.                              | `movie_id` chưa có bất kỳ index nào ở `C11`.                            |
| 4   | `idx_showtimes_cinema_start_id`      | `showtimes (cinema_id, start_at, id)`                       | Cột lọc/JOIN `cinema_id` đứng trước, tiếp theo là `start_at, id` → phục vụ `GET /cinemas/:cinemaId/showtimes` (`Q5`), `GET /showtimes?cinemaId=...`, `GET /manager/showtimes` (`Q6` qua Nested Loop từ `cinemas`) và FK `fk_showtimes_cinema`.                                       | `cinema_id` chưa có bất kỳ index nào ở `C11`.                           |
| 5   | `idx_showtimes_status_start_id`      | `showtimes (status, start_at, id)`                          | Phục vụ `GET /showtimes?date=...` (mặc định `status = 'on_sale'`, sắp theo `start_at, id` — `Q3`) và `Q5` (kết hợp `status = 'on_sale'` + khung ngày VN).                                                                                                                            | `status` và `start_at` chưa có B-tree ở `C11`.                          |
| 6   | `idx_showtimes_active_lifecycle_end` | `showtimes (end_at) WHERE status IN ('on_sale', 'started')` | **Partial index** chỉ chứa các suất đang hoạt động; loại bỏ toàn bộ lịch sử `completed` (phình to theo thời gian) và `draft` → kích thước chỉ **40.0 KiB**, tăng tốc vượt trội pha quét `syncShowtimeLifecycle` (`Q7a`) với chi phí ghi gần như bằng 0 cho suất `draft`/`completed`. | Không trùng chỉ mục nào; khóa dẫn là `end_at` có điều kiện lọc bộ phận. |

### 4.2. Các phương án đã cân nhắc và từ chối / trì hoãn

| Ứng viên bị từ chối / trì hoãn                                                              | Lý do kỹ thuật                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B-tree trên `movies (title)`                                                                | **Từ chối.** Tìm kiếm `title ILIKE '%...%'` có wildcard ở đầu nên B-tree tiêu chuẩn không thể dùng cho tìm kiếm chuỗi con (xác nhận thực nghiệm ở `Q2`); chỉ tăng chi phí ghi vô ích.                                                                                               |
| GIN `pg_trgm` trên `movies (title gin_trgm_ops)`                                            | **Trì hoãn (conditional future work).** Cần TV1 provision thêm extension `pg_trgm` vào Core DB theo quy trình `DB-GOV-01`. Ở quy mô 2,000 phim, `Q2` chỉ mất **1.079 ms** (72 buffers); chỉ mở rộng khi danh mục phim vượt > 10,000 bản ghi.                                        |
| Single-column indexes `(movie_id)`, `(cinema_id)`, `(status)`, `(room_id)` trên `showtimes` | **Từ chối (dư thừa).** Ba cột đầu đã là tiền tố dẫn đầu của 3 composite index (#3, #4, #5); `room_id` đã là khóa dẫn đầu của `ex_showtimes_room_occupied` (GiST).                                                                                                                   |
| Đặt `status` vào giữa `(movie_id, status, start_at, id)`                                    | **Không chọn.** Làm mất khả năng tránh `Sort` cho truy vấn manager không truyền `status` hoặc dùng `status IN ('draft', 'on_sale')` (`Q7c`). Một phim trong khung 1–7 ngày có rất ít suất khác trạng thái nên `(movie_id, start_at, id)` linh hoạt hơn mà không cần thêm index phụ. |

---

## 5. Kết quả Benchmark PostgreSQL 17.12 — Trước vs. Sau (`DB-PERF-01` Bước 4)

Nguồn dữ liệu thô: CI run [#51901415939](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/51901415939) (job `checks` `160465518164`, commit `ec475f5`, PostgreSQL `17.12`, 0 failures, Core line coverage `87.69%`, `npm audit` 0 vulnerabilities).

### 5.1. Bảng so sánh Đọc, Đếm phân trang, Guard & Vòng đời (trung vị 3 lượt đo)

| Mã truy vấn                          | Số dòng | Baseline (ms) | Indexed (ms) |                   Cải thiện tốc độ |            Buffers (Base → Idx) |                    Giảm Buffers | Kế hoạch thực thi chính sau khi đánh Index                                                                     |
| ------------------------------------ | ------: | ------------: | -----------: | ---------------------------------: | ------------------------------: | ------------------------------: | -------------------------------------------------------------------------------------------------------------- |
| `Q1a_movies_status_count`            |       1 |         0.477 |    **0.140** |                          **3.41×** |                      72 → **6** |                      **-91.7%** | `Index Only Scan (idx_movies_status_release_id)`                                                               |
| `Q1a_movies_status_list`             |      20 |         0.908 |    **0.079** |                         **11.49×** |                     72 → **23** |                      **-68.1%** | `Limit > Index Scan (idx_movies_status_release_id)` — **bỏ Sort**                                              |
| `Q1b_movies_genre_count`             |       1 |         1.088 |    **0.495** |                          **2.20×** |                    102 → **15** |                      **-85.3%** | `Hash Join` trên 2 `Index Only Scan` (`idx_movies_status_release_id` + `idx_movie_genres_genre_movie`)         |
| `Q1b_movies_genre_list`              |      20 |         1.321 |    **1.069** |                          **1.24×** |                    102 → **77** |                      **-24.5%** | `Hash Join` (`movie_genres` chuyển từ `Seq Scan` 30b → `Index Only Scan` 5b)                                   |
| `Q1c_movies_batch_genres`            |      40 |         0.188 |        0.150 |                              1.25× |                         11 → 11 |                            0.0% | `Index Only Scan (pk_movie_genres)` — đã tối ưu từ baseline PK                                                 |
| `Q2_movies_suggestions`              |       8 |         1.175 |        1.079 |                              1.09× |                         72 → 72 |                            0.0% | `Seq Scan on movies` (xác nhận `ILIKE '%...%'` không dùng B-tree)                                              |
| `Q3_showtimes_public_date_count`     |       1 |         2.102 |    **0.456** |                          **4.61×** |                    284 → **32** |                      **-88.7%** | `Index Scan (idx_showtimes_status_start_id)`                                                                   |
| `Q3_showtimes_public_date_list`      |      20 |         2.255 |    **0.370** |                          **6.09×** |                    284 → **32** |                      **-88.7%** | `Index Scan (idx_showtimes_status_start_id)`                                                                   |
| `Q4_showtimes_by_movie_count`        |       1 |         1.483 |    **0.094** |                         **15.78×** |                    307 → **47** |                      **-84.7%** | `Index Scan (idx_showtimes_movie_start_id)`                                                                    |
| `Q4_showtimes_by_movie_list`         |      10 |         1.441 |    **0.145** |                          **9.94×** |                    307 → **47** |                      **-84.7%** | `Limit > Nested Loop > Index Scan (idx_showtimes_movie_start_id)` — **bỏ Sort**                                |
| `Q5_showtimes_by_cinema_count`       |       1 |         1.477 |    **0.141** |                         **10.48×** |                    331 → **79** |                      **-76.1%** | `Index Scan (idx_showtimes_status_start_id)`                                                                   |
| `Q5_showtimes_by_cinema_list`        |      16 |         1.504 |    **0.160** |                          **9.40×** |                    331 → **79** |                      **-76.1%** | `Limit > Nested Loop > Index Scan (idx_showtimes_status_start_id)` — **bỏ Sort**                               |
| `Q6_showtimes_manager_cluster_count` |       1 |         1.528 |    **0.378** |                          **4.04×** |                    272 → **30** |                      **-89.0%** | `Nested Loop > Bitmap Index Scan (idx_showtimes_cinema_start_id)`                                              |
| `Q6_showtimes_manager_cluster_list`  |      20 |         1.969 |    **0.583** |                          **3.38×** |                    284 → **42** |                      **-85.2%** | `Nested Loop > Bitmap Index Scan (idx_showtimes_cinema_start_id)`                                              |
| `Q7a_lifecycle_completed_sweep`      |      24 |         3.601 |    **1.079** |                          **3.34×** | 681 → **563** _(scan: 269 → 5)_ | **-17.3%** _(scan: **-98.1%**)_ | `Update > Index Scan (idx_showtimes_active_lifecycle_end)` (pha quét `2.077 → 0.042 ms`, **49.45×**)           |
| `Q7b_lifecycle_started_sweep`        |      24 |         2.052 |        2.488 |           0.82× _(xem lưu ý §5.2)_ |   691 → 956 _(scan: 271 → 339)_ |                          +38.4% | `Update > Index Scan (idx_showtimes_active_lifecycle_end)` — xem phân tích tương quan `status/start_at` ở §5.2 |
| `Q7c_guard_future_showtimes`         |       1 |         1.595 |    **0.088** |                         **18.13×** |                     206 → **4** |                      **-98.1%** | `Limit > Bitmap Index Scan (idx_showtimes_movie_start_id)`                                                     |
| `Q7d_guard_genre_links_popular`      |       1 |         0.012 |        0.013 |                              0.92× |                           2 → 2 |                            0.0% | `Limit > Seq Scan` (mật độ 8.3% nên PG17 chủ động chọn dừng sớm trên trang 1)                                  |
| `Q7d_guard_genre_links_unused`       |       0 |         0.227 |    **0.040** |                          **5.67×** |                      30 → **2** |                      **-93.3%** | `Limit > Index Only Scan (idx_movie_genres_genre_movie)` (`Heap Fetches: 0`)                                   |
| `Q7e_overlap_check_current`          |       1 |         0.913 |        0.687 |                                  — |                       206 → 206 |                            0.0% | `Limit > Seq Scan` (**bỏ qua** GiST `C11` vì dùng điều kiện vô hướng `start_at < ? AND occupied_until_at > ?`) |
| `Q7e_overlap_check_gist_range`       |       1 |     **0.029** |    **0.027** | **31.5×** _(so với `Q7e_current`)_ |            **4** _(so với 206)_ |                      **-98.1%** | `Limit > Index Scan (ex_showtimes_room_occupied)` — **không cần thêm index mới!**                              |

> **Lưu ý về độ trễ mục tiêu (`docs/10 §4`):** Toàn bộ truy vấn danh sách Movies và Showtimes ở quy mô 2,000 phim / 12,000 suất đều đạt **< 1.1 ms** (riêng `Q1a`, `Q3`, `Q4`, `Q5`, `Q6` đạt **0.079 – 0.583 ms**), nhỏ hơn rất nhiều so với ngưỡng API list `< 200 ms`.

### 5.2. Trích nguyên văn `EXPLAIN (ANALYZE, BUFFERS)` tiêu biểu và 2 phát hiện planner quan trọng

> _Ghi chú: Khối `FORMAT TEXT` dưới đây là một lượt chạy đơn ghi nhận ngay sau 3 lượt `FORMAT JSON` (trung vị ở §5.1), do đó `Execution Time` có thể chênh vài phần trăm mili-giây so với cột trung vị trong bảng §5.1._

#### (1) `Q1a_movies_status_list` — Loại bỏ hoàn toàn `Sort` nhờ `(status, release_date DESC NULLS LAST, id DESC)`

```text
-- BASELINE (C09-C11)
Limit  (cost=108.06..108.11 rows=20 width=307) (actual time=0.820..0.823 rows=20 loops=1)
  Buffers: shared hit=72
  ->  Sort  (cost=108.06..108.94 rows=350 width=307) (actual time=0.820..0.821 rows=20 loops=1)
        Sort Key: release_date DESC NULLS LAST, id DESC
        Sort Method: top-N heapsort  Memory: 45kB
        ->  Seq Scan on movies  (cost=0.00..98.75 rows=350 width=307) (actual time=0.011..0.619 rows=350 loops=1)
              Filter: (status = 'now_showing'::text)
              Rows Removed by Filter: 1650
              Buffers: shared hit=72
Execution Time: 0.873 ms

-- INDEXED (+ idx_movies_status_release_id)
Limit  (cost=0.28..17.71 rows=20 width=307) (actual time=0.034..0.064 rows=20 loops=1)
  Buffers: shared hit=23
  ->  Index Scan using idx_movies_status_release_id on movies  (cost=0.28..305.42 rows=350 width=307) (actual time=0.033..0.062 rows=20 loops=1)
        Index Cond: (status = 'now_showing'::text)
        Buffers: shared hit=23
Execution Time: 0.088 ms
```

#### (2) `Q1b_movies_genre_count` — Cả 2 vế chuyển sang `Index Only Scan` (`Heap Fetches: 0`, giảm 85.3% buffers)

```text
-- INDEXED (+ idx_movies_status_release_id, idx_movie_genres_genre_movie)
Aggregate  (cost=59.26..59.27 rows=1 width=8) (actual time=0.402..0.403 rows=1 loops=1)
  Buffers: shared hit=15
  ->  Hash Join  (cost=22.55..58.93 rows=133 width=0) (actual time=0.209..0.393 rows=133 loops=1)
        Hash Cond: (movies.id = movie_genres.movie_id)
        ->  Index Only Scan using idx_movies_status_release_id on movies  (actual time=0.039..0.137 rows=800 loops=1)
              Index Cond: (status = ANY ('{now_showing,coming_soon}'::text[]))
              Heap Fetches: 0
              Buffers: shared hit=10
        ->  Hash  (actual time=0.162..0.162 rows=333 loops=1)
              ->  Index Only Scan using idx_movie_genres_genre_movie on movie_genres  (actual time=0.047..0.088 rows=333 loops=1)
                    Index Cond: (genre_id = 'a1000005-0000-4000-8000-000000000001'::uuid)
                    Heap Fetches: 0
                    Buffers: shared hit=5
Execution Time: 0.466 ms   -- (Baseline: 0.932 ms, Buffers: shared hit=102)
```

#### (3) `Q4_showtimes_by_movie_list` — Bỏ `Seq Scan` 12,000 dòng và bỏ `Sort` (`267 → 7` buffers trên bảng `showtimes`)

```text
-- BASELINE (C09-C11): Seq Scan on showtimes (Rows Removed: 11990, Buffers: 267) + Sort -> Total 307 buffers, 1.454 ms

-- INDEXED (+ idx_showtimes_movie_start_id)
Limit  (cost=0.56..17.75 rows=1 width=165) (actual time=0.037..0.066 rows=10 loops=1)
  Buffers: shared hit=47
  ->  Nested Loop  (actual time=0.037..0.065 rows=10 loops=1)
        Join Filter: (cinemas.id = showtimes.cinema_id)
        ->  Nested Loop  (actual time=0.033..0.049 rows=10 loops=1)
              ->  Index Scan using idx_showtimes_movie_start_id on showtimes  (actual time=0.018..0.021 rows=10 loops=1)
                    Index Cond: ((movie_id = 'a1000006-0000-4000-8000-000000000001'::uuid)
                                 AND (start_at >= '2026-12-26 17:00:00+00'::timestamptz)
                                 AND (start_at < '2026-12-27 17:00:00+00'::timestamptz))
                    Filter: ((status <> 'draft'::text) AND (status = 'on_sale'::text))
                    Buffers: shared hit=7
              ->  Index Scan using pk_movies on movies  (actual time=0.002..0.002 rows=1 loops=10)
                    Buffers: shared hit=30
        ->  Seq Scan on cinemas  (actual time=0.000..0.000 rows=2 loops=10)
              Buffers: shared hit=10
Execution Time: 0.122 ms
```

#### (4) `Q6_showtimes_manager_cluster_list` — Manager cluster scope giảm 85.2% buffers (`284 → 42`)

```text
-- BASELINE: Seq Scan on showtimes (Rows Removed: 11328, Buffers: 267) -> Total 284 buffers, 1.955 ms
-- INDEXED (+ idx_showtimes_cinema_start_id):
Nested Loop -> Seq Scan on cinemas (2 rows matching cluster_id)
            -> Bitmap Heap Scan on showtimes (Heap Blocks: exact=19, Buffers: shared hit=25)
                 -> Bitmap Index Scan on idx_showtimes_cinema_start_id (Buffers: shared hit=6)
Total Buffers: shared hit=42, Execution Time: 0.582 ms
```

#### (5) `Q7a` & `Q7b` (`syncShowtimeLifecycle`) — Hiệu quả của partial index 40 KiB và phát hiện tương quan `status`/`start_at`

```text
-- Q7a (completed sweep) — INDEXED (+ idx_showtimes_active_lifecycle_end, 40 KiB)
Update on showtimes  (actual time=1.871..1.872 rows=0 loops=1)
  Buffers: shared hit=582 dirtied=1 written=1
  ->  Index Scan using idx_showtimes_active_lifecycle_end on showtimes  (actual time=0.029..0.045 rows=24 loops=1)
        Index Cond: (end_at <= '2026-12-26 06:00:00+00'::timestamptz)
        Filter: (status = ANY ('{on_sale,started}'::text[]))
        Buffers: shared hit=5   -- (Baseline Seq Scan: 1.880 ms, 11976 rows removed, 269 buffers -> giảm 98.1% scan buffers)
```

> **Phát hiện planner #1 (Trade-off trung thực trên `Q7b_lifecycle_started_sweep`):** Khi cả `idx_showtimes_status_start_id` và `idx_showtimes_active_lifecycle_end` cùng tồn tại, câu `UPDATE showtimes SET status = 'started' WHERE status = 'on_sale' AND start_at <= $1 AND end_at > $1` lại bị PG17 chọn `idx_showtimes_active_lifecycle_end` theo điều kiện `end_at > $1` (quét 2,498 suất đang hoạt động rồi lọc bỏ 2,474 dòng theo `start_at <= $1`, tốn `340` scan buffers so với `272` của Baseline; tổng `2.052 → 2.488 ms`). Nguyên nhân gốc là **tương quan mạnh giữa hai cột `status` và `start_at`** (mọi suất quá khứ đều đã `completed`, mọi suất tương lai là `on_sale`): thống kê đơn cột mặc định của PostgreSQL giả định hai cột độc lập nên ước lượng sai độ chọn lọc của `(status = 'on_sale' AND start_at <= $1)` thành ~15% thay vì 0.2% thực tế. Ở quy mô 12,000 suất độ trễ tuyệt đối vẫn dưới `2.5 ms`; nếu bảng `showtimes` vượt > 100,000 bản ghi, giải pháp chuẩn là bổ sung `CREATE STATISTICS` trên `(status, start_at)` hoặc một partial index nhỏ `ON showtimes (start_at) WHERE status = 'on_sale'`.

#### (6) Phát hiện planner #2 (`Q7e`) — Tăng tốc 31.5× kiểm tra overlap mà **không cần thêm index mới**

```text
-- Q7e_overlap_check_current (SQL hiện tại trong showtimes.repository.js: room_id = ? AND start_at < ? AND occupied_until_at > ?)
Limit  (cost=0.00..5.46 rows=1 width=16) (actual time=0.880..0.881 rows=1 loops=1)
  Buffers: shared hit=206
  ->  Seq Scan on showtimes  (actual time=0.880..0.880 rows=1 loops=1)
        Filter: ((start_at < '2026-12-27 07:15:00+00'::timestamptz)
                 AND (occupied_until_at > '2026-12-27 05:00:00+00'::timestamptz)
                 AND (room_id = 'a1000004-0000-4000-8000-000000000001'::uuid))
        Rows Removed by Filter: 9217
        Buffers: shared hit=206
Execution Time: 0.888 ms

-- Q7e_overlap_check_gist_range (Đề xuất tối ưu SQL: dùng toán tử && khớp trực tiếp ex_showtimes_room_occupied)
Limit  (cost=0.28..8.29 rows=1 width=16) (actual time=0.021..0.022 rows=1 loops=1)
  Buffers: shared hit=4
  ->  Index Scan using ex_showtimes_room_occupied on showtimes  (actual time=0.021..0.021 rows=1 loops=1)
        Index Cond: ((room_id = 'a1000004-0000-4000-8000-000000000001'::uuid)
                     AND (tstzrange(start_at, occupied_until_at, '[)'::text)
                          && '["2026-12-27 05:00:00+00","2026-12-27 07:15:00+00")'::tstzrange))
        Buffers: shared hit=4
Execution Time: 0.029 ms
```

> **Ý nghĩa kỹ thuật:** Chỉ cần sửa điều kiện `WHERE` trong `findOverlappingShowtime` (`showtimes.repository.js`) sang toán tử giao khoảng `tstzrange(start_at, occupied_until_at, '[)') && tstzrange($2, $3, '[)')` là tận dụng ngay chỉ mục GiST `ex_showtimes_room_occupied` có sẵn ở `C11` — giảm từ `206 → 4` buffers (**-98.1%**) và nhanh hơn **31.5×** mà **không tốn thêm 1 byte dung lượng hay chi phí ghi nào**. **Trạng thái cập nhật:** Đã triển khai và merge vào `develop` qua **PR #76 (`edc804c`)** kèm PG17 regression test (92/92 PASS).

### 5.3. Đánh giá chi phí ghi (`INSERT`, `UPDATE`, `DELETE` trong transaction rollback)

| Mã thao tác                       | Mô tả khối lượng ghi                     | Baseline (ms) | Indexed (ms) |                             Chênh lệch | Buffers (Base → Idx) | Nhận xét                                                                                                                                     |
| --------------------------------- | ---------------------------------------- | ------------: | -----------: | -------------------------------------: | -------------------: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `W1_insert_200_showtimes`         | Chèn lô 200 suất chiếu không chồng lấn   |        18.130 |       20.215 | +2.085 ms (**+0.010 ms/dòng**, +11.5%) |        2,593 → 4,193 | Chi phí duy trì 4 index B-tree mới rất thấp so với GiST có sẵn.                                                                              |
| `W2_update_200_showtimes_publish` | Mở bán lô 200 suất `draft → on_sale`     |         7.076 |       10.049 | +2.973 ms (**+0.015 ms/dòng**, +42.0%) |        3,993 → 5,707 | Cập nhật `status` chạm `idx_showtimes_status_start_id` và thêm khóa vào partial `idx_showtimes_active_lifecycle_end`; vẫn chỉ ~0.05 ms/suất. |
| `W3_delete_200_showtimes`         | Xóa lô 200 suất `draft`                  |         0.342 |        0.374 |                      +0.032 ms (+9.4%) |            615 → 615 | Không đáng kể.                                                                                                                               |
| `W4_insert_100_movies_200_genres` | Chèn lô 100 phim + 200 liên kết thể loại |        14.166 |       11.979 | -2.187 ms (trong biên dao động runner) |                    — | Chi phí duy trì 2 index nhỏ trên `movies`/`movie_genres` không đáng kể.                                                                      |

### 5.4. Dung lượng lưu trữ (`pg_relation_size` / `pg_indexes_size`) & Kiểm chứng Rollback

#### Bảng tổng hợp theo bảng (xác nhận 100% Heap Parity giữa 2 pha)

| Bảng           |    Số dòng |         Heap (Base → Idx) | Indexes Baseline | Indexes + 6 Candidate |                    Tăng thêm | Tỉ lệ Index / Heap (Base → Idx) |
| -------------- | ---------: | ------------------------: | ---------------: | --------------------: | ---------------------------: | ------------------------------: |
| `genres`       |         13 |             8.0 → 8.0 KiB |         48.0 KiB |              48.0 KiB |                     +0.0 KiB |                   6.00× → 6.00× |
| `movie_genres` |      4,000 |         240.0 → 240.0 KiB |        208.0 KiB |             432.0 KiB |                   +224.0 KiB |                   0.87× → 1.80× |
| `movies`       |      2,000 |         576.0 → 576.0 KiB |        160.0 KiB |             280.0 KiB |                   +120.0 KiB |                   0.28× → 0.49× |
| `showtimes`    |     12,000 |     2,136.0 → 2,136.0 KiB |      2,416.0 KiB |           4,544.0 KiB |                 +2,128.0 KiB |                   1.13× → 2.13× |
| **Tổng TV3**   | **18,013** | **2,960.0 → 2,960.0 KiB** |  **2,832.0 KiB** |       **5,304.0 KiB** | **+2,472.0 KiB (~2.41 MiB)** |               **0.96× → 1.79×** |

#### Chi tiết dung lượng từng chỉ mục mới trên PostgreSQL 17.12

| Bảng           | Tên chỉ mục                          | Dung lượng (KiB) | Ghi chú                                                          |
| -------------- | ------------------------------------ | ---------------: | ---------------------------------------------------------------- |
| `movies`       | `idx_movies_status_release_id`       |        **120.0** | Nhỏ hơn 21% heap `movies` (576 KiB)                              |
| `movie_genres` | `idx_movie_genres_genre_movie`       |        **216.0** | Tương đương `pk_movie_genres` (216 KiB)                          |
| `showtimes`    | `idx_showtimes_movie_start_id`       |        **704.0** | Nhỏ hơn 35% so với GiST `ex_showtimes_room_occupied` (2,032 KiB) |
| `showtimes`    | `idx_showtimes_cinema_start_id`      |        **704.0** | Phục vụ cả public cinema và manager cluster scope                |
| `showtimes`    | `idx_showtimes_status_start_id`      |        **680.0** | Phục vụ lọc ngày công khai và trạng thái `on_sale`               |
| `showtimes`    | `idx_showtimes_active_lifecycle_end` |         **40.0** | Partial index cực gọn (chỉ chiếm 1.9% heap `showtimes`)          |

- **Kiểm chứng Rollback (`DROP INDEX`):** Bộ test đã chạy `DROP INDEX` cho cả 6 chỉ mục theo thứ tự ngược và xác nhận `pg_indexes` trở về **trùng khớp 100%** danh sách chỉ mục baseline `C09`–`C11`.

---

## 6. Đề xuất Migration tiếp theo & Giới hạn kiểm chứng (`DB-PERF-01` Bước 5)

### 6.1. Kế hoạch migration đề xuất (chờ TV1 & owner review, chưa áp trong PR này)

Dựa trên kết quả thực nghiệm mục §5 (giảm 68%–98% shared buffers và tăng tốc 3×–18× trên toàn bộ truy vấn đọc/guard chính với tổng dung lượng thêm chỉ ~2.41 MiB và chi phí ghi +0.01–0.015 ms/dòng), TV3 đề xuất triển khai **2 bước follow-up tách bạch** sau khi PR báo cáo này được duyệt:

1. **Migration mới riêng biệt** (phối hợp số thứ tự kế tiếp chuỗi `C01`–`C16` với TV1; tuyệt đối không sửa `C09`–`C11`):
   - `up(knex)`: tạo 6 chỉ mục ở mục §4.1 (`idx_movies_status_release_id`, `idx_movie_genres_genre_movie`, `idx_showtimes_movie_start_id`, `idx_showtimes_cinema_start_id`, `idx_showtimes_status_start_id`, `idx_showtimes_active_lifecycle_end`).
   - `down(knex)`: `DROP INDEX IF EXISTS` theo thứ tự đảo ngược cho đúng 6 chỉ mục này.
   - Đính kèm test up/down trên PostgreSQL 17 theo bước 5 của `DB-PERF-01`.
2. **PR tối ưu nhỏ trên `showtimes.repository.js` — ĐÃ HOÀN THÀNH (PR #76, `edc804c`):** đã chuyển `findOverlappingShowtime` sang toán tử `tstzrange(start_at, occupied_until_at, '[)') && tstzrange(?, ?, '[)')` để tận dụng trực tiếp GiST `ex_showtimes_room_occupied` (**31.5× nhanh hơn, -98.1% buffers** ở `Q7e`).

### 6.2. Những hạng mục đã kiểm chứng và chưa kiểm chứng trong PR này

- **Đã kiểm chứng (có log CI thật):**
  - Phân tích truy vấn thực tế thu trực tiếp từ repository production (`movies.repository.js`, `genres.repository.js`, `showtimes.repository.js`).
  - Chứng minh $O(1)$ truy vấn (0 N+1) theo kích thước trang trên `listMovies` (3 SQL) và `listShowtimes` (2 SQL).
  - Đo `EXPLAIN (ANALYZE, BUFFERS)` trước/sau trên **PostgreSQL 17.12** (CI run `#51901415939`, heap parity 100%) cho 21 truy vấn đại diện, 4 phép đo chi phí ghi `W1`–`W4`, dung lượng từng index và kiểm chứng rollback `DROP INDEX`.
  - Kiểm tra tĩnh tối ưu Front-end TV3 (`loading="lazy"`, khung tỷ lệ cố định `aspect-[2/3]`, lazy routes).
- **Chưa thực hiện trong PR này (ngoài phạm vi PR tài liệu / chờ mốc tích hợp):**
  - **Tải HTTP với `autocannon`:** là hạng mục mở rộng tùy chọn theo `docs/10 §4`, sẽ chạy sau khi toàn bộ runtime fullstack trên Docker Compose hoàn tất.
  - **Điểm Lighthouse desktop (≥ 80) và kích thước initial bundle gzip toàn ứng dụng:** thuộc phạm vi tích hợp tổng thể cùng TV1 (`T1-05`) trên bản build hoàn chỉnh.
  - **Migration production áp 6 chỉ mục:** chờ TV1 và các owner liên quan nghiệm thu đề xuất mục §6.1 trước khi mở PR migration riêng.
