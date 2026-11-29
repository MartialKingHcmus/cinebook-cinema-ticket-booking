# Đánh giá phân công và độ phủ yêu cầu

Đối chiếu với `00_YEU_CAU_DO_AN_GOC_DAY_DU.md` và phân công TV1–TV5. Đây là **đánh giá tài liệu**, không phải kết quả kiểm thử phần mềm: hiện repository mới có tài liệu và `AGENTS.md`, chưa có mã nguồn, Git repository, Docker, CI hay bản triển khai để xác nhận yêu cầu đã được thực hiện.

Ma trận chi tiết từng tiêu chí, minh chứng và nội dung cần hiểu khi bảo vệ nằm ở `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md`; các TV dùng file đó cùng phân công riêng của mình.

## Nhận xét chung

- Phân chia theo nghiệp vụ là hợp lý: TV1 nền tảng và tài khoản; TV2 cơ sở vật chất và giá; TV3 phim/lịch; TV4 đặt vé; TV5 hai dịch vụ phụ trợ và báo cáo. Các luồng chính đều có owner.
- Ranh giới ghế vật lý (TV2) và ghế theo suất (TV4), lịch chiếu (TV3) và đặt vé (TV4), booking (TV4) và payment (TV5) đã được nhận diện. Rủi ro còn lại nằm ở hợp đồng tích hợp, file dùng chung và dữ liệu xuyên module.
- 160 giờ **là tổng thời lượng nhóm theo đề**, không phải cam kết khối lượng đủ cho mọi ý tưởng chi tiết trong file phân công. TV4 có rủi ro cao nhất do concurrency và nhiều luồng người dùng; TV5 có ba mảng độc lập và tích hợp xuyên dịch vụ. Cần ưu tiên luồng bắt buộc, cùng hỗ trợ E2E/review, không thêm tính năng mở rộng trước khi luồng chính chạy được.

## Ma trận độ phủ

| Yêu cầu gốc | Owner chính | Người phối hợp/điểm cần nghiệm thu |
|---|---|---|
| SPA React, router, Context + `useReducer`, form, responsive, UI/UX | TV1 thiết lập app; mỗi TV làm UI feature | TV1 giữ app shell và quy ước; tất cả theo `08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`; TV4 thể hiện Flux trong booking; TV5 dùng Recharts. |
| Guest/customer, xác thực email, JWT/refresh, RBAC, user management | TV1 | TV5 gửi email; TV2/3/4/5 áp dụng scope ở endpoint. |
| Cụm rạp, phòng, ghế vật lý, bảng giá, combo | TV2 | TV1 gán nhân sự vào cụm; TV3 dùng room; TV4 dùng ghế/giá/combo. |
| Phim, thể loại, lịch chiếu, tìm kiếm/autocomplete/lọc | TV3 | TV2 cung cấp room/cinema; TV4 dùng showtime; chặn lịch chồng lấn. |
| Ghế theo suất, giữ ghế, guest/customer checkout, hủy/tra cứu, QR, check-in | TV4 | TV5 payment/email; TV2 giá/ghế; TV3 suất; cần test race/idempotency. |
| Payment mock, Notification, báo cáo | TV5 | TV4 xác nhận booking bằng event nội bộ; TV1 email auth; báo cáo Core dùng Core DB và Payment API. |
| OpenAPI 3.1, validation, log/request ID, health check | TV1 nền tảng; mỗi TV tài liệu API module | TV5 chịu trách nhiệm riêng ở Payment/Notification; CI kiểm tra đặc tả. |
| Security mục 3.1, unit/API/component/E2E, coverage | Mỗi TV module của mình; TV1 tích hợp CI | TV4/TV5 kiểm thử xuyên dịch vụ; tất cả ghi bằng chứng bảo mật; thống nhất path coverage `services/api` với giảng viên. |
| Compose, cloud, README, PDF, video, số liệu hiệu năng | TV1 điều phối tích hợp; mỗi TV đóng góp module và bằng chứng | TV5 cung cấp hai service/DB; TV2/3/4/5 góp demo; chia việc báo cáo ở bảng dưới. |

## Lỗ hổng phối hợp và cách xử lý

| Vấn đề | Trạng thái tài liệu sau rà soát | Việc cần chốt trước khi code phụ thuộc |
|---|---|---|
| File app/router/shared UI/lockfile/Compose dễ bị nhiều người sửa | Đã có owner và trình tự thay đổi trong `06` và `AGENTS.md`. | TV1 tích hợp PR file chung; owner feature gửi route export/contract. |
| Auth gán `user_cluster_assignments` qua FK tới `cinema_clusters` của TV2 | Đã chốt UUID, hai cấp cluster–cinema và thứ tự migration ở quyết định Giai đoạn 1. | TV2 tạo `cinema_clusters` trước; TV1 tạo bảng assignment sau. |
| Trang kết quả thanh toán và booking cùng chạm trạng thái đơn | Đã xác định TV5 sở hữu trang kết quả, TV4 sở hữu booking state/API; UI chỉ hiển thị trạng thái từ Core. | Chốt URL, DTO và polling/refetch. |
| Hủy booking, refund mock, doanh thu và tình trạng ghế có thể lệch | Chính sách cutoff/refund và định nghĩa báo cáo đã chốt trong `09`; protocol và owner ở `06`. | TV4/TV5 viết state transition/event contract và kiểm thử các trường hợp lỗi/trễ/lặp. |
| Demo, báo cáo và kiểm thử E2E chưa có người chịu trách nhiệm cụ thể | Đã thêm bảng phân công bằng chứng bên dưới. | Điền tên thật và deadline khi nhóm lập kế hoạch. |
| UI thiếu context thiết kế, quy tắc state và route | Đã bổ sung `08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`. | Chốt token/visual direction bằng một PR trước khi làm nhiều màn hình. |

## Phân công bằng chứng và tích hợp cuối kỳ

### Vai trò Võ Minh Khoa (TV1) khi điều phối và hỗ trợ TV4

- Điều phối các quyết định nền tảng và contract chung, giữ danh sách phụ thuộc/blocker, giúp các PR tích hợp đúng thứ tự; không cần điều phối mọi task nhỏ.
- Hoàn thành ownership TV1 trước: Core skeleton, config, auth/RBAC, shared middleware và CI nền tảng.
- Hỗ trợ TV4 bằng review thiết kế giữ ghế nguyên tử, ranh giới transaction, xác minh event payment và auth/scope check-in; cùng TV4 kiểm tra tích hợp với TV2/TV3/TV5.
- Giữ ranh giới rõ: TV4 viết và chịu trách nhiệm booking domain, migration, API, test race/idempotency và E2E booking. TV1 hỗ trợ review hoặc shared infrastructure, không cùng sở hữu các file module TV4.
- Chia lịch hỗ trợ thành các buổi review/unblock có mục tiêu; nếu TV1 bị trễ auth/core, ưu tiên hoàn thiện nền tảng để TV4 không phải chờ middleware hoặc contract.

Việc điều phối và hỗ trợ là trách nhiệm phối hợp, không cộng thêm một module nghiệp vụ vào TV1. Nhóm nên cân lại estimate của TV1 theo năng lực thực tế; bảng 160 giờ là phân bổ đề xuất, không phải thời lượng cố định.

| Chủ trì | Bàn giao cụ thể |
|---|---|
| TV1 | Monorepo, app shell, Core bootstrap, CI/Compose integration, README chạy chung, sơ đồ kiến trúc, CSR/SSR và danh sách PR/commit. |
| TV2 | ERD phần rạp/ghế/giá, dữ liệu mẫu, ảnh admin/tablet, test tính giá/ghế đôi, chỉ mục và `EXPLAIN ANALYZE` liên quan. |
| TV3 | Dữ liệu phim/lịch đủ demo, ảnh tìm kiếm mobile/desktop, test lọc và overlap, số liệu API lịch chiếu. |
| TV4 | Kịch bản E2E đặt vé/tra cứu/hủy/check-in, sơ đồ Flux booking, test race/idempotency, số liệu API ghế. |
| TV5 | Kịch bản E2E payment/email/báo cáo, bằng chứng HMAC/API key/service token, Mailpit, biểu đồ, cách tính doanh thu/occupancy. |
| Cả nhóm | Mỗi người viết phần báo cáo module mình, chạy security checklist của mình, review chéo, tham gia demo; TV1 chỉ tập hợp và kiểm tra bản cuối. |

## Thứ tự ưu tiên trong 160 giờ

1. Hoàn thiện user stories, ERD, contract/mock đã giao ở file TV1–TV5; áp dụng role/scope, ID và trạng thái đã chốt trong `09`. Tạo UI token và skeleton chạy được.
2. Hoàn thành 5 luồng nghiệp vụ mục 2.2 bằng một đường đi đơn giản nhưng thật; payment là mock và cập nhật ghế bằng polling.
3. Thêm test, OpenAPI, hardening, Docker/CI/cloud, báo cáo và video theo điều kiện nộp.
4. Chỉ làm WebSocket, cổng thật, Google login, trợ lý LLM sau khi toàn bộ tiêu chí bắt buộc đã được kiểm chứng.

**Chưa hoàn thành:** user stories, ERD, API contract/mock được review, token UI cụ thể, cách deploy và cách áp dụng coverage path cần giảng viên xác nhận; cùng mọi yêu cầu cần code hoặc số liệu chạy thực tế. ID, cấu trúc rạp, TTL, chính sách hủy/refund, trạng thái nền và định nghĩa báo cáo đã được TV1 chốt ở `09`. Không đánh dấu hoàn thành chỉ vì đã có owner hoặc quyết định.
