# TV2 – BÙI NHẬT BẢO – CINEMA, ROOM, SEAT LAYOUT, PRICING & COMBO

> **Vai trò:** phụ trách dữ liệu và chức năng quản lý cơ sở vật chất của chuỗi rạp: cụm rạp, rạp, phòng chiếu, sơ đồ ghế vật lý, bảng giá và combo bắp nước.
>
> Các endpoint, bảng dữ liệu và cấu trúc thư mục dưới đây là đề xuất triển khai để nhóm thống nhất, không phải nguyên văn bắt buộc của đề.

## 1. Mục tiêu và phạm vi

Xây dựng các chức năng để admin cấu hình cơ sở vật chất; manager được xem dữ liệu trong cụm rạp được gán để vận hành suất chiếu do TV3 phụ trách.

### Phạm vi sở hữu

- Cinema/cluster management.
- Room management.
- Sơ đồ ghế vật lý trong từng phòng.
- Loại ghế: thường, VIP, ghế đôi.
- Cấu hình bảng giá vé.
- Combo bắp nước và thành phần combo.
- Giao diện quản trị cho các chức năng trên.
- Migration, validation, API, Swagger, test, README của module.

### Không sở hữu

- User, role, user–cluster assignment: TV1.
- Movie, genre, showtime: TV3.
- Trạng thái ghế đang giữ/đã đặt theo từng suất chiếu, booking: TV4.
- Payment, email, report aggregation: TV5.

**Ranh giới quan trọng:** TV2 sở hữu ghế vật lý của phòng (seat layout). TV4 sở hữu trạng thái đặt/giữ ghế theo từng suất chiếu. Không tạo trạng thái `BOOKED` cố định trên bảng ghế vật lý vì một ghế có thể trống ở suất chiếu này nhưng đã đặt ở suất chiếu khác.

## 2. Công việc chi tiết

### 2.1. Phân tích nghiệp vụ và mô hình dữ liệu

- Áp dụng quan hệ cinema cluster → cinema/site → room → seat.
- Áp dụng hai cấp đã chốt: `cinema_clusters` → `cinemas` → `rooms`; thể hiện đúng trong ERD và DTO.
- Thiết kế sơ đồ phòng chiếu: hàng ghế, số ghế, vị trí hiển thị, loại ghế.
- Ghế đôi gồm hai seat IDs cùng nhóm; TV4 giữ/đặt cả cặp nguyên tử và tính giá theo nhóm như quyết định Giai đoạn 1. TV2 và TV4 vẫn phải chốt DTO/giá cụ thể.
- Ghế vật lý có trạng thái active/inactive để loại ghế bảo trì khỏi bán vé và mẫu số occupancy.
- Xác định phạm vi áp dụng bảng giá: toàn hệ thống, cụm rạp, rạp, loại ghế, định dạng phim hoặc điều kiện khác. Chỉ triển khai các điều kiện mà nhóm thống nhất.
- Xác định combo và các sản phẩm con trong combo.

### 2.2. Back-end

**Cinema/cluster**
- Tạo, xem, sửa, vô hiệu hóa cụm rạp/rạp theo phân cấp đã chốt.
- Danh sách có phân trang, lọc, sắp xếp theo whitelist.
- Kiểm tra trùng mã/tên theo phạm vi nghiệp vụ.
- Admin tạo/sửa/vô hiệu hóa cấu hình; manager chỉ xem dữ liệu thuộc cụm được gán. Quyền tạo/sửa suất chiếu của manager nằm ở TV3.

**Room**
- Tạo/sửa/xem phòng chiếu.
- Gán phòng vào rạp/cụm rạp.
- Cập nhật thông tin phòng, số hàng/số cột hoặc layout metadata.
- Không cho xóa cứng phòng đang có suất chiếu/booking; dùng trạng thái inactive hoặc policy do nhóm chốt.

**Seat layout**
- Tạo/sửa/xem ghế trong phòng.
- Mã ghế duy nhất trong phòng (ví dụ A01, A02).
- Phân loại NORMAL, VIP, COUPLE hoặc enum tương đương đã thống nhất.
- Lưu vị trí hàng/cột hoặc tọa độ hiển thị.
- Kiểm tra mã ghế trùng, vị trí trùng, dữ liệu layout không hợp lệ.
- Cho phép đánh dấu ghế không hoạt động/bảo trì; TV4 không cho giữ ghế inactive.
- Cung cấp API trả sơ đồ ghế vật lý cho TV4 sử dụng.

**Pricing**
- CRUD quy tắc giá vé.
- Gán giá theo loại ghế và phạm vi áp dụng đã thống nhất.
- Có hiệu lực từ/đến nếu nhóm hỗ trợ lịch sử giá.
- Không để client tự quyết định giá cuối cùng; Core Service phải tính lại phía server.
- Khi tạo booking, TV4 cần chụp snapshot giá tại thời điểm đặt để thay đổi bảng giá sau đó không làm sai booking cũ.

**Combo**
- CRUD combo bắp nước.
- Quản lý tên, mô tả, giá, trạng thái bán.
- Quản lý thành phần combo nếu nằm trong phạm vi đã chốt.
- API danh sách combo đang bán để booking flow sử dụng.

### 2.3. Front-end

- Trang danh sách cụm rạp/rạp.
- Form tạo/sửa cụm rạp/rạp.
- Trang danh sách phòng chiếu.
- Form tạo/sửa phòng.
- Giao diện trực quan tạo/sửa sơ đồ ghế.
- Hiển thị rõ ghế thường, VIP, ghế đôi, ghế không hoạt động.
- Giao diện cấu hình giá vé.
- Giao diện quản lý combo.
- Form có label, validate, lỗi cạnh trường nhập; loading/error/empty state.
- Responsive tối thiểu theo yêu cầu chung; màn hình quản trị tối ưu từ tablet trở lên.

## 3. Thiết kế dữ liệu đề xuất

| Bảng | Mục đích | Trường chính gợi ý |
|---|---|---|
| `cinema_clusters` | Cụm rạp | `id`, `name`, `code`, `address`, `status` |
| `cinemas` | Cơ sở/rạp chiếu thuộc cụm | `id`, `cluster_id`, `name`, `address`, `phone`, `status` |
| `rooms` | Phòng chiếu | `id`, `cinema_id`, `name`, `screen_type`, `layout_version`, `status` |
| `seat_types` | Loại ghế | `id`, `code`, `name`, `description` |
| `seats` | Ghế vật lý trong phòng | `id`, `room_id`, `seat_type_id`, `row_label`, `seat_number`, `display_order`, `position_x`, `position_y`, `status`, `seat_group_id` |
| `pricing_rules` | Quy tắc giá | `id`, `scope_type`, `scope_id`, `seat_type_id`, `format`, `price_vnd`, `valid_from`, `valid_to`, `status` |
| `combos` | Combo bắp nước | `id`, `name`, `description`, `price_vnd`, `status` |
| `combo_items` | Thành phần combo | `id`, `combo_id`, `item_name`, `quantity` |

Bảng/cột chi tiết là gợi ý cần thể hiện trong ERD và contract; quan hệ hai cấp `cinema_clusters` → `cinemas` đã được chốt.

### Quy tắc dữ liệu

- `price_vnd` lưu số nguyên, không dùng floating point.
- `seats` chỉ mô tả sơ đồ ghế vật lý; không lưu trạng thái giữ/đặt của từng suất chiếu.
- Tạo unique constraint cho mã ghế trong cùng phòng.
- Tạo index cho các FK và cột thường xuyên lọc.
- Không xóa cứng bản ghi đã được tham chiếu bởi suất chiếu/booking.
- Mọi migration phải có tên và thứ tự rõ ràng; không sửa migration đã được merge.

## 4. API đề xuất

Prefix: `/api/v1`.

| Method | Endpoint | Mục đích | Quyền |
|---|---|---|---|
| `GET` | `/admin/cinema-clusters` | Danh sách cụm rạp | Admin |
| `POST` | `/admin/cinema-clusters` | Tạo cụm rạp | Admin |
| `GET` | `/admin/cinema-clusters/:clusterId` | Chi tiết cụm rạp | Admin |
| `PATCH` | `/admin/cinema-clusters/:clusterId` | Cập nhật cụm rạp | Admin |
| `GET` | `/cinemas` | Danh sách rạp theo quyền/phạm vi | Theo role |
| `POST` | `/admin/cinemas` | Tạo rạp | Admin |
| `PATCH` | `/admin/cinemas/:cinemaId` | Cập nhật rạp | Admin |
| `GET` | `/cinemas/:cinemaId/rooms` | Danh sách phòng | Theo quyền |
| `POST` | `/cinemas/:cinemaId/rooms` | Tạo phòng | Admin |
| `PATCH` | `/rooms/:roomId` | Cập nhật phòng | Admin |
| `GET` | `/rooms/:roomId/seats` | Lấy sơ đồ ghế vật lý | Theo quyền |
| `PUT` | `/rooms/:roomId/seats` | Lưu sơ đồ ghế | Admin |
| `GET` | `/admin/pricing-rules` | Danh sách bảng giá | Admin |
| `POST` | `/admin/pricing-rules` | Tạo quy tắc giá | Admin |
| `PATCH` | `/admin/pricing-rules/:id` | Cập nhật quy tắc giá | Admin |
| `GET` | `/combos` | Combo đang bán | Public/Authenticated |
| `POST` | `/admin/combos` | Tạo combo | Admin |
| `PATCH` | `/admin/combos/:comboId` | Cập nhật combo | Admin |

Endpoint thực tế phải được thống nhất trong API contract chung trước khi các module tích hợp.

## 5. Quy tắc nghiệp vụ và bảo mật

- Mọi API quản trị phải kiểm tra quyền ở server.
- Manager chỉ được xem dữ liệu cần cho vận hành trong cụm được gán; mọi API ghi cấu hình rạp/phòng/ghế/giá/combo chỉ cho admin. `scopeToCinema` của TV1 xác minh `cinema.cluster_id` với `user_cluster_assignments.cluster_id` cho endpoint cần scope.
- Không tin `cinemaId` gửi từ Front-end; xác minh quan hệ sở hữu trong database.
- Dùng Knex binding/parameterized query; không nối chuỗi SQL từ input.
- `sort` phải lấy từ danh sách cột cho phép.
- Validate toàn bộ request bằng Zod.
- Không trả các trường nội bộ không cần thiết.
- Danh sách phải phân trang; `pageSize` tối đa 100.
- Chỉ mục FK và cột lọc/sắp xếp.
- Trả lỗi nhất quán: 400/422 input sai, 401 chưa xác thực, 403 không có quyền, 404 không tìm thấy/không thuộc scope, 409 xung đột dữ liệu.

## 6. Kiểm thử cần có

Mỗi module có tối thiểu 8 trường hợp unit test theo đề. Gợi ý:

- Tạo cụm rạp hợp lệ.
- Tên/mã cụm rạp trùng.
- Tạo rạp không có cụm rạp hợp lệ.
- Manager truy cập rạp ngoài scope.
- Tạo phòng hợp lệ.
- Trùng tên phòng trong cùng rạp theo policy.
- Tạo layout ghế hợp lệ.
- Mã ghế trùng trong phòng.
- Loại ghế không hợp lệ.
- Ghế đôi thiếu quan hệ nhóm ghế theo quy tắc đã chốt.
- Không xóa phòng đang được suất chiếu tham chiếu.
- Tính/tra giá theo loại ghế.
- Quy tắc giá hết hiệu lực.
- Giá âm hoặc không phải số nguyên bị từ chối.
- Combo không có tên/giá hợp lệ.
- Danh sách có phân trang và sort whitelist.
- Response không lộ trường nội bộ.

Integration test mỗi endpoint chính cần tối thiểu một ca thành công và một ca lỗi. Dùng database test riêng.

## 7. Cấu trúc thư mục đề xuất

```text
services/core-service/src/modules/
├── cinemas/
│   ├── cinema-clusters.routes.js
│   ├── cinemas.routes.js
│   ├── cinemas.controller.js
│   ├── cinemas.service.js
│   ├── cinemas.repository.js
│   ├── cinemas.schema.js
│   └── cinemas.test.js
├── rooms/
│   ├── rooms.routes.js
│   ├── rooms.controller.js
│   ├── rooms.service.js
│   ├── rooms.repository.js
│   ├── rooms.schema.js
│   └── rooms.test.js
├── seats/
│   ├── seats.routes.js
│   ├── seats.controller.js
│   ├── seats.service.js
│   ├── seats.repository.js
│   ├── seats.schema.js
│   └── seats.test.js
├── pricing/
│   ├── pricing.routes.js
│   ├── pricing.controller.js
│   ├── pricing.service.js
│   ├── pricing.repository.js
│   ├── pricing.schema.js
│   └── pricing.test.js
└── combos/
    ├── combos.routes.js
    ├── combos.controller.js
    ├── combos.service.js
    ├── combos.repository.js
    ├── combos.schema.js
    └── combos.test.js

apps/web/src/features/
├── cinemas/
├── rooms/
├── seat-layout/
├── pricing/
└── combos/
```

## 8. Kết quả cần bàn giao

- CRUD cụm rạp/rạp/phòng hoạt động đúng role/scope.
- Giao diện sơ đồ ghế tạo và cập nhật được.
- API trả dữ liệu ghế vật lý cho booking module.
- Quản lý bảng giá và combo.
- Migration/seed có thể chạy từ database trống.
- API OpenAPI đầy đủ.
- Unit/integration tests.
- README module gồm chức năng, endpoint, bảng dữ liệu, cách chạy/test.
- Ảnh giao diện desktop/tablet để đưa vào báo cáo.

## 9. Tài liệu tham khảo

- PostgreSQL 17: https://www.postgresql.org/docs/17/
- PostgreSQL Constraints: https://www.postgresql.org/docs/17/ddl-constraints.html
- PostgreSQL Indexes: https://www.postgresql.org/docs/17/indexes.html
- Knex: https://knexjs.org/guide/
- Zod: https://zod.dev/
- React: https://react.dev/learn
- React Router: https://reactrouter.com/
- TanStack Query: https://tanstack.com/query/latest/docs/framework/react/overview
- Tailwind CSS: https://tailwindcss.com/docs
- shadcn/ui: https://ui.shadcn.com/docs
- Recharts: https://recharts.org/en-US/guide

## 10. Checklist hoàn thành

- [ ] ERD và API dùng cấu trúc cluster → cinema đã chốt trong `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`.
- [ ] Đã chốt ranh giới ghế vật lý và trạng thái ghế theo suất chiếu với TV4.
- [ ] Đã chốt API với TV3 và TV4.
- [ ] Migration/seed chạy từ database trống.
- [ ] Manager không thể thao tác ngoài cluster được gán.
- [ ] Layout ghế hiển thị đúng loại ghế.
- [ ] Pricing được tính ở server và lưu snapshot ở booking flow.
- [ ] Có phân trang, index, validate và error handling.
- [ ] Có tests, OpenAPI, README.
- [ ] PR được review và CI xanh.

## Đầu ra Giai đoạn 1 trước khi code tích hợp

- **User stories/use cases:** admin cấu hình cụm rạp/rạp/phòng/ghế, bảng giá và combo; có trường hợp sai sơ đồ ghế, giá không hợp lệ và quyền ngoài cluster.
- **ERD:** `cinema_clusters`, `cinemas`, `rooms`, `seats`, loại ghế, pricing, combo; PK/FK/unique/index và owner. TV1 xác nhận khóa `cinema_clusters.id` cho bảng gán nhân sự.
- **Contract:** DTO cinema/room/seat layout cho TV3–TV4, quy tắc ghế đôi, tra giá và combo cho TV4, auth/scope admin/manager; có OpenAPI request/response/error.
- **Mock data:** một cluster, cinema, room có ghế thường/VIP/đôi, bảng giá và combo; JSON success/error cho layout/price lookup, gồm ghế inactive/trùng mã.
- **Review:** TV3 xác nhận room/cinema IDs dùng cho lịch chiếu; TV4 xác nhận seat/price/combo DTO; TV1 xác nhận cluster FK và quyền truy cập.

Trước khi demo/bảo vệ, đối chiếu phần TV2 trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; lưu PR, kết quả test, ERD, ảnh và số đo thực tế để trả lời.

### Bàn giao kỹ thuật từ TV1 (Proposed, cần TV2 review)

- **Owner/bảng:** `cinema_clusters`, `cinemas`, `rooms`, `seat_types`, `seats`, `pricing_rules`, `combos`, `combo_items` trong Core DB; xem [ERD tổng/thứ tự migration](database/system-erd-and-order.md). TV1 tạo `user_cluster_assignments` **sau** `cinema_clusters`, TV2 không tự tạo bảng gán quyền.
- **API cung cấp/tiêu thụ:** 19 route trong [registry](api-contracts/endpoint-registry.md); cung cấp room/format cho TV3, physical seat/quote/combo cho TV4. Tiêu thụ [Auth middleware TV1](api-contracts/tv1-auth-api.md): admin mutation dùng `authenticate()+authorize('admin')`; manager scoped read cần resolver tới cluster thật, không tin query `cinemaId` đơn độc. Các module Core gọi function/repository nội bộ, không HTTP giữa TV2–TV4.
- **UI:** feature export route fragment; dùng shared API client, token và Query key trong [08](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md). Có thể bắt đầu CRUD/seat layout/combos và mock quote. Trước khi tích hợp giá checkout, TV2+TV4 duyệt `atTime` server, `PRICE_CHANGED`, ghế đôi và physical `status`; TV2+TV3 duyệt `supportedFormats`/FK room–cinema; TV1 duyệt scope.
- **Acceptance/test:** migration từ DB trống và unique/FK; quote rule hết hạn/trùng ưu tiên/giá cặp lẻ, ghế inactive không bán, 401/403/404, Zod/OpenAPI success/error; PR có formal review/CI. Không đánh dấu module đã an toàn chỉ vì registry có dòng quyền.
