# TV3 – API contract phim, thể loại, suất chiếu và tìm kiếm

- **Provider/owner:** TV3 – Lê Hoàng Nam; Core Service.
- **Phiên bản:** `0.1.0-draft`, ngày 02/12/2026. **Trạng thái: Draft – chưa owner/consumer nào được ghi nhận approve.**
- **Consumer/reviewer:** TV1 auth/scope/client/route chung, TV2 cinema/room/format/giá, TV4 showtime/booking; TV5 filter phim–suất cho reports và phần hủy/refund nếu triển khai.
- **Gói review:** bản diễn giải này, OpenAPI 3.1 tại `docs/api-contracts/tv3-openapi.draft.json`, JSON success/error theo 21 operation tại `docs/api-contracts/examples/tv3-examples.json`.
- **Giới hạn:** chỉ bổ sung tài liệu/spec/mock để review `RF-04`. Chưa thêm route, Zod runtime, migration hoặc mount OpenAPI nghiệp vụ vào Core. Không coi ví dụ là dữ liệu thật hoặc test API đã pass.

## 1. Nguồn, phạm vi và cách review

| Nguồn                                                                                                                                                                                                                                                   | Nội dung đối chiếu                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [00 – Yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                                                                                                                                                                                                   | Khám phá phim, autocomplete/filter, admin catalog, manager suất; auth/scope, validation, phân trang, bảo mật, kiểm thử. |
| [03 – TV3](../03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md)                                                                                                                                                                                                  | 14 endpoint MVP gợi ý và cancel mở rộng; các bảng, chức năng CRUD, lifecycle/overlap, điểm giao TV4.                    |
| [06 – Quy tắc chung](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md), [09 – Quyết định](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md)                                                                                                                         | `/api/v1`, UUID, JSON camelCase, envelope, mã HTTP, UTC, pageSize 20/100, role/cluster và contract-first.               |
| [Use cases TV3](../requirements/tv3-user-stories-use-cases.md)                                                                                                                                                                                          | UC-TV3-01–13, acceptance criteria, O-01–O-09; UC-TV3-14/O-10 là mở rộng.                                                |
| [ERD TV3](../database/tv3-erd.md)                                                                                                                                                                                                                       | Movies/genres/movie_genres/showtimes, khóa, RESTRICT, buffer/occupied_until, D-01–D-10 cần review.                      |
| [08 – UI context](../08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md), [10 – Minh chứng](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md)                                                                                                                  | URL filter, Query/cache, form/lỗi, điểm giao booking, test success/error và chứng cứ thật.                              |
| [01 – TV1](../01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md), [02 – TV2](../02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md), [04 – TV4](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [05 – TV5](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md) | Auth/middleware, cinema–room–cluster, tính giá/ghế ở server, booking và report.                                         |

Các quy ước chung file 09 đã chốt vẫn giữ nguyên. **P-01–P-10 ở mục 10 là đề xuất cụ thể để giải quyết điểm mở của use cases/ERD trong lần review này**, không phải quyết định Accepted. Enum, field, required, policy sửa/xóa, route bổ sung và guard mới phải được reviewer xác nhận trước triển khai phụ thuộc.

OpenAPI Draft là đặc tả review độc lập, không phải artifact sinh từ Zod hiện tại. Sau approval, TV3 triển khai schema Zod/DTO theo contract được duyệt, sinh OpenAPI bằng pipeline của repo, test consumer và để TV1 review/mount vào Core; không duy trì hai nguồn schema production khác nhau. Không đánh dấu Giai đoạn 1/RF-04 Done chỉ vì đã có spec.

## 2. Quy ước request/response và quyền

### 2.1. HTTP và định danh

- Base path `/api/v1`, JSON UTF-8, field camelCase; bảng/cột DB snake_case. Các `id` là UUID server tạo, không suy quyền từ UUID.
- GET/DELETE không có body trong contract này; POST/PATCH có `Content-Type: application/json`, gồm publish nhận `{}`. Response JSON dùng `application/json`, header `X-Request-Id` khớp requestId trong envelope.
- API được bảo vệ nhận `Authorization: Bearer <access-token-TV1>`. Không gửi refresh token trong body/URL; TV3 không có endpoint auth riêng. Public không cần Authorization; không được dùng Authorization để mở rộng DTO public thành DTO admin.
- PATCH là cập nhật một phần: field vắng mặt giữ nguyên; `null` chỉ xóa giá trị của field nullable; `genreIds: []` thay bằng tập rỗng, không phải no-op. Array là thay toàn bộ, không merge ngầm. `{}` trên PATCH trả 422; field lạ/read-only trả 422. Query lạ, tham số lặp cho field scalar, UUID/query/date sai trả 400.
- POST/PATCH chỉ nhận field writable trong schema. Không nhận `id`, `createdBy`, `createdAt`, `endAt`, `occupiedUntilAt`, `status` suất, `isBookable`, giá/ghế do client quyết định. `status` phim là field admin được sửa theo policy; status suất qua publish/transition server.
- Đề xuất timestamp input RFC 3339 có timezone, server normalize UTC; response luôn `Z` với milliseconds. `releaseDate` là ngày lịch `YYYY-MM-DD`, không phải timestamp; giờ UI theo `Asia/Ho_Chi_Minh`.
- Header `Cache-Control: no-store` cho API quản trị, response lịch/chi tiết suất và mọi response lỗi được đề xuất để tránh cache HTTP làm quyết định bán/lưu lỗi quyền; TanStack Query vẫn quản lý state/cache UI và phải refetch/invalidate theo contract. Không coi header là thay cho guard server.

### 2.2. Envelope và lỗi

JSON thành công một tài nguyên: `{ "data": { /* DTO */ }, "meta": { "requestId": "..." } }`.

Danh sách: `data` là array, meta bắt buộc `page`, `pageSize`, `totalItems`, `totalPages`, `requestId`; `totalPages = ceil(totalItems / pageSize)`, tập rỗng có totalItems/totalPages bằng 0. Trang vượt số trang trả 200 với data rỗng và meta tổng thật, không tự đổi page.

Autocomplete là tập gợi ý giới hạn, không phải list phân trang: meta `limit`, `requestId`, không giả totalItems/totalPages. Với 204, **không có response body/JSON**; fixture dùng `bodyAbsent: true` để mô tả việc này, không phải gửi literal JSON null ra wire.

Lỗi: `error.code`, `message`, `details`, `requestId`. Bản Draft đề xuất details luôn là array `{ path: string, issue: string }`; array rỗng nếu không có lỗi field an toàn để trả. Không có stack, SQL, token, audit user của người khác hoặc ID tài nguyên ngoài scope trong details. UI dùng code/path, không parse câu message tiếng Việt.

### 2.3. Ma trận role và cluster

| Nhóm API                                                        | Guest    | Customer/staff | Manager                             | Admin           |
| --------------------------------------------------------------- | -------- | -------------- | ----------------------------------- | --------------- |
| Public `/movies`, `/genres`, `/showtimes` và lịch theo phim/rạp | Cho phép | Cho phép       | Cùng DTO public                     | Cùng DTO public |
| `/admin/movies*`, `/admin/genres*`                              | 401      | 403            | 403                                 | Cho phép        |
| `/manager/showtimes*`                                           | 401      | 403            | Chỉ cinema trong cluster assignment | Toàn hệ thống   |

Đề xuất thứ tự protected: authenticate → role → validate params/query/body → scoped lookup/quy tắc nghiệp vụ. Tài nguyên không tồn tại và tài nguyên ngoài scope xem cùng 404 `RESOURCE_NOT_FOUND`, cùng message/details rỗng; không phân biệt để dò ID. Sai role trả 403 trước lookup.

GET manager list không filter của manager chưa có assignment trả 200 rỗng; explicit cinemaId/roomId ngoài scope hoặc không tồn tại trả 404. Khi tạo/sửa suất phải kiểm cinema/room của cả nguồn và đích; không dựa createdBy để giới hạn quyền. Admin không bị scope manager nhưng vẫn chịu validation/overlap/policy bảo vệ lịch sử.

## 3. DTO và schema dữ liệu đề xuất

Schema đầy đủ gồm type, required, nullable, maxLength, enum và additionalProperties ở `components.schemas` trong file `docs/api-contracts/tv3-openapi.draft.json`. Field DTO dưới đây không tự tạo thêm cột DB. Mọi giới hạn kỹ thuật cụ thể là P-02/P-07 cần review, không trích thành yêu cầu nguyên văn của đề.

| Schema            | Field / ý nghĩa                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Genre`           | id, name, slug; dùng public lẫn admin. Không có PII/audit.                                                                                            |
| `MovieSummary`    | id, title, slug, durationMinutes, posterUrl nullable, backdropUrl nullable, ageRating nullable, releaseDate nullable, status public, genres: Genre[]. |
| `MovieDetail`     | MovieSummary + synopsis nullable, director nullable, castNames: string[], trailerUrl nullable.                                                        |
| `MovieAdmin`      | MovieDetail với status gồm hidden + createdAt, updatedAt. Phải đọc qua route admin.                                                                   |
| `MovieSuggestion` | id, title, slug, posterUrl và backdropUrl nullable. Không trả nội dung quản trị.                                                                      |
| `ShowtimePublic`  | id, movieId, movieTitle, cinemaId, roomId, format, startAt, endAt, status public, isBookable, unavailableReason nullable. Không audit/buffer/giá/ghế. |
| `ShowtimeAdmin`   | ShowtimePublic với status gồm draft + bufferMinutes, occupiedUntilAt, createdBy, createdAt, updatedAt.                                                |

### 3.1. Field writable của phim/thể loại

| Request       | Required khi tạo                                                                         | Optional/default hoặc PATCH                                                                                                                                                                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MovieCreate` | title (trim, 1–200), slug (1–200), durationMinutes (integer >0 trong miền int32), status | synopsis nullable ≤10000; director nullable ≤200; castNames ≤100 tên duy nhất, mỗi tên 1–200; posterUrl/trailerUrl nullable URL http/https ≤2048; backdropUrl nullable URL http/https hoặc đường dẫn ảnh cùng origin ≤2048; ageRating nullable 1–20; releaseDate nullable date hợp lệ; genreIds ≤20 UUID duy nhất. Optional vắng mặt → null hoặc [] tương ứng. |
| `MoviePatch`  | Ít nhất một field writable                                                               | Các field như MovieCreate, không bắt buộc field vắng mặt. genreIds thay toàn bộ trong transaction; trạng thái/slug/duration có guard mục 6.                                                                                                                                                                                                                    |
| `GenreCreate` | name (trim, 1–100), slug (1–100)                                                         | Không field khác.                                                                                                                                                                                                                                                                                                                                              |
| `GenrePatch`  | Ít nhất name hoặc slug                                                                   | Không nhận null/field lạ.                                                                                                                                                                                                                                                                                                                                      |

Đề xuất slug chỉ nhận chữ Latin thường/số nối bằng dấu `-` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), không rỗng hoặc tự sinh từ mock. Tên phim không unique; movie/genre slug unique, genre name unique theo lower/trim như ERD đề xuất. `castNames` ánh xạ `movies.cast_names`; `genreIds` ghi bảng nối, response trả `genres` thay vì lặp hai biểu diễn cùng quan hệ. Quan hệ N–N vẫn cần D-01/P-02 được duyệt.

Movie status **đề xuất mới P-01**: `now_showing`, `coming_soon`, `hidden`; không đồng nghĩa giá trị đã được nhóm duyệt. Public chỉ thấy hai trạng thái đầu; hidden giữ bản ghi/lịch sử và chỉ đọc ở admin. Nullable nội dung giữ nhất quán ERD Draft, chưa tự đặt bộ phân loại độ tuổi hay công thức suy status theo releaseDate.

### 3.2. Field writable và điều kiện bán của suất

- `ShowtimeCreate`: bắt buộc movieId, cinemaId, roomId, format (`2D|3D|IMAX`), startAt. Không nhận endAt/buffer/status/createdBy; server tính endAt từ duration và occupiedUntilAt từ endAt + 15 phút, lấy createdBy từ JWT đã xác minh.
- `ShowtimePatch`: ít nhất một field trong năm field trên; chỉ áp dụng draft chưa có hold/booking/tham chiếu TV4 theo policy P-05. Không đưa giá, held seat hoặc audit vào body.
- `PublishRequest`: `{}`; không nhận field khác. Đề xuất tạo suất ở `draft`, publish `draft → on_sale`; `started/completed` do cơ chế server còn cần TV1/TV3/TV4 review, không thêm endpoint ghi trạng thái tùy ý.
- TV1 chốt buffer MVP 15 phút. endAt là lúc phim kết thúc, occupiedUntilAt là lúc phòng trống. Kiểm overlap theo khoảng nửa mở [startAt, occupiedUntilAt), không cộng buffer vào endAt. Provider/consumer review schema.
- Đề xuất `isBookable = movie public AND status == on_sale AND serverNow < startAt`. Nó chỉ nói được phép bắt đầu đặt, **không bảo đảm còn ghế, có giá đã chốt, hold TTL hoặc booking**. TV4 phải refetch/kiểm lại ở hold/checkout.
- `unavailableReason`: null khi isBookable=true; `CATALOG_UNAVAILABLE` khi movie không public (chỉ có thể trả ở admin); `COMPLETED` khi state completed hoặc serverNow ≥endAt; `STARTED` khi state started hoặc serverNow ≥startAt; `NOT_ON_SALE` cho trường hợp còn lại. Áp dụng theo thứ tự này sau trường hợp catalog; thời gian không tự ghi status mới vào DB chỉ vì GET.
- Public không lộ draft hoặc suất của movie hidden; GET theo ID của chúng trả 404 như không tồn tại. Started/completed được đọc public để giải thích link cũ, với isBookable=false; ticket/booking lịch sử của TV4 có DTO riêng, không phụ thuộc quyền public của phim.

## 4. Query, phân trang và ngày Việt Nam

- `page` integer ≥1, `pageSize` integer 1..100 mặc định 20; vượt cap bị **400**, không clamp. order `asc|desc`; sort theo allowlist mỗi route, luôn thêm ID làm tie-breaker theo cùng chiều order. releaseDate nullable dùng NULLS LAST cho cả hai chiều.
- Query scalar không nhận CSV/array hoặc lặp key; field không mô tả không được tự chuyển thẳng vào Knex. Không truyền sort làm SQL tự do.
- Movie q trim, tối đa 100; chuỗi rỗng sau trim được coi không lọc. Search đề xuất so khớp chuỗi con không phân biệt hoa/thường, giữ dấu tiếng Việt; `%` và `_` trong input là ký tự literal cần escape cho LIKE, không phải wildcard cho client tự điều khiển. Không thêm fuzzy/LLM/bỏ dấu ngầm.
- Suggestions q bắt buộc 2–100 ký tự sau trim, limit mặc định 8 tối đa 10; q quá ngắn trả 400; thứ tự title asc rồi id asc. UI có thể không gọi API khi chưa đủ ký tự.
- Movie list public mặc định cả now_showing/coming_soon; status=hidden trên public là query sai 400. genreId không có dữ liệu khớp trả 200 rỗng. Admin có thể lọc hidden.
- Lịch public mặc định status=on_sale; có thể yêu cầu started/completed để xem lịch cũ. Không mặc định ngày hiện tại nếu date vắng mặt; status on_sale không thay guard isBookable khi dữ liệu state chưa được chuyển đúng giờ.
- `date=YYYY-MM-DD` là **ngày bắt đầu suất ở Việt Nam**; `timeFrom` gồm cận đầu, `timeTo` loại cận cuối, dạng HH:mm. Có một trong hai time filter thì phải có date. timeFrom <timeTo nếu đủ hai; không cho range vòng qua nửa đêm, muốn tìm hai ngày thì query từng ngày. Bỏ cận đầu/cuối tương đương 00:00/24:00 nội bộ; client không gửi literal 24:00.
- Ngày 03/12/2026 thành `[2026-12-02T17:00:00Z, 2026-12-03T17:00:00Z)`. date đó + timeFrom=19:00/timeTo=21:00 lọc startAt trong `[2026-12-03T12:00:00Z, 2026-12-03T14:00:00Z)`. Suất qua nửa đêm vẫn thuộc ngày bắt đầu, không tính như suất bắt đầu ngày sau.
- Lịch theo phim/rạp dùng UUID trong path làm filter cố định; query movieId/cinemaId tương ứng không được lặp để ghi đè path. Path resource không tồn tại/không public →404; resource tồn tại nhưng không có lịch →200 rỗng. Query ID không có kết quả trên list public →200 rỗng.

## 5. Danh mục HTTP và mã lỗi

Các mã string là **đề xuất chuẩn hóa P-08**, cần TV1 review với error handler hiện tại; không tuyên bố Core đã có các mã này. 409 không thay 400/422 khi input sai.

<!-- BEGIN ERROR CATALOG -->

| HTTP | error.code đề xuất         | Khi dùng                                                             |
| ---- | -------------------------- | -------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`          | JSON sai cú pháp, path/query sai hoặc key query lạ/lặp.              |
| 401  | `UNAUTHENTICATED`          | Thiếu hoặc access token không hợp lệ/hết hạn; TV1 xác minh.          |
| 403  | `FORBIDDEN`                | Đã xác thực nhưng sai role cho nhóm API.                             |
| 404  | `RESOURCE_NOT_FOUND`       | Không tìm thấy hoặc không được phép xem trong scope/public policy.   |
| 409  | `SLUG_CONFLICT`            | Slug phim/thể loại trùng.                                            |
| 409  | `GENRE_NAME_CONFLICT`      | Tên genre trùng theo chuẩn hóa đã duyệt.                             |
| 409  | `MOVIE_IN_USE`             | Tham chiếu/policy lịch không cho xóa hoặc sửa duration/slug/ẩn phim. |
| 409  | `MOVIE_DELETE_NOT_ALLOWED` | Phim chưa hidden, không đủ điều kiện DELETE.                         |
| 409  | `GENRE_IN_USE`             | Genre đang liên kết với phim, không tự cascade.                      |
| 409  | `SHOWTIME_OVERLAP`         | Khoảng chiếm phòng chồng lấn, kể cả request đồng thời.               |
| 409  | `SHOWTIME_LOCKED`          | Suất không còn draft hoặc có tham chiếu TV4, không cho sửa.          |
| 409  | `SHOWTIME_NOT_SELLABLE`    | Không đủ trạng thái/thời gian mở bán theo contract.                  |
| 409  | `MOVIE_NOT_PUBLIC`         | Movie hidden không được mở bán suất.                                 |
| 413  | `PAYLOAD_TOO_LARGE`        | Vượt giới hạn body chung của TV1.                                    |
| 422  | `VALIDATION_ERROR`         | Body JSON hợp lệ nhưng sai schema/field/read-only/quy tắc đầu vào.   |
| 422  | `REFERENCE_INVALID`        | Movie/genre reference trong body không hợp lệ sau kiểm tra quyền.    |
| 422  | `ROOM_CINEMA_MISMATCH`     | Phòng trong phạm vi actor nhưng không thuộc cinema đã chọn.          |
| 422  | `ROOM_FORMAT_UNSUPPORTED`  | Phòng không hỗ trợ format theo contract TV2 đã duyệt.                |
| 429  | `RATE_LIMITED`             | Vượt rate limit; retry theo Retry-After nếu có.                      |
| 500  | `INTERNAL_ERROR`           | Lỗi nội bộ, không lộ stack hoặc DB error.                            |
| 503  | `DEPENDENCY_UNAVAILABLE`   | Phụ thuộc cần thiết tạm thời không khả dụng.                         |

<!-- END ERROR CATALOG -->

Mọi operation khai báo lỗi hạ tầng 429/500/503 trong OpenAPI; protected có 401/403. Write body có 400 JSON sai, 413, 422. Error sample tại từng endpoint chỉ là một tình huống điển hình; danh sách allowed error/status nằm trong operation, không hiểu là endpoint chỉ có đúng một lỗi. 401/403/404 không được lộ existence ngoài scope trong details.

## 6. Quy tắc mutation, race và retry

- Movie create mặc định optional fields theo mục 3, status bắt buộc do admin chọn. Slug trùng hoặc genre name trùng là 409; ID genre không tồn tại trong body sau auth là 422 `REFERENCE_INVALID`.
- Đề xuất chặn sửa durationMinutes/slug khi phim đã có bất kỳ showtime tham chiếu: 409 `MOVIE_IN_USE`. Chặn đổi hidden khi còn suất on_sale/draft tương lai: cùng mã; không tự hủy suất/booking để ẩn phim. Sửa text/poster/genre không tự đổi giờ hoặc snapshot vé cũ. TV4 cần review policy này P-05/P-06.
- DELETE movie chỉ cho hidden không còn showtime hoặc movie_genres/tham chiếu khác: 204; vẫn có tham chiếu →409 `MOVIE_IN_USE`; chưa hidden →409 `MOVIE_DELETE_NOT_ALLOWED`. Muốn bỏ genre trước khi xóa thì admin PATCH genreIds=[] bằng thao tác rõ ràng; không cascade ngầm. DELETE genre đang được gán →409 `GENRE_IN_USE`.
- Chỉ sửa suất ở draft và chưa có hold/booking/tham chiếu TV4; còn lại 409 `SHOWTIME_LOCKED`, kể cả admin. Sửa phòng kiểm cả scope cũ/mới; cập nhật có khóa/constraint và transaction chung, giữ ID. `roomId` thuộc rạp khác trong phạm vi actor →422 `ROOM_CINEMA_MISMATCH`; phòng/rạp ngoài scope/nonexistent →404 trước khi lộ quan hệ.
- Tạo/sửa/publish đều phải bảo vệ overlap từ DB, cả hai request khi phòng chưa có suất; lỗi constraint overlap map 409 `SHOWTIME_OVERLAP`. Không trả ID suất xung đột chưa được actor phép xem. End/buffer/occupiedUntil snapshot theo ERD; sửa duration phim không tự cập nhật lịch hiện có.
- Publish đọc lại giờ server, phim public, room/cinema hợp lệ, format được hỗ trợ, khoảng chiếm phòng và layout hiện hành. Kiểm pricing rule còn hiệu lực theo TV2 cho từng loại ghế trong tập có thể bán tại thời điểm publish. Thiếu rule hoặc layout không đạt điều kiện bán thì trả `409 SHOWTIME_NOT_SELLABLE`, không ghi snapshot. Đã on_sale và vẫn đủ điều kiện →200 trả cùng tài nguyên (đề xuất publish idempotent về effect); started/completed/quá giờ →409 `SHOWTIME_NOT_SELLABLE`. Hidden movie ở publish →409 `MOVIE_NOT_PUBLIC`. Không coi publish là đã tạo hold/booking.
- Publish tạo tập ghế bán được qua logic TV4 trong cùng transaction rồi lưu snapshot sức chứa trong Core theo [ERD TV3](../database/tv3-erd.md). Nếu không còn ghế có thể bán, trả 409 SHOWTIME_NOT_SELLABLE. Publish lặp giữ snapshot đã ghi. DTO hiện tại giữ nguyên.
- Tạo/sửa/publish khóa phòng cần dùng, rồi suất hiện có (theo ID với nhiều hàng), theo mục 6.3 của quy tắc 06. Cùng lúc TV4 lấy/kiểm lại trạng thái dưới khóa suất khi tạo hold/checkout. Từ on_sale không sửa movieId/cinemaId/roomId/startAt/format. Cơ chế lifecycle server và các điểm giao P-04/P-05 còn cần owner/consumer review; không tự quyết contract TV2 hay đọc Payment DB.
- Timeout client **đề xuất 10 giây** qua client chung TV1 (client skeleton hiện chưa có timeout/refresh hoàn chỉnh). GET có thể retry tối đa 1 lần cho lỗi mạng/503, không retry 400/401/403/404; 429 tôn trọng Retry-After nếu có. Không tự retry POST tạo/PATCH/DELETE khi timeout vì chưa có contract idempotency key/ledger. Đọc lại tài nguyên/lịch để đối soát, không suy timeout nghĩa là server rollback.
- Không thêm Idempotency-Key bắt buộc hay bảng dedup ngoài ERD trong bản Draft này. Publish chỉ retry có chủ đích sau refetch trạng thái. DELETE lặp có thể 404 sau lần đầu 204; effect xóa vẫn không bị lặp thành thao tác khác.

## 7. Endpoint và ví dụ JSON

21 operation dưới đây là phạm vi review MVP. **7 operation bổ sung** so với 14 gợi ý MVP trong file 03: GET admin movies/list/detail, DELETE movie, PATCH/DELETE genre, GET manager showtimes/list/detail; cần reviewer chấp nhận P-09. Chúng bổ sung hành vi đọc quản trị/CRUD đã được phân công, không trao manager quyền catalog.

Ví dụ là các scenario độc lập, không phải chạy theo thứ tự sẽ tạo trùng ID. Đồng hồ fixture cố định `2026-12-02T00:00:00.000Z`; buffer 15 phút theo baseline MVP, dữ liệu demo theo fixture. Public/role/scope thực tế theo contract sau duyệt. `<ACCESS_TOKEN_DO_TV1_CAP>` chỉ là placeholder, không phải JWT dùng được.

<!-- BEGIN OPERATIONS -->

### OP-01 – GET /movies

- **operationId:** `listMovies`. **Quyền:** Public.
- **Use cases:** UC-TV3-01,UC-TV3-02. **Response:** 200 `MoviePage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`.

| Tham số    | Vị trí | Type / tập giá trị             | Required / default              |
| ---------- | ------ | ------------------------------ | ------------------------------- |
| `q`        | query  | string                         | Tùy chọn                        |
| `status`   | query  | string now_showing,coming_soon | Tùy chọn                        |
| `genreId`  | query  | uuid                           | Tùy chọn                        |
| `page`     | query  | integer                        | Tùy chọn; default `1`           |
| `pageSize` | query  | integer                        | Tùy chọn; default `20`          |
| `sort`     | query  | string title,releaseDate       | Tùy chọn; default `releaseDate` |
| `order`    | query  | string asc,desc                | Tùy chọn; default `desc`        |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/movies",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "page": 1,
    "pageSize": 20,
    "sort": "releaseDate",
    "order": "desc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "10000000-0000-4000-8000-000000000001",
      "title": "Chuyến tàu cuối cùng",
      "slug": "chuyen-tau-cuoi-cung",
      "durationMinutes": 120,
      "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
      "ageRating": "T13",
      "releaseDate": "2026-12-01",
      "status": "now_showing",
      "genres": [
        {
          "id": "20000000-0000-4000-8000-000000000001",
          "name": "Hành động",
          "slug": "hanh-dong"
        }
      ]
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 400 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/movies",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "page": 1,
      "pageSize": 101,
      "sort": "releaseDate",
      "order": "desc"
    }
  },
  "response": {
    "status": 400,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "INVALID_REQUEST",
        "message": "Yêu cầu không hợp lệ.",
        "details": [
          {
            "path": "pageSize",
            "issue": "Phải là số nguyên từ 1 đến 100."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

Khi sửa phim, bỏ qua backdropUrl để giữ giá trị hiện tại hoặc gửi null để xóa ảnh nền.

### OP-02 – GET /movies/suggestions

- **operationId:** `suggestMovies`. **Quyền:** Public.
- **Use cases:** UC-TV3-02. **Response:** 200 `SuggestionsResponse`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`.
- **Quy tắc riêng:** q tối thiểu 2; static route suggestions đặt trước :movieId.

| Tham số | Vị trí | Type / tập giá trị | Required / default    |
| ------- | ------ | ------------------ | --------------------- |
| `q`     | query  | string             | Bắt buộc              |
| `limit` | query  | integer            | Tùy chọn; default `8` |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/movies/suggestions",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "limit": 8,
    "q": "Chuyến"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "10000000-0000-4000-8000-000000000001",
      "title": "Chuyến tàu cuối cùng",
      "slug": "chuyen-tau-cuoi-cung",
      "posterUrl": "https://example.com/cinebook/poster-demo.jpg"
    }
  ],
  "meta": {
    "limit": 8,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 400 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/movies/suggestions",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "q": "a",
      "limit": 8
    }
  },
  "response": {
    "status": 400,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "INVALID_REQUEST",
        "message": "Yêu cầu không hợp lệ.",
        "details": [
          {
            "path": "q",
            "issue": "Cần ít nhất 2 ký tự sau trim."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-03 – GET /movies/{movieId}

- **operationId:** `getMovie`. **Quyền:** Public.
- **Use cases:** UC-TV3-03. **Response:** 200 `MovieDetailResponse`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 404 `RESOURCE_NOT_FOUND`.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `movieId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/movies/10000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "10000000-0000-4000-8000-000000000001",
    "title": "Chuyến tàu cuối cùng",
    "slug": "chuyen-tau-cuoi-cung",
    "durationMinutes": 120,
    "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
    "ageRating": "T13",
    "releaseDate": "2026-12-01",
    "status": "now_showing",
    "genres": [
      {
        "id": "20000000-0000-4000-8000-000000000001",
        "name": "Hành động",
        "slug": "hanh-dong"
      }
    ],
    "synopsis": "Nội dung phim giả lập phục vụ review contract.",
    "director": "Đạo diễn mẫu",
    "castNames": ["Diễn viên mẫu"],
    "trailerUrl": null
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – UUID không tồn tại hoặc movie hidden; trả cùng 404.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/movies/90000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-04 – GET /genres

- **operationId:** `listGenres`. **Quyền:** Public.
- **Use cases:** UC-TV3-01,UC-TV3-08. **Response:** 200 `GenrePage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`.

| Tham số    | Vị trí | Type / tập giá trị | Required / default       |
| ---------- | ------ | ------------------ | ------------------------ |
| `page`     | query  | integer            | Tùy chọn; default `1`    |
| `pageSize` | query  | integer            | Tùy chọn; default `20`   |
| `sort`     | query  | string name        | Tùy chọn; default `name` |
| `order`    | query  | string asc,desc    | Tùy chọn; default `asc`  |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/genres",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "page": 1,
    "pageSize": 20,
    "sort": "name",
    "order": "asc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "20000000-0000-4000-8000-000000000001",
      "name": "Hành động",
      "slug": "hanh-dong"
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 400 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/genres",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "page": 1,
      "pageSize": 101,
      "sort": "name",
      "order": "asc"
    }
  },
  "response": {
    "status": 400,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "INVALID_REQUEST",
        "message": "Yêu cầu không hợp lệ.",
        "details": [
          {
            "path": "pageSize",
            "issue": "Phải là số nguyên từ 1 đến 100."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-05 – GET /showtimes

- **operationId:** `listShowtimes`. **Quyền:** Public.
- **Use cases:** UC-TV3-04. **Response:** 200 `ShowtimePage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`.

| Tham số    | Vị trí | Type / tập giá trị               | Required / default          |
| ---------- | ------ | -------------------------------- | --------------------------- |
| `movieId`  | query  | uuid                             | Tùy chọn                    |
| `cinemaId` | query  | uuid                             | Tùy chọn                    |
| `date`     | query  | date                             | Tùy chọn                    |
| `format`   | query  | string 2D,3D,IMAX                | Tùy chọn                    |
| `timeFrom` | query  | string                           | Tùy chọn                    |
| `timeTo`   | query  | string                           | Tùy chọn                    |
| `status`   | query  | string on_sale,started,completed | Tùy chọn; default `on_sale` |
| `page`     | query  | integer                          | Tùy chọn; default `1`       |
| `pageSize` | query  | integer                          | Tùy chọn; default `20`      |
| `sort`     | query  | string startAt                   | Tùy chọn; default `startAt` |
| `order`    | query  | string asc,desc                  | Tùy chọn; default `asc`     |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/showtimes",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "status": "on_sale",
    "page": 1,
    "pageSize": 20,
    "sort": "startAt",
    "order": "asc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "50000000-0000-4000-8000-000000000001",
      "movieId": "10000000-0000-4000-8000-000000000001",
      "cinemaId": "30000000-0000-4000-8000-000000000001",
      "roomId": "40000000-0000-4000-8000-000000000001",
      "format": "2D",
      "startAt": "2026-12-03T12:00:00.000Z",
      "endAt": "2026-12-03T14:00:00.000Z",
      "status": "on_sale",
      "isBookable": true,
      "unavailableReason": null
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 400 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/showtimes",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "status": "on_sale",
      "page": 1,
      "pageSize": 101,
      "sort": "startAt",
      "order": "asc"
    }
  },
  "response": {
    "status": 400,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "INVALID_REQUEST",
        "message": "Yêu cầu không hợp lệ.",
        "details": [
          {
            "path": "pageSize",
            "issue": "Phải là số nguyên từ 1 đến 100."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-06 – GET /movies/{movieId}/showtimes

- **operationId:** `listMovieShowtimes`. **Quyền:** Public.
- **Use cases:** UC-TV3-04. **Response:** 200 `ShowtimePage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 404 `RESOURCE_NOT_FOUND`.

| Tham số    | Vị trí | Type / tập giá trị               | Required / default          |
| ---------- | ------ | -------------------------------- | --------------------------- |
| `movieId`  | path   | uuid                             | Bắt buộc                    |
| `cinemaId` | query  | uuid                             | Tùy chọn                    |
| `date`     | query  | date                             | Tùy chọn                    |
| `format`   | query  | string 2D,3D,IMAX                | Tùy chọn                    |
| `timeFrom` | query  | string                           | Tùy chọn                    |
| `timeTo`   | query  | string                           | Tùy chọn                    |
| `status`   | query  | string on_sale,started,completed | Tùy chọn; default `on_sale` |
| `page`     | query  | integer                          | Tùy chọn; default `1`       |
| `pageSize` | query  | integer                          | Tùy chọn; default `20`      |
| `sort`     | query  | string startAt                   | Tùy chọn; default `startAt` |
| `order`    | query  | string asc,desc                  | Tùy chọn; default `asc`     |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/movies/10000000-0000-4000-8000-000000000001/showtimes",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "status": "on_sale",
    "page": 1,
    "pageSize": 20,
    "sort": "startAt",
    "order": "asc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "50000000-0000-4000-8000-000000000001",
      "movieId": "10000000-0000-4000-8000-000000000001",
      "cinemaId": "30000000-0000-4000-8000-000000000001",
      "roomId": "40000000-0000-4000-8000-000000000001",
      "format": "2D",
      "startAt": "2026-12-03T12:00:00.000Z",
      "endAt": "2026-12-03T14:00:00.000Z",
      "status": "on_sale",
      "isBookable": true,
      "unavailableReason": null
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – Phim không tồn tại/không public.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/movies/90000000-0000-4000-8000-000000000001/showtimes",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "status": "on_sale",
      "page": 1,
      "pageSize": 20,
      "sort": "startAt",
      "order": "asc"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-07 – GET /cinemas/{cinemaId}/showtimes

- **operationId:** `listCinemaShowtimes`. **Quyền:** Public.
- **Use cases:** UC-TV3-04. **Response:** 200 `ShowtimePage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 404 `RESOURCE_NOT_FOUND`.

| Tham số    | Vị trí | Type / tập giá trị               | Required / default          |
| ---------- | ------ | -------------------------------- | --------------------------- |
| `cinemaId` | path   | uuid                             | Bắt buộc                    |
| `movieId`  | query  | uuid                             | Tùy chọn                    |
| `date`     | query  | date                             | Tùy chọn                    |
| `format`   | query  | string 2D,3D,IMAX                | Tùy chọn                    |
| `timeFrom` | query  | string                           | Tùy chọn                    |
| `timeTo`   | query  | string                           | Tùy chọn                    |
| `status`   | query  | string on_sale,started,completed | Tùy chọn; default `on_sale` |
| `page`     | query  | integer                          | Tùy chọn; default `1`       |
| `pageSize` | query  | integer                          | Tùy chọn; default `20`      |
| `sort`     | query  | string startAt                   | Tùy chọn; default `startAt` |
| `order`    | query  | string asc,desc                  | Tùy chọn; default `asc`     |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/cinemas/30000000-0000-4000-8000-000000000001/showtimes",
  "headers": {
    "Accept": "application/json"
  },
  "query": {
    "status": "on_sale",
    "page": 1,
    "pageSize": 20,
    "sort": "startAt",
    "order": "asc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "50000000-0000-4000-8000-000000000001",
      "movieId": "10000000-0000-4000-8000-000000000001",
      "cinemaId": "30000000-0000-4000-8000-000000000001",
      "roomId": "40000000-0000-4000-8000-000000000001",
      "format": "2D",
      "startAt": "2026-12-03T12:00:00.000Z",
      "endAt": "2026-12-03T14:00:00.000Z",
      "status": "on_sale",
      "isBookable": true,
      "unavailableReason": null
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – Cinema path không tồn tại/không được public theo contract TV2.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/cinemas/90000000-0000-4000-8000-000000000001/showtimes",
    "headers": {
      "Accept": "application/json"
    },
    "query": {
      "status": "on_sale",
      "page": 1,
      "pageSize": 20,
      "sort": "startAt",
      "order": "asc"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-08 – GET /showtimes/{showtimeId}

- **operationId:** `getShowtime`. **Quyền:** Public.
- **Use cases:** UC-TV3-05,UC-TV3-13. **Response:** 200 `ShowtimePublicResponse`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 404 `RESOURCE_NOT_FOUND`.
- **Quy tắc riêng:** Không trả giá/ghế/audit; isBookable là snapshot điều kiện bắt đầu, TV4 vẫn check hold/booking.

| Tham số      | Vị trí | Type / tập giá trị | Required / default |
| ------------ | ------ | ------------------ | ------------------ |
| `showtimeId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/showtimes/50000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "50000000-0000-4000-8000-000000000001",
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:00:00.000Z",
    "endAt": "2026-12-03T14:00:00.000Z",
    "status": "on_sale",
    "isBookable": true,
    "unavailableReason": null
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – Suất không tồn tại/draft/movie hidden; cùng 404.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/showtimes/90000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-09 – GET /admin/movies

- **operationId:** `listAdminMovies`. **Quyền:** Admin.
- **Use cases:** UC-TV3-06,UC-TV3-07. **Response:** 200 `MovieAdminPage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`.

| Tham số    | Vị trí | Type / tập giá trị                           | Required / default            |
| ---------- | ------ | -------------------------------------------- | ----------------------------- |
| `q`        | query  | string                                       | Tùy chọn                      |
| `status`   | query  | string now_showing,coming_soon,hidden        | Tùy chọn                      |
| `genreId`  | query  | uuid                                         | Tùy chọn                      |
| `page`     | query  | integer                                      | Tùy chọn; default `1`         |
| `pageSize` | query  | integer                                      | Tùy chọn; default `20`        |
| `sort`     | query  | string title,releaseDate,createdAt,updatedAt | Tùy chọn; default `updatedAt` |
| `order`    | query  | string asc,desc                              | Tùy chọn; default `desc`      |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/admin/movies",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  },
  "query": {
    "page": 1,
    "pageSize": 20,
    "sort": "updatedAt",
    "order": "desc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "10000000-0000-4000-8000-000000000001",
      "title": "Chuyến tàu cuối cùng",
      "slug": "chuyen-tau-cuoi-cung",
      "durationMinutes": 120,
      "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
      "ageRating": "T13",
      "releaseDate": "2026-12-01",
      "status": "now_showing",
      "genres": [
        {
          "id": "20000000-0000-4000-8000-000000000001",
          "name": "Hành động",
          "slug": "hanh-dong"
        }
      ],
      "synopsis": "Nội dung phim giả lập phục vụ review contract.",
      "director": "Đạo diễn mẫu",
      "castNames": ["Diễn viên mẫu"],
      "trailerUrl": null,
      "createdAt": "2026-12-01T00:00:00.000Z",
      "updatedAt": "2026-12-01T00:00:00.000Z"
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 403 mẫu** – Access token hợp lệ nhưng role manager.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/admin/movies",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    },
    "query": {
      "page": 1,
      "pageSize": 20,
      "sort": "updatedAt",
      "order": "desc"
    }
  },
  "response": {
    "status": 403,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "FORBIDDEN",
        "message": "Bạn không có quyền thực hiện thao tác này.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-10 – GET /admin/movies/{movieId}

- **operationId:** `getAdminMovie`. **Quyền:** Admin.
- **Use cases:** UC-TV3-06. **Response:** 200 `MovieAdminResponse`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `movieId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/admin/movies/10000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "10000000-0000-4000-8000-000000000001",
    "title": "Chuyến tàu cuối cùng",
    "slug": "chuyen-tau-cuoi-cung",
    "durationMinutes": 120,
    "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
    "ageRating": "T13",
    "releaseDate": "2026-12-01",
    "status": "now_showing",
    "genres": [
      {
        "id": "20000000-0000-4000-8000-000000000001",
        "name": "Hành động",
        "slug": "hanh-dong"
      }
    ],
    "synopsis": "Nội dung phim giả lập phục vụ review contract.",
    "director": "Đạo diễn mẫu",
    "castNames": ["Diễn viên mẫu"],
    "trailerUrl": null,
    "createdAt": "2026-12-01T00:00:00.000Z",
    "updatedAt": "2026-12-01T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/admin/movies/90000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-11 – POST /admin/movies

- **operationId:** `createMovie`. **Quyền:** Admin.
- **Use cases:** UC-TV3-06. **Response:** 201 `MovieAdminResponse`.
- **Body request:** `MovieCreate` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 409 `SLUG_CONFLICT`, 422 `REFERENCE_INVALID`.

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "POST",
  "path": "/api/v1/admin/movies",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "title": "Chuyến tàu cuối cùng",
    "slug": "chuyen-tau-cuoi-cung",
    "durationMinutes": 120,
    "status": "now_showing",
    "synopsis": "Nội dung phim giả lập phục vụ review contract.",
    "director": "Đạo diễn mẫu",
    "castNames": ["Diễn viên mẫu"],
    "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
    "trailerUrl": null,
    "ageRating": "T13",
    "releaseDate": "2026-12-01",
    "genreIds": ["20000000-0000-4000-8000-000000000001"]
  }
}
```

**Success 201** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "10000000-0000-4000-8000-000000000001",
    "title": "Chuyến tàu cuối cùng",
    "slug": "chuyen-tau-cuoi-cung",
    "durationMinutes": 120,
    "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
    "ageRating": "T13",
    "releaseDate": "2026-12-01",
    "status": "now_showing",
    "genres": [
      {
        "id": "20000000-0000-4000-8000-000000000001",
        "name": "Hành động",
        "slug": "hanh-dong"
      }
    ],
    "synopsis": "Nội dung phim giả lập phục vụ review contract.",
    "director": "Đạo diễn mẫu",
    "castNames": ["Diễn viên mẫu"],
    "trailerUrl": null,
    "createdAt": "2026-12-01T00:00:00.000Z",
    "updatedAt": "2026-12-01T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 422 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/admin/movies",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "title": "Chuyến tàu cuối cùng",
      "slug": "chuyen-tau-cuoi-cung",
      "durationMinutes": 0,
      "status": "now_showing",
      "synopsis": "Nội dung phim giả lập phục vụ review contract.",
      "director": "Đạo diễn mẫu",
      "castNames": ["Diễn viên mẫu"],
      "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
      "trailerUrl": null,
      "ageRating": "T13",
      "releaseDate": "2026-12-01",
      "genreIds": ["20000000-0000-4000-8000-000000000001"]
    }
  },
  "response": {
    "status": 422,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "VALIDATION_ERROR",
        "message": "Dữ liệu nhập không hợp lệ.",
        "details": [
          {
            "path": "durationMinutes",
            "issue": "Phải là số nguyên dương."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-12 – PATCH /admin/movies/{movieId}

- **operationId:** `patchMovie`. **Quyền:** Admin.
- **Use cases:** UC-TV3-06,UC-TV3-07,UC-TV3-08. **Response:** 200 `MovieAdminResponse`.
- **Body request:** `MoviePatch` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 409 `SLUG_CONFLICT`, 422 `REFERENCE_INVALID`, 409 `MOVIE_IN_USE`.
- **Quy tắc riêng:** PATCH [] thay tập genre; null chỉ field nullable; {} lỗi; hidden/slug/duration có guard mục 6.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `movieId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "PATCH",
  "path": "/api/v1/admin/movies/10000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "title": "Chuyến tàu cuối cùng – bản cập nhật"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "10000000-0000-4000-8000-000000000001",
    "title": "Chuyến tàu cuối cùng – bản cập nhật",
    "slug": "chuyen-tau-cuoi-cung",
    "durationMinutes": 120,
    "posterUrl": "https://example.com/cinebook/poster-demo.jpg",
    "ageRating": "T13",
    "releaseDate": "2026-12-01",
    "status": "now_showing",
    "genres": [
      {
        "id": "20000000-0000-4000-8000-000000000001",
        "name": "Hành động",
        "slug": "hanh-dong"
      }
    ],
    "synopsis": "Nội dung phim giả lập phục vụ review contract.",
    "director": "Đạo diễn mẫu",
    "castNames": ["Diễn viên mẫu"],
    "trailerUrl": null,
    "createdAt": "2026-12-01T00:00:00.000Z",
    "updatedAt": "2026-12-02T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 409 mẫu** – Phim đã có suất, không đổi duration/slug theo policy đề xuất.

```json
{
  "request": {
    "method": "PATCH",
    "path": "/api/v1/admin/movies/10000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "durationMinutes": 130
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "MOVIE_IN_USE",
        "message": "Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-13 – DELETE /admin/movies/{movieId}

- **operationId:** `deleteMovie`. **Quyền:** Admin.
- **Use cases:** UC-TV3-07. **Response:** 204 không body.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 409 `MOVIE_IN_USE`, 409 `MOVIE_DELETE_NOT_ALLOWED`.
- **Quy tắc riêng:** 204 không có JSON body; chính sách RESTRICT.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `movieId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "DELETE",
  "path": "/api/v1/admin/movies/10000000-0000-4000-8000-000000000002",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  }
}
```

**Success 204** – Movie hidden không còn movie_genres/showtimes/tham chiếu khác.

```http
HTTP/1.1 204 No Content
X-Request-Id: req_tv3_example_success

```

Response không có body; xem bodyAbsent trong JSON fixture.

**Error 409 mẫu** – Movie còn tham chiếu; không cascade.

```json
{
  "request": {
    "method": "DELETE",
    "path": "/api/v1/admin/movies/10000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "MOVIE_IN_USE",
        "message": "Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-14 – POST /admin/genres

- **operationId:** `createGenre`. **Quyền:** Admin.
- **Use cases:** UC-TV3-08. **Response:** 201 `GenreResponse`.
- **Body request:** `GenreCreate` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 409 `SLUG_CONFLICT`, 409 `GENRE_NAME_CONFLICT`.

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "POST",
  "path": "/api/v1/admin/genres",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "name": "Hành động",
    "slug": "hanh-dong"
  }
}
```

**Success 201** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "20000000-0000-4000-8000-000000000001",
    "name": "Hành động",
    "slug": "hanh-dong"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 409 mẫu** – Đã có genre tên khớp lower/trim.

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/admin/genres",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "name": "Hành động",
      "slug": "hanh-dong"
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "GENRE_NAME_CONFLICT",
        "message": "Tên thể loại đã tồn tại.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-15 – PATCH /admin/genres/{genreId}

- **operationId:** `patchGenre`. **Quyền:** Admin.
- **Use cases:** UC-TV3-08. **Response:** 200 `GenreResponse`.
- **Body request:** `GenrePatch` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 409 `SLUG_CONFLICT`, 409 `GENRE_NAME_CONFLICT`.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `genreId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "PATCH",
  "path": "/api/v1/admin/genres/20000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "name": "Hành động và phiêu lưu"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "20000000-0000-4000-8000-000000000001",
    "name": "Hành động và phiêu lưu",
    "slug": "hanh-dong"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 422 mẫu** – Request/điều kiện khác được mô tả trong ví dụ lỗi.

```json
{
  "request": {
    "method": "PATCH",
    "path": "/api/v1/admin/genres/20000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "name": ""
    }
  },
  "response": {
    "status": 422,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "VALIDATION_ERROR",
        "message": "Dữ liệu nhập không hợp lệ.",
        "details": [
          {
            "path": "name",
            "issue": "Không được để trống."
          }
        ],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-16 – DELETE /admin/genres/{genreId}

- **operationId:** `deleteGenre`. **Quyền:** Admin.
- **Use cases:** UC-TV3-08. **Response:** 204 không body.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 409 `GENRE_IN_USE`.
- **Quy tắc riêng:** 204 không có JSON body; không cascade liên kết/phim.

| Tham số   | Vị trí | Type / tập giá trị | Required / default |
| --------- | ------ | ------------------ | ------------------ |
| `genreId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "DELETE",
  "path": "/api/v1/admin/genres/20000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  }
}
```

**Success 204** – Genre không còn liên kết movie_genres.

```http
HTTP/1.1 204 No Content
X-Request-Id: req_tv3_example_success

```

Response không có body; xem bodyAbsent trong JSON fixture.

**Error 409 mẫu** – Genre vẫn đang được phim sử dụng.

```json
{
  "request": {
    "method": "DELETE",
    "path": "/api/v1/admin/genres/20000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "GENRE_IN_USE",
        "message": "Thể loại đang được sử dụng.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-17 – GET /manager/showtimes

- **operationId:** `listManagerShowtimes`. **Quyền:** Manager trong cluster / Admin.
- **Use cases:** UC-TV3-09. **Response:** 200 `ShowtimeAdminPage`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`.

| Tham số    | Vị trí | Type / tập giá trị                     | Required / default          |
| ---------- | ------ | -------------------------------------- | --------------------------- |
| `movieId`  | query  | uuid                                   | Tùy chọn                    |
| `cinemaId` | query  | uuid                                   | Tùy chọn                    |
| `roomId`   | query  | uuid                                   | Tùy chọn                    |
| `date`     | query  | date                                   | Tùy chọn                    |
| `format`   | query  | string 2D,3D,IMAX                      | Tùy chọn                    |
| `timeFrom` | query  | string                                 | Tùy chọn                    |
| `timeTo`   | query  | string                                 | Tùy chọn                    |
| `status`   | query  | string draft,on_sale,started,completed | Tùy chọn                    |
| `page`     | query  | integer                                | Tùy chọn; default `1`       |
| `pageSize` | query  | integer                                | Tùy chọn; default `20`      |
| `sort`     | query  | string startAt,createdAt               | Tùy chọn; default `startAt` |
| `order`    | query  | string asc,desc                        | Tùy chọn; default `asc`     |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/manager/showtimes",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  },
  "query": {
    "page": 1,
    "pageSize": 20,
    "sort": "startAt",
    "order": "asc"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": [
    {
      "id": "50000000-0000-4000-8000-000000000001",
      "movieId": "10000000-0000-4000-8000-000000000001",
      "cinemaId": "30000000-0000-4000-8000-000000000001",
      "roomId": "40000000-0000-4000-8000-000000000001",
      "format": "2D",
      "startAt": "2026-12-03T12:00:00.000Z",
      "endAt": "2026-12-03T14:00:00.000Z",
      "status": "draft",
      "isBookable": false,
      "unavailableReason": "NOT_ON_SALE",
      "bufferMinutes": 15,
      "occupiedUntilAt": "2026-12-03T14:15:00.000Z",
      "createdBy": "60000000-0000-4000-8000-000000000001",
      "createdAt": "2026-12-02T00:00:00.000Z",
      "updatedAt": "2026-12-02T00:00:00.000Z"
    }
  ],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 1,
    "totalPages": 1,
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – cinemaId ngoài cluster hoặc không tồn tại; cùng 404.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/manager/showtimes",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    },
    "query": {
      "cinemaId": "90000000-0000-4000-8000-000000000001",
      "page": 1,
      "pageSize": 20,
      "sort": "startAt",
      "order": "asc"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-18 – GET /manager/showtimes/{showtimeId}

- **operationId:** `getManagerShowtime`. **Quyền:** Manager trong cluster / Admin.
- **Use cases:** UC-TV3-09. **Response:** 200 `ShowtimeAdminResponse`.
- **Body request:** không có.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`.

| Tham số      | Vị trí | Type / tập giá trị | Required / default |
| ------------ | ------ | ------------------ | ------------------ |
| `showtimeId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "GET",
  "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "50000000-0000-4000-8000-000000000001",
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:00:00.000Z",
    "endAt": "2026-12-03T14:00:00.000Z",
    "status": "draft",
    "isBookable": false,
    "unavailableReason": "NOT_ON_SALE",
    "bufferMinutes": 15,
    "occupiedUntilAt": "2026-12-03T14:15:00.000Z",
    "createdBy": "60000000-0000-4000-8000-000000000001",
    "createdAt": "2026-12-02T00:00:00.000Z",
    "updatedAt": "2026-12-02T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 404 mẫu** – Showtime ID tồn tại nhưng nằm ngoài cluster của manager.

```json
{
  "request": {
    "method": "GET",
    "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>"
    }
  },
  "response": {
    "status": 404,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "RESOURCE_NOT_FOUND",
        "message": "Không tìm thấy tài nguyên.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-19 – POST /manager/showtimes

- **operationId:** `createShowtime`. **Quyền:** Manager trong cluster / Admin.
- **Use cases:** UC-TV3-10. **Response:** 201 `ShowtimeAdminResponse`.
- **Body request:** `ShowtimeCreate` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 404 `RESOURCE_NOT_FOUND`, 422 `REFERENCE_INVALID`, 422 `ROOM_CINEMA_MISMATCH`, 422 `ROOM_FORMAT_UNSUPPORTED`, 409 `SHOWTIME_OVERLAP`.
- **Quy tắc riêng:** Buffer MVP là 15 phút, do server tính và lưu. Movie/cinema/room/format phải hợp lệ, time ở tương lai theo policy Draft.

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "POST",
  "path": "/api/v1/manager/showtimes",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:00:00.000Z"
  }
}
```

**Success 201** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "50000000-0000-4000-8000-000000000001",
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:00:00.000Z",
    "endAt": "2026-12-03T14:00:00.000Z",
    "status": "draft",
    "isBookable": false,
    "unavailableReason": "NOT_ON_SALE",
    "bufferMinutes": 15,
    "occupiedUntilAt": "2026-12-03T14:15:00.000Z",
    "createdBy": "60000000-0000-4000-8000-000000000001",
    "createdAt": "2026-12-02T00:00:00.000Z",
    "updatedAt": "2026-12-02T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 409 mẫu** – Cùng room đã có khoảng chiếm phòng giao nhau.

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/manager/showtimes",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "movieId": "10000000-0000-4000-8000-000000000001",
      "cinemaId": "30000000-0000-4000-8000-000000000001",
      "roomId": "40000000-0000-4000-8000-000000000001",
      "format": "2D",
      "startAt": "2026-12-03T12:00:00.000Z"
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "SHOWTIME_OVERLAP",
        "message": "Phòng đã có lịch chiếu trong khoảng thời gian này.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-20 – PATCH /manager/showtimes/{showtimeId}

- **operationId:** `patchShowtime`. **Quyền:** Manager trong cluster / Admin.
- **Use cases:** UC-TV3-11. **Response:** 200 `ShowtimeAdminResponse`.
- **Body request:** `ShowtimePatch` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 422 `REFERENCE_INVALID`, 422 `ROOM_CINEMA_MISMATCH`, 422 `ROOM_FORMAT_UNSUPPORTED`, 409 `SHOWTIME_OVERLAP`, 409 `SHOWTIME_LOCKED`.
- **Quy tắc riêng:** Giữ ID, chỉ draft; kiểm scope nguồn/đích, recalc snapshot và overlap trong transaction.

| Tham số      | Vị trí | Type / tập giá trị | Required / default |
| ------------ | ------ | ------------------ | ------------------ |
| `showtimeId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "PATCH",
  "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {
    "startAt": "2026-12-03T12:30:00.000Z"
  }
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "50000000-0000-4000-8000-000000000001",
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:30:00.000Z",
    "endAt": "2026-12-03T14:30:00.000Z",
    "status": "draft",
    "isBookable": false,
    "unavailableReason": "NOT_ON_SALE",
    "bufferMinutes": 15,
    "occupiedUntilAt": "2026-12-03T14:45:00.000Z",
    "createdBy": "60000000-0000-4000-8000-000000000001",
    "createdAt": "2026-12-02T00:00:00.000Z",
    "updatedAt": "2026-12-02T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 409 mẫu** – Cùng ID nhưng scenario error có status on_sale hoặc tham chiếu TV4.

```json
{
  "request": {
    "method": "PATCH",
    "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {
      "startAt": "2026-12-03T12:30:00.000Z"
    }
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "SHOWTIME_LOCKED",
        "message": "Suất chiếu không còn được phép chỉnh sửa.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

### OP-21 – POST /manager/showtimes/{showtimeId}/publish

- **operationId:** `publishShowtime`. **Quyền:** Manager trong cluster / Admin.
- **Use cases:** UC-TV3-12. **Response:** 200 `ShowtimeAdminResponse`.
- **Body request:** `PublishRequest` theo mục 3/OpenAPI; strict field.
- **Lỗi áp dụng:** 400 `INVALID_REQUEST`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `DEPENDENCY_UNAVAILABLE`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RESOURCE_NOT_FOUND`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_ERROR`, 422 `ROOM_FORMAT_UNSUPPORTED`, 422 `ROOM_CINEMA_MISMATCH`, 409 `SHOWTIME_NOT_SELLABLE`, 409 `MOVIE_NOT_PUBLIC`, 409 `SHOWTIME_OVERLAP`.
- **Quy tắc riêng:** draft →on_sale; on_sale hợp lệ gọi lặp trả 200 cùng ID; không nhận status trong body. Xác thực role và scope của suất/rạp/phòng trước khi trả lỗi quan hệ hoặc format. Tài nguyên thiếu hoặc ngoài scope trả 404. Trong transaction publish lấy khóa phòng → suất → ghế theo suất và kiểm lại dữ liệu hiện hành. Với phòng/rạp trong scope nhưng sai quan hệ trả 422 ROOM_CINEMA_MISMATCH. Nếu phòng không còn hỗ trợ format của suất trả 422 ROOM_FORMAT_UNSUPPORTED. Publish thất bại giữ draft, không tạo ghế theo suất, không chụp sức chứa và không phát sinh side effect. [Ca nghiệm thu OP-21](examples/tv3-examples.json).

| Tham số      | Vị trí | Type / tập giá trị | Required / default |
| ------------ | ------ | ------------------ | ------------------ |
| `showtimeId` | path   | uuid               | Bắt buộc           |

**Request success mẫu** (path đã thay UUID, query là các giá trị sẽ URL-encode):

```json
{
  "method": "POST",
  "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001/publish",
  "headers": {
    "Accept": "application/json",
    "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
    "Content-Type": "application/json"
  },
  "body": {}
}
```

**Success 200** – Dữ liệu độc lập, quyền/ID hợp lệ theo scenario.

```json
{
  "data": {
    "id": "50000000-0000-4000-8000-000000000001",
    "movieId": "10000000-0000-4000-8000-000000000001",
    "cinemaId": "30000000-0000-4000-8000-000000000001",
    "roomId": "40000000-0000-4000-8000-000000000001",
    "format": "2D",
    "startAt": "2026-12-03T12:00:00.000Z",
    "endAt": "2026-12-03T14:00:00.000Z",
    "status": "on_sale",
    "isBookable": true,
    "unavailableReason": null,
    "bufferMinutes": 15,
    "occupiedUntilAt": "2026-12-03T14:15:00.000Z",
    "createdBy": "60000000-0000-4000-8000-000000000001",
    "createdAt": "2026-12-02T00:00:00.000Z",
    "updatedAt": "2026-12-02T00:00:00.000Z"
  },
  "meta": {
    "requestId": "req_tv3_example_success"
  }
}
```

**Error 409 mẫu** – Suất đã started/completed hoặc đã đến giờ bắt đầu.

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/manager/showtimes/50000000-0000-4000-8000-000000000001/publish",
    "headers": {
      "Accept": "application/json",
      "Authorization": "Bearer <ACCESS_TOKEN_DO_TV1_CAP>",
      "Content-Type": "application/json"
    },
    "body": {}
  },
  "response": {
    "status": 409,
    "headers": {
      "X-Request-Id": "req_tv3_example_error",
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    },
    "body": {
      "error": {
        "code": "SHOWTIME_NOT_SELLABLE",
        "message": "Suất chiếu không đủ điều kiện mở bán.",
        "details": [],
        "requestId": "req_tv3_example_error"
      }
    }
  }
}
```

<!-- END OPERATIONS -->

## 8. Điểm giao với các owner

| Cặp       | Phần phải review                                                                                                                                            | Giới hạn                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| TV1 ↔ TV3 | JWT/middleware, 401/403/404, field error.details, requestId, API client timeout/retry, root route và status/code enum chung.                                | Không tự ghi auth/session; response DTO public không chứa createdBy/audit.                                                                         |
| TV2 → TV3 | UUID/quan hệ room–cinema–cluster, phòng active/format hợp lệ, cách lấy rạp/phòng cho manager và policy buffer/điều kiện giá trước publish.                  | Bản này không tự định nghĩa path/DTO của API TV2 hoặc thêm field vào bảng TV2.                                                                     |
| TV3 → TV4 | ShowtimePublic, start/end UTC, isBookable/unavailableReason, policy public hidden/draft, refetch và guard hold/booking; protocol khóa khi đổi lịch/catalog. | Không có seat availability, TTL/hold, giá cuối, booking hay ticket trong response TV3; TV4 dùng API/public service interface đã review trong Core. |
| TV3 ↔ TV5 | Movie/showtime IDs, nghĩa time/status, filter cinema/movie/date cho Core Reports; dữ liệu lịch sử.                                                          | Không dùng public catalog để thay nguồn lịch sử reports; không đọc DB chéo, không thêm REST report endpoint thuộc TV3.                             |

Consumer dùng UUID làm khóa ổn định; không dùng title/slug làm FK. Client không import sâu module khác hoặc nối service credential từ access token người dùng. Khi contract được duyệt, TV3 cập nhật schema/OpenAPI/test/mock cùng consumer trong một chuỗi PR có thứ tự; TV1 review file chung trước merge.

## 9. Phần mở rộng và những hành vi chưa có endpoint

- `POST /manager/showtimes/{showtimeId}/cancel` chỉ là gợi ý EXT trong file 03. **Không đưa vào OpenAPI MVP và không có success giả định** trước khi TV3/TV4/TV5 duyệt hủy/refund/compensation/notification cùng trạng thái cancelled. Không dùng cutoff hủy booking 2 giờ làm policy hủy suất.
- Không có PATCH status started/completed tùy ý cho client. UC-TV3-13 cần cơ chế server được review P-04; spec này chỉ mô tả dữ liệu đọc và guard không còn bán, chưa chứng minh lifecycle đã chạy.
- Không thêm endpoints của TV2 (cinema/room/pricing), TV4 (seats/hold/booking), TV5 (payment/email/reports). Mock room/cinema ID là điểm tham chiếu, không là contract mới cho module khác.

## 10. Danh sách đề xuất cần owner/consumer review

| ID   | Đề xuất cụ thể / liên hệ tài liệu trước                                                                                                                | Reviewer cần xác nhận                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| P-01 | Movie now_showing/coming_soon/hidden; showtime thêm draft, tạo draft rồi publish; tập public và logic eligibility. ERD D-02/D-03, use cases O-02/O-08. | TV3, TV1, TV4; TV5 khi dùng state/time.         |
| P-02 | Field/required/nullability, giới hạn độ dài, castNames/genres, slug, unique và N–N; field public vs admin. D-01/D-02/D-07, O-01/O-04.                  | TV3/TV1, TV4/TV5 consumer.                      |
| P-03 | Date/khung giờ nửa mở, start-day Việt Nam, literal q, page cap reject, sort/tie-breaker, suggestions limit. D-10/O-05/O-06.                            | TV3, TV4 biên ngày, TV1 query/UI/client.        |
| P-04 | Server tính end/buffer, buffer MVP 15 phút; room/format/giá trước publish; lifecycle started/completed vẫn cần cơ chế riêng. D-04/D-09, O-03/O-07.     | TV2/TV3/TV4, TV1 nền tảng.                      |
| P-05 | Chỉ sửa draft không tham chiếu, khóa cạnh tranh với hold/booking, publish idempotent về effect và guard thời gian. D-08/O-09.                          | TV3/TV4, TV1 concurrency/scope.                 |
| P-06 | Ẩn/xóa phim có suất tương lai/tham chiếu, DELETE hidden/unreferenced, RESTRICT genre; không auto cascade/hủy/refund. D-07/O-04.                        | TV3/TV4, TV1/TV2/TV5 nếu ảnh hưởng.             |
| P-07 | Strict unknown fields, PATCH null/array/empty, giới hạn body theo baseline TV1, quy tắc cache no-store.                                                | TV3/TV1, consumer UI.                           |
| P-08 | Error code catalog, 400 vs 422, 404 ngoài scope, details path/issue, request ID; không lấy lỗi nền hiện tại làm nghiệp vụ đã implement.                | TV1 + TV3 và consumer trực tiếp.                |
| P-09 | 7 operation bổ sung để đọc quản trị và đủ CRUD; chưa đổi route production; DTO/schema mới chỉ Draft.                                                   | TV1 root integration + TV3; TV4 route consumer. |
| P-10 | Timeout 10s/retry đọc tối đa 1, không mutation auto-retry, chưa Idempotency-Key; version/breaking-change và cách áp dụng Zod/OpenAPI sau review.       | TV1/TV3 và consumer trực tiếp.                  |

Không thay lựa chọn đã chốt UUID/UTC/ownership/envelope/pageSize. Nếu reviewer không duyệt một P-*, sửa đồng bộ Markdown/OpenAPI/examples và ERD/use cases liên quan; không âm thầm coi mock là nguồn quyết định. Mọi review hiện **chờ**, chưa có tên người approve/PR/minh chứng được điền thay họ.

## 11. Kiểm chứng cần làm sau review

- Mỗi endpoint chính ≥1 success + ≥1 error, DB test riêng; mỗi module ≥8 unit. JSON fixtures ở đây chỉ hỗ trợ mock/contract review, không thay integration test.
- Test thêm query trùng/lạ, pageSize>100, PATCH {} và read-only fields, null/array replacement; SQL/script và DTO allowlist.
- Test guest public, customer/staff/manager gọi catalog bị chặn, manager ngoài cluster không đọc/ghi bằng đổi ID, source/target scope; 404 không lộ tồn tại.
- Test public hidden/draft →404, lifecycle/time stale, start/end Việt Nam/UTC, isBookable không bảo đảm còn ghế; TV4 hold/checkout phải check lại.
- Test FK/room mismatched, overlap đồng thời, publish lặp/late, sửa draft cạnh tranh với publish/hold/booking; không chỉ unit hàm giao nhau.
- Test RESTRICT movie/genre/showtime, slug collision, lỗi transaction không lưu dở dang, snapshot thời gian/vé; không auto refund khi sửa lịch.
- Ghi PR, request/response thật, test output, mock/consumer confirmation và reviewer vào file 10. OpenAPI lint và JSON validation chỉ xác nhận cấu trúc/spec/fixture, không chứng minh endpoint đã có hoặc policy đã được approve.

## 12. Điều kiện chuyển khỏi Draft

- [ ] TV3 xác nhận bao phủ 21 operation MVP, DTO/schema, mã lỗi và mapping use cases/ERD.
- [ ] TV1 review role/scope/error/client/shared integration; TV2 review cinema/room/format/buffer/điều kiện publish.
- [ ] TV4 xác nhận showtime DTO, thời gian/status, public visibility và race với booking; TV5 review điểm giao report/EXT nếu liên quan.
- [ ] P-01–P-10 và D-_/O-_ liên quan được chốt theo từng cặp; ghi link PR/biên bản thật, không tự tick thay owner.
- [ ] Sau duyệt, triển khai Zod/DTO và sinh OpenAPI qua pipeline; consumer dùng cùng schema/mock đã duyệt, thêm success/error API test, TV1 tích hợp.
- [ ] Cập nhật version/consumer/ERD/use cases đồng bộ khi thay đổi; đổi không tương thích sau accepted phải được review và có kế hoạch version thay vì sửa v1 âm thầm.
