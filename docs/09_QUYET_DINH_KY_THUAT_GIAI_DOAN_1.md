# Quyết định kỹ thuật Giai đoạn 1 – Cinebook

> **Trạng thái: ĐÃ CHỐT theo xác nhận của TV1 (người điều phối), ngày 29/11/2026.** TV1 thông báo cho TV2–TV5 và ghi nhận phản hồi trong PR/biên bản; mọi thay đổi sau đó phải có ADR/PR và owner liên quan review. Đây là quyết định kiến trúc chung, chưa thay thế ERD, user stories, OpenAPI contract và mock data cần viết ở Giai đoạn 1.

Các quyết định dưới đây dùng để 5 người code song song trong 160 giờ và đáp ứng yêu cầu gốc. Ưu tiên luồng bắt buộc trước tính năng mở rộng.

## 1. Quyết định đã chốt

| Chủ đề | Quyết định áp dụng | Lý do / owner liên quan |
|---|---|---|
| Ngôn ngữ | **JavaScript ES2023 + JSX**, ES Modules ở Node. Không trộn TypeScript vào giữa kỳ. | Khớp lựa chọn mặc định trong đề và giảm chi phí cấu hình; TV1 tạo cấu hình chung. |
| Stack và dependency | Dùng các công nghệ đã liệt kê ở `00`/`06`; dùng **npm workspaces** và một `package-lock.json` ở root; cài đặt trong CI bằng `npm ci`. Chỉ nâng version qua PR được review. | Tránh khác môi trường; TV1 quản lý root config, mỗi owner khai báo dependency module mình. |
| Dữ liệu ID | **UUID** cho entity được trao đổi giữa service/API; UUID do server tạo. Mã đặt chỗ/QR là mã riêng, ngẫu nhiên và khó đoán; UUID không thay thế kiểm tra quyền. | Thuận tiện cho contract liên service; owner bảng dùng cùng loại ở Core, TV4 chịu trách nhiệm mã tra cứu/vé. |
| Cụm rạp và rạp | Có hai cấp: `cinema_clusters` chứa nhiều `cinemas`; `rooms` thuộc `cinemas`. Staff/manager được gán vào **cluster** qua `user_cluster_assignments.cluster_id`; quyền trên cinema kế thừa từ cluster. | Khớp vai trò trong đề; TV1 tạo FK sau migration `cinema_clusters` của TV2. |
| DB và ownership | Một Core PostgreSQL do Core Service sở hữu; Payment và Notification mỗi service có DB riêng. Không truy cập DB service khác. | Đúng SOA yêu cầu; TV5 cung cấp API nội bộ cho payment/notification. |
| Thời gian | Lưu `timestamptz`/UTC; API trả ISO-8601 với `Z`; UI format `Asia/Ho_Chi_Minh`. Ngày chiếu là ngày tại giờ Việt Nam. | Tránh lệch giờ khi lọc lịch chiếu và giữ ghế; TV3/TV4 chốt test biên ngày. |
| API | Prefix public `/api/v1`; internal API tách `/internal`; JSON camelCase; DB snake_case. Dùng envelope `data`/`meta` và lỗi `error.code/message/details/requestId` như mục 5.2 trong `06`. | Tái dùng đề xuất đã có; provider cập nhật OpenAPI, consumer dùng contract/mocks. |
| Validation và OpenAPI | Zod ở biên request; **sinh OpenAPI 3.1 tự động từ schema** bằng công cụ của đề, kiểm tra bản sinh trong CI. DTO response và lỗi phải được mô tả, không chỉ request. | Đáp ứng yêu cầu gốc về tự động cập nhật tài liệu; TV1 tích hợp, owner module duy trì schema. |
| Phân trang/lỗi | Query `page`, `pageSize` (mặc định 20, tối đa 100), `sort` allowlist. Giữ mã lỗi trong bảng mục 5.3 của `06`; dùng `409` cho ghế/status conflict. | Thống nhất API client và UI; TV1 tạo helper, các module áp dụng. |
| Roles/scope | Giữ role `guest`, `customer`, `staff`, `manager`, `admin`. Staff/manager có assignment theo cluster; admin toàn hệ thống. Mọi scope check ở server; UI guard chỉ hỗ trợ điều hướng. | Khớp yêu cầu gốc; TV1 sở hữu middleware và bảng assignment, các module khai báo permission cần dùng. |
| Auth | Access JWT ký **EdDSA/Ed25519**, kiểm tra chữ ký, `iss`, `aud`, `exp` và algorithm allowlist; 15 phút, chỉ giữ trong memory. Refresh token opaque, lưu hash, cookie HttpOnly + Secure + SameSite=Strict + Path giới hạn, rotate/reuse detection. Khóa ký lấy từ env/secret mount; nếu local HTTP cần ngoại lệ `Secure`, chỉ cho phép ở development và production phải bật. | TV1 chịu trách nhiệm quản lý khóa, policy và test. Token **service-to-service** dùng cặp khóa Ed25519 riêng, không tái dùng khóa JWT người dùng. |
| Trạng thái ghế | TV2 chỉ lưu ghế vật lý/active; TV4 sở hữu trạng thái theo suất. `HELD` có `expiresAt`; sau TTL server coi ghế hết hold bằng thao tác nguyên tử. Unique `(showtimeId, seatId)`. | Một ghế có thể trống ở suất này và đã đặt ở suất khác; TV2/TV4 cùng chốt DTO ghế. |
| TTL giữ ghế | **7 phút**, tính từ lúc Core xác nhận hold; mỗi lần retry cùng idempotency key không tự gia hạn. Hết giờ phải lấy giá/availability mới trước khi checkout. | TV4 sở hữu và cần test hết hạn/race. |
| Ghế đôi | MVP coi cặp ghế đôi là **một nhóm bán được**: người dùng chọn cả cặp, giá hiển thị là giá của một nhóm; cả hai seat IDs được hold/book atomically. Không cho chọn nửa cặp. | Giữ layout ghế vật lý rõ và tránh bán một nửa; TV2 mô hình group, TV4 thực thi atomic selection. |
| Giá | Server tính lại từ showtime + pricing rule + seat type + combo; API trả breakdown. Booking lưu snapshot đơn giá, tên/mã ghế/combo và tổng VND integer. Không cho client gửi giá có thẩm quyền. | Tránh sai giá khi bảng giá đổi; TV2 cung cấp pricing lookup, TV4 lưu snapshot. |
| Booking/payment | Core tạo hold + booking `PENDING_PAYMENT`, commit rồi mới gọi Payment. Payment có idempotency key theo booking/payment attempt. Payment thành công chỉ được công nhận qua event server đã xác thực hoặc API đối soát; browser redirect không xác nhận. Nếu tiền đã thu nhưng callback tới sau khi hold hết hạn, Core **không cấp vé**, TV5 hoàn tiền giả lập toàn phần theo idempotency key và lưu dấu đối soát. | Tránh giữ transaction qua network, thanh toán hai lần và vé không có ghế; TV4/TV5 sở hữu hai phía và contract chung. |
| State MVP | Booking: `PENDING_PAYMENT → CONFIRMED` hoặc `PAYMENT_FAILED/EXPIRED`; từ `CONFIRMED → CANCELLED` theo policy. Ticket: `VALID → CHECKED_IN` hoặc `CANCELLED`. Payment: `PENDING → SUCCEEDED/FAILED`; từ `SUCCEEDED → REFUNDED` khi hoàn tiền thành công. Mọi chuyển trạng thái có điều kiện/idempotency và ghi event/audit. | TV4/TV5 viết bảng chuyển trạng thái chi tiết trong contract trước code. |
| Webhook/idempotency | Event có `eventId`, `occurredAt`, `bookingReference`, `paymentId`, `status`, `amountVnd`; ký raw body HMAC + timestamp; unique event ID; xử lý event lặp đúng một lần. Core đối soát amount và booking trước khi xác nhận. | Đáp ứng bảo mật/replay protection; TV5 ký/gửi, TV4 xác minh/áp dụng. Chốt schema chính thức trong contract. |
| Bảo mật liên service | Core → Payment tạo/tra payment dùng API key; Core → Notification gửi/tra email và Core → Payment lấy payment facts dùng service token Ed25519 (`aud`, `scope`, hạn 60 giây); Payment → Core webhook dùng HMAC trên raw body + timestamp + event ID. Mỗi chiều gọi có timeout, retry hữu hạn và request ID. Không dùng access JWT người dùng làm service credential; mỗi môi trường dùng khóa riêng. | Đề gốc yêu cầu cả API key, HMAC và token dịch vụ; TV1/TV4/TV5 lập bảng endpoint–credential chi tiết trong contract. |
| Hủy/refund MVP | Cho hủy khi còn **ít nhất 2 tiếng** trước giờ chiếu; booking đã thanh toán được hoàn tiền giả lập toàn phần. Nếu refund lỗi, booking còn `CONFIRMED`, ghế/vé chưa được giải phóng; retry phải idempotent. Chỉ chuyển `CANCELLED`, hủy vé và mở lại ghế sau khi Payment xác nhận refund thành công. Sau cutoff không cho hủy. | Đề gốc yêu cầu hủy theo chính sách nhưng không cho cutoff/refund cụ thể; TV4/TV5 ghi policy, transition table và test. |
| Guest tra cứu/hủy | Booking code ngẫu nhiên, khó đoán và có rate limit; tra cứu bằng mã chỉ trả DTO che PII. Khi hủy cần **booking code và email đã dùng đặt vé**, có rate limit và trả thông báo không làm lộ tài khoản/tài nguyên. | Đáp ứng tra cứu bằng mã đặt chỗ và chống IDOR; TV4/TV1 viết contract/UX cụ thể. |
| Notification | Chỉ gửi email xác nhận/QR sau `CONFIRMED`; email lỗi không rollback booking/ticket, retry notification theo idempotency và ghi trạng thái gửi. QR chứa token khó đoán, không chứa PII. | Không để lỗi SMTP làm mất đơn đã trả tiền; TV5 gửi, TV4 phát dữ liệu ticket an toàn. |
| Reports | Doanh thu thuần = **tổng các khoản thu thành công trừ tổng các khoản hoàn tiền thành công** từ payment facts; không chỉ lọc trạng thái hiện tại `SUCCEEDED`, vì giao dịch có thể đổi thành `REFUNDED`. Vé bán = vé đã xác nhận trừ vé hủy; occupancy theo suất = ghế đã xác nhận / ghế có thể bán, loại ghế inactive/blocked khỏi mẫu số và tránh chia cho 0. Core lọc phim/rạp/thời gian bằng Core DB rồi lấy payment facts **theo batch `bookingReference`** qua Payment API; Payment không tự lọc theo phim/rạp. | TV5 thực hiện ghép dữ liệu qua API, báo trạng thái dữ liệu tạm thời chưa đối soát; không đọc chéo DB. |
| Hủy suất chiếu | Hủy suất đã có booking hoặc refund hàng loạt ngoài MVP. TV3 không hard-delete suất đã tham chiếu. | Tránh mở rộng phạm vi bắt buộc; vẫn bảo vệ dữ liệu lịch sử khi có chức năng này. |
| Front-end state | TanStack Query = server state; URL = filter có thể chia sẻ; Context + `useReducer` = draft booking; local state = tương tác component. Draft không phải nguồn đúng của ghế/giá. | Đáp ứng yêu cầu Flux và tránh lạm dụng Context; theo file `08`. |
| Routes/UI ownership | TV1 sở hữu app shell/root route/shared tokens/API client; mỗi feature export route/component riêng qua public entry. Chọn token tối thiểu trước khi làm màn hình hàng loạt. | Hạn chế conflict file chung; TV1 tích hợp, feature owner giữ page/module. |
| Migration | Một migration chỉ do owner bảng tạo. Core migrations theo timestamp; FK tới bảng module khác chạy sau bảng đích. Migration đã merge không sửa. | Tránh conflict và chạy lỗi từ DB trống; TV1 điều phối thứ tự, owner tạo migration. |
| CI/DoD | Mỗi PR chạy toàn bộ test unit, API integration, component và E2E theo yêu cầu gốc (E2E trên Compose), lint/build web và 3 service, OpenAPI lint, `npm audit`, coverage report. Gate Core Service ≥ 60% và báo coverage tổng service; hỏi giảng viên cách diễn giải path gốc `services/api`. | TV1 phụ trách pipeline, mỗi owner sửa lỗi module mình. Có thể tối ưu cache/parallel CI mà không bỏ gate bắt buộc. |

### 1.1. Baseline MVP bổ sung ngày 11/12/2026

TV1 đã chốt phương án kỹ thuật dưới đây. Provider/consumer vẫn phải xác nhận schema, DTO, guard, fixture và giao thức khóa trên PR #7. Formal approval GitHub và kiểm chứng runtime là hai việc riêng.

| Phần | Quyết định |
| --- | --- |
| Nhân sự và email (M02) | Tự đăng ký, xác thực email, admin gán role/cluster. ACCOUNT_ACTIVATION ngoài MVP. Dùng contract email chung templateCode + payload cho VERIFY_EMAIL, PASSWORD_RESET và BOOKING_TICKETS_QR. Giữ ACK 202, idempotency, retry và credential đã mô tả. |
| Giá (M03) | VND nguyên. Thành phần giá có thể bằng 0, tổng do Core tính phải dương. Tổng 0 trả 422 CHECKOUT_TOTAL_ZERO, giữ hạn hold và dừng trước khi tạo booking/payment. Chọn rule ở giờ server theo scope → format → priority DESC → createdAt DESC → id ASC. Trả breakdown và ruleId cho từng dòng ghế, lưu snapshot. Tổng dương khác tổng khách xác nhận trả 409 PRICE_CHANGED với breakdown mới, chờ xác nhận rồi mới gọi Payment. |
| Booking vận hành (M04) | TV4 sở hữu. Manager chỉ xem theo cluster được gán. Admin xem toàn hệ thống và hủy qua state machine refund hiện có. Chỉ hủy khi còn ít nhất 2 giờ và chưa check-in. Chỉ mở ghế và hủy ticket khi refund thành công. |
| DB và ownership | Giữ 3 PostgreSQL DB tách biệt, UUID, DB snake_case, JSON camelCase, timestamptz/UTC và VND integer. ERD tổng là baseline. TV1 tạo user_cluster_assignments sau khi có cinema_clusters thật của TV2. Ràng buộc phòng–rạp kiểm ở service và FK ghép D-06, có UNIQUE đích từ TV2 trước migration TV3. |
| Showtime | Phòng có supportedFormats, format của suất phải nằm trong tập này và phòng thuộc đúng rạp. endAt = hết phim, occupiedUntilAt = endAt + 15 phút. Overlap dùng [startAt, occupiedUntilAt), cho phép bắt đầu đúng biên. Giữ enum draft/on_sale/started/completed. Sau mở bán không sửa phim, phòng, giờ hoặc format. Hủy suất đã có booking/refund hàng loạt ngoài MVP. |
| Khóa và ghế | Khi cần nhiều tài nguyên, khóa rooms → showtimes → showtime_seats (id ASC) → seat_holds → bookings → tickets. Bỏ qua lớp không liên quan, không quay ngược. Ghế vật lý ACTIVE/INACTIVE, ghế theo suất AVAILABLE/HELD/BOOKED/BLOCKED. Ghế đôi chọn cả cặp, hold/book nguyên tử, tính giá nhóm một lần. Hold 7 phút, replay cùng key không gia hạn. SeatMap polling 5 giây khi đang chọn ghế và tab hiển thị, refetch sau hold/release. |
| Payment/Notify | Giữ các invariant payment, webhook, idempotency, late payment, refund và notification ở mục 1 và contract TV4–TV5. Giữ API key, Ed25519 service token riêng và HMAC webhook. |
| Phạm vi sau đợt này | M06 thuộc Foundation PR: lỗi validation theo details[].issue, timeout tính cả lúc đọc body. M08 thuộc backlog Reports của TV5: facts batch theo bookingReference, occupancy dùng sức chứa có thể bán theo lịch sử từng suất. |

## 2. Các việc không cần chờ cả nhóm

- Mỗi owner có thể thiết kế bảng/module nội bộ trong ranh giới đã phân công, miễn không đổi ID, naming, ownership hoặc contract chung.
- Có thể dựng UI dùng mock, viết unit test nghiệp vụ thuần và dựng scaffold độc lập trước khi service phụ thuộc hoàn tất.
- Chi tiết màu/font có thể tinh chỉnh sau khi TV1 tạo token/mẫu đầu tiên; không chặn backend.
- Không cần triển khai WebSocket, thanh toán thật, Google login hoặc LLM trong MVP.

### Điểm giao cuối trước khi triển khai song song

- **TV2 → TV3/TV4:** Từ khi suất mở bán đến khi kết thúc, khóa thay đổi layout ảnh hưởng suất, gồm kích thước, mã/vị trí ghế, loại/cặp ghế và tập ghế có thể bán. TV2 khóa phòng rồi suất liên quan, dùng mã xung đột hiện có. Suất draft kiểm lại layout, phòng và format lúc publish.
- **TV3 → TV4:** Publish đọc lại phim công khai, phòng/rạp/format hợp lệ, giờ và overlap, layout và rule giá hiệu lực cho các loại ghế có thể bán. TV3 gọi logic TV4 khởi tạo tập ghế theo suất và ghi snapshot sức chứa trong cùng transaction. Publish lặp giữ nguyên snapshot. Giá được kiểm lại khi checkout.
- **TV4 → TV2/TV3/TV5:** Hold kiểm lại suất đang mở bán, chưa đến giờ, ghế thuộc tập đã publish và còn khả dụng. Checkout mới kiểm lại suất, chủ hold, TTL, quyền chiếm ghế và giá server trước khi ghi hoặc gọi Payment. Retry trả kết quả đã ghi theo idempotency contract. Giữ thứ tự khóa và protocol trong [quy tắc 06](06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md).
- **Phạm vi triển khai:** TV1 chốt các guard này. Cặp provider/consumer xác nhận cách dùng contract trước khi nối thật. Ownership 37 bảng, chính sách DBA/AI, M08, DB-PERF-01 và Auth theo baseline và backlog hiện có.

### Database Design Baseline v1

TV1 chọn [Database Design Baseline v1](database/system-erd-and-order.md): Core 30 bảng, Payment 4 bảng và Notification 3 bảng. Owner triển khai các migration độc lập theo thứ tự Core C01–C16, Payment P01–P03 và Notification N01–N03. Các thay đổi schema liên module cần PR cập nhật ERD, contract ảnh hưởng và migration. Mọi owner xác nhận khóa đích, enum và dữ liệu bàn giao. TV1 theo dõi formal approval, migration thực tế và kiểm chứng PostgreSQL riêng.

- TV3 chốt `showtimes.sellable_seat_count` khi publish trong transaction room → showtime. Giá trị dùng cho occupancy lịch sử. TV5 lấy facts thu/hoàn từ `captured_at` và `refunded_at` theo batch bookingReference.
- Chỉ tạo index cần cho PK, unique và cơ chế chống xung đột. Tối ưu truy vấn là [DB-PERF-01](implementation-backlog.md#database-performance-optimization-db-perf-01), sau khi có repository và dữ liệu kiểm thử.

### Quản trị database và quyền AI

TV1 quản lý PostgreSQL role, ownership, ACL và migration shared. Module owner viết migration và test local. Runtime, migrator, DBA và developer dùng danh tính riêng. Direct DML của dev chỉ áp dụng theo matrix shared dev, các thao tác đổi trạng thái nghiệp vụ đi qua API. AI chạy SQL trên local/CI cách ly và dùng API/tool được cấp ở shared hoặc production. [Chính sách, ma trận 37 bảng và test plan](database/database-governance-and-security.md) đã được đưa vào thiết kế PR #7 để owner review. Foundation PR triển khai và kiểm chứng PostgreSQL trước khi cấp shared credentials.

## 3. Kickoff và đầu ra Giai đoạn 1

Quyết định kiến trúc đã được TV1 chốt. Giai đoạn 1 chỉ kết thúc khi các đầu ra bên dưới được viết và owner/consumer liên quan review; bảng quyết định này chưa phải API contract hoặc ERD.

| Đầu ra cần có | Mức tối thiểu để bắt đầu code phụ thuộc | Người chuẩn bị/review |
|---|---|---|
| User stories/use cases | Ít nhất 5 luồng mục 2.2 của đề, actor, tiền điều kiện, luồng chính/lỗi, tiêu chí nghiệm thu; bao gồm guest, customer, staff, manager, admin. | Mỗi TV viết phần mình; TV1 tổng hợp, cả nhóm review. |
| ERD tổng | Sơ đồ bảng Core/Payment/Notification, PK/FK, owner, quan hệ cluster–cinema–room–seat–showtime–booking; đánh dấu liên kết API giữa DB khác service, không vẽ FK xuyên DB. | TV1 tổng hợp từ TV2–TV5, mỗi owner xác nhận bảng mình. |
| Kiến trúc SOA | Sơ đồ SPA → Core/Payment/Notification, 3 DB, chiều gọi REST/webhook, auth liên service, health và Mailpit. | TV1 + TV5, TV4 review luồng payment. |
| API contracts | OpenAPI/schema hoặc bản contract chuẩn cho endpoint phụ thuộc; request/response/error, auth/scope, enum/state, pagination, timeout/idempotency. Bắt buộc có cặp TV1↔TV5 auth email, TV2↔TV3 room, TV2/TV3↔TV4 ghế/giá/suất, TV4↔TV5 payment/notification và reports. | Provider viết, consumer xác nhận; TV1 theo dõi danh sách còn mở. |
| Mock data | Ít nhất một ví dụ JSON thành công và một ví dụ lỗi cho mỗi contract phụ thuộc; seed demo phác thảo gồm rạp/phòng/ghế/phim/suất/giá/combo và các vai trò. | Provider cung cấp, consumer dùng cùng ví dụ để mock UI/test. |
| Repo convention | Cấu trúc, package manager/lockfile, scripts lint/format/test/build, branch/PR, owner root files/shared UI; một PR mẫu hoặc skeleton đã review. | TV1 chuẩn bị, cả nhóm xác nhận. |

Chỉ sau khi các contract của một cặp module được hai owner duyệt, cặp đó mới code tích hợp song song. Module độc lập vẫn có thể bắt đầu trong lúc nhóm hoàn thiện các contract khác.

### Buổi thông báo và phân việc 45–60 phút

1. TV1 thông báo quyết định đã chốt và thu nhận vấn đề triển khai cụ thể từ TV2–TV5.
2. Mỗi TV nhận phần user stories, bảng/ERD và contract do mình sở hữu; consumer xác nhận ví dụ JSON và trạng thái.
3. TV1 tổng hợp ERD, sơ đồ kiến trúc, scripts và PR mẫu; TV4/TV5 cùng viết state transition, idempotency và timeout/retry.
4. Nhóm ghi người phụ trách, hạn review và câu hỏi cần gửi giảng viên; mọi thay đổi quyết định sau buổi này đi qua ADR/PR.

## 4. Việc còn phải làm thủ công

| Việc | Ai thực hiện | Vì sao vẫn cần làm |
|---|---|---|
| Gửi quyết định này cho TV2–TV5 và ghi nhận phản hồi | TV1 | Để các owner biết cùng một contract nền và nêu xung đột thực tế trước khi code. |
| Viết user stories/use cases và tiêu chí nghiệm thu | Mỗi TV phần mình; TV1 tổng hợp | Quyết định kỹ thuật không thay mô tả luồng và trường hợp lỗi của người dùng. |
| Vẽ ERD tổng, PK/FK, thứ tự migration và sơ đồ 3 service/3 DB | Mỗi owner bảng; TV1 tổng hợp | Đã có Database Design Baseline v1 do TV1 chọn, owner review còn chờ. |
| Viết API/OpenAPI contract và mock JSON có success/error cho từng điểm giao | Provider viết, consumer xác nhận; TV1 theo dõi | Các field, enum, permission, trạng thái và ví dụ cụ thể vẫn cần chốt ở mức endpoint. |
| Lập bảng chuyển trạng thái booking/payment/ticket, event schema và credential theo endpoint | TV4 + TV5, TV1 review | Quy tắc ở mục 1 chưa đủ để triển khai race, retry và callback trễ an toàn. |
| Tạo repo, npm workspace/lockfile, cấu hình lint/format, CI, Compose, env example, migration/seed và PR mẫu | TV1 điều phối, TV5 góp Payment/Notification | Các lựa chọn đã chốt nhưng chưa có file chạy thật; Giai đoạn 2 triển khai skeleton. |
| Chọn token hình ảnh cụ thể trong UI context | TV1 cùng các owner UI | File `08` mới quy định cách dùng token, chưa chọn màu/font/breakpoint cụ thể. |
| Hỏi giảng viên cách áp dụng coverage `services/api` ≥ 60% cho monorepo | TV1 | Path trong đề gốc khác cấu trúc repo; trong lúc chờ giữ gate Core ≥ 60%. |

Khi các đầu ra Giai đoạn 1 được review, cập nhật API contract trong `docs/api-contracts/`, ADR cho thay đổi kiến trúc và checklist mục 16 của `06`. Không đánh dấu Giai đoạn 1 hoàn thành chỉ vì quyết định kiến trúc đã được chốt.

**Bản thiết kế TV1 để review:** [Auth/User/RBAC contract](api-contracts/tv1-auth-api.md), [permission/API registry](api-contracts/endpoint-registry.md), [ERD tổng và migration/seed order](database/system-erd-and-order.md), [điểm cắm UI](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md) và [Definition of Ready](architecture/tv1-readiness.md). ERD theo Database Design Baseline v1 do TV1 chọn. Contract và các điểm giao vẫn chờ owner/consumer review và formal approval.
