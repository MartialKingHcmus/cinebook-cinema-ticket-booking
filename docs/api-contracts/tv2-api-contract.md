# TV2 – API contract cụm rạp, rạp, phòng chiếu, sơ đồ ghế, bảng giá và combo

- **Provider/owner:** TV2 – Bùi Nhật Bảo; Core Service.
- **Phiên bản:** `0.1.0-draft`, ngày 02/12/2026. **Trạng thái: Draft – chưa owner/consumer nào được ghi nhận approve.**
- **Consumer/reviewer:** TV1 (auth/scope/cluster FK/client), TV3 (`cinemas`/`rooms`/`supportedFormats` cho showtimes), TV4 (`seats`/`seatGroupId`/`pricing`/`combos` cho booking & seat reservation), TV5 (Reports đọc snapshot sức chứa do TV3 lập từ layout TV2).
- **Gói review:** bản diễn giải này, OpenAPI 3.1 tại `docs/api-contracts/tv2-openapi.draft.json`, JSON success/error tại `docs/api-contracts/examples/tv2-examples.json`.

## 1. Quy ước request/response và quyền

- Base path `/api/v1`, JSON UTF-8, field `camelCase`; DB `snake_case`. Mọi `id` là UUID do server tạo.
- API được bảo vệ nhận `Authorization: Bearer <access-token-TV1>`.
- Response thành công đơn: `{ "data": { ... }, "meta": { "requestId": "..." } }`.
- Response danh sách phân trang: `{ "data": [ ... ], "meta": { "page": 1, "pageSize": 20, "totalItems": 0, "totalPages": 0, "requestId": "..." } }`.
- Response lỗi: `{ "error": { "code": "...", "message": "...", "details": [{ "path": "...", "issue": "..." }], "requestId": "..." } }`.
- `page` ≥ 1 (mặc định 1), `pageSize` 1..100 (mặc định 20; vượt 100 trả `400 INVALID_REQUEST`), `order` `asc|desc`, `sort` theo allowlist từng route:
  - `/admin/cinema-clusters`: `code | name | createdAt`
  - `/cinemas`: `name | createdAt`
  - `/cinemas/{cinemaId}/rooms`: `name | createdAt`
  - `/admin/pricing-rules`: `priority | priceVnd | createdAt`
  - `/combos`: `name | priceVnd | createdAt`
- `PATCH /admin/pricing-rules/{ruleId}` chỉ cho sửa `name`, `priceVnd`, `validFrom`, `validTo`, `priority`, `status`; `scopeType`, `scopeId`, `seatTypeCode`, `format` bất biến sau khi tạo (nếu muốn đổi phạm vi/loại ghế thì vô hiệu hóa rule cũ và tạo rule mới).
- Tiền `priceVnd` và `groupPriceVnd` luôn là `integer >= 0` (VND).
- Timestamp dùng ISO 8601 UTC (`Z`).
- `Cache-Control: no-store` cho các API quản trị và response lỗi.

### Ma trận phân quyền

| Nhóm API                                                                                                                                   | Guest / Customer / Staff                                                                                                                  | Manager                                                                           | Admin         |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------- |
| `GET /cinemas`, `GET /cinemas/:cinemaId/rooms`, `GET /rooms/:roomId/seats`, `GET /combos`                                                  | Chỉ tài nguyên `ACTIVE` (cùng cha `ACTIVE`); gửi `status=INACTIVE` → `400 INVALID_REQUEST`; truy cập cha/con `INACTIVE` theo path → `404` | Chỉ trong cluster được gán (trả `404` nếu ngoài scope); token hết hạn/sai → `401` | Toàn hệ thống |
| `/admin/cinema-clusters*`, `/admin/cinemas*`, `/admin/rooms*`, `PUT /admin/rooms/:roomId/seats`, `/admin/pricing-rules*`, `/admin/combos*` | `401` (nếu chưa đăng nhập) / `403` (nếu sai role)                                                                                         | `403 FORBIDDEN`                                                                   | Toàn quyền    |

## 2. Danh sách Endpoints (19 operations)

| #   | Method  | Path                                 | OperationId               | Quyền                            | Mục đích                                                              |
| --- | ------- | ------------------------------------ | ------------------------- | -------------------------------- | --------------------------------------------------------------------- |
| 1   | `GET`   | `/admin/cinema-clusters`             | `listAdminCinemaClusters` | Admin                            | Danh sách cụm rạp (phân trang, lọc `status`, `q`)                     |
| 2   | `POST`  | `/admin/cinema-clusters`             | `createCinemaCluster`     | Admin                            | Tạo cụm rạp mới                                                       |
| 3   | `GET`   | `/admin/cinema-clusters/{clusterId}` | `getAdminCinemaCluster`   | Admin                            | Chi tiết cụm rạp                                                      |
| 4   | `PATCH` | `/admin/cinema-clusters/{clusterId}` | `updateCinemaCluster`     | Admin                            | Cập nhật / vô hiệu hóa cụm rạp                                        |
| 5   | `GET`   | `/cinemas`                           | `listCinemas`             | Public / Manager / Admin         | Danh sách rạp theo role & cluster scope                               |
| 6   | `POST`  | `/admin/cinemas`                     | `createCinema`            | Admin                            | Tạo rạp thuộc cụm                                                     |
| 7   | `PATCH` | `/admin/cinemas/{cinemaId}`          | `updateCinema`            | Admin                            | Cập nhật / vô hiệu hóa rạp                                            |
| 8   | `GET`   | `/cinemas/{cinemaId}/rooms`          | `listCinemaRooms`         | Public / Manager / Admin         | Danh sách phòng chiếu của rạp                                         |
| 9   | `POST`  | `/admin/cinemas/{cinemaId}/rooms`    | `createRoom`              | Admin                            | Tạo phòng chiếu mới trong rạp                                         |
| 10  | `PATCH` | `/admin/rooms/{roomId}`              | `updateRoom`              | Admin                            | Cập nhật / vô hiệu hóa phòng chiếu                                    |
| 11  | `GET`   | `/rooms/{roomId}/seats`              | `getRoomSeats`            | Public / Manager / Admin         | Lấy sơ đồ ghế vật lý (gồm `seatType`, `seatGroupId`, `status`)        |
| 12  | `PUT`   | `/admin/rooms/{roomId}/seats`        | `replaceRoomSeats`        | Admin                            | Lưu/cập nhật toàn bộ sơ đồ ghế vật lý trong transaction               |
| 13  | `GET`   | `/admin/pricing-rules`               | `listPricingRules`        | Admin                            | Danh sách quy tắc giá vé                                              |
| 14  | `POST`  | `/admin/pricing-rules`               | `createPricingRule`       | Admin                            | Tạo quy tắc giá vé                                                    |
| 15  | `PATCH` | `/admin/pricing-rules/{ruleId}`      | `updatePricingRule`       | Admin                            | Cập nhật quy tắc giá vé                                               |
| 16  | `POST`  | `/pricing/quote`                     | `quoteSeatPrices`         | Internal / Auth / Public preview | Tra cứu/tính giá vé phía server theo rạp, phòng, định dạng & loại ghế |
| 17  | `GET`   | `/combos`                            | `listCombos`              | Public (chỉ `ACTIVE`) / Admin    | Danh sách combo bắp nước                                              |
| 18  | `POST`  | `/admin/combos`                      | `createCombo`             | Admin                            | Tạo combo mới kèm thành phần                                          |
| 19  | `PATCH` | `/admin/combos/{comboId}`            | `updateCombo`             | Admin                            | Cập nhật combo & thành phần                                           |

## 3. Quy tắc tích hợp liên module (TV2 ↔ TV3 & TV4)

### 3.1. Điểm giao TV2 ↔ TV3 (Showtimes)

- Khi tạo phòng, thiếu `supportedFormats` thì service lưu `[screenType]`. Danh sách gồm định dạng phòng hỗ trợ, không lặp mục.
- `screenType` phải nằm trong `supportedFormats`. Create thiếu danh sách thì service dùng `[screenType]`. Patch hợp nhất hai trường với bản ghi đã đọc dưới khóa rồi kiểm trạng thái cuối. Tổ hợp sai trả `422 VALIDATION_ERROR` trước khi ghi DB. Khi cả hai trường hiện diện, OpenAPI mô tả được quan hệ này. Patch một trường vẫn cần so với dữ liệu lưu trong service. Giữ CHECK và guard với suất đang mở bán. [Ca nghiệm thu create/patch](examples/tv2-examples.json).
- `Room` trả về `id`, `cinemaId`, `name`, `screenType` (`2D | 3D | IMAX`), `supportedFormats` (`["2D", ...]`), `status` (`ACTIVE | INACTIVE`), `layoutVersion`.
- Khi TV3 tạo/publish suất chiếu:
  - Kiểm tra `room.cinemaId === cinemaId` (sai → `422 ROOM_CINEMA_MISMATCH`).
  - Kiểm tra `supportedFormats.includes(showtime.format)` (sai → `422 ROOM_FORMAT_UNSUPPORTED`).
  - Kiểm tra `room.status === 'ACTIVE'` và phòng có ít nhất 1 ghế `ACTIVE`.

### 3.2. Điểm giao TV2 ↔ TV4 (Seat Reservation, Pricing & Combo)

- `GET /rooms/{roomId}/seats` trả về `layoutVersion`, `totalRows`, `totalCols`, và mảng `seats`:
  - `id`, `seatCode`, `rowLabel`, `seatNumber`, `displayOrder`, `positionX`, `positionY`, `seatTypeCode` (`NORMAL | VIP | COUPLE`), `seatGroupId` (UUID nếu `COUPLE`, `null` nếu khác), `status` (`ACTIVE | INACTIVE`).
- **Quy tắc ghế đôi (`COUPLE`) & tọa độ layout**:
  - TV2 đảm bảo khi lưu layout (`PUT /admin/rooms/{roomId}/seats`): `0 <= positionX < totalCols`, `0 <= positionY < totalRows`; ghế `NORMAL`/`VIP` bắt buộc `seatGroupId = null`; mỗi `seatGroupId` của `COUPLE` có **đúng 2 ghế** cùng `roomId`, cùng `rowLabel`, cùng `positionY`, liền kề (`|positionX_1 - positionX_2| = 1`) và cùng `status`.
  - Ghế đã tham chiếu bởi `showtime_seats` (TV4) không được xóa cứng hoặc đổi `seatTypeCode`/`seatGroupId` khi còn suất tương lai (`409 SEAT_IN_USE`).
  - TV4 thực thi hold/book cả cặp nguyên tử theo `seatGroupId` (nếu thiếu 1 ghế → `422 COUPLE_SEAT_INCOMPLETE`).
- **Quy tắc chuyển cụm rạp / vô hiệu hóa cha**:
  - Không cho chuyển `status = INACTIVE` đối với `cinema_cluster`, `cinema` hoặc `room` nếu vẫn còn suất chiếu `draft`/`on_sale` tương lai (`409 CLUSTER_IN_USE` / `CINEMA_IN_USE` / `ROOM_IN_USE`).
  - Khi `PATCH /admin/cinemas/{cinemaId}` đổi `clusterId`: kiểm tra cluster đích tồn tại (`422 REFERENCE_INVALID`), không trùng tên rạp trong cluster đích (`409 CINEMA_NAME_CONFLICT`), và chặn nếu rạp đang có suất `draft`/`on_sale` tương lai (`409 CINEMA_IN_USE`).
- Thay đổi room/format/layout ảnh hưởng suất phải lấy khóa room rồi showtime bị ảnh hưởng theo 06 §6.3, kiểm lại tham chiếu trước khi ghi. Không đổi cấu trúc layout ảnh hưởng đến suất đã mở bán và chưa kết thúc, kể cả suất đã started. Dùng `409 SEAT_IN_USE` cho thay đổi ghế/layout ảnh hưởng tập đã publish và `409 ROOM_IN_USE` cho thay đổi phòng/format làm suất mất hợp lệ. Suất draft kiểm lại layout, phòng và format khi publish.
- **Quy tắc tính giá phía server**:
  - Khoảng hiệu lực dùng nửa mở `[validFrom, validTo)`: `(validFrom IS NULL OR validFrom <= atTime) AND (validTo IS NULL OR atTime < validTo)`. `atTime` là thời điểm UTC do **server** lấy khi tính quote/checkout; request `/pricing/quote` không nhận `atTime` từ client. Response trả `atTime` để giải thích giá vừa tính. Nếu sau này có rule theo ngày/khung giờ chiếu, điều kiện đó dùng giờ Asia/Ho_Chi_Minh của `showtimes.start_at`, tách khỏi thời điểm hiệu lực phiên bản bảng giá.
  - Thứ tự ưu tiên chọn `pricing_rules` (`status = ACTIVE`, còn hiệu lực tại `atTime`):
    1. Độ đặc hiệu phạm vi: `CINEMA` (3) > `CLUSTER` (2) > `GLOBAL` (1).
    2. Độ đặc hiệu định dạng: `format === showtimeFormat` (2) > `format === null` (1).
    3. `priority` giảm dần, rồi `createdAt` mới nhất, cuối cùng `id` tăng dần để phá hòa tất định. TV2 phải trả `ruleId` đã chọn cho TV4 lưu/kiểm tra snapshot.
  - Quote public chỉ là giá tham khảo. TV4 tính lại giá trên server khi checkout, so với tổng đã được khách chấp nhận; nếu khác thì trả `409 PRICE_CHANGED` cùng tổng mới để UI xác nhận lại **trước** khi tạo booking/payment. Booking đã tạo giữ nguyên snapshot VND integer; TV5 dùng đúng `amountVnd` từ Core. Các trường và mã lỗi checkout cần TV2/TV4 duyệt trong contract trước khi code.
  - Nếu `seatTypeCodes` được truyền trong `/pricing/quote`, chỉ tra cứu các loại ghế đó (mặc định `["NORMAL", "VIP", "COUPLE"]`). Nếu bất kỳ loại ghế yêu cầu nào không có rule hiệu lực → `422 PRICING_RULE_NOT_FOUND`.
  - Với ghế `COUPLE`: rule lưu `priceVnd` là giá **cả cặp** (`groupPriceVnd`). Trong `/pricing/quote`, `priceVnd` là giá tham chiếu `Math.floor(groupPriceVnd / 2)`. Khi phân bổ từng ghế cho `booking_seats.price_vnd` của TV4 theo thứ tự tất định `(displayOrder ASC, seatNumber ASC, id ASC)`:
    - `base = Math.floor(groupPriceVnd / 2)`
    - `remainder = groupPriceVnd % 2` (0 hoặc 1)
    - Ghế đầu tiên trong cặp nhận `base + remainder`, ghế thứ hai nhận `base`. Tổng 2 ghế luôn bằng `groupPriceVnd`.
  - **Các ca contract test trước khi Accepted:** (1) rule hiệu lực trả giá và `ruleId` đúng; (2) giá đổi giữa quote và checkout → `409 PRICE_CHANGED`, chưa tạo payment; (3) `validTo == atTime` hoặc không còn rule → `PRICING_RULE_NOT_FOUND`; (4) hai rule cùng scope/format/priority/createdAt → chọn `id` tăng dần; (5) cặp giá lẻ 220001 VND → hai snapshot 110001 + 110000, tổng vẫn 220001. TV2 và TV4 cùng xác nhận fixture/mong đợi.
  - **M03 · TV1 đã chốt, TV2/TV4/TV5 chờ xác nhận contract:** Giá từng thành phần/quote có thể bằng 0. Quote không quyết định đơn được thanh toán. TV4 kiểm tổng server dương trước khi tạo booking và gọi Payment, tổng 0 trả `422 CHECKOUT_TOTAL_ZERO` tại checkout. TV2/TV4/TV5 review [fixture M03](examples/merge-readiness-examples.json) trước khi nối luồng.
- **Combo bắp nước**:
  - `items` trong `POST/PATCH` combo không được trùng `itemName` (không phân biệt hoa/thường sau trim → `422 VALIDATION_ERROR`).

## 4. Danh mục mã lỗi chuẩn hóa

| HTTP | `error.code`             | Khi dùng                                                                                          |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`        | JSON lỗi cú pháp, UUID/query param sai, `pageSize > 100`.                                         |
| 401  | `UNAUTHENTICATED`        | Thiếu hoặc JWT không hợp lệ/hết hạn.                                                              |
| 403  | `FORBIDDEN`              | Đã xác thực nhưng không phải role được phép.                                                      |
| 404  | `RESOURCE_NOT_FOUND`     | Không tìm thấy hoặc tài nguyên nằm ngoài cluster scope của manager.                               |
| 409  | `CLUSTER_CODE_CONFLICT`  | Trùng mã cụm rạp.                                                                                 |
| 409  | `CLUSTER_IN_USE`         | Không thể vô hiệu hóa cụm rạp khi còn suất chiếu hoạt động/chờ mở bán.                            |
| 409  | `CINEMA_NAME_CONFLICT`   | Trùng tên rạp trong cùng cụm.                                                                     |
| 409  | `CINEMA_IN_USE`          | Không thể vô hiệu hóa hoặc chuyển cụm rạp khi còn suất chiếu hoạt động/chờ mở bán.                |
| 409  | `ROOM_NAME_CONFLICT`     | Trùng tên phòng trong cùng rạp.                                                                   |
| 409  | `ROOM_IN_USE`            | Không thể xóa/vô hiệu hóa phòng đang có suất chiếu hoạt động.                                     |
| 409  | `SEAT_CODE_CONFLICT`     | Trùng mã ghế hoặc tọa độ trong cùng phòng.                                                        |
| 409  | `SEAT_IN_USE`            | Thay đổi ghế/layout vướng suất chưa kết thúc hoặc xóa ghế có dữ liệu `showtime_seats` tham chiếu. |
| 409  | `COMBO_NAME_CONFLICT`    | Trùng tên combo.                                                                                  |
| 422  | `VALIDATION_ERROR`       | Dữ liệu body không thỏa Zod schema (giá âm, rỗng, `validTo <= validFrom`,...).                    |
| 422  | `REFERENCE_INVALID`      | `clusterId` / `cinemaId` / `seatTypeCode` không tồn tại.                                          |
| 422  | `INVALID_COUPLE_GROUP`   | Ghế đôi không đủ đúng 2 ghế cùng hàng/trạng thái hoặc ghế đơn gán `seatGroupId`.                  |
| 422  | `PRICING_RULE_NOT_FOUND` | Không tìm thấy quy tắc giá hiệu lực cho tổ hợp phòng/định dạng/loại ghế.                          |
| 429  | `RATE_LIMITED`           | Vượt giới hạn request.                                                                            |
| 500  | `INTERNAL_ERROR`         | Lỗi hệ thống nội bộ.                                                                              |
| 503  | `DEPENDENCY_UNAVAILABLE` | Dịch vụ phụ thuộc tạm thời gián đoạn.                                                             |
