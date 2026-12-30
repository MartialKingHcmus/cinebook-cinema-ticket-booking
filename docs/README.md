# Bộ tài liệu dự án – Cinebook Cinema Ticket Booking

## Danh sách thành viên

| Mã  | Thành viên         | Vai trò                                                                 |
| --- | ------------------ | ----------------------------------------------------------------------- |
| TV1 | Võ Minh Khoa       | Trưởng nhóm; Core foundation, Auth, User, RBAC, điều phối và hỗ trợ TV4 |
| TV2 | Bùi Nhật Bảo       | Cinema, Room, Seat Layout, Pricing, Combo                               |
| TV3 | Lê Hoàng Nam       | Movie, Genre, Showtime, Search                                          |
| TV4 | Trương Lê Vũ Hoàng | Seat Reservation, Booking, Ticket, Check-in                             |
| TV5 | Huỳnh Vĩnh An      | Payment, Notification, Reports                                          |

Trong các tài liệu kỹ thuật, `TV1`–`TV5` là mã thành viên tương ứng với tên trong bảng trên.

Bộ tài liệu gồm yêu cầu gốc, phân công TV1–TV5, quy tắc chung, đánh giá độ phủ và UI context. Agent/AI đọc thêm [`AGENTS.md`](../AGENTS.md) ở gốc repository. Đọc theo thứ tự sau:

| File                                                                                       | Nội dung                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `00_YEU_CAU_DO_AN_GOC_DAY_DU.md`                                                           | Toàn bộ nội dung yêu cầu được chép lại từ 11 ảnh gốc, gồm mục tiêu, yêu cầu, vai trò, luồng nghiệp vụ, công nghệ, bảo mật, kiểm thử, hiệu năng, UI/UX, sản phẩm nộp và tiêu chí đánh giá. |
| `01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md`                                                | Nhiệm vụ TV1: nền tảng Core Service, Authentication, Authorization, User Management.                                                                                                      |
| `02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md`                                              | Nhiệm vụ TV2: cụm rạp, rạp, phòng, sơ đồ ghế vật lý, bảng giá, combo.                                                                                                                     |
| `03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md`                                                  | Nhiệm vụ TV3: phim, thể loại, suất chiếu, tìm kiếm, autocomplete và lọc.                                                                                                                  |
| `04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md`                                       | Nhiệm vụ TV4: trạng thái ghế theo suất, giữ ghế, booking, vé QR, tra cứu, hủy, check-in.                                                                                                  |
| `05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md`                                          | Nhiệm vụ TV5: Payment Service, Notification Service, báo cáo và tích hợp.                                                                                                                 |
| `06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md`                                                | Quy tắc chung: ownership, cấu trúc thư mục, API contract, database, security, test, Git/PR/commit, Docker, kế hoạch.                                                                      |
| `07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md`                                               | Đối chiếu yêu cầu với owner, rủi ro phân công, bằng chứng cần bàn giao và ưu tiên trong 160 giờ.                                                                                          |
| [08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md)               | Baseline hình ảnh UI.1 đã duyệt; quy tắc ownership, state/route/API và accessibility cho frontend.                                                                                        |
| [UI_CONTEXT_V2_PROPOSED.md](UI_CONTEXT_V2_PROPOSED.md)                                     | Ghi nhận UI.1 APPROVED và sáu nhóm UI.2 APPROVED; DESIGN.md tại root là nguồn chuẩn, review đặc tả UI.2 được TV1 xác nhận; gate tài liệu báo riêng và implementation chưa nghiệm thu.     |
| `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`                                                    | Các quyết định kỹ thuật TV1 đã chốt cho ID, API, scope, booking/payment, UI và CI; kèm đầu ra Giai đoạn 1 còn phải thực hiện.                                                             |
| `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`                                     | Đối chiếu yêu cầu/tiêu chí chấm với owner, minh chứng cần lưu và kiến thức mỗi TV phải giải thích khi bảo vệ.                                                                             |
| [`requirements/tv3-user-stories-use-cases.md`](requirements/tv3-user-stories-use-cases.md) | Bản Draft user stories/use cases TV3: actor, luồng chính/lỗi, tiêu chí nghiệm thu, điểm còn mở và review trước khi chốt contract.                                                         |
| [`database/tv3-erd.md`](database/tv3-erd.md)                                               | ERD Draft TV3: sơ đồ, cột, PK/FK, cardinality, constraint/index, overlap, thứ tự migration và điểm cần owner/consumer review.                                                             |
| [`api-contracts/tv3-api-contract.md`](api-contracts/tv3-api-contract.md)                   | Gói API contract TV3 Draft: 21 operation, request/response, quyền, mã lỗi, OpenAPI 3.1 và JSON success/error để owner/consumer review.                                                    |
| [`architecture/tv1-readiness.md`](architecture/tv1-readiness.md)                           | Bản tích hợp TV1: trạng thái thiết kế/foundation, sổ quyết định Draft, Definition of Ready, công việc P0–P2 và handoff từng thành viên.                                                   |
| [`api-contracts/tv1-auth-api.md`](api-contracts/tv1-auth-api.md)                           | Contract TV1 Auth/User/RBAC và Google OIDC (`/auth/google/*`, EXT-02); khớp runtime Core và [ADR-0003](adr/0003-google-oidc-customer-signup-and-recovery.md).                                                                                                                            |
| [`api-contracts/endpoint-registry.md`](api-contracts/endpoint-registry.md)                 | Registry và permission matrix từng endpoint TV1–TV5; đối chiếu cùng OpenAPI 3.1 thực tế sinh từ Zod tại `/openapi.json`.                                                                                                                                                                 |
| [`database/system-erd-and-order.md`](database/system-erd-and-order.md)                     | ERD tổng ba DB, owner từng bảng, vòng FK, thứ tự migration/seed; các bảng TV2–TV5 vẫn thuộc owner tương ứng.                                                                                                                                                                             |
| [Quản trị database và AI](database/database-governance-and-security.md)                    | Ma trận 37 bảng, trách nhiệm DBA và designer, role PostgreSQL, migration, credential và kiểm thử quyền (`GOV.1`/`GOV.2`).                                                                                                                                                                |
| [`adr/README.md`](adr/README.md)                                                           | Mục lục toàn bộ Architecture Decision Records (`ADR-0001`–`ADR-0005`): PII retention, VNPAY Sandbox/Refund/Manual Review, Google OIDC signup & recovery.                                                                                                                                  |
| [`deploy/cloud-cd-runbook.md`](deploy/cloud-cd-runbook.md)                                 | Quy trình CI/CD fail-closed, kiến trúc Cloudflare Worker + Render + Neon PostgreSQL 17 và biến môi trường triển khai Cloud (`RC.6`).                                                                                                                                                     |
| [`reports/testing-security-lighthouse-evidence.md`](reports/testing-security-lighthouse-evidence.md) | Báo cáo tổng hợp Lighthouse Desktop, quét bí mật `apps/web/dist`/Git, kiểm thử bảo mật `§3.1` và độ bao phủ CI `§3.2`.                                                                                                                                                            |
| [`testing/vnpay-sandbox-local.md`](testing/vnpay-sandbox-local.md)                         | Hướng dẫn cấu hình và kiểm thử VNPAY Sandbox trên máy local.                                                                                                                                                                                                                              |

## Cách sử dụng

1. Cả nhóm đọc 00_YEU_CAU_DO_AN_GOC_DAY_DU.md để nắm yêu cầu nguyên gốc.
2. Cả nhóm đọc quyết định nền trong 09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md, quy tắc chung 06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md và UI context 08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md trước khi code; agent đọc AGENTS.md. Các quyết định hình ảnh UI.1 đã duyệt được ghi trong UI_CONTEXT_V2_PROPOSED.md.
3. Mỗi thành viên đọc file nhiệm vụ tương ứng.
4. Trước khi triển khai module có phụ thuộc, chốt API contract và dữ liệu trong tài liệu chung hoặc docs/api-contracts/.
5. Khi có quyết định kiến trúc mới, cập nhật docs/adr/ và thông báo toàn nhóm.
6. Dùng 07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md để kiểm tra owner, việc tích hợp và minh chứng cần bàn giao; tài liệu phân công không tự chứng minh đã triển khai.
7. Mỗi TV dùng 10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md để chuẩn bị minh chứng và câu trả lời; cập nhật link PR/test/ảnh/số đo thật khi hoàn thành.

## Phân biệt yêu cầu gốc và đề xuất triển khai

- File `00_...` là nội dung nguồn được chuyển từ ảnh sang Markdown.
- Các file phân công và quy tắc chung có phần hướng dẫn triển khai. Quyết định nền tại `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md` đã được TV1 chốt; endpoint, DTO, migration và mock cụ thể trong file phân công vẫn là gợi ý cho đến khi provider/consumer duyệt contract. Yêu cầu gốc tại `00_...` giữ nguyên.

## Bàn giao prototype UI.1

Xem [hướng dẫn Prototype ZIP portable](UI_CONTEXT_V2_PROPOSED.md#prototype-zip-portable) để nhận gói từ TV1, kiểm tra hash và mở trên máy khác. Các file Markdown trong repository là tài liệu dùng chung. Tệp cinebook-ui1-final-approved.zip được TV1 chia sẻ riêng; đường dẫn D:/ trên máy TV1 chỉ là thông tin local, không phải link tải. ZIP không được đưa vào repository.

## Design system UI.2

TV1 đã duyệt UI2-D01–UI2-D06. Nguồn chuẩn là DESIGN.md tại root; hướng dẫn agent frontend ở apps/web/AGENTS.md. UI Context v2 giữ nghiên cứu và evidence UI.1, bảng palette cũ chỉ là lịch sử. TV1 đã xác nhận review đặc tả UI.2 và độc lập kiểm 98 tổ hợp contrast; gate kỹ thuật tài liệu được báo riêng; approval thiết kế không chứng minh UI.3+, API hay sản phẩm production đã chạy.

## UI.7B — Bàn giao shared UI

Tài liệu [UI.7B — Bàn giao shared UI](ui7b-shared-ui-handoff.md) mô tả API của các component dùng chung, yêu cầu accessibility, phạm vi sở hữu và hướng dẫn tích hợp cho các thành viên. Route showcase phát triển (`/__dev/shared-ui`) không phải là route production, và mọi thay đổi component dùng chung đều phải qua review và CI.
