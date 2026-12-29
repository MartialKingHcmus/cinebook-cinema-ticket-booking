# TV3 – LÊ HOÀNG NAM – MOVIE, GENRE, SHOWTIME, SEARCH & DISCOVERY

> **Vai trò:** phụ trách quản lý phim, thể loại, suất chiếu và chức năng khám phá/tìm kiếm phim ở phía khách hàng.
>
> Endpoint, schema và cấu trúc thư mục là đề xuất triển khai; nhóm cần thống nhất API contract trước khi code.

## 1. Mục tiêu và phạm vi

Xây dựng dữ liệu nội dung phim và lịch chiếu để khách có thể tìm phim, xem chi tiết, lọc lịch chiếu theo rạp/ngày/định dạng/khung giờ và chọn suất chiếu để đặt vé.

### Phạm vi sở hữu

- Movie Management.
- Genre Management.
- Showtime Management.
- Tìm kiếm, autocomplete, lọc, phân trang.
- Kiểm tra xung đột lịch chiếu theo phòng.
- Giao diện khách hàng xem phim/lịch chiếu.
- Giao diện admin quản lý phim/thể loại; giao diện admin/manager quản lý suất chiếu trong phạm vi quyền.
- Migration, validation, API, Swagger, test, README.

### Không sở hữu

- Cinema, room, seat layout, pricing, combo: TV2.
- Auth/role/scope: TV1.
- Seat availability, booking, ticket: TV4.
- Payment, notification, report aggregation: TV5.

## 2. Công việc chi tiết

### 2.1. Movie và Genre

- Thiết kế dữ liệu phim và thể loại.
- CRUD phim: tên, mô tả, thời lượng, đạo diễn, diễn viên, poster, trailer, ngày phát hành, độ tuổi, trạng thái.
- CRUD thể loại.
- Gán nhiều thể loại cho một phim nếu nhóm thống nhất quan hệ many-to-many.
- Quản lý trạng thái phim: đang chiếu/sắp chiếu/ngừng hiển thị hoặc bộ trạng thái đã thống nhất.
- Kiểm tra dữ liệu bắt buộc, URL poster/trailer, thời lượng dương, ngày hợp lệ.
- Tìm kiếm theo tên phim; autocomplete; lọc theo trạng thái, thể loại.
- Danh sách phải phân trang và giới hạn pageSize ≤ 100.

### 2.2. Showtime Management

- Tạo, xem, cập nhật suất chiếu; hủy suất đã có booking là phần mở rộng, chỉ triển khai sau khi TV3/TV4/TV5 có contract hủy booking/refund và không làm chậm các luồng MVP.
- Gán phim vào phòng chiếu cụ thể.
- Gán rạp, phòng, định dạng 2D/3D/IMAX, thời gian bắt đầu/kết thúc, giá/điều kiện giá nếu cần.
- Kiểm tra phòng thuộc đúng rạp/cụm rạp.
- Kiểm tra suất chiếu nằm trong thời gian hợp lệ.
- Kiểm tra trùng lịch trong cùng phòng; không cho tạo hai suất chiếu chồng lấn thời gian.
- Áp dụng buffer dọn phòng 15 phút theo quyết định TV1.
- Quản lý trạng thái nghiệp vụ: `on_sale`, `started`, `completed` và trạng thái phụ như draft/cancelled nếu nhóm cần.
- Manager chỉ quản lý lịch chiếu của các cinema thuộc cluster được gán; admin có quyền toàn hệ thống.
- Cung cấp API danh sách suất chiếu cho trang phim và luồng booking.

### 2.3. Tìm kiếm và lọc cho khách hàng

- Tìm kiếm phim theo từ khóa.
- Autocomplete/gợi ý tự động.
- Lọc theo rạp, ngày, định dạng 2D/3D/IMAX, khung giờ.
- Lấy lịch chiếu theo phim.
- Lấy lịch chiếu theo rạp/ngày.
- Lấy chi tiết suất chiếu để TV4 lấy sơ đồ ghế.
- Xử lý trường hợp không có kết quả.
- Tối ưu truy vấn: index cho trường tìm kiếm/lọc; phân trang; tránh N+1.

### 2.4. Front-end

- Trang chủ và danh sách phim.
- Tab phim đang chiếu/sắp chiếu.
- Trang chi tiết phim: poster, trailer, mô tả, thời lượng, thể loại, độ tuổi, diễn viên/đạo diễn nếu có.
- Search box có autocomplete.
- Bộ lọc rạp/ngày/định dạng/khung giờ.
- Lịch chiếu theo phim hoặc theo rạp.
- Trang quản lý phim cho admin.
- Trang quản lý suất chiếu cho manager/admin.
- Form có label, lỗi cạnh trường nhập, loading/error/empty state.
- Dùng TanStack Query cache server state; tránh gọi lại API không cần thiết.
- Lazy load route; poster có `loading="lazy"` và kích thước cố định.

## 3. Thiết kế dữ liệu đề xuất

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `movies` | Phim | `id`, `title`, `slug`, `synopsis`, `duration_minutes`, `director`, `cast`, `poster_url`, `trailer_url`, `age_rating`, `release_date`, `status` |
| `genres` | Thể loại | `id`, `name`, `slug` |
| `movie_genres` | Liên kết phim–thể loại | `movie_id`, `genre_id` |
| `showtimes` | Suất chiếu | `id`, `movie_id`, `cinema_id`, `room_id`, `format`, `start_at`, `end_at`, `status`, `created_by` |

Các trường cụ thể phải được thống nhất với TV2 (cinema/room IDs), TV4 (showtime IDs) và nhóm. Thời gian lưu theo kiểu timestamp có timezone/UTC theo quyết định chung.

### Quy tắc database

- FK tới `cinemas`/`rooms` do TV2 sở hữu; TV3 không tự tạo lại bảng cinema/room.
- Tạo index cho `movie_id`, `cinema_id`, `room_id`, `start_at`, `status` theo truy vấn thực tế.
- Ràng buộc `duration_minutes > 0`.
- Không xóa phim/phòng đang được suất chiếu/booking tham chiếu; dùng trạng thái hoặc policy archive.
- Xung đột lịch phải được kiểm tra phía server trong transaction; không chỉ kiểm tra trên giao diện.

## 4. API đề xuất

Prefix: `/api/v1`.

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `GET` | `/movies` | Danh sách/tìm kiếm/lọc phim | Public |
| `GET` | `/movies/suggestions` | Autocomplete | Public |
| `GET` | `/movies/:movieId` | Chi tiết phim | Public |
| `POST` | `/admin/movies` | Tạo phim | Admin |
| `PATCH` | `/admin/movies/:movieId` | Cập nhật phim | Admin |
| `GET` | `/genres` | Danh sách thể loại | Public |
| `POST` | `/admin/genres` | Tạo thể loại | Admin |
| `GET` | `/showtimes` | Tìm/lọc suất chiếu | Public |
| `GET` | `/movies/:movieId/showtimes` | Suất chiếu theo phim | Public |
| `GET` | `/cinemas/:cinemaId/showtimes` | Suất chiếu theo rạp | Public |
| `GET` | `/showtimes/:showtimeId` | Chi tiết suất chiếu | Public |
| `POST` | `/manager/showtimes` | Tạo suất chiếu | Manager/Admin |
| `PATCH` | `/manager/showtimes/:showtimeId` | Cập nhật suất chiếu | Manager/Admin |
| `POST` | `/manager/showtimes/:showtimeId/publish` | Mở bán | Manager/Admin |
| `POST` | `/manager/showtimes/:showtimeId/cancel` | Hủy suất chiếu theo policy (mở rộng, sau contract refund) | Manager/Admin |

Query parameters gợi ý: `q`, `cinemaId`, `date`, `format`, `timeFrom`, `timeTo`, `page`, `pageSize`, `sort`, `order`.

## 5. Kiểm tra xung đột lịch chiếu

Luồng đề xuất:

1. Validate movie, room, cinema, format, start/end time.
2. Xác minh room thuộc cinema tương ứng.
3. Tính `end_at` = hết phim và `occupied_until_at = end_at + 15 phút`. Dùng khoảng `[start_at, occupied_until_at)` để kiểm overlap.
4. Trong transaction, khóa phạm vi phòng hoặc sử dụng cơ chế database phù hợp để tránh hai request đồng thời cùng tạo lịch chồng lấn.
5. Kiểm tra điều kiện giao nhau: suất mới bắt đầu trước khi suất cũ kết thúc và kết thúc sau khi suất cũ bắt đầu.
6. Nếu xung đột, trả 409 Conflict.
7. Nếu hợp lệ, insert/update showtime.

Không dựa vào kiểm tra Front-end vì hai request có thể đến server gần như đồng thời.

## 6. Kiểm thử cần có

- Tạo phim hợp lệ.
- Thiếu tên phim/thời lượng không hợp lệ.
- Tìm kiếm phim có kết quả.
- Tìm kiếm không có kết quả.
- Autocomplete giới hạn số kết quả.
- Lọc theo rạp/ngày/format.
- Pagination và sort whitelist.
- Tạo suất chiếu hợp lệ.
- Phòng không tồn tại hoặc không thuộc rạp.
- Suất chiếu có thời gian kết thúc trước bắt đầu.
- Hai suất chiếu chồng lấn trong cùng phòng → 409.
- Hai suất chiếu cùng giờ ở hai phòng khác nhau được phép.
- Manager tạo suất chiếu ngoài scope bị từ chối.
- Hủy suất chiếu đang có booking xử lý đúng policy.
- API không lộ trường nội bộ.

Mỗi module tối thiểu 8 trường hợp unit test; mỗi endpoint chính có test thành công và lỗi.

## 7. Cấu trúc thư mục đề xuất

```text
services/core-service/src/modules/
├── movies/
│   ├── movies.routes.js
│   ├── movies.controller.js
│   ├── movies.service.js
│   ├── movies.repository.js
│   ├── movies.schema.js
│   └── movies.test.js
├── genres/
│   ├── genres.routes.js
│   ├── genres.controller.js
│   ├── genres.service.js
│   ├── genres.repository.js
│   ├── genres.schema.js
│   └── genres.test.js
└── showtimes/
    ├── showtimes.routes.js
    ├── showtimes.controller.js
    ├── showtimes.service.js
    ├── showtimes.repository.js
    ├── showtimes.schema.js
    ├── schedule-conflict.js
    └── showtimes.test.js

apps/web/src/features/
├── movies/
│   ├── api/
│   ├── components/
│   ├── hooks/
│   ├── pages/
│   └── schemas/
└── showtimes/
    ├── api/
    ├── components/
    ├── hooks/
    ├── pages/
    └── schemas/
```

## 8. Kết quả cần bàn giao

- Quản lý phim/thể loại.
- Quản lý suất chiếu, tránh lịch trùng.
- Trang tìm phim/autocomplete/lọc.
- Trang chi tiết phim và lịch chiếu.
- API trả showtime ID ổn định cho TV4.
- Migration/seed, OpenAPI, unit/integration tests.
- README và ảnh giao diện desktop/mobile.

## 9. Tài liệu tham khảo

- React: https://react.dev/learn
- React Router: https://reactrouter.com/
- TanStack Query: https://tanstack.com/query/latest/docs/framework/react/overview
- PostgreSQL 17: https://www.postgresql.org/docs/17/
- PostgreSQL Indexes: https://www.postgresql.org/docs/17/indexes.html
- PostgreSQL Explicit Locking: https://www.postgresql.org/docs/17/explicit-locking.html
- Knex: https://knexjs.org/guide/
- Zod: https://zod.dev/
- Tailwind CSS: https://tailwindcss.com/docs
- shadcn/ui: https://ui.shadcn.com/docs

## 10. Checklist hoàn thành

- [ ] Đã thống nhất cinema/room ID với TV2.
- [ ] Đã thống nhất showtime ID, trạng thái suất chiếu với TV4.
- [ ] Đã thống nhất trạng thái phim và suất chiếu.
- [ ] CRUD phim/thể loại hoạt động.
- [ ] Lịch chiếu không bị overlap trong cùng phòng.
- [ ] Search/autocomplete/filter hoạt động.
- [ ] Tất cả danh sách có phân trang.
- [ ] Có index phù hợp và tránh N+1.
- [ ] Có tests, OpenAPI, README.
- [ ] PR được review và CI xanh.

## Đầu ra Giai đoạn 1 trước khi code tích hợp

Bản soạn để owner/consumer review: [User stories và use cases TV3](requirements/tv3-user-stories-use-cases.md). Trạng thái Draft; chưa thay thế ERD, API contract/mock được duyệt hoặc minh chứng triển khai.

Thiết kế dữ liệu để review: [ERD TV3 – phim, thể loại và suất chiếu](database/tv3-erd.md), gồm sơ đồ, PK/FK, quan hệ, constraint/index và thứ tự migration. Trạng thái Draft; chưa tạo migration hoặc đổi schema/contract.

Gói contract để review: [API contract TV3](api-contracts/tv3-api-contract.md), kèm OpenAPI 3.1 Draft và JSON success/error theo 21 operation. Chưa approve, chưa mount route/schema nghiệp vụ; các đề xuất P-* phải được owner/consumer liên quan xác nhận trước tích hợp.

- **User stories/use cases:** khách tìm/lọc phim và suất, manager lập/mở bán suất trong cluster, lịch chiếu trùng phòng và suất không còn bán.
- **ERD:** movie, genre, movie–genre, showtime; PK/FK tới cinema/room của TV2, index theo tìm kiếm/lọc và ràng buộc thời gian.
- **Contract:** DTO phim/suất, filter theo cinema/ngày Việt Nam/format/giờ, trạng thái showtime, room/cinema IDs cho TV4; có OpenAPI success/error và phạm vi manager.
- **Mock data:** phim và suất ở ít nhất hai rạp/ngày, kết quả autocomplete/filter, ví dụ 409 lịch trùng và suất không mở bán.
- **Review:** TV2 xác nhận cinema/room FK; TV4 xác nhận showtime DTO và trạng thái dùng cho booking; TV1 xác nhận scope manager.

Trước khi demo/bảo vệ, đối chiếu phần TV3 trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; lưu PR, kết quả test, ảnh và số đo thực tế để trả lời.

### Bàn giao kỹ thuật từ TV1 (Proposed, cần TV3 review)

- **Owner/bảng:** `movies`, `genres`, `movie_genres`, `showtimes`; migration sau `users`, `cinemas`, `rooms`, movie/genre như [ERD tổng](database/system-erd-and-order.md). TV2 cung cấp unique room–cinema theo D-06, chờ review DDL; TV3 không sửa migration TV2.
- **API:** 21 route trong [registry](api-contracts/endpoint-registry.md) và [TV3 contract](api-contracts/tv3-api-contract.md); cung cấp `startAt/endAt`, status/format/room/cinema cho TV4. Admin CRUD dùng `authenticate()+authorize('admin')`; manager showtimes dùng `authenticate()+authorize('manager','admin')+scopeToCinema(resolver)`, kiểm cluster ở DB cho list và resource. Dùng [middleware TV1](api-contracts/tv1-auth-api.md), không tự tạo auth guard mới.
- **UI và thứ tự:** movie/genre/search public có thể bắt đầu ngay bằng mock đã có. Showtime publish/sửa cần TV2 chốt format/giá/phòng, TV4 chốt guard hold/booking, TV1 chốt scope. Export route fragment và dùng API client/Query keys ở [08](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md). Review O-01..10, D-01..10, P-01..10 theo nhóm ở [TV1 readiness](architecture/tv1-readiness.md).
- **Acceptance/test:** FK room–cinema, GiST overlap hoặc cơ chế thay thế được review, filter ngày Việt Nam, manager ngoài scope 404, status/public DTO, OpenAPI sinh từ Zod và mock success/error; không coi Draft đã Accepted.
