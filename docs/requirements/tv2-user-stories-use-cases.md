# TV2 – User stories và use cases: Cụm rạp, rạp, phòng chiếu, sơ đồ ghế, bảng giá và combo

- **Owner:** TV2 – Bùi Nhật Bảo.
- **Ngày soạn:** 02/12/2026.
- **Trạng thái:** Draft – đề nghị TV1/TV3/TV4 review; TV5 review điểm giao báo cáo và combo khi liên quan.
- **Đầu ra:** phần user stories/use cases của TV2 trong Giai đoạn 1, đóng góp `RF-03`; làm đầu vào cho ERD (`docs/database/tv2-erd.md`), contract/mock `RF-04` và `T2-01`–`T2-04`.
- **Tình trạng triển khai:** tài liệu phân tích, chưa phải minh chứng đã có code/test, chưa xác nhận Giai đoạn 1 hoàn thành.

## 1. Nguồn và cách sử dụng

| Tài liệu                                                                                                                                                                            | Phần được sử dụng                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [00 – Yêu cầu gốc](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                                                                                                                               | Mục 2, 2.1, 2.2: quản trị hệ thống, cấu hình rạp/phòng/ghế/giá/combo; mục 3: bảo mật, kiểm thử, hiệu năng, UI; mục 4: minh chứng.       |
| [02 – Phân công TV2](../02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md)                                                                                                                | Phạm vi Cluster/Cinema/Room/Seat Layout/Pricing/Combo, validation, kiểm thử và đầu ra Giai đoạn 1.                                      |
| [06 – Quy tắc nhóm](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md)                                                                                                                   | Ownership, cổng tích hợp, phân quyền, contract, transaction, mã lỗi, phân trang và Definition of Done.                                  |
| [08 – UI context](../08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md)                                                                                                                          | Giao diện tiếng Việt, tiền VND, giờ `Asia/Ho_Chi_Minh`, accessibility SeatMap, loading/error/empty/success state.                       |
| [09 – Quyết định kỹ thuật](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md)                                                                                                                | UUID, phân cấp cluster → cinema → room, ghế đôi nguyên tử, giá tính ở server (VND integer), ranh giới ghế vật lý vs suất chiếu.         |
| [10 – Ma trận yêu cầu và minh chứng](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md)                                                                                       | Mapping luồng admin, kiểm thử, minh chứng và kiến thức TV2 cần giải thích khi bảo vệ.                                                   |
| [01 – TV1](../01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md), [03 – TV3](../03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md), [04 – TV4](../04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md) | Điểm giao `cinema_clusters` (TV1 assignment), `cinemas`/`rooms`/`screenType` (TV3 showtimes), `seats`/`pricing`/`combos` (TV4 booking). |

Yêu cầu gốc là nguồn yêu cầu; quyết định nền của file `09` đã có hiệu lực. Các mã `US-TV2-*`, `UC-TV2-*`, `BR-*`, `AC-*`, `O-*` là mã truy vết trong tài liệu này. Các điểm cần thống nhất liên module được liệt kê ở mục 7.

## 2. Phạm vi và tác nhân

### 2.1. Ranh giới trách nhiệm

TV2 sở hữu dữ liệu, API và giao diện quản trị cho cơ sở vật chất chuỗi rạp: cụm rạp (`cinema_clusters`), rạp (`cinemas`), phòng chiếu (`rooms`), loại ghế (`seat_types`), sơ đồ ghế vật lý (`seats`), quy tắc giá vé (`pricing_rules`) và combo bắp nước (`combos`, `combo_items`).

| Phần liên quan                                               | Owner | Điểm giao của TV2                                                                                                                        |
| ------------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Auth, role, `user_cluster_assignments`, shared middleware/UI | TV1   | Dùng middleware auth/RBAC/`scopeToCinema` của TV1; TV2 tạo bảng `cinema_clusters` trước migration FK của TV1.                            |
| Phim, thể loại, suất chiếu                                   | TV3   | Cung cấp `cinemas`, `rooms` (cùng định dạng phòng hỗ trợ) để TV3 gán lịch chiếu và validate không trùng/không sai định dạng.             |
| Trạng thái ghế theo suất, hold, booking, snapshot giá        | TV4   | Cung cấp sơ đồ ghế vật lý (`seats` + `seat_group_id` cho ghế đôi + `status`), hàm/API tra cứu giá vé server và danh sách combo đang bán. |
| Báo cáo doanh thu, lấp đầy                                   | TV5   | Cung cấp số ghế vật lý `active` trong phòng để TV5 tính mẫu số occupancy (loại ghế `inactive`).                                          |

### 2.2. Tác nhân và quyền ở mức nghiệp vụ

| Tác nhân         | Vai trò trong phạm vi TV2                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin            | Toàn quyền tạo, xem, cập nhật, vô hiệu hóa cụm rạp, rạp, phòng chiếu, sơ đồ ghế vật lý, bảng giá và combo trên toàn hệ thống.                                                          |
| Manager          | Chỉ được **xem** danh sách/chi tiết rạp, phòng chiếu và sơ đồ ghế vật lý thuộc **cụm rạp (cluster)** được gán trong `user_cluster_assignments`; bị chặn mọi thao tác ghi cấu hình TV2. |
| Customer / Guest | Được **xem** danh sách rạp đang hoạt động (public) và danh sách combo đang bán (`ACTIVE`) phục vụ luồng khám phá và đặt vé. Không truy cập được dữ liệu quản trị/inactive nội bộ.      |
| Staff            | Không có quyền cấu hình rạp/phòng/ghế/giá/combo; chỉ đọc dữ liệu public hoặc dữ liệu vận hành theo phạm vi TV4.                                                                        |

## 3. Quy tắc nghiệp vụ áp dụng chung

| Mã    | Quy tắc                                                                                                                                                                                                                                                                    | Nguồn / ghi chú                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| BR-01 | Phân cấp cố định `cinema_clusters` → `cinemas` → `rooms` → `seats`. Mọi rạp thuộc đúng 1 cụm; mọi phòng thuộc đúng 1 rạp.                                                                                                                                                  | 09 §1; 02 §2.1                   |
| BR-02 | Mọi API quản trị kiểm tra auth, role và cluster scope ở server; không tin `cinemaId`/`clusterId` từ client nếu chưa xác minh DB.                                                                                                                                           | 02 §5; 06 §7                     |
| BR-03 | `seats` chỉ lưu cấu trúc vật lý (`row_label`, `seat_number`, `seat_type_id`, `seat_group_id`, `status = ACTIVE \| INACTIVE`). Tuyệt đối không lưu `HELD`/`BOOKED` theo suất chiếu trên bảng `seats`.                                                                       | 02 §1; 09 §1                     |
| BR-04 | Mã ghế duy nhất trong cùng phòng (`(room_id, row_label, seat_number)` hoặc `seat_code`). Không cho trùng vị trí hiển thị `(position_x, position_y)` khi cùng đang sử dụng.                                                                                                 | 02 §2.2, §3                      |
| BR-05 | Ghế đôi (`COUPLE`) gồm **đúng 2 ghế** cùng `seat_group_id`, cùng phòng, cùng hàng (`row_label`, `position_y`), liền kề (`                                                                                                                                                  | position_x1 - position_x2        | = 1`) và cùng trạng thái `ACTIVE`/`INACTIVE`. Ghế `NORMAL`/`VIP`bắt buộc`seat_group_id = null`. | 09 §1; đồng bộ TV4 |
| BR-06 | Không xóa cứng cụm rạp/rạp/phòng/ghế/combo đang được tham chiếu bởi suất chiếu, booking hoặc assignment; dùng vô hiệu hóa (`status = INACTIVE`). Chặn chuyển `INACTIVE` cụm/rạp/phòng khi vẫn còn suất `draft`/`on_sale` tương lai (`409`).                                | 02 §2.2, §3; 06 §6.1             |
| BR-07 | Tiền `price_vnd` lưu số nguyên VND (`integer >= 0`), không dùng số thực (`float`).                                                                                                                                                                                         | 02 §3; 09 §1                     |
| BR-08 | Server tính giá vé theo độ ưu tiên quy tắc giá (`pricing_rules`) dựa trên phạm vi (rạp / cụm / toàn hệ thống), loại ghế, định dạng phòng/suất và thời gian hiệu lực (`valid_from`..`valid_to`). Không nhận giá từ client.                                                  | 02 §2.2; 09 §1                   |
| BR-09 | Quy tắc giá ghế đôi (`COUPLE`) trả về `groupPriceVnd` cho cả cặp; đơn giá phân bổ mỗi ghế là `floor(groupPriceVnd / 2)` và cộng phần dư (nếu lẻ 1đ) vào **ghế đầu của cặp** theo thứ tự tất định `(displayOrder ASC, seatNumber ASC, id ASC)` để tổng luôn khớp tuyệt đối. | Đồng bộ TV4 `tv4-booking-api.md` |
| BR-10 | Mọi danh sách phân trang dùng `page` (mặc định 1), `pageSize` (mặc định 20, tối đa 100), `sort` theo allowlist; validate input bằng Zod; truy vấn Knex tham số hóa.                                                                                                        | 06 §5.1; 09 §1                   |

## 4. Danh sách user stories

| ID        | User story                                                                                                                          | Phạm vi / Use case | Backlog |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------- |
| US-TV2-01 | Là admin, tôi muốn tạo, xem, cập nhật và vô hiệu hóa cụm rạp để phân chia hệ thống rạp theo khu vực quản lý.                        | MVP · UC-TV2-01    | T2-01   |
| US-TV2-02 | Là admin, tôi muốn tạo, xem, cập nhật và vô hiệu hóa rạp thuộc một cụm rạp để quản lý các địa điểm chiếu phim.                      | MVP · UC-TV2-02    | T2-01   |
| US-TV2-03 | Là manager, tôi muốn xem danh sách rạp và phòng chiếu thuộc cụm rạp mình được gán để phục vụ lập lịch chiếu.                        | MVP · UC-TV2-03    | T2-01   |
| US-TV2-04 | Là guest/customer, tôi muốn xem danh sách rạp đang hoạt động để tìm rạp gần nhất và xem lịch chiếu.                                 | MVP · UC-TV2-03    | T2-01   |
| US-TV2-05 | Là admin, tôi muốn tạo, xem, cập nhật và vô hiệu hóa phòng chiếu gắn với định dạng màn hình để chuẩn bị sơ đồ ghế và suất chiếu.    | MVP · UC-TV2-04    | T2-01   |
| US-TV2-06 | Là admin, tôi muốn thiết kế và cập nhật sơ đồ ghế vật lý (NORMAL, VIP, COUPLE, INACTIVE) trực quan để phản ánh đúng mặt bằng phòng. | MVP · UC-TV2-05    | T2-02   |
| US-TV2-07 | Là admin, tôi muốn cấu hình bảng giá vé theo loại ghế, định dạng và phạm vi áp dụng để hệ thống tính giá chính xác khi đặt vé.      | MVP · UC-TV2-06    | T2-03   |
| US-TV2-08 | Là admin, tôi muốn quản lý combo bắp nước (tên, giá, thành phần, trạng thái bán) để bán kèm khi khách đặt vé.                       | MVP · UC-TV2-07    | T2-03   |
| US-TV2-09 | Là guest/customer, tôi muốn xem danh sách combo đang bán để chọn thêm bắp nước trong lúc đặt vé.                                    | MVP · UC-TV2-08    | T2-03   |

## 5. Đặc tả use cases

### UC-TV2-01 – Quản lý cụm rạp (Admin)

- **Story:** US-TV2-01. **Actor:** Admin.
- **Tiền điều kiện:** Actor đã đăng nhập với role `admin`.
- **Luồng chính:**
  1. Admin mở trang Quản lý cụm rạp, xem danh sách phân trang/lọc theo `status` hoặc tìm theo tên/mã.
  2. Admin chọn "Tạo cụm rạp", nhập `code`, `name`, `address`, `status` (mặc định `ACTIVE`).
  3. Server validate bằng Zod, kiểm tra `code` không trùng (không phân biệt hoa/thường), lưu DB và trả `201`.
  4. Admin có thể cập nhật thông tin hoặc chuyển `status = INACTIVE` khi ngừng vận hành cụm.
- **Nhánh/lỗi:**
  - Trùng `code` → `409 CLUSTER_CODE_CONFLICT`.
  - Input rỗng/sai định dạng → `422 VALIDATION_ERROR`.
  - Role khác `admin` → `403 FORBIDDEN`; chưa đăng nhập → `401 UNAUTHENTICATED`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước `code` chưa tồn tại; khi admin gửi thông tin hợp lệ; thì hệ thống tạo cụm rạp mới có UUID và trả `201`.
  - **AC-02:** Cho trước `code` đã tồn tại; khi admin tạo/sửa cụm trùng `code`; thì server từ chối với `409`.

### UC-TV2-02 – Quản lý rạp chiếu (Admin)

- **Story:** US-TV2-02. **Actor:** Admin.
- **Tiền điều kiện:** Cụm rạp đích tồn tại.
- **Luồng chính:**
  1. Admin chọn tạo rạp mới, chọn `clusterId`, nhập `name`, `address`, `phone`, `status`.
  2. Server kiểm tra `clusterId` tồn tại, kiểm tra trùng tên rạp trong cùng cụm (nếu policy yêu cầu), lưu DB và trả `201`.
  3. Admin có thể sửa thông tin rạp hoặc chuyển `INACTIVE`.
- **Nhánh/lỗi:**
  - `clusterId` không tồn tại → `422 REFERENCE_INVALID` (khi tạo/sửa body) hoặc `404 RESOURCE_NOT_FOUND` (khi truy vấn theo path).
  - Trùng tên rạp trong cùng cụm → `409 CINEMA_NAME_CONFLICT`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước `clusterId` hợp lệ; khi admin tạo rạp; thì rạp gắn đúng `clusterId` và trả `201`.
  - **AC-02:** Khi tạo rạp với `clusterId` không tồn tại; thì server trả `422` và không ghi bản ghi mồ côi.

### UC-TV2-03 – Xem danh sách rạp theo quyền & phạm vi (Public / Manager / Admin)

- **Story:** US-TV2-03, US-TV2-04. **Actor:** Guest, Customer, Manager, Admin.
- **Luồng chính:**
  1. Guest/Customer gọi danh sách rạp public: chỉ trả các rạp có `status = ACTIVE` thuộc cụm `ACTIVE`.
  2. Manager gọi danh sách rạp/chi tiết rạp: server lọc theo `user_cluster_assignments` của manager đó.
  3. Admin xem toàn bộ rạp (kể cả `INACTIVE`).
- **Nhánh/lỗi:** Manager truyền `cinemaId` thuộc cluster khác → server trả `404 RESOURCE_NOT_FOUND` (ẩn sự tồn tại ngoài scope).
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước Manager A được gán Cluster 1; khi Manager A xem rạp thuộc Cluster 2; thì server trả `404`.
  - **AC-02:** Cho trước rạp đang `INACTIVE`; khi Guest gọi `GET /cinemas`; thì rạp đó không xuất hiện trong kết quả.

### UC-TV2-04 – Quản lý phòng chiếu (Admin)

- **Story:** US-TV2-05. **Actor:** Admin.
- **Tiền điều kiện:** Rạp đích tồn tại.
- **Luồng chính:**
  1. Admin chọn rạp, tạo phòng chiếu mới với `name`, `screenType` (`2D`, `3D`, `IMAX`), `totalRows`, `totalCols`, `status`.
  2. Server kiểm tra rạp tồn tại, kiểm tra không trùng tên phòng trong cùng rạp, tạo phòng và trả `201`.
  3. Khi admin vô hiệu hóa (`INACTIVE`) phòng, server kiểm tra nếu còn suất chiếu `on_sale`/`draft` tương lai thì chặn (trả `409 ROOM_IN_USE`) hoặc áp dụng policy đã chốt.
- **Nhánh/lỗi:** Trùng tên phòng trong cùng rạp → `409 ROOM_NAME_CONFLICT`. Phòng đang có suất chiếu hoạt động → `409 ROOM_IN_USE`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước rạp đã có "Phòng 01"; khi tạo thêm "Phòng 01" trong cùng rạp; thì trả `409`.
  - **AC-02:** Cho trước phòng đang có suất chiếu `on_sale`; khi admin vô hiệu hóa phòng hoặc cố xóa; thì bị chặn với `409`.

### UC-TV2-05 – Thiết kế và cập nhật sơ đồ ghế vật lý (Admin)

- **Story:** US-TV2-06. **Actor:** Admin.
- **Tiền điều kiện:** Phòng chiếu tồn tại.
- **Luồng chính:**
  1. Admin mở Seat Layout Editor của phòng, xem sơ đồ ghế hiện tại (hoặc lưới trống).
  2. Admin thêm/sửa các ghế: gán `rowLabel`, `seatNumber`, `seatCode` (vd `A01`), `seatType` (`NORMAL`, `VIP`, `COUPLE`), tọa độ `(positionX, positionY)`, trạng thái (`ACTIVE`/`INACTIVE`), và `seatGroupId` (nếu là ghế đôi).
  3. Admin nhấn Lưu (`PUT /admin/rooms/:roomId/seats`).
  4. Server mở transaction, validate toàn bộ danh sách ghế:
     - Không trùng `seatCode` trong phòng.
     - Không trùng tọa độ `(positionX, positionY)`.
     - Mọi `COUPLE` seat phải có `seatGroupId` và mỗi `seatGroupId` có đúng 2 ghế cùng hàng, liền kề, cùng trạng thái `ACTIVE`/`INACTIVE`.
     - Ghế đã có tham chiếu lịch sử ở `showtime_seats` (TV4) không bị xóa cứng khỏi DB (chuyển sang `INACTIVE` hoặc chặn thay đổi phá vỡ FK).
  5. Server cập nhật `rooms.layout_version = layout_version + 1` và commit.
- **Nhánh/lỗi:**
  - Trùng mã ghế → `422` hoặc `409 SEAT_CODE_CONFLICT`.
  - Ghế đôi chỉ có 1 ghế hoặc >2 ghế trong cùng `seatGroupId` → `422 INVALID_COUPLE_GROUP`.
  - Cố xóa ghế đã có vé/suất chiếu tham chiếu → `409 SEAT_IN_USE`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước layout có 1 cặp `COUPLE` nhưng chỉ truyền 1 ghế mang `seatGroupId`; khi lưu; thì server rollback và trả `422`.
  - **AC-02:** Cho trước layout hợp lệ gồm ghế `NORMAL`, `VIP`, `COUPLE` và ghế bảo trì `INACTIVE`; khi lưu thành công; thì `layout_version` tăng 1 và API trả về đúng cấu trúc để TV4 render.

### UC-TV2-06 – Cấu hình và tra cứu bảng giá vé (Admin & Server)

- **Story:** US-TV2-07. **Actor:** Admin (cấu hình); Hệ thống/TV4 (tra cứu giá).
- **Luồng chính:**
  1. Admin tạo/cập nhật quy tắc giá: `name`, `scopeType` (`GLOBAL` | `CLUSTER` | `CINEMA`), `scopeId` (null nếu `GLOBAL`), `seatTypeCode` (`NORMAL` | `VIP` | `COUPLE`), `format` (`2D` | `3D` | `IMAX` hoặc `null` cho mọi định dạng), `priceVnd` (integer >= 0), `validFrom`, `validTo`, `priority`, `status`.
  2. Server validate: nếu `scopeType = GLOBAL` thì `scopeId` phải `null`; nếu `CLUSTER`/`CINEMA` thì `scopeId` phải tồn tại; `validFrom < validTo` (nếu có cả hai); `priceVnd` nguyên không âm.
  3. Khi TV4 cần tính giá cho suất chiếu, hàm tra giá server lọc các rule `ACTIVE` còn hiệu lực tại thời điểm chiếu/đặt, ưu tiên phạm vi hẹp nhất (`CINEMA` > `CLUSTER` > `GLOBAL`) và định dạng cụ thể > chung, rồi trả về `priceVnd` (và `groupPriceVnd` nếu là `COUPLE`).
- **Nhánh/lỗi:** `priceVnd < 0` hoặc số thập phân → `422 VALIDATION_ERROR`. `validTo <= validFrom` → `422 VALIDATION_ERROR`. Không tìm thấy rule phù hợp khi tính giá → `422 PRICING_RULE_NOT_FOUND`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước rule `GLOBAL` (80.000đ) và rule `CINEMA` (95.000đ) cùng hiệu lực cho ghế `NORMAL` 2D; khi tra giá tại rạp đó; thì server chọn 95.000đ.
  - **AC-02:** Cho trước rule đã hết hạn (`validTo < now`); khi tra giá; thì rule hết hạn bị bỏ qua.

### UC-TV2-07 & UC-TV2-08 – Quản lý và xem danh sách combo bắp nước

- **Story:** US-TV2-08, US-TV2-09. **Actor:** Admin (CRUD); Guest/Customer (Xem combo đang bán).
- **Luồng chính:**
  1. Admin tạo combo gồm `name`, `description`, `priceVnd` (integer >= 0), `imageUrl` (nullable), `status` (`ACTIVE`/`INACTIVE`), và danh sách `items` (`itemName`, `quantity` > 0).
  2. Guest/Customer gọi `GET /combos` nhận về các combo có `status = ACTIVE` kèm `items` để chọn trong bước đặt vé.
- **Nhánh/lỗi:** Combo không có tên, `priceVnd < 0`, hoặc `items` có `quantity <= 0` → `422 VALIDATION_ERROR`. Trùng tên combo đang hoạt động → `409 COMBO_NAME_CONFLICT`.
- **Tiêu chí nghiệm thu:**
  - **AC-01:** Cho trước combo `INACTIVE`; khi khách gọi `GET /combos`; thì combo đó không hiển thị.
  - **AC-02:** Khi admin cập nhật giá combo; thì đơn đặt vé cũ đã snapshot của TV4 không bị đổi giá, còn booking mới dùng giá mới.

## 6. Xử lý ngoại lệ chung

- Lỗi validate input (Zod) luôn trả `422 VALIDATION_ERROR` kèm `details: [{ path, issue }]`; lỗi cú pháp JSON / query param sai kiểu hoặc `pageSize > 100` trả `400 INVALID_REQUEST`.
- Lỗi DB/hệ thống không mong muốn trả `500 INTERNAL_ERROR` (không lộ SQL/stack trace).
- Không phân biệt `403` và `404` khi ID nằm ngoài cluster của manager: tài nguyên ngoài scope trả `404 RESOURCE_NOT_FOUND` giống không tồn tại để chống IDOR/dò ID.

## 7. Các điểm mở cần review trước khi code tích hợp (`O-TV2-*`)

| Mã       | Vấn đề cần chốt                                                                           | Bên liên quan | Đề xuất của TV2                                                                                                                                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O-TV2-01 | Biểu diễn định dạng phòng hỗ trợ cho TV3 kiểm tra `ROOM_FORMAT_UNSUPPORTED`.              | TV2, TV3      | Bảng `rooms` có `screen_type` (`2D` \| `3D` \| `IMAX`); nếu phòng IMAX chiếu được cả 2D/3D thì dùng `supported_formats text[]` hoặc rule `screen_type == showtime.format`. Đề xuất trước mắt dùng `supported_formats` (mặc định `[screen_type]`) để linh hoạt và rõ ràng. |
| O-TV2-02 | Chính sách cập nhật layout ghế khi phòng đã có suất chiếu tương lai.                      | TV2, TV3, TV4 | Không cho xóa cứng ghế đã có trong `showtime_seats`; cho phép chuyển `INACTIVE` (bảo trì) hoặc thêm ghế mới; tăng `layout_version`.                                                                                                                                       |
| O-TV2-03 | Quy tắc phân bổ giá ghế đôi `COUPLE` lẻ 1đ và điều kiện publish suất chiếu liên quan giá. | TV2, TV3, TV4 | Thống nhất `groupPriceVnd` là giá cặp; mỗi ghế lưu `floor(groupPriceVnd / 2)` và ghế đầu cộng phần dư. Trước khi TV3 publish suất, kiểm tra phòng có ít nhất 1 ghế `ACTIVE` và có rule giá hợp lệ.                                                                        |
| O-TV2-04 | Có cho phép Manager sửa bảng giá/combo hay chỉ Admin?                                     | TV1, TV2      | Theo `02 §2.2` & `09`: Chỉ `admin` cấu hình rạp/phòng/ghế/giá/combo; `manager` chỉ xem trong cluster được gán.                                                                                                                                                            |
