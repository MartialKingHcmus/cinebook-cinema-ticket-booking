# TV1 – Technical alignment và điều kiện phát triển song song

**Trạng thái:** TV1 đã chốt baseline MVP ngày 11/12/2026. Provider/consumer review, formal approval GitHub và kiểm chứng runtime được theo dõi riêng. **Nguồn ưu tiên:** yêu cầu gốc `00`, quyết định `09`, quy tắc `06`; các contract/ERD Draft vẫn cần provider và consumer duyệt. **Owner tổng hợp:** TV1 Võ Minh Khoa. Không đánh dấu task Done chỉ vì có tài liệu này.

**Database Design Baseline v1:** [ERD và thứ tự migration](../database/system-erd-and-order.md) đã được TV1 chọn cho cả ba DB. TV1/TV2/TV3/TV4 có thể soạn phần Core theo bậc đã công bố. TV5 có thể soạn Payment và Notification độc lập. Owner review/FK integration, formal approval và kiểm chứng up/down/up trên PostgreSQL còn chờ. Index phục vụ tối ưu theo DB-PERF-01.

## 1. Hiện trạng và phụ thuộc

| Mảng                                            | Trạng thái   | Bằng chứng / thiếu gì                                                                                                                   | Owner                           |
| ----------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Yêu cầu, phân công, quy tắc                     | PARTIAL      | `00`–`10`, backlog có độ phủ; chưa có review xác nhận từng contract                                                                     | TV1 + cả nhóm                   |
| Monorepo, SPA, 3 Express skeleton               | PARTIAL      | `package.json`, `apps/web`, `services/*`; health/readiness có code nhưng cần smoke từ DB trống                                          | TV1                             |
| SOA, 3 DB, Compose, Mailpit                     | NEEDS REVIEW | Sơ đồ/ranh giới đã có; Compose smoke và migration/seed thực tế là cổng Giai đoạn 2                                                      | TV1 + TV5                       |
| ERD tổng và migration order                     | NEEDS REVIEW | `database/system-erd-and-order.md` đã ghép 3 DB và thứ tự; TV2–TV5 chưa duyệt FK/Payment/Notification schema                            | TV1 tổng hợp; từng owner viết   |
| Auth contract, permission matrix, cluster scope | NEEDS REVIEW | TV1 chọn self-register→verify→admin gán role/cluster; TV5 và consumer còn duyệt email/role/scope                                        | TV1; TV2/TV4/TV5 review         |
| API registry, Zod/OpenAPI production            | PARTIAL      | Registry 87 dòng phương thức/path, Draft TV1–TV3 và bổ sung TV4/TV5; TV4/TV5 cần chốt schema/mock ở boundary; OpenAPI runtime thuộc GĐ3 | TV1 registry; provider từng API |
| Booking/Payment/Notification transition         | NEEDS REVIEW | Bảng chuyển trạng thái Draft đã có; TV4/TV5 chưa duyệt chéo; contract test thuộc GĐ3                                                    | TV4 + TV5; TV1 điều phối        |
| Front-end route, token, client, state           | NEEDS REVIEW | `08 §7` đề xuất route/client/AuthProvider/query keys dựa trên token code hiện có; runtime vẫn chỉ là skeleton                           | TV1 + owner UI                  |
| CI, PR/release, docs site                       | PARTIAL      | Workflow có trigger PR và Compose; PR #3–#6 hiện 0 Approve/0 check run; required checks chưa đọc được                                   | TV1                             |
| Test/deploy/minh chứng                          | MISSING      | Test health đơn vị có; chưa có E2E topology, cloud URL, PDF/video                                                                       | Mỗi TV + TV1 tích hợp           |

### Cổng Giai đoạn 1 (Definition of Ready)

| Điều kiện Giai đoạn 1                     | Trạng thái          | Bằng chứng cần để đóng                                                                                      |
| ----------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------- |
| 5 luồng chính, actor và owner rõ          | NEEDS REVIEW        | TV1 cùng owner đối chiếu use case/tiêu chí nghiệm thu với `00`; xác nhận không có bảng hoặc API vô chủ.     |
| Quyết định nền và quy ước repo            | COMPLETE (thiết kế) | `09` đã chốt; `06` quy định branch, shared file, envelope và format. Chỉ đổi qua ADR/PR.                    |
| ERD tổng, 3 DB, owner và thứ tự migration | NEEDS REVIEW        | Mỗi owner xác nhận bảng, PK/FK, ranh giới DB và thứ tự trong `system-erd-and-order.md`; TV5 chốt bảng mình. |
| Contract, mock ở các cặp phụ thuộc        | NEEDS REVIEW        | Provider và consumer duyệt DTO, enum, auth/scope, lỗi, ví dụ success/error; TV4–TV5 duyệt transition.       |
| SOA và điểm cắm frontend                  | NEEDS REVIEW        | TV1/TV5 xác nhận chiều gọi/credential; owner UI xác nhận route/export/client trong `08`.                    |

**Không phải cổng Giai đoạn 1:** Docker/Compose smoke, migration và seed chạy thật, Auth middleware/runtime, OpenAPI sinh từ Zod runtime, contract/E2E test, cloud URL. Đây là việc Giai đoạn 2–5. Giai đoạn 1 chỉ đóng sau khi các mục `NEEDS REVIEW` ở trên có xác nhận bằng PR/biên bản; không chờ mọi tính năng được code.

**Kết luận:** Giai đoạn 1 chưa đóng. TV2 có thể code CRUD rạp/phòng/ghế/combo độc lập; TV3 có thể code movie/genre độc lập; TV4 có thể code giữ ghế cục bộ theo Draft và mock nhưng chưa nối checkout/payment; TV5 có thể code mock payment/notification độc lập. Các điểm nối nêu trên phải duyệt contract trước khi tích hợp. Mock chỉ giúp xây UI/test, không là quyền tự chọn field hoặc status.

## 2. Sổ quyết định còn cần review

Các dòng dưới đây giữ mã gốc để đối chiếu. Các mục đã có quyết định TV1 theo 09 §1.1 tiếp tục chờ review contract; phần còn mở xem §9. Mã giữ nguyên từ tài liệu owner; cột file dùng tên ngắn `TV2-UC`, `TV3-UC`, `TV3-ERD`, `TV3-API` tương ứng các file trong `requirements/`, `database/`, `api-contracts/`. `09` và `06` là nguồn cho UUID, UTC, quyền và quy trình; các chi tiết nghiệp vụ mới vẫn cần review.

| ID       | Vấn đề → phương án đề xuất và lý do                                                                                       | Owner / consumer | File ảnh hưởng                | Review           |
| -------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------- | ---------------- |
| O-TV2-01 | Phòng hỗ trợ nhiều định dạng → `supported_formats`, kiểm khi publish; tránh suy từ một `screen_type`.                     | TV2 / TV3        | TV2-UC, TV2 ERD/API, TV3 API  | Chờ TV2–TV3      |
| O-TV2-02 | Layout có suất tương lai → không xóa ghế tham chiếu; inactive hoặc thêm ghế, version layout; giữ lịch sử.                 | TV2 / TV3, TV4   | TV2-UC/ERD/API, TV4 ERD       | Chờ TV2–TV4      |
| O-TV2-03 | Ghế đôi và điều kiện giá → giá cả cặp, chia phần dư ghế đầu; publish cần ghế active và rule; tránh lệch tổng.             | TV2 / TV3, TV4   | TV2-UC/API, TV4 API           | Chờ TV2–TV4      |
| O-TV2-04 | Quyền cấu hình → admin sửa, manager xem trong scope; theo `09`.                                                           | TV1, TV2 / UI    | TV2-UC/API, permission matrix | Chờ TV1–TV2      |
| O-01     | Field/genre/movie/room hợp lệ → Zod strict, ít nhất một genre khi public; khóa dữ liệu sai sớm.                           | TV3 / TV1, TV2   | TV3-UC/ERD/API                | Chờ review       |
| O-02     | Showtime lifecycle → tạo draft, publish có guard, public mặc định on_sale, có thể đọc started/completed; tránh tự mở bán. | TV3 / TV4        | TV3-UC/ERD/API                | Chờ review       |
| O-03     | End và buffer → `end_at` hết phim, `occupied_until_at` hết buffer nửa mở; buffer 15 phút đã được TV1 chốt.                | TV3 / TV2, TV4   | TV3-UC/ERD/API                | Chờ review       |
| O-04     | Archive/delete → ẩn phim có tham chiếu, RESTRICT lịch sử; không cascade booking.                                          | TV3 / TV4        | TV3-UC/ERD/API                | Chờ review       |
| O-05     | Lọc ngày/giờ → ngày Việt Nam, khoảng nửa mở, URL là nguồn filter; tránh lệch biên.                                        | TV3 / TV1, TV4   | TV3-UC/API, 08                | Chờ review       |
| O-06     | Search/suggest → literal không dấu/không phân biệt hoa thường, limit cố định; MVP đơn giản.                               | TV3 / TV1        | TV3-UC/API                    | Chờ review       |
| O-07     | Started/completed → job server idempotent theo đồng hồ DB; không phụ thuộc UI.                                            | TV3 / TV4, TV5   | TV3-UC/ERD/API                | Chờ review       |
| O-08     | DTO showtime TV4 → `startAt/endAt` UTC và status on_sale; guard lại tại hold.                                             | TV3 / TV4        | TV3-UC/API, TV4 API           | Chờ review       |
| O-09     | Sửa suất đã có hold/booking → khóa movie/room/cinema/time/format từ on_sale; giữ snapshot vé.                             | TV3 / TV4, TV5   | TV3-UC/ERD/API, TV4 API       | Chờ review       |
| O-10     | Hủy suất có booking → ngoài MVP, cần compensation riêng; không tự xóa/refund.                                             | TV3 / TV4, TV5   | TV3-UC/ERD/API                | Chờ scope review |
| D-01     | Quan hệ movie–genre N–N → PK ghép; ràng buộc ít nhất một genre ở service.                                                 | TV3 / TV1        | TV3-ERD/API                   | Chờ review       |
| D-02     | Type/null/default → `uuid`, UTC, CHECK enum; field còn chờ schema Zod.                                                    | TV3 / TV1, TV4   | TV3-ERD/API                   | Chờ review       |
| D-03     | State/occupancy → không default on_sale; theo O-02.                                                                       | TV3 / TV4        | TV3-ERD/API                   | Chờ review       |
| D-04     | Buffer snapshot → lưu `occupied_until_at`, `end_at` tách biệt; theo O-03.                                                 | TV3 / TV2, TV4   | TV3-ERD/API                   | Chờ review       |
| D-05     | `created_by` → FK user RESTRICT, seed admin trước; giữ audit.                                                             | TV3 / TV1        | TV3-ERD, migration order      | Chờ review       |
| D-06     | Room/cinema FK ghép → TV2 thêm unique đích trước; DB chặn sai rạp.                                                        | TV2, TV3 / TV4   | TV2/TV3 ERD                   | Chờ review       |
| D-07     | Delete FK RESTRICT → giữ lịch sử vé/đơn.                                                                                  | TV3 / TV4        | TV3-ERD                       | Chờ review       |
| D-08     | Mutation cạnh tranh → room, showtime, ghế theo ID, hold, booking, ticket; theo 06 §6.3.                                   | TV3 / TV4        | TV3-ERD/API, TV4 ERD          | Chờ review       |
| D-09     | Chống lịch chồng → GiST EXCLUDE + `btree_gist`; kiểm hỗ trợ trong PG 17.                                                  | TV3 / TV1, TV2   | TV3-ERD, migration            | Chờ review       |
| D-10     | Index/search → chỉ thêm index theo query thật, đo EXPLAIN; tránh dư index.                                                | TV3 / TV1, TV5   | TV3-ERD/API                   | Chờ review       |
| P-01     | Status public/admin → theo O-02, chốt Zod enum.                                                                           | TV3 / TV1, TV4   | TV3-API/ERD                   | Chờ review       |
| P-02     | DTO phim/genre → strict field, nullability và giới hạn rõ; không lấy mock làm schema.                                     | TV3 / TV1, TV4   | TV3-API                       | Chờ review       |
| P-03     | Filter/sort → timezone Việt Nam, tie-breaker ID và cap page; ổn định phân trang.                                          | TV3 / TV1, TV4   | TV3-API/UC                    | Chờ review       |
| P-04     | Publish → server tính end/buffer, kiểm room/format/giá; theo O-03.                                                        | TV3 / TV2, TV4   | TV3-API/ERD                   | Chờ review       |
| P-05     | Sửa draft → chỉ khi chưa tham chiếu; mutation không auto retry.                                                           | TV3 / TV4        | TV3-API                       | Chờ review       |
| P-06     | Archive/delete → RESTRICT lịch sử, không cascade; theo O-04.                                                              | TV3 / TV4        | TV3-API                       | Chờ review       |
| P-07     | PATCH validation/cache → unknown fields reject, no-store nơi nhạy cảm; thống nhất middleware.                             | TV3 / TV1, UI    | TV3-API                       | Chờ review       |
| P-08     | Error catalog → envelope `09`, 404 ngoài scope, details có requestId; không phụ thuộc text lỗi.                           | TV1, TV3 / UI    | TV3-API, 06                   | Chờ review       |
| P-09     | 7 route bổ sung → chỉ đăng ký khi root/owner duyệt; không làm route trùng.                                                | TV3 / TV1, TV4   | TV3-API, app router           | Chờ review       |
| P-10     | Timeout/retry → đọc retry hữu hạn, mutation chỉ với idempotency key; contract version rõ.                                 | TV3 / TV1, UI    | TV3-API, 06                   | Chờ review       |

### Nhóm review để không hỏi 34 câu rời rạc

| Nhóm                         | Mã quyết định                                                                       | Nguồn đã chốt / phương án TV1 chuẩn bị                                                                        | Người cần duyệt                      |
| ---------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Quy ước nền có thể dùng ngay | O-TV2-04, O-05 (timezone), O-08 (`startAt/endAt`), P-08 (envelope), D-05 (FK users) | `00/06/09`; TV1 đã đưa vào Auth/registry/ERD Draft. Phần chi tiết owner vẫn review, không đổi quyết định nền. | TV1 + owner liên quan                |
| TV2↔TV3↔TV4: room/seat/price | O-TV2-01..03, O-01..03, O-09, D-01..04, D-06, D-08..09, P-01..05                    | Chốt một lần schema room/format, seat state, quote, overlap, showtime edit/publish; test fixture chung.       | TV2, TV3, TV4; TV1 điều phối         |
| TV3 catalog/search/lifecycle | O-04, O-06..07, D-07, D-10, P-06..07, P-09..10                                      | TV3 chọn policy MVP rõ, TV1 chỉ chốt middleware/route root và review scope.                                   | TV3, TV1; TV4/TV5 khi consumer       |
| TV4↔TV5 booking/payment      | TV4/TV5 transition, credential, refund/notification ngoài danh sách O/D/P           | Bảng trạng thái Draft đã có; TV4/TV5 ký contract event, amount, retry, idempotency và test.                   | TV4, TV5, TV1                        |
| Ngoài MVP/giảng viên         | O-10 hủy suất có booking là EXT; coverage path `services/api`                       | O-10 không bắt buộc MVP; TV1 hỏi giảng viên cách tính coverage monorepo, tạm giữ Core ≥60%.                   | TV3/TV4/TV5; giảng viên cho coverage |

Các mã không nêu riêng trong một nhóm vẫn có dòng và owner ở bảng trên (đặc biệt O-TV2-02, P-03, D-02). Không tự đổi trạng thái sang Accepted khi chưa có formal review.

## 3. Công việc TV1 còn phải làm

`Tự làm` là code/tài liệu TV1 sở hữu; `Tổng hợp` là review, không nhận thay nghiệp vụ TV2–TV5. Giờ ước lượng là phần TV1 trong ngân sách nhóm 160 giờ; cần cắt scope nếu vượt.

| ID  | Công việc / trách nhiệm                                                           | Hiện trạng, lý do                           | Phụ thuộc / thành viên chờ | File dự kiến / đầu ra                                         | Acceptance criteria                                                    | Ưu tiên | Giờ |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- | ------- | --: |
| A1  | Auth contract, role/scope, cookie/deploy matrix (tự làm)                          | NEEDS REVIEW; Draft 17 operation đã có      | TV2–TV5, TV5 email         | `docs/api-contracts/tv1-auth-api.md`, permission matrix, mock | DTO/claim/401/403/404/scope, refresh và email flow được consumer duyệt | P0      |   6 |
| A2  | ERD tổng Core, ownership và migration/seed order (tổng hợp)                       | NEEDS REVIEW; bản tổng đã có                | TV2/TV3/TV4 ERD, TV5 DB    | `docs/database/system-erd-and-order.md`                       | Owner xác nhận FK liên module, user–cluster và **thứ tự** seed         | P0      |   5 |
| A3  | API registry, shared middleware interfaces và credential matrix (tự làm + review) | NEEDS REVIEW; interface Draft đã có         | TV2–TV5                    | `docs/api-contracts/endpoint-registry.md`, Auth Draft         | Provider/consumer ký review schema/mock/auth/scope; runtime thuộc GĐ3  | P0      |   6 |
| A4  | Chốt các quyết định ảnh hưởng boundary và TV4–TV5 transition (điều phối)          | NEEDS REVIEW; nguy cơ code lệch             | TV2–TV5                    | PR review trên docs owner, ADR nếu đổi `09`                   | Điểm giao MVP Accept/Reject rõ; EXT được hoãn có ghi nhận              | P0      |   4 |
| A5  | Compose, health/readiness, migration/seed smoke (tự làm + TV5 review)             | PARTIAL; skeleton chưa chứng minh chạy sạch | TV2–TV5                    | `compose.yaml`, README runbook, CI log                        | `docker compose up`, 3 DB và service ready, seed mẫu không mất dữ liệu | P0 GĐ2  |   5 |
| A6  | Auth/user/RBAC + scope middleware (tự làm)                                        | MISSING; backend phụ thuộc                  | TV2–TV5                    | Core auth/users migrations, handlers, test                    | 401/403/404, IDOR, refresh rotation, role/cluster tests qua API        | P1      |  22 |
| A7  | SPA root, token, API client, auth provider/query keys (tự làm)                    | PARTIAL; UI song song cần điểm cắm          | TV2–TV5 UI                 | `apps/web/src/app`, `styles`, `lib`                           | Feature route đăng ký được, desktop/mobile và lỗi/loading/empty        | P1      |   8 |
| A8  | CI/contract tests và docs site integration (tự làm)                               | PARTIAL; PR chưa có check                   | TV2–TV5                    | `.github/workflows`, scripts, PR template                     | PR có run xanh, coverage Core, OpenAPI lint, docs generate tái lập     | P1      |   5 |
| A9  | E2E 5 luồng, bảo mật và evidence (điều phối)                                      | MISSING; cần sản phẩm thật                  | TV2–TV5 code               | `tests/e2e`, `10`, báo cáo                                    | Demo từ DB trống, log/test/số đo gắn PR, đủ rubric                     | P2      |   6 |
| A10 | Cloud, CSR/SSR, hiệu năng, PDF/video (điều phối)                                  | MISSING; cuối kỳ                            | Tích hợp toàn hệ thống     | deploy, report, demo                                          | URL công khai, phép đo tái lập, video ≤15 phút                         | P2      |   8 |

**Cập nhật 05/12/2026:** A1–A3 có tài liệu/contract Draft (`tv1-auth-api`, 17-operation OpenAPI/mock, registry 84 endpoint, ERD tổng), A4 đã nhóm câu hỏi review, A5 có runbook. TV1 chọn bỏ luồng mời nhân sự khỏi MVP, còn TV5/consumer phải review boundary trước khi Accepted. A1–A4 còn chờ review để đóng thiết kế Giai đoạn 1; A5 là kiểm chứng foundation Giai đoạn 2. Chưa có middleware/Auth runtime, migration nghiệp vụ hay Compose smoke, nhưng chúng không ngăn đóng Giai đoạn 1. Ước lượng 75 giờ ở bảng là tổng ban đầu; backlog TV1 cần đo lại sau khi triển khai. TV1 tập trung review P0, Auth/RBAC và shared shell; TV2–TV5 tự viết migration/test/OpenAPI/evidence của module.

## 4. Handoff ngắn cho từng TV

**Database governance:** [Chính sách và ma trận 37 bảng](../database/database-governance-and-security.md) đã có để review. Bảo xác nhận cột catalog được ghi, Nam xác nhận cột room/showtime cần đọc, Hoàng và An xác nhận projection chẩn đoán và các thao tác đi qua API. Mỗi owner tiếp tục soạn migration/seed và test local cách ly. TV1 giữ quyền DBA và điều phối runner shared.

| TV  | Có thể bắt đầu                                             | Chờ trước khi tích hợp                                              | Cần duyệt                                            |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| TV1 | Review A1–A5; triển khai A6/A7 theo contract Draft         | ERD TV2 cluster cho user assignment, TV5 email                      | A1–A5 với provider/consumer                          |
| TV2 | CRUD cluster/cinema/room/seat/combo và migration bảng mình | TV1 auth/scope để bảo vệ endpoint, TV3 format, TV4 pricing checkout | O-TV2-01..04, quote server time, physicalStatus      |
| TV3 | Movie/genre CRUD, draft showtime theo mock                 | TV2 room/format/pricing, TV1 auth, TV4 guard hold                   | O/D/P-*, `startAt/endAt`, overlap/mutation           |
| TV4 | Seat hold/seat map/test cạnh tranh cục bộ                  | TV2 giá/ghế, TV3 showtime, TV5 payment, TV1 auth                    | UUID, giá đổi, booking transition và DB types        |
| TV5 | Payment/Notification skeleton và mock độc lập              | TV1 service token/auth email, TV4 booking webhook, Core facts       | Credential matrix, UUID, refund/retry/reconciliation |

**Quy trình nhận context:** owner sửa contract Draft của mình theo PR tích hợp; consumer comment trên diff cụ thể và formal Approve; TV1 hợp nhất vào `develop` sau CI. PR docs này là đầu vào review, không tự thay thế approval. `develop` → `main` chỉ bằng release PR sau khi E2E và smoke đạt.

## 5. Kế hoạch tích hợp PR (kiểm tra GitHub ngày 04/12/2026)

`develop` trên GitHub tại `86cfa79`, `main` tại `3726150` (đã kiểm bằng `git ls-remote`); nhánh TV1 tại `6f5a0af`, merge base với `origin/develop` là `86cfa79`, với `origin/main` là `3726150`. Nhánh TV1 đã chứa nguyên commit tác giả của TV3 (`bbf9a79`), TV5 (`eae8e78`), TV4 (`89ca0fa`) và TV2 (`5fa86d7`), cộng các commit merge/chỉnh alignment. Không cần cherry-pick lại PR #5 vì head `bbf9a79` đã là ancestor. GitHub API xác nhận #2 đã merge vào `main`, #3–#6 mở vào `develop`, từng PR báo `mergeable: true/clean`; mỗi PR có 0 Approve và 0 check run. `mergeable` riêng lẻ không chứng minh các PR tích hợp chung hoặc contract đã được duyệt.

| PR                    | Git conflict ban đầu                                  | Đã xử lý trên nhánh cục bộ                                      | Còn chờ                                                 | Review / CI                                            | Readiness            |
| --------------------- | ----------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------ | -------------------- |
| #2 TV3 → main         | Lệch `main`/`develop`                                 | Merge `main` vào nhánh tích hợp, giữ commit tác giả             | Chuyển về `develop` qua PR tích hợp                     | Đã merged vào `main`; chưa thay cho review liên module | Chỉ là nguồn lịch sử |
| #3 TV5 SOA/Compose    | Generated HTML khi ghép PR khác                       | Regenerate từ Markdown                                          | Compose smoke; TV1/TV4 review contract                  | Open; 0 Approve, 0 check run                           | Chờ PR tích hợp      |
| #4 TV4 booking        | Generated HTML; semantic timestamp/seat/UUID/giá      | Regenerate; bản sửa field, ERD, transition trong nhánh tích hợp | TV2/TV3/TV5/TV1 review các điểm giao                    | Open; 0 Approve, 0 check run                           | Chờ PR tích hợp      |
| #5 TV3 → develop      | Trùng head commit #2                                  | Không tạo commit trùng; giữ #2 trong ancestry                   | Chỉ đóng sau khi xác nhận `bbf9a79` nằm trong `develop` | Open; 0 Approve, 0 check run                           | Không merge riêng    |
| #6 TV2 cinema/pricing | Generated HTML; semantic `atTime`/giá/physical status | Regenerate; bản sửa quote và rule priority                      | TV3/TV4/TV1 review; migration FK                        | Open; 0 Approve, 0 check run                           | Chờ PR tích hợp      |

**Chọn phương án A: một PR tích hợp vào `develop` có review TV2–TV5.** Commit của từng tác giả đã nằm trong ancestry; tách lại theo phương án B sẽ phải tái tạo chuỗi merge, dễ lặp nội dung và conflict docs-site. PR cần nêu rõ 4 nhóm diff để mỗi owner review phần mình. TV1 không tự approve phần của owner. Sau CI và approval, merge một lần vào `develop`; chỉ khi `git merge-base --is-ancestor bbf9a79 origin/develop` thành công sau fetch mới xem xét đóng PR #5. `develop` → `main` là release PR sau E2E/Compose/cloud, không phải bước đóng Giai đoạn 1.

Lệnh **chuẩn bị và xác minh**, chỉ thực hiện `push`/tạo PR ở đợt tích hợp được nhóm cho phép; không chạy trong lượt audit này:

```powershell
git fetch origin
git switch fix/tv1-technical-alignment
git rev-list --left-right --count origin/develop...HEAD
git merge-base --is-ancestor origin/main HEAD
git merge-base --is-ancestor bbf9a79 HEAD
git merge-base --is-ancestor eae8e78 HEAD
git merge-base --is-ancestor 89ca0fa HEAD
git merge-base --is-ancestor 5fa86d7 HEAD
# Nếu origin/develop đã tiến, merge origin/develop vào nhánh này; giải conflict ở Markdown nguồn rồi npm run docs:build.
npm ci
npm run lint
npm run format:check
npm run test
npm run build
npm run openapi:check
npm run docs:check
# Sau khi review nội dung nhánh và đủ điều kiện mở PR:
git push -u origin fix/tv1-technical-alignment
# Mở PR base=develop, head=fix/tv1-technical-alignment trên GitHub UI.
```

Workflow `.github/workflows/ci.yml` có trigger `pull_request` cho `develop/main`, chạy lint, format, test/coverage, build, OpenAPI, docs, audit và Compose smoke. Tại mốc 04/12, GitHub chưa có CI run. Sau đó CI của PR #7 đã qua ở head d69efcb. Thiết kế cập nhật phải xác minh CI và Compose smoke riêng trên SHA cuối. Truy vấn branch protection không xác thực trả `401`; **chưa xác nhận required checks có được bật trên GitHub**. Khi mở PR tích hợp, phải thấy job `checks` thực sự chạy; nếu không, TV1 kiểm tra Actions/settings trước khi merge. CI xanh là điều kiện nhóm đặt ra để merge PR, không phải điều kiện thiết kế Giai đoạn 1.

## 6. Final design audit và một đợt review theo owner

- Đối chiếu máy: 17/17 operation TV1, 19/19 TV2 và 21/21 TV3 trong OpenAPI Draft đều có method/path trong registry; TV4 có 12 route theo contract Markdown. Cột HTTP error TV2/TV3 đã đồng bộ mã từ Draft, **chưa** xác nhận từng mã nghiệp vụ. Mock/schema TV1 phải kiểm lại sau khi bỏ hai operation; TV2/TV3 vẫn cần owner duyệt field và contract test từ Zod runtime.
- `00` có đúng năm vai trò guest/customer/staff/manager/admin; `09` chốt cluster scope. Registry còn Proposed, đặc biệt route TV4/TV5/Reports. Đã sửa hai ô scope của TV4 trong registry: seat map công khai không đòi chứng minh owner; tra booking bằng code chỉ trả DTO che PII. TV4 xác nhận cùng review contract.
- Owner bảng ở Core đã phân theo TV1–TV4; Payment/Notification là DB riêng TV5, không FK xuyên DB. `user_cluster_assignments` của TV1 phụ thuộc `cinema_clusters` của TV2; migration này phải đi sau TV2, không tạo bảng giả. Payment/Notification ERD vẫn là đề xuất tối thiểu, TV5 cần duyệt bảng/khóa/unique trước migration.
- Interface Auth Draft đã nêu `req.user`, `authenticate`, `optionalAuthenticate`, `authorize`, `scopeToCinema`, `requireOwner` và quy tắc 401/403/404. Chúng **chưa có runtime**, nên owner chỉ dùng để chuẩn bị route/test, chưa gắn nhãn bảo vệ thật.
- **Quyết định TV1 ngày 05/12/2026:** MVP dùng tự đăng ký/xác thực email, rồi admin gán role và cluster. `POST /admin/users`, `POST /auth/activate-account`, `ACCOUNT_ACTIVATION`, password nullable và token purpose của luồng mời đã rút khỏi Draft. TV5 còn review tác động Notification; quyết định TV1 không thay thế approval liên service. Hướng mời nhân sự chỉ là EXT nếu nhóm thật sự cần sau MVP.
- Route demo `POST /internal/payments/:paymentId/mock-result` đang `Proposed; BLOCKED`, không cần đưa vào đường đi production. Hủy suất có booking và WebSocket/thanh toán thật là EXT, không chặn MVP.

### Checklist review một lần cho TV2–TV5

| Owner                  | Quyết định cần xác nhận, phương án hiện có                                                                                                      | Đọc đúng chỗ                                                                                                                                                  | Module bị ảnh hưởng / lý do                                                                                       | Điều kiện chuyển Accepted                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| TV2 Bùi Nhật Bảo       | `cinema_clusters` trước assignment; room `supported_formats`, ghế đôi atomic, giá quote do server tính; manager chỉ xem cấu hình trong cluster. | `tv2-api-contract.md` §1–3; `database/tv2-erd.md` §4–6; `system-erd-and-order.md` §3; registry dòng TV2.                                                      | TV1 scope/FK, TV3 publish, TV4 hold/checkout; sai một field làm migration/giá lệch.                               | TV2 xác nhận PK/FK, seat/price DTO, **HTTP và mã lỗi**/mock; TV3/TV4 xác nhận format/quote; TV1 xác nhận scope.                |
| TV3 Lê Hoàng Nam       | Showtime draft→on_sale; `endAt`/`occupiedUntilAt`, format/room, chống overlap và khóa sửa từ khi mở bán; public search theo ngày Việt Nam.      | `tv3-api-contract.md` §2–4, §7, §10; `database/tv3-erd.md` §5–9; registry dòng TV3.                                                                           | TV2 room, TV4 hold/giá, TV1 middleware; sai status/time sẽ bán vé cho suất không hợp lệ.                          | TV3 xác nhận enum, thời gian, FK, **HTTP và mã lỗi**/mock; TV2/TV4 đồng ý boundary showtime; TV1 duyệt route/scope.            |
| TV4 Trương Lê Vũ Hoàng | Hold 7 phút, seat state theo suất, giá snapshot, guest proof/PII, payment event muộn/lặp và refund; xác nhận hai ô registry đã sửa.             | `tv4-booking-api.md` §1–2; `tv4-tv5-booking-payment-notification.md` §2–4; `database/tv4-booking-erd.md` §3–6.                                                | TV2 giá/ghế, TV3 showtime, TV5 webhook/refund, TV1 owner/scope; quyết định race và tiền phải khớp cả hai service. | TV4/TV5 duyệt bảng transition, event/amount/idempotency; TV2/TV3 duyệt input; TV1 duyệt auth/404/403; mock success/error khớp. |
| TV5 Huỳnh Vĩnh An      | Payment/Notification DB, API key/HMAC/service token riêng, refund/retry, payment facts batch và email; xác nhận bỏ luồng mời khỏi MVP.          | `05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md` §3–6; `tv4-tv5-booking-payment-notification.md` §2–4; `tv1-auth-api.md` §2; `system-erd-and-order.md` §2–3. | TV1 Auth email, TV4 booking/ticket, Reports; thiếu schema hoặc credential sẽ chặn tích hợp dù skeleton chạy.      | TV5 xác nhận bảng/unique, payload email/event/facts, TTL/retry, mock; TV1/TV4 duyệt chiều gọi và trạng thái.                   |

Mỗi owner trả lời trên **cùng PR tích hợp** bằng một trong ba dạng: `đồng ý` + chỉ rõ file/mục, `đề nghị sửa` + field/status/đoạn cụ thể, hoặc `hoãn EXT` + lý do. Provider sửa contract/ERD/mock của mình, consumer xác nhận lại; TV1 cập nhật registry và ghi quyết định. Chỉ các boundary đã được hai đầu xác nhận mới chuyển `Accepted`; các nhánh nội bộ chưa ảnh hưởng người khác có thể code song song.

### Tin nhắn TV1 có thể gửi

**Thông báo chung:** “Mình đã gom các thiết kế TV1–TV5 vào một nhánh tích hợp, giữ nguyên commit của từng bạn. Nhờ mọi người review một lượt các điểm giao ở `docs/architecture/tv1-readiness.md` §6 trên PR tích hợp: trả lời đồng ý, đề nghị sửa cụ thể hoặc hoãn phần EXT. Sau khi provider sửa và consumer xác nhận, mình mới đánh dấu contract Accepted. Mỗi bạn có thể tiếp tục code module độc lập; phần nối service/giá/ghế/showtime chờ đúng cặp owner duyệt.”

- **Gửi TV2:** “Bảo review `tv2-api-contract.md` §1–3 và `tv2-erd.md` §4–6: cluster trước assignment TV1, `supported_formats`, ghế đôi, quote/giá và quyền manager. Nhờ Bảo xác nhận PK/FK, DTO/mock/lỗi, rồi cùng Nam/Hoàng chốt format và giá dùng ở showtime/checkout; ghi comment cụ thể trên PR.”
- **Gửi TV3:** “Nam review `tv3-api-contract.md` §2–4/§7/§10 và `tv3-erd.md` §5–9: draft→on_sale, giờ UTC/buffer, phòng/format, overlap, sửa suất có booking. Nhờ Nam cùng Bảo và Hoàng xác nhận DTO showtime dùng ở hold, enum và mock; phần hủy suất có booking có thể hoãn EXT.”
- **Gửi TV4:** “Hoàng review `tv4-booking-api.md` §1–2, bảng transition `tv4-tv5-booking-payment-notification.md` §2–4 và ERD §3–6. Nhờ xác nhận hold 7 phút, giá snapshot, guest proof, webhook muộn/lặp, refund và hai ô quyền seat map/lookup trong registry; cùng An ký payload event/amount/idempotency trước khi nối checkout.”
- **Gửi TV5:** “An review `05` §3–6, contract TV4↔TV5 §2–4 và `tv1-auth-api.md` §2. Nhờ chốt DB Payment/Notification, API key/HMAC/service token, email payload, retry/refund/payment facts. TV1 đã chọn self-register→verify→admin gán role/cluster và rút `ACCOUNT_ACTIVATION` khỏi MVP; nhờ An xác nhận tác động Notification hoặc nêu điểm phải sửa trước khi Accepted.”

## 7. Docker/CI và giới hạn kiểm chứng

PR #7 cần review, formal approval, CI và Compose smoke theo merge gate. Thiết kế governance đã có, kiểm thử quyền thật thuộc Foundation PR. Chỉ cấp quyền shared sau khi Foundation chứng minh separation, ACL/ownership, isolation của agent và test positive/negative trên PostgreSQL. Các bảng được thêm sau tiếp tục qua cùng chính sách.

Trên máy kiểm tra hiện tại không có `docker`/`docker-compose` trong PATH; không tìm thấy Docker Desktop ở đường cài mặc định, mục cài đặt Windows thông dụng hoặc service `com.docker.service`/`docker`. Lệnh `wsl --list --verbose` bị từ chối truy cập trong môi trường này, nên không khẳng định tình trạng WSL hay một bản Docker cài ở đường khác. File Compose parse được với 8 service, 3 volume và 4 network; **Compose runtime, ba DB, Mailpit và health/readiness qua container chưa PASS**. Nếu máy có Docker ở đường khác, thêm CLI vào PATH, mở Desktop/daemon rồi kiểm `docker version`, `docker compose version`, `docker info`; chạy smoke bằng project name và môi trường cách ly, không dùng `down -v` hoặc đụng volume hiện có. Cách ít phụ thuộc máy cá nhân là PR vào `develop` để GitHub Actions chạy Compose trên runner mới; đọc log `/ready`, web, migration của từng service và kết quả job. `knexfile.js`/script migrate/seed đã có, nhưng chưa có migration/seed nghiệp vụ để chứng minh boot từ DB trống với dữ liệu demo. Lệnh local `format:check`, lint, test (16/16), build, OpenAPI, docs và `npm audit --audit-level=high` đã đạt; đây không thay cho Compose smoke/CI của PR.

## 8. Review tập trung trước merge (10/12/2026)

TV1 thu phản hồi theo ID ở PR technical alignment. Provider và consumer xác nhận từng điểm trước khi dùng để tích hợp.

| ID  | Quyết định đề xuất                                                                                      | Tài liệu                                                                                                                                                                                                        | Provider      | Consumer                | Người duyệt                                | Trạng thái                                  |
| --- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------- | ------------------------------------------ | ------------------------------------------- |
| M02 | Email dùng chung templateCode/payload, ACK 202 và retry theo pha                                        | [Email](../api-contracts/tv4-tv5-booking-payment-notification.md), [OpenAPI](../api-contracts/tv4-tv5-openapi.draft.json), [mock](../api-contracts/examples/merge-readiness-examples.json)                      | TV5           | TV1, TV4                | TV1, TV4, TV5                              | TV1 đã chốt, chờ review contract            |
| M03 | Giá thành phần có thể 0, tổng tạo payment phải dương                                                    | [Pricing](../api-contracts/tv2-api-contract.md), [Booking](../api-contracts/tv4-booking-api.md), [Payment](../api-contracts/tv4-tv5-booking-payment-notification.md), [ERD TV4](../database/tv4-booking-erd.md) | TV2, TV4, TV5 | TV4, TV5, checkout UI   | TV2, TV4, TV5                              | TV1 đã chốt, chờ review contract            |
| M04 | Manager đọc theo cụm, admin đọc toàn hệ thống/hủy qua policy hiện tại                                   | [Use case](../requirements/tv4-booking-use-cases.md), [API](../api-contracts/tv4-booking-api.md), [registry](../api-contracts/endpoint-registry.md), [backlog](../implementation-backlog.md)                    | TV4           | UI vận hành, TV1 RBAC   | TV4, TV1 và TV5 ở điểm refund              | TV1 đã chốt, chờ review contract            |
| M07 | Generator chuẩn hóa LF, CI so HTML sinh lại với Git                                                     | scripts/build-docs.mjs, .github/workflows/ci.yml, docs-site/index.html                                                                                                                                          | TV1           | Nhóm, CI                | Reviewer PR                                | Đã sửa cục bộ bằng f9cda00, CI mới chờ chạy |
| M08 | Hoàn thiện wire/fixture facts, lấy snapshot sức chứa theo ERD v1 và test đối soát trước khi nối Reports | [Backlog Reports](../implementation-backlog.md)                                                                                                                                                                 | TV5           | Core Reports, dashboard | TV2/TV3/TV4 theo dữ liệu, TV1 review scope | Todo trước tích hợp Reports                 |

- **Bảo:** review giá thành phần 0 VND và hợp đồng quote M03. Xác nhận tổng 0 bị chặn ở checkout, fixture dương vẫn dùng giá + rule ID TV2.
- **Nam:** xác nhận TV4 có thể resolve booking → showtime → cinema cho M04 và lọc theo suất. Với M08, review snapshot sức chứa tại publish với TV2/TV4/TV5.
- **Hoàng:** review snapshot/check tổng M03, scope/DTO và hủy M04. Xác nhận key, retry và payload vé QR M02 cùng An.
- **An:** review ba template, credential, ACK/replay và timeout M02. Xác nhận guard tổng dương M03, reuse refund cho admin M04 và đầu ra Reports M08.

## 9. Điểm còn mở sau quyết định TV1 (11/12/2026)

Các mục đã chốt hướng theo 09 §1.1: M02–M04, O-TV2-01/03/04, O-03/05/08/09/10, D-04/05/06/08 và phần liên quan trong P-01/03/04/05/08. Thứ tự khóa đã thay trong TV3/TV4. Bảng dưới liệt kê phần thực sự còn phải chọn hoặc xác nhận ở biên. Các quyết định nội bộ có thể ghi lại trong PR triển khai của owner.

| ID                        | Còn mở                                       | Phương án đưa đi review                                                                                                                                                     | Lý do                                                              | Owner               | Chặn merge thiết kế?                                               |
| ------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------- | ------------------------------------------------------------------ |
| O-TV2-02                  | Khi nào được đổi layout/version              | Tăng layoutVersion khi thay sơ đồ, giữ seat ID đã được suất tham chiếu và không làm mất ghế đang bán/đã đặt. TV2 lấy room và các showtime bị ảnh hưởng trước khi ghi.       | Giữ seat map và lịch sử booking nhất quán.                         | TV2 + TV3/TV4       | Có, xác nhận biên layout/seat.                                     |
| O-01, D-01/02, P-02       | Schema chi tiết catalog                      | Giữ N–N, buộc ít nhất một genre khi public, dùng Zod strict theo Draft, owner chốt nullability khi triển khai.                                                              | Cô lập thay đổi catalog khỏi DTO suất công khai.                   | TV3 + TV1           | Không, nếu giữ DTO giao nhau.                                      |
| O-02/07, D-03, P-01/04    | Cơ chế chạy vòng đời và guard mở bán         | Dùng job chuyển started/completed idempotent theo giờ DB; mọi hold/checkout vẫn kiểm on_sale và thời gian dưới khóa. Publish kiểm phòng/format, ghế active và rule áp dụng. | Job chạy trễ không làm bán vé sai, publish kiểm biên TV2/TV4.      | TV3 + TV2/TV4       | Có với guard publish/hold; job runtime làm sau.                    |
| O-04, D-07, P-06          | Archive/delete phim và thể loại              | Giữ policy hidden/archive + FK RESTRICT trong Draft, tránh cascade lịch sử.                                                                                                 | Bảo toàn tham chiếu suất và vé.                                    | TV3 + TV4           | Không, owner xác nhận trước viết migration/API.                    |
| O-06, D-10, P-03/07/09/10 | Search, index, filter, cache, route và retry | Giữ search literal và sort có tie-breaker theo Draft. Đo EXPLAIN trước thêm index. Giữ route registry, strict PATCH, no-store ở route nhạy cảm và retry đọc hữu hạn.        | Giữ API ổn định khi tối ưu và tránh retry mutation ngoài contract. | TV3 + TV1/UI        | Không với chi tiết triển khai, review trước khi tích hợp.          |
| D-09                      | Chứng minh overlap đồng thời trên PostgreSQL | Dùng EXCLUDE GiST + btree_gist theo Draft và test cả phòng chưa có suất, biên đúng 15 phút, hai request đồng thời.                                                          | Constraint giữ bất biến khi nhiều request tạo/sửa.                 | TV3 + TV2/TV1       | Xác nhận phương án ở review; runtime test thuộc PR migration.      |
| A2, TV5 schema            | Chi tiết bảng/khóa TV5 và seed/migration     | TV5 review schema tối thiểu Payment/Notification, mappings UUID logic và unique idempotency. Core tạo FK theo thứ tự ở ERD tổng.                                            | Tránh FK xuyên DB và chốt điểm giao trước code.                    | TV5 + TV1/TV4       | Có với ranh giới/contract; chạy migration vẫn thuộc PR triển khai. |
| M06/M08                   | Foundation và Reports                        | Giữ Foundation PR riêng cho details[].issue và timeout toàn response. Hoàn thiện facts wire và kiểm chứng snapshot occupancy khi tích hợp Reports.                          | Hai phần có cổng kiểm thử riêng.                                   | TV1; TV5 + consumer | Không.                                                             |

**Cổng merge:** TV2–TV5 xác nhận phần biên của họ, ghi formal approval theo quy tắc nhóm và CI/Compose smoke xanh trên head #7 cuối cùng. Không dùng CI d69efcb làm bằng chứng cho bản cập nhật. Yêu cầu coverage theo path gốc vẫn cần TV1 hỏi giảng viên, tạm giữ gate Core hiện tại.
