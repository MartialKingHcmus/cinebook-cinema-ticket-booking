# TV3 – User stories và use cases: Phim, thể loại, suất chiếu, tìm kiếm

- **Owner:** TV3 – Lê Hoàng Nam.
- **Ngày soạn:** 02/12/2026.
- **Trạng thái:** Draft – đề nghị TV1/TV2/TV4 review; TV5 review điểm giao báo cáo và phần mở rộng nếu triển khai.
- **Đầu ra:** phần user stories/use cases của TV3 trong Giai đoạn 1, đóng góp `RF-03`; làm đầu vào cho ERD, contract/mock `RF-04` và `T3-01`–`T3-04`.
- **Tình trạng triển khai:** tài liệu phân tích, chưa phải minh chứng đã có code/test, chưa xác nhận Giai đoạn 1 hoàn thành.

## 1. Nguồn và cách sử dụng

| Tài liệu                                                                                                                                                                                      | Phần được sử dụng                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [00 – Yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                                                                                                                                         | Mục 2, 2.1, 2.2: khám phá phim, quản trị, vận hành; mục 3: bảo mật, kiểm thử, hiệu năng, UI; mục 4: minh chứng. |
| [03 – Phân công TV3](../03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md)                                                                                                                              | Phạm vi Movie/Genre/Showtime/Search, validation, overlap, màn hình, kiểm thử và đầu ra Giai đoạn 1.             |
| [06 – Quy tắc nhóm](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md)                                                                                                                             | Ownership, cổng tích hợp, phân quyền, contract, transaction, mã lỗi, phân trang và Definition of Done.          |
| [08 – UI context](../08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md)                                                                                                                                    | Luồng khách, responsive, accessibility, state/route, form và trạng thái màn hình.                               |
| [09 – Quyết định kỹ thuật](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md)                                                                                                                          | UUID, cluster scope, UTC/ngày Việt Nam, API, giá, ranh giới dịch vụ và giới hạn MVP.                            |
| [10 – Ma trận yêu cầu và minh chứng](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md)                                                                                                 | Mapping luồng demo, kiểm thử, minh chứng và kiến thức TV3 cần giải thích.                                       |
| [02 – TV2](../02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md), [04 – TV4](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md), [05 – TV5](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md) | Điểm giao rạp/phòng, chọn suất sang booking, dữ liệu báo cáo và hủy/refund.                                     |
| [Backlog](../implementation-backlog.md), [API contracts](../api-contracts/README.md), [ADR](../adr/README.md)                                                                                 | ID công việc, contract chưa hoàn thiện và quy trình duyệt quyết định mới.                                       |

Yêu cầu gốc là nguồn yêu cầu; quyết định nền của file 09 đã có hiệu lực. Các user stories, luồng và acceptance criteria dưới đây diễn giải yêu cầu để nhóm review, không tự phê duyệt endpoint/DTO/schema hoặc quyết định còn mở. Các mã `US-TV3-*`, `UC-TV3-*`, `BR-*`, `AC-*`, `O-*`, `TC-*` là mã truy vết trong tài liệu này; không thay ID backlog.

Phần đang mở được đánh dấu `O-*` ở mục 7. Chỉ code tích hợp khi contract của cặp module liên quan được provider và consumer duyệt. Tài liệu này không sửa yêu cầu gốc, không đưa ra API contract thay các owner.

## 2. Phạm vi và tác nhân

### 2.1. Ranh giới trách nhiệm

TV3 sở hữu dữ liệu nội dung phim, thể loại, lịch chiếu; API/UI khám phá phim; API/UI admin quản lý phim/thể loại và manager/admin quản lý suất; validation, kiểm thử và tài liệu tương ứng.

| Phần liên quan                                                       | Owner | Điểm dừng của TV3                                                                                                |
| -------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| Xác thực, role, assignment theo cluster, shared UI/router/API client | TV1   | Dùng middleware và public interface chung; TV1 tích hợp root route/Core bootstrap.                               |
| Cluster, cinema, room, ghế vật lý, pricing, combo                    | TV2   | Nhận ID/quan hệ/phòng và dữ liệu cần lập lịch; không tạo lại bảng hoặc tự sửa cấu hình TV2.                      |
| Ghế theo suất, hold, booking, checkout, vé, tra cứu, check-in        | TV4   | Bàn giao suất được chọn và DTO đã duyệt; TV4 kiểm tra lại điều kiện đặt vé, ghế và giá ở server.                 |
| Payment, notification, báo cáo                                       | TV5   | Xác nhận dữ liệu/filter phim–suất cho Core Reports; không nhận thay nghiệp vụ thanh toán/gửi email/tổng hợp KPI. |

### 2.2. Tác nhân và quyền ở mức nghiệp vụ

| Tác nhân | Vai trò trong phạm vi TV3                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Guest    | Xem danh sách/chi tiết phim, tìm kiếm/gợi ý, lọc lịch, chọn suất mà không cần tài khoản.                                                   |
| Customer | Có các quyền khám phá phim/chọn suất như guest; dùng luồng đặt vé customer của TV4 ở bước tiếp theo.                                       |
| Admin    | Quản lý phim/thể loại và suất chiếu toàn hệ thống.                                                                                         |
| Manager  | Xem, tạo, cập nhật, mở bán suất của cinema thuộc cluster được gán; không có quyền quản lý danh mục phim/thể loại chỉ vì là manager.        |
| Staff    | Không có quyền tạo/sửa/mở bán suất trong phần TV3; chức năng xem khách/check-in thuộc TV4. Có thể đọc nội dung public như người dùng khác. |

TV2, TV4, TV5 là owner/consumer phối hợp; không phải role đăng nhập mới. Cơ chế kích hoạt chuyển trạng thái theo giờ là vấn đề `O-07`, không tự thêm một actor hoặc quyền ghi mới cho client.

## 3. Quy tắc nghiệp vụ áp dụng chung

| Mã    | Quy tắc                                                                                                                                               | Nguồn / giới hạn                                                                   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| BR-01 | Guest không phải đăng ký/đăng nhập để khám phá phim và chọn suất vào luồng guest.                                                                     | 00 mục 2, 2.1, 2.2; 08 mục 1.                                                      |
| BR-02 | Admin quản lý catalog; manager quản lý suất đúng cluster; kiểm tra role và scope ở server trên mọi API được bảo vệ.                                   | 03 mục 1–2; 06 mục 7; 09 mục 1.                                                    |
| BR-03 | Quan hệ là cluster → cinema → room; không tin cinema/room do client gửi mà chưa xác minh.                                                             | 03 mục 2.2, 5; 09 mục 1.                                                           |
| BR-04 | Entity trao đổi qua API dùng UUID do server tạo; showtime ID ổn định cho TV4 tham chiếu.                                                              | 03 mục 8; 09 mục 1.                                                                |
| BR-05 | Lưu UTC/timestamptz; API ISO 8601 có `Z`; hiển thị `Asia/Ho_Chi_Minh`; ngày chiếu là ngày Việt Nam.                                                   | 09 mục 1; semantics filter chi tiết ở `O-05`.                                      |
| BR-06 | Duration phim dương; validate trường bắt buộc, URL poster/trailer, ngày và thời gian; kiểm tra phim/phòng/rạp trước khi lưu suất.                     | 03 mục 2, 5; bộ required/giới hạn chi tiết ở `O-01`.                               |
| BR-07 | Không để hai suất chiếm cùng phòng trong các khoảng thời gian giao nhau. Kiểm tra ở server trong transaction, có cơ chế tránh race; xung đột trả 409. | 03 mục 3, 5; 06 mục 6.3; buffer và khoảng chiếm phòng ở `O-03`.                    |
| BR-08 | Có vòng đời suất `on_sale → started → completed`. Trạng thái phụ, guard và cơ chế chuyển cần contract.                                                | 00 mục 2.2; 03 mục 2.2; `O-02`, `O-07`.                                            |
| BR-09 | Không xóa cứng phim/phòng đang được suất hoặc booking tham chiếu; bảo vệ lịch sử.                                                                     | 03 mục 3; policy ẩn/archive/xóa ở `O-04`; phòng thuộc TV2.                         |
| BR-10 | Mọi danh sách phân trang theo contract; `pageSize` mặc định 20, tối đa 100; sort allowlist; gợi ý autocomplete có giới hạn riêng phải chốt.           | 03 mục 2, 6; 09 mục 1; `O-05`, `O-06`.                                             |
| BR-11 | Validation bằng Zod, truy vấn tham số hóa, DTO allowlist; không thực thi HTML/script nhập vào hoặc lộ lỗi nội bộ.                                     | 00 mục 3.1; 06 mục 5, 7.                                                           |
| BR-12 | Server quyết định điều kiện bán, trạng thái ghế và giá; việc chọn suất chưa tạo hold/booking, chưa xác nhận còn ghế.                                  | Ranh giới 03/04; 09 mục 1; contract chọn suất ở `O-08`.                            |
| BR-13 | Hủy suất có booking là mở rộng sau contract TV3/TV4/TV5; không làm chậm 5 luồng chính.                                                                | 03 mục 2.2; 09 mục 1. Cutoff hủy booking 2 giờ không tự trở thành policy hủy suất. |

## 4. Danh sách user stories

Các story thuộc MVP bên dưới bao phủ chức năng được phân công, nhưng phần phụ thuộc `O-*` vẫn phải review. Story EXT không là điều kiện hoàn thành MVP.

| ID        | User story                                                                                                                       | Phạm vi / use case                          | Backlog                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------- |
| US-TV3-01 | Là guest/customer, tôi muốn xem danh sách phim đang chiếu/sắp chiếu và lọc thể loại để chọn phim phù hợp.                        | MVP · UC-TV3-01                             | T3-03                                        |
| US-TV3-02 | Là guest/customer, tôi muốn tìm phim theo tên để nhanh chóng tìm nội dung mình quan tâm.                                         | MVP · UC-TV3-02                             | T3-03                                        |
| US-TV3-03 | Là guest/customer, tôi muốn được gợi ý phim khi nhập từ khóa để chọn phim thuận tiện hơn.                                        | MVP · UC-TV3-02                             | T3-03                                        |
| US-TV3-04 | Là guest/customer, tôi muốn xem thông tin phim và trailer để quyết định có xem phim hay không.                                   | MVP · UC-TV3-03                             | T3-01, T3-03                                 |
| US-TV3-05 | Là guest/customer, tôi muốn xem lịch theo phim hoặc rạp và lọc ngày/định dạng/khung giờ để tìm suất phù hợp.                     | MVP · UC-TV3-04                             | T3-02, T3-03                                 |
| US-TV3-06 | Là guest/customer, tôi muốn chọn suất còn được phép đặt vé để tiếp tục chọn ghế.                                                 | MVP · UC-TV3-05                             | T3-02, T3-03; phối hợp T4-01                 |
| US-TV3-07 | Là admin, tôi muốn tạo và sửa thông tin phim để catalog có nội dung chính xác.                                                   | MVP · UC-TV3-06                             | T3-01                                        |
| US-TV3-08 | Là admin, tôi muốn ngừng hiển thị hoặc xử lý loại bỏ phim theo policy để quản lý catalog mà vẫn giữ lịch sử liên quan.           | MVP · UC-TV3-07; policy O-04                | T3-01                                        |
| US-TV3-09 | Là admin, tôi muốn quản lý thể loại và gán thể loại cho phim để khách lọc phim và hiểu nội dung.                                 | MVP · UC-TV3-08; số thể loại/phim theo O-01 | T3-01                                        |
| US-TV3-10 | Là manager/admin, tôi muốn xem lịch chiếu trong phạm vi được phép để lập kế hoạch vận hành.                                      | MVP · UC-TV3-09                             | T3-02                                        |
| US-TV3-11 | Là manager/admin, tôi muốn tạo suất gắn đúng phim/phòng/rạp và được chặn lịch trùng để tránh bố trí hai phim cùng phòng.         | MVP · UC-TV3-10                             | T3-02                                        |
| US-TV3-12 | Là manager/admin, tôi muốn cập nhật suất khi được phép và nhận cảnh báo xung đột để điều chỉnh lịch an toàn.                     | MVP · UC-TV3-11; policy O-09                | T3-02                                        |
| US-TV3-13 | Là manager/admin, tôi muốn mở bán suất đã đủ điều kiện để khách có thể bắt đầu đặt vé.                                           | MVP · UC-TV3-12                             | T3-02                                        |
| US-TV3-14 | Là manager/admin, tôi muốn lịch phản ánh suất đang bán/đã bắt đầu/đã hoàn tất để vận hành và ngăn đặt vé vào suất không còn bán. | MVP · UC-TV3-13; cơ chế O-07                | T3-02                                        |
| US-TV3-15 | Là manager/admin, tôi muốn hủy suất có booking theo quy trình được duyệt để xử lý thay đổi lịch và quyền lợi khách.              | EXT · UC-TV3-14                             | Chỉ tách task mở rộng sau review TV3/TV4/TV5 |

## 5. Đặc tả use cases

Các luồng ghi hành vi nghiệp vụ, không ấn định endpoint hoặc field response chưa duyệt. Tiêu chí `AC-*` dùng cấu trúc **Cho trước / Khi / Thì** để chuyển sang test sau khi chốt contract. Ngoại lệ chung tại mục 6 áp dụng cho mọi use case tương ứng.

### UC-TV3-01 – Xem danh sách và lọc catalog phim

- **Story:** US-TV3-01. **Actor:** guest/customer; người có role khác vẫn được đọc nội dung public.
- **Tiền điều kiện:** chức năng public truy cập được; không yêu cầu phiên đăng nhập; dữ liệu được công khai theo policy `O-04`.
- **Kích hoạt:** người dùng vào trang chủ/danh sách hoặc mở URL có filter.
- **Luồng chính:**
  1. Hệ thống đọc tab, thể loại, trang và cách sắp xếp từ URL theo contract.
  2. Server validate filter và lấy danh sách phim phù hợp, có phân trang.
  3. UI hiển thị phim, tab đang chiếu/sắp chiếu và điều khiển phân trang theo dữ liệu thật.
  4. Người dùng đổi tab/thể loại/trang; URL và danh sách được cập nhật tương ứng.
  5. Người dùng chọn một phim để sang UC-TV3-03.
- **Nhánh/lỗi:** không có phim → empty state; query sai → lỗi 400 theo contract; lỗi tải → có thử lại. Không hiển thị phim bị ẩn trái policy.
- **Hậu điều kiện:** chỉ đọc dữ liệu; filter có thể chia sẻ, không tạo booking.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước phim thuộc các nhóm trạng thái đã duyệt; khi đổi tab/thể loại; thì danh sách và tổng số bản ghi đúng tổ hợp filter.
  - **AC-02:** Cho trước URL có filter hợp lệ; khi mở lại hoặc Back/Forward; thì tab/filter/trang phản ánh URL và kết quả tương ứng.
  - **AC-03:** Khi không có kết quả; thì UI hiển thị trạng thái rỗng và cách đổi bộ lọc, không hiển thị màn hình trắng.
- **Nguồn:** 03 mục 2.1, 2.3, 2.4; 08 mục 3–5; 09 mục 1.

### UC-TV3-02 – Tìm phim và nhận gợi ý tự động

- **Story:** US-TV3-02, US-TV3-03. **Actor:** guest/customer.
- **Tiền điều kiện:** catalog public có thể tra cứu; số kết quả gợi ý và semantics từ khóa theo `O-06`.
- **Kích hoạt:** người dùng nhập từ khóa hoặc thực hiện tìm kiếm.
- **Luồng chính:**
  1. Người dùng nhập tên phim vào ô tìm kiếm.
  2. UI gửi yêu cầu gợi ý theo contract; server validate từ khóa và trả tập kết quả giới hạn.
  3. UI hiển thị gợi ý gắn với từ khóa hiện tại; người dùng có thể thao tác bằng bàn phím.
  4. Chọn gợi ý dẫn đến chi tiết phim; gửi tìm kiếm đầy đủ dẫn đến danh sách kết quả phân trang.
  5. Từ khóa/filter của danh sách được phản ánh trong URL.
- **Nhánh/lỗi:** không khớp → thông báo không có kết quả; request lỗi → phản hồi phù hợp; response của từ khóa cũ không được thay kết quả của từ khóa mới. Chuỗi SQL/script là input không tin cậy.
- **Hậu điều kiện:** người dùng có danh sách khớp từ khóa hoặc đã chọn phim; không thay đổi catalog.
- **Tiêu chí nghiệm thu:**
  - **AC-04:** Cho trước phim có tên khớp theo quy tắc tìm đã duyệt; khi tìm; thì trả đúng kết quả và phân trang, kể cả trường hợp không khớp.
  - **AC-05:** Khi nhập nhanh hai từ khóa và response đầu tới sau; thì gợi ý đang hiển thị vẫn thuộc từ khóa hiện tại; số gợi ý không vượt giới hạn đã duyệt.
  - **AC-06:** Khi nhập chuỗi injection hoặc tên phim chứa script; thì không làm thay đổi truy vấn theo ý input, không thực thi script trong UI.
- **Nguồn:** 00 mục 2, 3.1; 03 mục 2.1, 2.3, 6; 08 mục 5.

### UC-TV3-03 – Xem chi tiết phim

- **Story:** US-TV3-04. **Actor:** guest/customer.
- **Tiền điều kiện:** có định danh phim; điều kiện phim được public theo `O-04`.
- **Kích hoạt:** chọn phim từ catalog, gợi ý hoặc mở liên kết chi tiết.
- **Luồng chính:**
  1. Server kiểm tra định danh và khả năng xem phim theo policy public.
  2. UI hiển thị poster, tên, mô tả, duration, genre, độ tuổi, thông tin diễn viên/đạo diễn nếu có.
  3. Người dùng mở trailer khi có URL hợp lệ.
  4. Người dùng xem lịch theo phim ở UC-TV3-04.
- **Nhánh/lỗi:** phim không tồn tại hoặc không được public → phản hồi theo contract, không lộ trường quản trị; thiếu nội dung tùy chọn → hiển thị phù hợp; trailer/poster tải lỗi → có phản hồi thay vì vỡ bố cục.
- **Hậu điều kiện:** không sửa dữ liệu; có thể chuyển sang lịch của đúng phim.
- **Tiêu chí nghiệm thu:**
  - **AC-07:** Khi xem phim hợp lệ; thì thông tin khớp DTO, hiển thị đầy đủ trường bắt buộc và không lộ trường nội bộ.
  - **AC-08:** Khi chuyển từ chi tiết sang lịch; thì lịch được giới hạn theo đúng phim đã chọn; phim không có suất có empty state.
- **Nguồn:** 03 mục 2.4, 8; 08 mục 4–5.

### UC-TV3-04 – Xem và lọc lịch theo phim hoặc rạp

- **Story:** US-TV3-05. **Actor:** guest/customer.
- **Tiền điều kiện:** dữ liệu phim/rạp/suất có thể đọc theo contract public; TV2 cung cấp cinema; semantics ngày/giờ theo `O-05`.
- **Kích hoạt:** mở lịch từ chi tiết phim, chọn rạp hoặc thay filter.
- **Luồng chính:**
  1. Người dùng chọn ngữ cảnh phim hoặc rạp và ngày muốn xem.
  2. Người dùng chọn thêm định dạng 2D/3D/IMAX và khung giờ nếu cần.
  3. Server kiểm tra filter, chuyển ngày/giờ Việt Nam thành điều kiện truy vấn UTC theo contract.
  4. Server lấy lịch đúng ngữ cảnh, tổ hợp filter, phân trang và sort đã duyệt.
  5. UI hiển thị rạp, giờ Việt Nam, định dạng và trạng thái cần thiết để chọn suất.
  6. Người dùng chọn suất ở UC-TV3-05 hoặc điều chỉnh filter qua URL.
- **Nhánh/lỗi:** không có lịch phù hợp → empty state; ngày/format/khung giờ sai → 400 theo contract; dữ liệu tải lỗi → retry. Danh sách public và các trạng thái được hiển thị phải theo `O-02`, không tự coi mọi trạng thái là bán được.
- **Hậu điều kiện:** có lịch phù hợp để lựa chọn; không giữ ghế.
- **Tiêu chí nghiệm thu:**
  - **AC-09:** Cho trước phim/suất ở ít nhất hai rạp và hai ngày; khi kết hợp cinema/ngày/format/giờ; thì không trả suất ngoài tổ hợp filter.
  - **AC-10:** Khi xem cùng một lịch theo phim và theo rạp/ngày; thì dữ liệu của cùng showtime nhất quán.
  - **AC-11:** Với ngày Việt Nam 02/12/2026, suất lúc `2026-12-01T17:30:00Z` hiển thị 00:30 ngày 02/12 và được lọc đúng ngày đó. Quy tắc biên cuối ngày theo `O-05`.
- **Nguồn:** 00 mục 2; 03 mục 2.3; 09 mục 1.

### UC-TV3-05 – Chọn suất và chuyển sang chọn ghế

- **Story:** US-TV3-06. **Actor:** guest/customer; TV4 là consumer bước tiếp theo.
- **Tiền điều kiện:** đã có showtime ID; contract TV3↔TV4 về trạng thái/điều kiện bán được duyệt (`O-08`).
- **Kích hoạt:** người dùng chọn một suất từ lịch hoặc mở liên kết đến bước chọn ghế.
- **Luồng chính:**
  1. Hệ thống lấy lại thông tin cần thiết của suất theo ID qua contract, không chỉ tin danh sách đã cache.
  2. Xác định suất còn được phép đi tiếp vào đặt vé theo trạng thái/thời gian đã duyệt.
  3. UI chuyển sang feature booking của TV4 với định danh và ngữ cảnh đã thống nhất; guest không bị buộc đăng ký.
  4. TV4 kiểm tra lại suất và lấy layout/availability để hiển thị chọn ghế.
- **Nhánh/lỗi:** không tìm thấy → 404; suất đã bắt đầu/hoàn tất hoặc không bán theo contract → thông báo không thể đặt, cập nhật lịch để chọn lại. Quy ước 409 cho status conflict áp dụng khi phù hợp với thao tác trong contract. Hết ghế/lỗi tải ghế do TV4 xử lý và không được hiển thị như chọn suất thành công là đã có chỗ.
- **Hậu điều kiện:** thành công chỉ là chuyển tới bước chọn ghế. Chưa tạo hold, booking, payment hay vé.
- **Tiêu chí nghiệm thu:**
  - **AC-12:** Khi chọn suất hợp lệ; thì TV4 nhận đúng ID, room/cinema, thời gian, format/status theo DTO duyệt; khách không bị đưa sang phòng của suất khác.
  - **AC-13:** Cho trước lịch cache còn báo mở bán nhưng server đã xác định không bán; khi chọn; thì không được giữ/đặt ghế bằng dữ liệu cũ, người dùng có đường chọn lại.
  - **AC-14:** Cho trước guest chưa đăng nhập; khi chọn suất hợp lệ; thì có thể sang chọn ghế/guest flow mà không phải tạo tài khoản.
- **Nguồn:** 00 mục 2.2; 03 mục 2.3, 8; 04 mục 2.2, 2.6; 08 mục 1; 09 mục 1.

### UC-TV3-06 – Admin tạo và cập nhật phim

- **Story:** US-TV3-07. **Actor:** admin.
- **Tiền điều kiện:** admin được xác thực; bộ trường/validation/genre/status trong `O-01` đã duyệt cho phần triển khai.
- **Kích hoạt:** admin tạo phim mới hoặc sửa một phim hiện có.
- **Luồng chính:**
  1. Server xác minh admin; khi sửa, lấy bản ghi cần thay đổi.
  2. UI hiển thị form thông tin phim và thể loại theo schema duyệt.
  3. Admin nhập tên, mô tả, duration, nội dung liên quan, poster/trailer, release date, độ tuổi và status theo các trường được phép.
  4. Client hiển thị validation gần trường; khi gửi, server validate lại toàn bộ input.
  5. Server lưu bản ghi và quan hệ liên quan một cách nhất quán; tạo mới dùng UUID server tạo.
  6. UI báo kết quả và cập nhật catalog/chi tiết/query liên quan theo policy public.
- **Nhánh/lỗi:** thiếu tên, duration ≤0, URL/ngày sai → 422 và lỗi phù hợp; genre không tồn tại/giá trị không cho phép → lỗi theo contract, không lưu một phần. Sửa duration/status ảnh hưởng suất hiện có phải theo `O-09`, không tự đổi lịch/vé đã tồn tại.
- **Hậu điều kiện:** dữ liệu hợp lệ được lưu; thất bại validation không tạo thay đổi dở dang.
- **Tiêu chí nghiệm thu:**
  - **AC-15:** Khi admin gửi dữ liệu hợp lệ; thì phim được tạo/cập nhật, đọc lại đúng dữ liệu, chỉ trả field DTO cho phép.
  - **AC-16:** Khi thiếu tên hoặc duration không dương; thì server từ chối kể cả bỏ qua client validation, UI chỉ rõ lỗi và giữ dữ liệu form để sửa.
  - **AC-17:** Khi customer/manager/staff gọi thao tác quản lý phim; thì server từ chối theo role, không chỉ ẩn nút.
- **Nguồn:** 03 mục 1, 2.1, 6; 06 mục 7; 08 mục 3–4.

### UC-TV3-07 – Ngừng hiển thị, archive hoặc loại bỏ phim theo policy

- **Story:** US-TV3-08. **Actor:** admin.
- **Tiền điều kiện:** phim tồn tại, admin được xác thực; policy hiển thị/xóa được duyệt (`O-04`), tác động với suất/booking được rà soát (`O-09`).
- **Kích hoạt:** admin chọn đổi trạng thái hiển thị hoặc thao tác loại bỏ được contract cho phép.
- **Luồng chính:**
  1. Hệ thống kiểm tra quyền và các tham chiếu cần bảo vệ.
  2. UI nêu tác động và yêu cầu xác nhận với thao tác không hoàn tác được.
  3. Admin xác nhận; server kiểm tra lại điều kiện trước khi áp dụng policy.
  4. Catalog public và màn hình quản trị phản ánh kết quả; liên kết lịch sử liên quan vẫn được bảo vệ.
- **Nhánh/lỗi:** phim có suất/booking tham chiếu → không hard-delete; admin hủy xác nhận → không thay đổi; các tác động tới suất đang bán xử lý theo policy được duyệt, không tự hủy/refund.
- **Hậu điều kiện:** thay đổi hiển thị/loại bỏ chỉ trong policy; không làm mất lịch sử tham chiếu.
- **Tiêu chí nghiệm thu:**
  - **AC-18:** Cho trước phim được suất/booking tham chiếu; khi yêu cầu xóa cứng; thì hệ thống ngăn mất dữ liệu tham chiếu và phản hồi theo contract.
  - **AC-19:** Khi đổi trạng thái hiển thị hợp lệ; thì catalog thay đổi đúng policy, booking/vé hiện có không tự bị xóa hoặc chuyển trạng thái.
- **Nguồn:** 03 mục 2.1, 3; 06 mục 6; 08 mục 4. Policy cụ thể vẫn `O-04`, không mặc định soft-delete là quyết định đã duyệt.

### UC-TV3-08 – Quản lý thể loại và gán cho phim

- **Story:** US-TV3-09. **Actor:** admin.
- **Tiền điều kiện:** admin được xác thực; field/unique/số genre cho một phim theo `O-01`; policy xóa genre đang dùng theo `O-04`.
- **Kích hoạt:** mở quản lý thể loại hoặc chỉnh thể loại của phim.
- **Luồng chính:**
  1. Admin xem danh sách thể loại có phân trang theo contract.
  2. Admin tạo hoặc chỉnh thông tin thể loại được phép.
  3. Server validate và lưu dữ liệu theo schema/constraint đã duyệt.
  4. Admin gán hoặc bỏ gán thể loại cho phim; nhiều thể loại chỉ khi nhóm duyệt many-to-many.
  5. Danh sách/chi tiết phim và filter genre phản ánh quan hệ đã lưu.
  6. Khi loại bỏ genre, hệ thống áp dụng policy đã review và bảo vệ liên kết phim.
- **Nhánh/lỗi:** tên bắt buộc rỗng, ID không tồn tại, vi phạm unique đã duyệt hoặc gán không hợp lệ → từ chối theo contract; genre đang dùng không tự cascade làm mất phim. Route sửa/xóa chưa được xác định bởi bảng API gợi ý trong file 03.
- **Hậu điều kiện:** catalog genre và liên kết phim nhất quán.
- **Tiêu chí nghiệm thu:**
  - **AC-20:** Khi tạo/sửa/gán genre hợp lệ; thì đọc lại phim và filter theo genre cho kết quả tương ứng.
  - **AC-21:** Khi input/gán sai; thì không có cập nhật quan hệ dở dang; manager/customer/staff không thể ghi catalog genre.
- **Nguồn:** 03 mục 2.1, 3, 10; 06 mục 2, 6.

### UC-TV3-09 – Xem lịch chiếu để vận hành trong phạm vi quyền

- **Story:** US-TV3-10. **Actor:** manager/admin.
- **Tiền điều kiện:** đăng nhập hợp lệ; manager có assignment cluster qua TV1; contract đọc rạp/phòng TV2 được review.
- **Kích hoạt:** mở màn hình quản lý suất hoặc thay filter.
- **Luồng chính:**
  1. Server xác định role và phạm vi cinema của người dùng.
  2. UI hiển thị dữ liệu/lựa chọn rạp, phòng cần cho lập lịch trong phạm vi được phép.
  3. Người dùng xem lịch, lọc/phân trang/sort theo contract quản trị được duyệt.
  4. Người dùng mở chi tiết hoặc đi tới tạo/sửa/mở bán suất theo quyền.
- **Nhánh/lỗi:** manager chưa có assignment hoặc ngoài cluster → không lộ dữ liệu quản trị ngoài phạm vi; rạp không có suất → empty state; filter sai/lỗi tải → phản hồi chung mục 6.
- **Hậu điều kiện:** dữ liệu quản trị được đọc trong đúng scope; chưa sửa lịch.
- **Tiêu chí nghiệm thu:**
  - **AC-22:** Cho trước cinema A/B thuộc hai cluster khác nhau; khi manager A xem lịch quản trị; thì không nhận được dữ liệu quản trị B dù thay ID/query thủ công.
  - **AC-23:** Khi admin xem lịch; thì có thể quản lý các cinema toàn hệ thống theo contract, không bị áp scope manager.
- **Nguồn:** 03 mục 1, 2.2, 2.4; 06 mục 2, 7; 09 mục 1. Không dùng public schedule response để suy ra quyền đọc dữ liệu quản trị.

### UC-TV3-10 – Tạo suất chiếu và chặn lịch trùng

- **Story:** US-TV3-11. **Actor:** manager/admin.
- **Tiền điều kiện:** có phim và room/cinema do TV2 sở hữu; actor có quyền trong scope; `O-01`–`O-03` về trạng thái/phòng/thời gian được chốt cho triển khai.
- **Kích hoạt:** actor yêu cầu tạo suất.
- **Luồng chính:**
  1. Actor chọn phim, cinema, room, format, giờ bắt đầu và dữ liệu được phép theo contract.
  2. Server xác minh auth/role/cluster, tồn tại phim/phòng và quan hệ room–cinema.
  3. Server validate thời gian và tính endAt từ duration phim và occupiedUntilAt = endAt + 15 phút. Kiểm phòng thuộc rạp và format nằm trong supportedFormats.
  4. Trong transaction Core, server áp dụng khóa/constraint hoặc cơ chế DB phù hợp để tuần tự hóa thao tác cạnh tranh trên cùng phòng.
  5. Server kiểm tra không có suất có khoảng chiếm phòng giao nhau theo policy trạng thái đã duyệt.
  6. Nếu hợp lệ, server lưu suất có UUID, commit và trả DTO; trạng thái ban đầu theo `O-02`, không tự mặc định `draft`.
  7. UI báo thành công, cập nhật lịch; mở bán là UC-TV3-12 nếu workflow được duyệt yêu cầu bước riêng.
- **Nhánh/lỗi:** room không tồn tại/sai cinema → từ chối; format/phim/thời gian không hợp lệ → validation theo contract; ngoài cluster → từ chối; overlap → 409, không lưu suất gây trùng. Hai request cạnh tranh không được đều thành công khi chúng chồng lấn cùng phòng.
- **Hậu điều kiện:** thêm một suất hợp lệ hoặc không thay đổi nếu thất bại; không tự giữ/đặt ghế.
- **Tiêu chí nghiệm thu:**
  - **AC-24:** Khi tạo suất hợp lệ trong scope và không overlap; thì đọc lại đúng phim/room/cinema/format/thời gian, ID ổn định.
  - **AC-25:** Cho trước hai khoảng chiếm phòng giao nhau trong cùng room; khi tạo suất thứ hai; thì trả 409 và DB không có hai suất chồng lấn.
  - **AC-26:** Khi hai request hợp lệ nhưng chồng lấn cùng room chạy đồng thời; thì tối đa một request lưu thành công; test dùng DB thực của môi trường kiểm thử.
  - **AC-27:** Cho trước hai room khác nhau, mọi điều kiện khác hợp lệ; khi tạo suất cùng giờ; thì được phép, không áp khóa/xung đột nghiệp vụ như cùng room.
- **Nguồn:** 03 mục 2.2, 3, 5, 6; 06 mục 6.3; 09 mục 1.

### UC-TV3-11 – Cập nhật suất chiếu

- **Story:** US-TV3-12. **Actor:** manager/admin.
- **Tiền điều kiện:** suất tồn tại, actor có quyền; policy trường được sửa/trạng thái/booking theo `O-09` đã duyệt cho thao tác.
- **Kích hoạt:** actor chỉnh thông tin suất.
- **Luồng chính:**
  1. Server kiểm tra quyền đối với suất hiện tại; UI lấy dữ liệu sửa.
  2. Actor thay các trường được phép và gửi yêu cầu.
  3. Server xác minh lại scope cả bản ghi hiện tại và đích mới nếu đổi rạp/phòng, đồng thời kiểm tra tham chiếu/booking theo policy.
  4. Server kiểm tra phim/room/cinema/format/time, tính lại khoảng chiếm phòng nếu cần.
  5. Trong transaction, áp dụng cơ chế chống race trên các phòng liên quan; kiểm tra overlap, loại trừ chính suất đang sửa.
  6. Server cập nhật nhất quán; UI refetch/invalidate lịch, chi tiết và consumer liên quan theo contract.
- **Nhánh/lỗi:** đổi tới phòng ngoài scope → từ chối; dữ liệu sai → không lưu; overlap →409; suất có booking hoặc trạng thái không cho sửa → xử lý theo policy, không tự sửa booking/ticket/refund. Quy tắc xử lý cập nhật cạnh tranh cùng suất phải được chốt khi hoàn thiện contract (`O-09`).
- **Hậu điều kiện:** vẫn giữ showtime ID; dữ liệu mới hợp lệ hoặc dữ liệu cũ còn nguyên khi thất bại.
- **Tiêu chí nghiệm thu:**
  - **AC-28:** Khi lưu nội dung không làm đổi khoảng thời gian; thì suất không bị báo trùng với chính nó.
  - **AC-29:** Khi chuyển suất sang khung giờ/phòng gây overlap; thì 409 và dữ liệu cũ không bị sửa một phần.
  - **AC-30:** Khi manager trong cluster A đổi suất sang room cluster B; thì server từ chối dù UI bị bỏ qua; không phát sinh thay đổi ngoài scope.
- **Nguồn:** 03 mục 2.2, 5; 06 mục 6.3, 7; 04 điểm giao showtime; 09 mục 1.

### UC-TV3-12 – Mở bán suất chiếu

- **Story:** US-TV3-13. **Actor:** manager/admin.
- **Tiền điều kiện:** suất tồn tại trong scope; trạng thái và điều kiện mở bán theo `O-02` đã duyệt; giá/điều kiện bán cần dùng được phối hợp TV2/TV4.
- **Kích hoạt:** actor thực hiện thao tác mở bán.
- **Luồng chính:**
  1. Actor chọn suất muốn mở bán.
  2. Server xác minh auth/role/cluster, kiểm tra trạng thái/thời gian và các điều kiện mở bán đã được thống nhất.
  3. Server thực hiện chuyển hợp lệ sang `on_sale`; cơ chế giữ bất biến khi thao tác cạnh tranh phải theo contract.
  4. UI báo kết quả, cập nhật lịch public/quản trị và dữ liệu TV4 sử dụng.
- **Nhánh/lỗi:** sai scope → từ chối; đã bắt đầu/hoàn tất hoặc không ở trạng thái cho phép → conflict theo contract; mở bán lặp → có kết quả xác định theo `O-02`, không tự tạo suất mới.
- **Hậu điều kiện:** suất ở `on_sale` khi mở bán thành công; chưa có booking được tạo bởi thao tác này.
- **Tiêu chí nghiệm thu:**
  - **AC-31:** Khi mở bán hợp lệ; thì server trả trạng thái `on_sale` cho cùng showtime ID và luồng public/TV4 nhận dữ liệu mới.
  - **AC-32:** Khi gọi mở bán ngoài scope hoặc chuyển trạng thái không hợp lệ; thì không làm thay đổi suất; test phân biệt auth/role/scope và conflict.
- **Nguồn:** 00 mục 2.2; 03 mục 2.2, 4; 06 mục 5; 09 mục 1.

### UC-TV3-13 – Phản ánh bắt đầu và hoàn tất suất

- **Story:** US-TV3-14. **Actor:** manager/admin theo dõi vận hành; tác nhân kích hoạt chuyển theo giờ/thao tác phải chốt `O-07`.
- **Tiền điều kiện:** có suất và timeline hợp lệ, enum/guard được duyệt; không tự giả định một endpoint hoặc scheduler đã tồn tại.
- **Kích hoạt:** điều kiện thời gian/nghiệp vụ bắt đầu hoặc hoàn tất theo contract đã duyệt xảy ra.
- **Luồng chính:**
  1. Server xác định suất và điều kiện chuyển trạng thái từ dữ liệu có thẩm quyền.
  2. Áp dụng chuyển `on_sale → started`, sau đó `started → completed` khi đủ điều kiện tương ứng.
  3. API/UI và consumer đọc được trạng thái hiện tại nhất quán; UI không tự đổi trạng thái chỉ theo đồng hồ client.
  4. Lịch sử suất vẫn tồn tại phục vụ booking/vé và báo cáo.
- **Nhánh/lỗi:** trigger sớm/lặp/sai thứ tự phải có kết quả theo contract; dữ liệu lịch cache cũ → refetch và xử lý như UC-TV3-05. Booking đã tồn tại không bị tự hủy do trạng thái suất đổi.
- **Hậu điều kiện:** trạng thái vận hành đúng theo quy tắc đã duyệt; không tiếp nhận đặt vé trái điều kiện bán.
- **Tiêu chí nghiệm thu:**
  - **AC-33:** Khi điều kiện bắt đầu/hoàn tất theo contract thỏa; thì server và UI phản ánh `started`/`completed` đúng thứ tự.
  - **AC-34:** Với suất không còn bán do trạng thái/thời gian; khi cố tiếp tục từ lịch cũ; thì TV4 xác minh lại và ngăn đặt vé theo contract; vé/booking lịch sử không bị xóa.
- **Nguồn:** 00 mục 2.2; 03 mục 2.2; 10 mục 1. Cơ chế triển khai và biên thời gian vẫn `O-07`, `O-08`.

### UC-TV3-14 – Hủy suất đã có booking [EXT]

- **Story:** US-TV3-15. **Actor:** manager/admin theo scope.
- **Tiền điều kiện:** MVP đã được ưu tiên; TV3/TV4/TV5 duyệt contract hủy suất, booking/refund/ticket/seat và thông báo (`O-10`).
- **Kích hoạt:** actor yêu cầu hủy suất có booking.
- **Luồng dự kiến để review:**
  1. Xác minh quyền và suất, tổng hợp tác động đến booking theo public interface được duyệt.
  2. Hiển thị tác động và yêu cầu xác nhận theo policy.
  3. Điều phối với TV4/TV5 theo contract: TV4 sở hữu booking/ticket/ghế; TV5 sở hữu refund/payment/notification.
  4. Ghi nhận kết quả/trạng thái hủy suất theo enum và quy trình được duyệt; không hard-delete lịch sử.
- **Nhánh/lỗi:** refund lỗi, xử lý một phần, retry/lặp, timeout và thông báo lỗi cần transition/recovery contract trước code; không tự coi toàn bộ đã hủy khi một thành phần thất bại.
- **Hậu điều kiện:** chỉ xác định đầy đủ sau review; lịch sử còn nguyên, quyền sở hữu dữ liệu không bị vượt qua.
- **Tiêu chí nghiệm thu có điều kiện:**
  - **AC-35:** Nếu triển khai; thì có test hủy/refund thành công, lỗi, lặp/khôi phục theo contract chung; TV3 không tự ghi bảng booking/payment của owner khác.
  - **AC-36:** Khi chưa duyệt `O-10`; thì use case này không là điều kiện chặn MVP và không được ghi nhận là đã triển khai.
- **Nguồn:** 03 mục 2.2; 09 mục 1. Không suy cutoff hủy suất từ policy hủy booking trước 2 tiếng.

## 6. Tiêu chí nghiệm thu và ngoại lệ dùng chung

### 6.1. Quyền, validation và lỗi

- **AC-C01:** Public đọc phim/lịch không yêu cầu guest đăng nhập. API ghi catalog chỉ admin; API quản lý suất chỉ manager đúng cluster/admin. Mọi kiểm tra có ở server; staff/customer không có quyền ghi chỉ vì biết URL.
- **AC-C02:** API được bảo vệ trả 401 khi thiếu/token không hợp lệ, 403 khi sai quyền; tài nguyên của người khác/ngoài phạm vi xem trả 404 theo policy chống IDOR. Contract từng endpoint phải phân biệt các trường hợp này, không trả dữ liệu quản trị ngoài scope.
- **AC-C03:** Validate params/query/body bằng Zod; JSON sai cú pháp hoặc params/query sai dùng 400, body không hợp lệ dùng 422; overlap/status conflict dùng 409. Các mã/response khác theo mục 5 của file 06; không tự đặt error code nghiệp vụ chưa được contract duyệt.
- **AC-C04:** Query không bị injection; sort chỉ allowlist; DTO không lộ trường nội bộ/secret; lỗi không lộ stack/DB message. Script trong nội dung phim không thực thi trên UI. Dữ liệu test/ảnh/seed không chứa PII thật.
- **AC-C05:** Danh sách mặc định pageSize 20 và không trả quá 100 bản ghi/trang; cách từ chối hoặc giới hạn input vượt cap phải ghi contract. Meta phân trang đúng dữ liệu và có requestId theo envelope. Giới hạn gợi ý autocomplete chốt riêng.

### 6.2. Trải nghiệm và dữ liệu

- **AC-C06:** Trang khách dùng được ở 360/768/1280 px; quản trị từ tablet 768 px; label/lỗi gần input, keyboard/focus, alt, contrast AA; loading/error có retry/empty có hướng dẫn/success rõ ràng. Form chặn gửi trùng trong khi submitting; server vẫn bảo đảm bất biến khi request lặp/cạnh tranh theo contract.
- **AC-C07:** Filter chia sẻ ở URL, server state ở TanStack Query; key chứa đủ tham số, invalidation/refetch đúng sau mutation. Route lazy, poster lazy có kích thước cố định; API đi qua client chung, token access chỉ ở bộ nhớ TV1.
- **AC-C08:** UI format ngày/giờ bằng helper Intl theo `Asia/Ho_Chi_Minh`; không tự cộng 7 giờ. Lưu/API vẫn UTC. Không hiển thị giá client như giá có thẩm quyền hoặc coi chọn suất là đã giữ ghế.
- **AC-C09:** Bảo vệ dữ liệu khi lỗi: tạo/cập nhật nhiều phần không lưu dở dang; kiểm tra overlap chống được race trong DB; không mất lịch sử đang tham chiếu. Khi update đổi room, phải bảo vệ các phòng liên quan theo cơ chế được review.

### 6.3. Kiểm chứng khi triển khai

Mỗi module tối thiểu 8 trường hợp unit; mỗi endpoint chính có ít nhất một success và một error với DB test riêng. Góp component test UI sử dụng thật và E2E các bước TV3 trên Compose; không coi 8 ca cho cả ba module là đủ. Gate coverage Core ≥60% tạm áp dụng theo file 09, TV1 làm rõ path `services/api` với giảng viên.

Đo API danh sách mục tiêu dưới 200 ms với dữ liệu mẫu, giữ dataset/môi trường/lệnh và `EXPLAIN ANALYZE`; tránh N+1 và index có căn cứ. TV3 góp poster/query để toàn nhóm đạt initial bundle ≤250 KB gzip và Lighthouse trang chủ desktop ≥80. Autocannon lịch chiếu là mở rộng, không biến thành điều kiện bắt buộc của story MVP.

Các mục trên là tiêu chí cần kiểm chứng, chưa là kết quả đã pass. Chỉ đánh dấu hoàn thành sau khi có code/PR, test/ảnh/số đo thật và review theo file 10.

## 7. Các điểm cần owner/consumer duyệt

Không có deadline, reviewer approval hoặc đáp án giả định được gán sẵn. Trong lúc chờ có thể làm phần độc lập; phần phụ thuộc các quyết định này chưa đủ điều kiện tích hợp.

| ID   | Điểm cần chốt                                                                                                                                                        | Owner chuẩn bị / review                                         | Phần bị ảnh hưởng                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| O-01 | Bộ field bắt buộc/tùy chọn, giới hạn độ dài/URL/age rating/date; enum phim; unique genre/slug; một hay nhiều genre/phim; điều kiện phim/room/format hợp lệ.          | TV3; TV2 review phần phòng, TV1 review convention/validation.   | UC-01, 03, 06, 08, 10; ERD và schema.                     |
| O-02 | Trạng thái ban đầu của suất, có draft/cancelled hay không; guard và điều kiện publish, publish lặp, tập status public và trạng thái chiếm phòng.                     | TV3; TV4 consumer, TV1 scope.                                   | UC-04, 05, 10, 12, 13.                                    |
| O-03 | TV1 chốt endAt hết phim, occupiedUntilAt = endAt + 15 phút. Cho phép suất kế bắt đầu đúng occupiedUntilAt.                                                           | TV3; TV2 phòng, TV4 consumer.                                   | UC-10/11, overlap test/constraint.                        |
| O-04 | Policy ngừng hiển thị/archive/xóa phim và genre; dữ liệu public khi phim có suất đang bán; phim không tham chiếu có được xóa cứng hay không; bảo vệ genre đang dùng. | TV3; TV4 ảnh hưởng booking, TV1 review.                         | UC-01/03/07/08; không thay bất biến bảo vệ lịch sử BR-09. |
| O-05 | Semantics q/status/genre/date/timeFrom/timeTo, tổ hợp filter; biên khoảng ngày/khung giờ, suất qua nửa đêm; sort/default/page vượt cap; route URL và query key.      | TV3; TV4 biên giờ, TV1 route/client.                            | UC-01/02/04/09; DTO list và test.                         |
| O-06 | Minimum input/giới hạn gợi ý; so khớp hoa/thường, dấu tiếng Việt, thứ tự gợi ý và trường summary; debounce là lựa chọn triển khai.                                   | TV3; TV1 review convention UI/API nếu dùng chung.               | UC-02; không tự thêm fuzzy/LLM search.                    |
| O-07 | Cơ chế và điều kiện chính xác cho started/completed: tự động, thao tác được phân quyền hay cơ chế khác; trigger lặp/lỗi, mốc chuyển và đồng hồ có thẩm quyền.        | TV3; TV1 nền tảng, TV4 và TV5 consumer.                         | UC-13 và contract trạng thái.                             |
| O-08 | DTO showtime bàn giao TV4, điều kiện còn bán theo thời gian/status, refresh khi chuyển trang, route chuyển bước, lỗi không bán; phối hợp chặn ở hold/booking.        | TV3 provider + TV4 consumer; TV1 route/scope.                   | UC-05, 12, 13; không chọn endpoint/field từ mock.         |
| O-09 | Trường được sửa khi đã mở bán/có booking, tác động đổi duration/phim/phòng/giờ, policy cập nhật cạnh tranh, lỗi trả về; không làm mất lịch sử vé.                    | TV3 + TV4; TV2 khi đổi phòng/giá, TV5 khi ảnh hưởng thanh toán. | UC-06, 07, 11; không tự quyết cho phép đổi lịch đã bán.   |
| O-10 | Quy trình hủy suất có booking, state/compensation/refund/retry/notification và policy cutoff hủy suất nếu có.                                                        | TV3/TV4/TV5, TV1 review quyền.                                  | UC-14 [EXT], chưa là scope MVP.                           |

“UC-xx” trong bảng là cách viết ngắn của “UC-TV3-xx”. Quyết định nền UUID, UTC, cluster scope, ownership, giới hạn pageSize và các quyết định đã chốt trong file 09 không được chọn lại. Vấn đề mới cần ADR/PR theo quy tắc nhóm khi áp dụng; ghi nhận review trong mục 10.

## 8. Truy vết với luồng chính và điểm giao

### 8.1. Năm luồng gốc tại 00 mục 2.2

| Luồng gốc           | Phần TV3 bao phủ                                                                    | Điểm giao / giới hạn                                       |
| ------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Thiết lập hệ thống  | UC-06/07/08 nhập/quản lý catalog; UC-10/11/12 lập/mở bán lịch.                      | TV2 chuẩn bị rạp/phòng/ghế/giá/combo; TV1 auth/admin.      |
| Đăng ký tài khoản   | Không có use case nghiệp vụ TV3 độc lập trong luồng này.                            | TV1 auth, TV5 email, TV4 lịch sử; không gán thêm cho TV3.  |
| Đặt vé customer     | UC-01/02/03/04/05 tìm phim, chọn suất và bàn giao TV4.                              | Dừng trước hold/checkout/payment/ticket; TV4/TV5 tiếp tục. |
| Đặt vé guest        | UC-01/02/03/04/05 như customer, không yêu cầu login.                                | TV4 guest contact/tra cứu/hủy; TV5 payment/email/refund.   |
| Vận hành suất chiếu | UC-09/10/11/12/13: xem lịch trong cluster, lập, mở bán, phản ánh started/completed. | TV1 scope; staff xem khách/check-in thuộc TV4.             |

File 06 mục 13 còn tổ chức kịch bản demo theo admin/customer/guest/staff/manager, file 10 bổ sung minh chứng reports. Đây là cách tổ chức demo, không thay năm luồng gốc hoặc kéo auth/check-in/KPI vào ownership TV3. TV3 cùng TV5 xác nhận filter movie/cinema/time cho reports theo contract được duyệt.

### 8.2. Gói bàn giao contract/mock tiếp theo

| Điểm giao | Đầu vào cần xác nhận                                                                                           | Đầu ra TV3 / mock tối thiểu                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| TV1 ↔ TV3 | Auth claims, role/scope middleware, envelope/error, root route/query convention.                               | Permission nhu cầu từng hành vi; use cases này; ví dụ guest đọc, admin ghi, manager đúng/sai cluster.                     |
| TV2 → TV3 | Cinema/room UUID, room thuộc cinema/cluster nào; field cần lập lịch và khả năng đọc theo role; thứ tự FK/seed. | ERD tham chiếu; ví dụ phòng đúng/sai rạp, ID không tồn tại, lịch hai phòng cùng giờ.                                      |
| TV3 → TV4 | Nhu cầu showtime và điều kiện đặt vé; consumer review O-02/O-05/O-08/O-09.                                     | DTO film/showtime được duyệt, ID ổn định, start/end/format/status theo contract; success và suất không bán/không tồn tại. |
| TV3 ↔ TV5 | Nhu cầu filter phim/rạp/thời gian cho Core Reports; O-10 nếu làm mở rộng.                                      | Xác nhận nghĩa dữ liệu phim/suất và filter, không đọc DB Payment/Notification; hủy/refund chỉ theo contract riêng.        |

Mỗi contract cần endpoint/method, auth/scope, schema request/response/error, enum/ID/time, pagination/sort và timeout/retry/idempotency khi áp dụng; có success/error JSON và provider/consumer xác nhận. File này không thay OpenAPI/schema cần viết ở `RF-04`.

## 9. Kịch bản kiểm chứng đề xuất

Đây là test scenarios để chuyển thành test trong triển khai, chưa có test output. Dữ liệu demo tối thiểu theo file 03 gồm phim/suất ở hai rạp và hai ngày; thêm hai cluster, hai phòng và manager tương ứng để kiểm quyền. Chỉ dùng dữ liệu giả, không PII thật.

| Mã    | Kịch bản / kết quả cần chứng minh                                                                                                 | Truy vết                      |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| TC-01 | Tab phim/genre + phân trang đúng; không có kết quả có empty state; URL reload/Back/Forward giữ filter.                            | UC-01; AC-01–03               |
| TC-02 | Search có/không kết quả; autocomplete đúng giới hạn; request cũ về trễ không ghi đè từ khóa mới; bàn phím chọn gợi ý.             | UC-02; AC-04–05               |
| TC-03 | SQL trong q/sort không thay logic query; script trong tên phim không thực thi.                                                    | UC-02/06; AC-06, AC-C04       |
| TC-04 | Chi tiết phim đủ dữ liệu; phim không tồn tại/không public theo policy; lỗi poster/trailer không vỡ layout.                        | UC-03; AC-07–08               |
| TC-05 | Kết hợp rạp/ngày/format/khung giờ; nhất quán lịch theo phim và rạp; không có lịch.                                                | UC-04; AC-09–10               |
| TC-06 | Biên ngày Việt Nam, suất qua nửa đêm, start/end UTC; điểm 00:00 và biên cuối ngày theo O-05.                                      | UC-04/10; AC-11, BR-05        |
| TC-07 | Guest chọn suất không phải login; showtime ID đưa TV4 đúng phòng; không tạo hold chỉ vì chọn suất.                                | UC-05; AC-12/14               |
| TC-08 | Lịch cache on_sale nhưng server xác định suất không bán: không cho đặt bằng dữ liệu cũ, có đường chọn lại.                        | UC-05/13; AC-13/34            |
| TC-09 | Tạo/sửa phim hợp lệ; thiếu tên, duration ≤0, URL/ngày/genre sai; client validation bị bỏ qua vẫn bị server chặn.                  | UC-06; AC-15–16               |
| TC-10 | Customer/manager/staff ghi phim/genre bị từ chối; guest gọi API ghi bị 401.                                                       | UC-06/08; AC-17/21, AC-C01–02 |
| TC-11 | Không hard-delete phim được tham chiếu; ẩn/archive và genre đang dùng theo policy đã duyệt.                                       | UC-07/08; AC-18–21            |
| TC-12 | Manager A không đọc/sửa lịch quản trị B khi đổi ID/filter; admin đúng quyền toàn hệ thống.                                        | UC-09/11; AC-22–23/30         |
| TC-13 | Suất hợp lệ lưu đúng UTC/UUID; room không tồn tại hoặc thuộc rạp khác; end trước start và format sai bị chặn.                     | UC-10; AC-24, BR-03/06        |
| TC-14 | Hai suất overlap cùng room →409; cùng giờ khác room được phép; hai request đồng thời không cùng lưu suất trùng.                   | UC-10; AC-25–27               |
| TC-15 | Sửa không tự overlap; chuyển phòng/giờ gây trùng không lưu một phần; suất sau trước occupiedUntilAt bị 409, đúng biên thì hợp lệ. | UC-11; AC-28–29, O-03         |
| TC-16 | Sửa suất có booking/đổi duration phim theo policy O-09; lịch sử booking/vé được bảo vệ.                                           | UC-06/11; BR-09, AC-C09       |
| TC-17 | Mở bán hợp lệ, lặp, sai trạng thái, ngoài cluster; showtime ID không đổi, consumer thấy state mới.                                | UC-12; AC-31–32               |
| TC-18 | on_sale → started → completed đúng trigger/biên giờ; trigger lặp/sai thứ tự; UI không tự quyết status.                            | UC-13; AC-33–34, O-07         |
| TC-19 | Params/query sai →400, body sai →422; pageSize ≤100, sort allowlist, meta/requestId/DTO và lỗi nội bộ đúng chuẩn.                 | AC-C03–05                     |
| TC-20 | Form server error/submitting; loading/error/empty/success; keyboard/AA; ảnh khách 360/768/1280, admin tablet/desktop.             | AC-C06–08; 08 mục 5           |
| TC-21 | Đo query/API danh sách với dataset/môi trường, EXPLAIN, tránh N+1, poster/route lazy; góp bundle/Lighthouse toàn nhóm.            | T3-04; mục 6.3                |
| TC-22 | Nếu làm EXT, test hủy/refund success/failure/lặp/recovery, không xóa lịch sử hoặc tự ghi bảng owner khác.                         | UC-14; AC-35–36, O-10         |

Định nghĩa giao nhau cần test theo khoảng chiếm phòng đã duyệt: suất mới bắt đầu trước khi suất cũ kết thúc **và** kết thúc sau khi suất cũ bắt đầu. Ví dụ thuần để review: hai khoảng `[19:00, 21:00)` và `[20:30, 22:30)` trong cùng room giao nhau. Hai khoảng chạm nhau lúc 21:00 chỉ hợp lệ khi policy buffer/biên O-03 cho phép; ví dụ này không chốt buffer bằng 0.

## 10. Review và điều kiện hoàn thiện đầu ra

| Người review             | Nội dung cần xác nhận                                                                                                                       | Trạng thái / minh chứng                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| TV3 – Lê Hoàng Nam       | Phạm vi và đầy đủ user stories/use cases; bổ sung phản hồi và cập nhật contract phần mình.                                                  | Draft; chưa ghi nhận xác nhận của owner.           |
| TV1 – Võ Minh Khoa       | Actor/role/cluster, mã lỗi/chống IDOR, quy tắc chung, mapping 5 luồng; link mục lục docs là thay đổi tài liệu chung cần review trước merge. | Chờ review; chưa có PR/biên bản.                   |
| TV2 – Bùi Nhật Bảo       | Cinema/room/cluster, khả năng lập lịch, dữ liệu/validation phòng, duration/buffer liên quan và thứ tự tham chiếu.                           | Chờ review; chưa có PR/biên bản.                   |
| TV4 – Trương Lê Vũ Hoàng | Điều kiện suất được đặt, ID/DTO, giờ Việt Nam/status, điểm dừng chọn suất, sửa lịch có booking.                                             | Chờ review; chưa có PR/biên bản.                   |
| TV5 – Huỳnh Vĩnh An      | Dữ liệu/filter cho reports; hủy/refund nếu triển khai UC-14.                                                                                | Chờ review điểm giao; EXT chưa cam kết triển khai. |

- [ ] Owner xác nhận các story/use case đúng phạm vi và đủ actor, tiền điều kiện, luồng chính/lỗi, hậu điều kiện, tiêu chí nghiệm thu.
- [ ] TV1/TV2/TV4 ghi nhận review và phản hồi; TV5 xác nhận điểm giao tương ứng.
- [ ] Các O-* được cập nhật bằng quyết định/contract được duyệt cho phần sắp tích hợp; O-10 vẫn tách mở rộng nếu không triển khai.
- [ ] Tạo/review ERD phần TV3 và đưa vào ERD tổng; không coi tài liệu use case là ERD.
- [ ] Provider/consumer duyệt OpenAPI/schema/mock của cặp phụ thuộc; không coi tài liệu này là contract đã chốt.
- [ ] Khi triển khai, gắn PR/code, test/ảnh/số đo, mục/trang PDF và reviewer theo file 10; không đánh dấu code/test Done từ bản Draft này.

Hoàn thiện bản soạn này là một phần đầu ra RF-03. Giai đoạn 1 còn cần review, ERD tổng, kiến trúc, các contract/mock và quy ước theo file 09; không tự đánh dấu RF-03/RF-04 hoặc T3-01–04 Done chỉ vì đã có tài liệu.
