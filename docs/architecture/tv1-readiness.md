# TV1 – Technical alignment và điều kiện phát triển song song

**Trạng thái:** Bản tích hợp để review, chưa phải biên bản đồng ý của TV2–TV5. **Nguồn ưu tiên:** yêu cầu gốc `00`, quyết định `09`, quy tắc `06`; các contract/ERD Draft vẫn cần provider và consumer duyệt. **Owner tổng hợp:** TV1 Võ Minh Khoa. Không đánh dấu task Done chỉ vì có tài liệu này.

## 1. Hiện trạng và phụ thuộc

| Mảng                                            | Trạng thái   | Bằng chứng / thiếu gì                                                                                         | Owner                           |
| ----------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Yêu cầu, phân công, quy tắc                     | PARTIAL      | `00`–`10`, backlog có độ phủ; chưa có review xác nhận từng contract                                           | TV1 + cả nhóm                   |
| Monorepo, SPA, 3 Express skeleton               | PARTIAL      | `package.json`, `apps/web`, `services/*`; health/readiness có code nhưng cần smoke từ DB trống                | TV1                             |
| SOA, 3 DB, Compose, Mailpit                     | NEEDS REVIEW | `soa-and-compose.md`, `compose.yaml`; cần chạy thực tế và kiểm migration/seed                                 | TV1 + TV5                       |
| ERD tổng và migration order                     | NEEDS REVIEW | `database/system-erd-and-order.md` đã ghép 3 DB và thứ tự; TV2–TV5 chưa duyệt FK/Payment/Notification schema  | TV1 tổng hợp; từng owner viết   |
| Auth contract, permission matrix, cluster scope | NEEDS REVIEW | `api-contracts/tv1-auth-api.md` + OpenAPI/mock và registry đã có; middleware runtime chưa triển khai          | TV1; TV2/TV4/TV5 review         |
| API registry, Zod/OpenAPI production            | PARTIAL      | Registry 84 endpoint và Draft TV1–TV3 có; TV4/TV5 chưa có OpenAPI runtime, mọi contract còn chờ review        | TV1 registry; provider từng API |
| Booking/Payment/Notification transition         | NEEDS REVIEW | `tv4-tv5-booking-payment-notification.md` khá chi tiết; TV4/TV5 chưa duyệt chéo, chưa có test                 | TV4 + TV5; TV1 điều phối        |
| Front-end route, token, client, state           | NEEDS REVIEW | `08 §7` đề xuất route/client/AuthProvider/query keys dựa trên token code hiện có; runtime vẫn chỉ là skeleton | TV1 + owner UI                  |
| CI, PR/release, docs site                       | PARTIAL      | workflow đã có nhưng chưa có CI run/Approve ở các PR hiện tại; docs-site sinh từ Markdown                     | TV1                             |
| Test/deploy/minh chứng                          | MISSING      | Test health đơn vị có; chưa có E2E topology, cloud URL, PDF/video                                             | Mỗi TV + TV1 tích hợp           |

### Cổng Giai đoạn 1 (Definition of Ready)

| Điều kiện                               | Trạng thái         | Blocker / bước tiếp theo                                                                                     |
| --------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------ |
| Yêu cầu được gán owner, không chồng lấn | PARTIAL            | Phân công có; TV1 rà lại ERD tổng và quyền sở hữu bảng liên kết.                                             |
| Quyết định nền thống nhất               | PARTIAL            | `09` đã chốt; các đề xuất ở mục 2 cần owner/consumer review.                                                 |
| Contract và mock của các cặp phụ thuộc  | NEEDS REVIEW       | TV1 Auth Draft đã có; TV2–TV4 giá/ghế, TV3–TV4 showtime, TV4–TV5 payment và TV1–TV5 email cần formal review. |
| ERD tổng, thứ tự migration và seed      | NEEDS REVIEW       | Bản ghép và thứ tự có trong `system-erd-and-order.md`; TV5 cần ERD chi tiết, owner chốt FK/vòng phụ thuộc.   |
| State transition booking/payment        | NEEDS REVIEW       | Bảng Draft đã có; TV4/TV5 kiểm các nhánh timeout, retry, hoàn tiền và viết contract test.                    |
| Git workflow và generated docs          | COMPLETE (quy tắc) | `06` đã nêu develop→main release PR, formal Approve/CI, HTML sinh tập trung; cần áp dụng thực tế.            |
| Foundation chạy từ DB trống             | PARTIAL            | Skeleton có; cần Compose smoke, migration/seed và chứng cứ health/readiness.                                 |

**Kết luận:** Giai đoạn 1 chưa đóng. TV2 có thể code CRUD rạp/phòng/ghế/combo độc lập; TV3 có thể code movie/genre độc lập; TV4 có thể code giữ ghế cục bộ theo Draft và mock nhưng chưa nối checkout/payment; TV5 có thể code mock payment/notification độc lập. Các điểm nối nêu trên phải duyệt contract trước khi tích hợp. Mock chỉ giúp xây UI/test, không là quyền tự chọn field hoặc status.

## 2. Sổ quyết định còn cần review

Các dòng dưới đây là **phương án đề xuất**, không phải quyết định Accepted. Mã giữ nguyên từ tài liệu owner; cột file dùng tên ngắn `TV2-UC`, `TV3-UC`, `TV3-ERD`, `TV3-API` tương ứng các file trong `requirements/`, `database/`, `api-contracts/`. `09` và `06` là nguồn cho UUID, UTC, quyền và quy trình; các chi tiết nghiệp vụ mới vẫn cần review.

| ID       | Vấn đề → phương án đề xuất và lý do                                                                           | Owner / consumer | File ảnh hưởng                | Review           |
| -------- | ------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------- | ---------------- |
| O-TV2-01 | Phòng hỗ trợ nhiều định dạng → `supported_formats`, kiểm khi publish; tránh suy từ một `screen_type`.         | TV2 / TV3        | TV2-UC, TV2 ERD/API, TV3 API  | Chờ TV2–TV3      |
| O-TV2-02 | Layout có suất tương lai → không xóa ghế tham chiếu; inactive hoặc thêm ghế, version layout; giữ lịch sử.     | TV2 / TV3, TV4   | TV2-UC/ERD/API, TV4 ERD       | Chờ TV2–TV4      |
| O-TV2-03 | Ghế đôi và điều kiện giá → giá cả cặp, chia phần dư ghế đầu; publish cần ghế active và rule; tránh lệch tổng. | TV2 / TV3, TV4   | TV2-UC/API, TV4 API           | Chờ TV2–TV4      |
| O-TV2-04 | Quyền cấu hình → admin sửa, manager xem trong scope; theo `09`.                                               | TV1, TV2 / UI    | TV2-UC/API, permission matrix | Chờ TV1–TV2      |
| O-01     | Field/genre/movie/room hợp lệ → Zod strict, ít nhất một genre khi public; khóa dữ liệu sai sớm.               | TV3 / TV1, TV2   | TV3-UC/ERD/API                | Chờ review       |
| O-02     | Showtime lifecycle → tạo draft, publish có guard, public chỉ on_sale; tránh tự mở bán.                        | TV3 / TV4        | TV3-UC/ERD/API                | Chờ review       |
| O-03     | End và buffer → `end_at` hết phim, `occupied_until_at` hết buffer nửa mở; phút buffer cần chốt.               | TV3 / TV2, TV4   | TV3-UC/ERD/API                | Chờ review       |
| O-04     | Archive/delete → ẩn phim có tham chiếu, RESTRICT lịch sử; không cascade booking.                              | TV3 / TV4        | TV3-UC/ERD/API                | Chờ review       |
| O-05     | Lọc ngày/giờ → ngày Việt Nam, khoảng nửa mở, URL là nguồn filter; tránh lệch biên.                            | TV3 / TV1, TV4   | TV3-UC/API, 08                | Chờ review       |
| O-06     | Search/suggest → literal không dấu/không phân biệt hoa thường, limit cố định; MVP đơn giản.                   | TV3 / TV1        | TV3-UC/API                    | Chờ review       |
| O-07     | Started/completed → job server idempotent theo đồng hồ DB; không phụ thuộc UI.                                | TV3 / TV4, TV5   | TV3-UC/ERD/API                | Chờ review       |
| O-08     | DTO showtime TV4 → `startAt/endAt` UTC và status on_sale; guard lại tại hold.                                 | TV3 / TV4        | TV3-UC/API, TV4 API           | Chờ review       |
| O-09     | Sửa suất đã có hold/booking → khóa thay đổi ảnh hưởng ghế/giờ/giá; giữ snapshot vé.                           | TV3 / TV4, TV5   | TV3-UC/ERD/API, TV4 API       | Chờ review       |
| O-10     | Hủy suất có booking → ngoài MVP, cần compensation riêng; không tự xóa/refund.                                 | TV3 / TV4, TV5   | TV3-UC/ERD/API                | Chờ scope review |
| D-01     | Quan hệ movie–genre N–N → PK ghép; ràng buộc ít nhất một genre ở service.                                     | TV3 / TV1        | TV3-ERD/API                   | Chờ review       |
| D-02     | Type/null/default → `uuid`, UTC, CHECK enum; field còn chờ schema Zod.                                        | TV3 / TV1, TV4   | TV3-ERD/API                   | Chờ review       |
| D-03     | State/occupancy → không default on_sale; theo O-02.                                                           | TV3 / TV4        | TV3-ERD/API                   | Chờ review       |
| D-04     | Buffer snapshot → lưu `occupied_until_at`, `end_at` tách biệt; theo O-03.                                     | TV3 / TV2, TV4   | TV3-ERD/API                   | Chờ review       |
| D-05     | `created_by` → FK user RESTRICT, seed admin trước; giữ audit.                                                 | TV3 / TV1        | TV3-ERD, migration order      | Chờ review       |
| D-06     | Room/cinema FK ghép → TV2 thêm unique đích trước; DB chặn sai rạp.                                            | TV2, TV3 / TV4   | TV2/TV3 ERD                   | Chờ review       |
| D-07     | Delete FK RESTRICT → giữ lịch sử vé/đơn.                                                                      | TV3 / TV4        | TV3-ERD                       | Chờ review       |
| D-08     | Mutation cạnh tranh → khóa theo thứ tự và từ chối khi có hold/booking; theo O-09.                             | TV3 / TV4        | TV3-ERD/API, TV4 ERD          | Chờ review       |
| D-09     | Chống lịch chồng → GiST EXCLUDE + `btree_gist`; kiểm hỗ trợ trong PG 17.                                      | TV3 / TV1, TV2   | TV3-ERD, migration            | Chờ review       |
| D-10     | Index/search → chỉ thêm index theo query thật, đo EXPLAIN; tránh dư index.                                    | TV3 / TV1, TV5   | TV3-ERD/API                   | Chờ review       |
| P-01     | Status public/admin → theo O-02, chốt Zod enum.                                                               | TV3 / TV1, TV4   | TV3-API/ERD                   | Chờ review       |
| P-02     | DTO phim/genre → strict field, nullability và giới hạn rõ; không lấy mock làm schema.                         | TV3 / TV1, TV4   | TV3-API                       | Chờ review       |
| P-03     | Filter/sort → timezone Việt Nam, tie-breaker ID và cap page; ổn định phân trang.                              | TV3 / TV1, TV4   | TV3-API/UC                    | Chờ review       |
| P-04     | Publish → server tính end/buffer, kiểm room/format/giá; theo O-03.                                            | TV3 / TV2, TV4   | TV3-API/ERD                   | Chờ review       |
| P-05     | Sửa draft → chỉ khi chưa tham chiếu; mutation không auto retry.                                               | TV3 / TV4        | TV3-API                       | Chờ review       |
| P-06     | Archive/delete → RESTRICT lịch sử, không cascade; theo O-04.                                                  | TV3 / TV4        | TV3-API                       | Chờ review       |
| P-07     | PATCH validation/cache → unknown fields reject, no-store nơi nhạy cảm; thống nhất middleware.                 | TV3 / TV1, UI    | TV3-API                       | Chờ review       |
| P-08     | Error catalog → envelope `09`, 404 ngoài scope, details có requestId; không phụ thuộc text lỗi.               | TV1, TV3 / UI    | TV3-API, 06                   | Chờ review       |
| P-09     | 7 route bổ sung → chỉ đăng ký khi root/owner duyệt; không làm route trùng.                                    | TV3 / TV1, TV4   | TV3-API, app router           | Chờ review       |
| P-10     | Timeout/retry → đọc retry hữu hạn, mutation chỉ với idempotency key; contract version rõ.                     | TV3 / TV1, UI    | TV3-API, 06                   | Chờ review       |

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

| ID  | Công việc / trách nhiệm                                                           | Hiện trạng, lý do                           | Phụ thuộc / thành viên chờ | File dự kiến / đầu ra                                              | Acceptance criteria                                                    | Ưu tiên | Giờ |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------- | ------- | --: |
| A1  | Auth contract, role/scope, cookie/deploy matrix (tự làm)                          | NEEDS REVIEW; Draft 17 operation đã có      | TV2–TV5, TV5 email         | `docs/api-contracts/tv1-auth-api.md`, permission matrix, mock      | DTO/claim/401/403/404/scope, refresh và email flow được consumer duyệt | P0      |   6 |
| A2  | ERD tổng Core, ownership và migration/seed order (tổng hợp)                       | NEEDS REVIEW; bản tổng đã có                | TV2/TV3/TV4 ERD, TV5 DB    | `docs/database/system-erd-and-order.md`                            | FK liên module, user–cluster, seed từ DB trống được owner xác nhận     | P0      |   5 |
| A3  | API registry, shared middleware interfaces và credential matrix (tự làm + review) | PARTIAL; registry có, middleware chưa có    | TV2–TV5                    | `docs/api-contracts/endpoint-registry.md`, `services/core-service` | Provider/consumer ký review; Zod/OpenAPI/mock success/error khớp       | P0      |   6 |
| A4  | Chốt 34 quyết định mục 2 và TV4–TV5 transition (điều phối)                        | NEEDS REVIEW; nguy cơ code lệch             | TV2–TV5                    | PR review trên docs owner, ADR nếu đổi `09`                        | Quyết định Accept/Reject rõ; không còn trường hai tên ở boundary       | P0      |   4 |
| A5  | Compose, health/readiness, migration/seed smoke (tự làm + TV5 review)             | PARTIAL; skeleton chưa chứng minh chạy sạch | TV2–TV5                    | `compose.yaml`, README runbook, CI log                             | `docker compose up`, 3 DB và service ready, seed mẫu không mất dữ liệu | P0      |   5 |
| A6  | Auth/user/RBAC + scope middleware (tự làm)                                        | MISSING; backend phụ thuộc                  | TV2–TV5                    | Core auth/users migrations, handlers, test                         | 401/403/404, IDOR, refresh rotation, role/cluster tests qua API        | P1      |  22 |
| A7  | SPA root, token, API client, auth provider/query keys (tự làm)                    | PARTIAL; UI song song cần điểm cắm          | TV2–TV5 UI                 | `apps/web/src/app`, `styles`, `lib`                                | Feature route đăng ký được, desktop/mobile và lỗi/loading/empty        | P1      |   8 |
| A8  | CI/contract tests và docs site integration (tự làm)                               | PARTIAL; PR chưa có check                   | TV2–TV5                    | `.github/workflows`, scripts, PR template                          | PR có run xanh, coverage Core, OpenAPI lint, docs generate tái lập     | P1      |   5 |
| A9  | E2E 5 luồng, bảo mật và evidence (điều phối)                                      | MISSING; cần sản phẩm thật                  | TV2–TV5 code               | `tests/e2e`, `10`, báo cáo                                         | Demo từ DB trống, log/test/số đo gắn PR, đủ rubric                     | P2      |   6 |
| A10 | Cloud, CSR/SSR, hiệu năng, PDF/video (điều phối)                                  | MISSING; cuối kỳ                            | Tích hợp toàn hệ thống     | deploy, report, demo                                               | URL công khai, phép đo tái lập, video ≤15 phút                         | P2      |   8 |

**Cập nhật 04/12/2026:** A1–A3 đã có tài liệu/contract Draft (`tv1-auth-api`, 17-operation OpenAPI/mock, registry 84 endpoint, ERD tổng), A4 đã nhóm câu hỏi review, A5 đã có runbook. Chưa có formal approval, middleware/Auth runtime, migration nghiệp vụ hay Compose smoke; do đó A1–A5 vẫn **Needs Review/Partial**, không Done. Ước lượng 75 giờ ở bảng là tổng ban đầu, không phải thời gian đã tiêu hoặc cam kết hoàn thành. Phạm vi TV1 còn lại ước tính **45–55 giờ** nếu tự làm cả Auth runtime, app shell, CI, tích hợp và P2; vượt phần 30 giờ trong kế hoạch 160 giờ. Để bám 160 giờ: TV1 tập trung review P0, Auth/RBAC và shared shell (~30–35 giờ); TV2–TV5 tự viết migration/test/OpenAPI/evidence của module; P2 đo lường/báo cáo chia theo minh chứng mỗi owner. TV1 vẫn điều phối, không nhận triển khai nghiệp vụ của TV khác.

## 4. Handoff ngắn cho từng TV

| TV  | Có thể bắt đầu                                             | Chờ trước khi tích hợp                                              | Cần duyệt                                            |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| TV1 | Review A1–A5; triển khai A6/A7 theo contract Draft         | ERD TV2 cluster cho user assignment, TV5 email                      | A1–A5 với provider/consumer                          |
| TV2 | CRUD cluster/cinema/room/seat/combo và migration bảng mình | TV1 auth/scope để bảo vệ endpoint, TV3 format, TV4 pricing checkout | O-TV2-01..04, quote server time, physicalStatus      |
| TV3 | Movie/genre CRUD, draft showtime theo mock                 | TV2 room/format/pricing, TV1 auth, TV4 guard hold                   | O/D/P-*, `startAt/endAt`, overlap/mutation           |
| TV4 | Seat hold/seat map/test cạnh tranh cục bộ                  | TV2 giá/ghế, TV3 showtime, TV5 payment, TV1 auth                    | UUID, giá đổi, booking transition và DB types        |
| TV5 | Payment/Notification skeleton và mock độc lập              | TV1 service token/auth email, TV4 booking webhook, Core facts       | Credential matrix, UUID, refund/retry/reconciliation |

**Quy trình nhận context:** owner sửa contract Draft của mình theo PR tích hợp; consumer comment trên diff cụ thể và formal Approve; TV1 hợp nhất vào `develop` sau CI. PR docs này là đầu vào review, không tự thay thế approval. `develop` → `main` chỉ bằng release PR sau khi E2E và smoke đạt.

## 5. Kế hoạch tích hợp PR (kiểm tra ngày 04/12/2026)

`origin/develop` là foundation `86cfa79`; `main` có TV3 PR #2 `bbf9a79`. PR #5 đang mở với **cùng head commit `bbf9a79`**, nên sau khi đưa `main` vào nhánh tích hợp sẽ không cherry-pick/merge #5 lần nữa. PR #1 đã đóng, không merge. PR #3/#4/#6 đều được GitHub báo mergeable riêng với `develop`, nhưng khi ghép với nhau thì cùng sửa `docs-site/index.html` và chưa có formal review/check run.

| PR                    | Git conflict ban đầu                                  | Đã xử lý trên nhánh cục bộ                                      | Còn chờ                                                        | Review / CI                                            | Readiness            |
| --------------------- | ----------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------ | -------------------- |
| #2 TV3 → main         | Lệch `main`/`develop`                                 | Merge `main` vào nhánh tích hợp, giữ commit tác giả             | Chuyển về `develop` qua PR tích hợp                            | Đã merged vào `main`; chưa thay cho review liên module | Chỉ là nguồn lịch sử |
| #3 TV5 SOA/Compose    | Generated HTML khi ghép PR khác                       | Regenerate từ Markdown                                          | Compose smoke; TV1/TV4 review contract                         | 0 Approve, 0 check run                                 | Chưa merge           |
| #4 TV4 booking        | Generated HTML; semantic timestamp/seat/UUID/giá      | Regenerate; bản sửa field, ERD, transition trong nhánh tích hợp | TV2/TV3/TV5/TV1 review + test tích hợp                         | 0 Approve, 0 check run                                 | Chưa merge           |
| #5 TV3 → develop      | Trùng head commit #2                                  | Không tạo commit trùng; giữ #2 trong ancestry                   | TV3 xác nhận PR #5 có thể đóng sau khi tích hợp #2 vào develop | 0 Approve, 0 check run                                 | Không merge riêng    |
| #6 TV2 cinema/pricing | Generated HTML; semantic `atTime`/giá/physical status | Regenerate; bản sửa quote và rule priority                      | TV3/TV4/TV1 review; migration FK                               | 0 Approve, 0 check run                                 | Chưa merge           |

**Thứ tự đề xuất:** (1) TV1 mở PR tích hợp chứa `main` + các chỉnh sửa alignment để `develop` nhận TV3 mà không mất lịch sử; (2) owner TV2/TV3/TV4/TV5 review và nhận thay đổi trên các contract của mình; (3) chạy CI, sửa format gate và Compose smoke; (4) sau formal Approve mới merge vào `develop`; (5) đóng #5 khi GitHub xác nhận nội dung đã là ancestor của `develop`; (6) tạo release PR `develop` → `main` khi các module thực tế, E2E và smoke đạt. Không đẩy nhánh tích hợp hoặc merge remote trong đợt review này.
