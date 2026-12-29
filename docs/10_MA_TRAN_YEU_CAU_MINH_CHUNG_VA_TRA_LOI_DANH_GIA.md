# Ma trận yêu cầu, minh chứng và chuẩn bị trả lời đánh giá

Đọc cùng `00_YEU_CAU_DO_AN_GOC_DAY_DU.md` (nguồn yêu cầu), `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md` (quyết định nền) và file TV của mình. **Đây là checklist bàn giao và chuẩn bị bảo vệ, không phải tuyên bố đã làm xong.** Mỗi TV lưu đường dẫn PR, test output, ảnh, báo cáo hoặc URL thật vào bảng theo dõi khi triển khai; không điền kết quả tưởng tượng. Chủ trì là người bảo đảm có minh chứng, không nhất thiết tự làm mọi thao tác.

## 1. Chức năng bắt buộc và 5 luồng demo — 40% chức năng

| Yêu cầu/luồng từ đề | Chủ trì; phối hợp | Minh chứng cần có | Phải giải thích được |
|---|---|---|---|
| Admin thiết lập cụm rạp, phòng/ghế, thể loại/phim, giá/combo, suất | TV2 phần rạp/giá; TV3 phim/suất; TV1 auth/admin | Seed + E2E hoặc video thao tác trọn luồng; dữ liệu thật trên UI/API; ảnh admin | Thứ tự tạo dữ liệu, FK/constraint, quyền admin và cách tránh lịch chồng lấn. |
| Đăng ký → xác thực email → đăng nhập → lịch sử vé | TV1; TV5 email; TV4 lịch sử | Mailpit, E2E thành công/lỗi, test refresh và DTO hồ sơ | Access/refresh token khác nhau thế nào, email verified được kiểm tra ở đâu, lịch sử vé lọc theo user ra sao. |
| Customer tìm/lọc phim, chọn ghế/combo, thanh toán, nhận vé | TV3 tìm/lọc; TV4 checkout/vé; TV2 ghế/giá; TV5 payment/email | E2E trên Compose, email QR ở Mailpit, test giá server và tranh ghế | Trạng thái ghế theo suất, 7 phút hold, transaction, idempotency, nguồn giá và thời điểm cấp vé. |
| Guest checkout không cần tài khoản, tra cứu/hủy theo mã | TV4; TV5 payment/refund/email; TV1 review bảo mật | E2E guest; mã đặt chỗ; DTO che PII; thử sai mã/email, rate limit, hủy trước/sau cutoff | Vì sao guest không cần JWT, cách chống đoán mã/IDOR, hoàn tiền và mở ghế lại. |
| Manager tạo/mở bán suất; staff xem khách và check-in | TV3 lịch; TV4 check-in; TV1 scope | E2E manager/staff đúng và sai cluster; quét QR lần hai bị từ chối | Role và cluster scope, trạng thái `on_sale → started → completed`, check-in nguyên tử. |
| Admin quản lý đặt chỗ toàn hệ thống, manager xem theo cụm (00 §2.1) | TV4 triển khai; TV1 review role/scope; TV5 refund | UC-TV4-06/T4-05, API list/detail/cancel, test 403/404, count theo cụm, cutoff/refund và DTO không lộ PII | Vì sao scope áp trước phân trang, cách ngăn IDOR và tái sử dụng hủy/refund |
| Báo cáo doanh thu, vé bán, lấp đầy theo phim/rạp/thời gian | TV5; TV4 booking/ticket; TV2 ghế; TV3 phim/suất | Dashboard, API + test số liệu mẫu, ảnh biểu đồ, case refund/0 ghế | Công thức KPI, vì sao Core lấy payment facts qua API, cách lọc cluster và đối soát. |

## 2. Kiến trúc API/tài liệu — 15%; Front-end — 10%

| Yêu cầu | Chủ trì; phối hợp | Minh chứng cần có | Phải giải thích được |
|---|---|---|---|
| SOA: 1 SPA, 3 Express service, 3 DB riêng; REST JSON | TV1 kiến trúc; TV5 Payment/Notification; TV4 tích hợp | Sơ đồ service/DB và luồng gọi, Compose, health endpoints; request ID xuyên service | Vì sao chia 3 service, dữ liệu service nào sở hữu, tại sao không truy vấn DB chéo. |
| MVC/layering, REST method/status, phân trang/lọc, Zod | TV1 quy ước; TV2–TV5 API của mình | API contract + test success/error cho endpoint chính; ví dụ 400/401/403/404/409/422, pageSize ≤ 100 | Route/controller/service/repository làm gì; validation và phân quyền ở đâu; vì sao trả từng mã lỗi. |
| OpenAPI 3.1 sinh từ schema, Swagger UI, tài liệu khớp code | Mỗi TV endpoint mình; TV1 tích hợp; TV5 hai service riêng | OpenAPI generated, CI lint, Swagger UI local/cloud, ví dụ request/response thật | Schema nào là nguồn, cách giữ OpenAPI đồng bộ khi đổi API. |
| React SPA, CSR/SSR, Data Router route object/loader/action/lồng nhau | TV1 app shell/router; mỗi TV route feature | Cây route, route lazy, ví dụ loader/action, số đo so sánh CSR/SSR trong PDF | Vì sao SPA render client; khi nào SSR hợp lý cho trang chia sẻ; phương pháp đo và giới hạn so sánh. |
| Flux với Context + `useReducer`, state đúng nơi, hooks/side effects | TV4 luồng booking; TV1 review app state; mỗi TV feature mình | Sơ đồ Flux booking, reducer test, minh họa server state/URL/Context/local state | Dữ liệu nào do server quyết định, khi nào invalidate Query, vì sao draft Context không quyết định ghế/giá. |
| React Hook Form + Zod; shadcn/ui, Tailwind 4, Recharts | Mỗi TV UI feature; TV1 shared UI; TV5 chart | Form validation/server error test; component/ảnh; chart dashboard | Component nào tái sử dụng, quy tắc token, validate client khác server thế nào. |

## 3. Bảo mật và kiểm thử — 15%

Mục 3.1 của đề yêu cầu **mã xử lý, phép thử và kết quả ghi trong PDF cho từng vấn đề**. TV1 giữ bảng tổng hợp, owner giữ bằng chứng module mình.

| Vấn đề bảo mật | Owner minh chứng; người phối hợp | Bằng chứng tối thiểu theo đề |
|---|---|---|
| JWT 15 phút, memory-only, kiểm chữ ký/`iss`/`aud`/`exp`/algorithm | TV1 | Test payload sửa, token hết hạn, `alg: none` đều 401; ảnh/code không lưu access token persistent. |
| Refresh hash, cookie, rotation/reuse/revoke family | TV1 | Test dùng lại token cũ → 401, cả family bị thu hồi; cookie flags và logout/đổi mật khẩu/khóa user. |
| RBAC, cluster scope, IDOR | TV1 middleware; TV2–TV5 endpoint của mình | Customer gọi admin API, manager/staff ngoài cluster, đổi booking/ticket ID → 403 hoặc 404 theo policy (tài nguyên người khác: 404). |
| Injection, XSS, input validation | Mỗi TV API/UI mình; TV5 email template | Test input SQL trong `q`/`sort`, `<script>` trong phim/tên người; Knex binding, sort allowlist, Zod, React/email escape. |
| CSRF/CORS | TV1; TV5 nếu service có cookie/client origin | Origin lạ bị từ chối; `/auth/refresh` từ origin lạ → 403; CORS allowlist. |
| DoS/rate/body/timeout | TV1 baseline; TV4 hold/lookup/check-in; TV5 inter-service timeout | Login quá mức → 429, body lớn → 413; pageSize cap, DB statement timeout, rate limit route nhạy cảm. |
| API key, HMAC webhook, Ed25519 service token | TV5; TV4 receiver; TV1 hỗ trợ khóa/config | API key sai; HMAC sai/quá 5 phút/event trùng; token sai `aud`/`scope`/hết hạn; bí mật khác nhau giữa môi trường. |
| DTO/PII, lỗi 500, security headers/cache/HTTPS | Mỗi TV DTO; TV1 middleware; TV5 email | Response không có password/token hash; guest lookup che PII; 500 không lộ stack; headers/no-store/HTTPS. |
| Env, log, dependency | TV1 CI/config; mỗi TV kiểm module | `.env` không commit; secret không nằm trong SPA `dist`/log; `npm audit` trong CI. |

| Kiểm thử theo mục 3.2 | Chủ trì | Minh chứng tối thiểu |
|---|---|---|
| Unit Vitest | Mỗi TV module mình | ≥ 8 trường hợp mỗi module cho hàm thuần, reducer, tính giá, chữ ký, Zod tùy module. |
| API integration Supertest + DB test riêng | Mỗi TV endpoint mình | Mỗi endpoint chính ≥ 1 success và ≥ 1 error; ảnh/log CI, DB test không dùng DB dev. |
| Component React Testing Library | TV1 form/shared; TV4 SeatMap; owner DataTable sử dụng thực tế | ≥ 2 component theo đề; chuẩn bị cả form (validation + server error), SeatMap và DataTable để không bỏ loại được nêu. |
| Playwright E2E trên Compose | TV1 điều phối; TV2–TV5 chủ trì bước mình | 5 luồng mục 2.2 chạy trên Compose trong mỗi PR CI; video/screenshot khi lỗi. |
| Coverage Core ≥ 60% tạm áp dụng | TV1 pipeline; mỗi TV test Core module | Coverage report CI + PDF; hỏi giảng viên cách tính path `services/api` của đề gốc trong monorepo. |

## 4. Hiệu năng, UI, vận hành và sản phẩm nộp — 5% UI + 10% quy trình/triển khai + 5% báo cáo/demo


**Nghiệm thu thiết kế UI.1:** TV1 đã duyệt 10 quyết định hình ảnh và SeatView cuối. Screenshot và report của prototype chỉ là evidence thiết kế; không đánh dấu hoàn thành frontend production hoặc tiêu chí UI của đồ án.

| Yêu cầu | Chủ trì; phối hợp | Minh chứng cần có | Phải giải thích được |
|---|---|---|---|
| Index, phân trang, N+1, Knex pool, compression | TV1 pool/compression; TV2–TV5 truy vấn mình | Migration index, `EXPLAIN ANALYZE` cho truy vấn đại diện, API list dưới 200 ms với dữ liệu mẫu | Vì sao chọn index, N+1 xuất hiện ở đâu, điều kiện đo/khối lượng dữ liệu. |
| Seat availability dưới 100 ms; lazy route, initial bundle ≤ 250 KB gzip; poster lazy | TV4 API ghế; TV1 bundle; TV3 poster | Số đo API ghế, bundle analyzer/build output gzip, Lighthouse desktop ≥ 80 | Vì sao ghế cần nhanh, route nào tách bundle, ảnh không gây layout shift. |
| `autocannon` lịch chiếu/ghế | TV3 lịch; TV4 ghế | **Mở rộng theo đề**: lệnh, dữ liệu mẫu và kết quả nếu thực hiện | Điều kiện đo và ý nghĩa p95/throughput; không trình bày như yêu cầu bắt buộc. |
| Responsive, accessibility, phản hồi UI, định dạng VND/giờ Việt Nam | Mỗi TV UI mình; TV1 token/shared | Ảnh trang khách ở 360/768/1280 px; admin từ tablet; keyboard, contrast AA, label/error, alt, loading/error/empty/success | Vì sao chọn thứ bậc thị giác, cách người dùng xử lý lỗi và truy cập bằng bàn phím. |
| Env validation, health, log JSON/request ID, module README | TV1 nền tảng; TV5 hai service; mỗi TV README module | Health/ready response, log mẫu đã che PII, README chức năng/endpoint/bảng/test | Làm sao phát hiện service lỗi, truy vết request xuyên 3 service. |
| GitHub PR/commit đủ 5 người, Docker Compose, cloud | TV1 điều phối; mỗi TV commit/PR; TV5 hai service | Link repo cấp quyền giảng viên, PR review/CI, `docker compose up` từ DB trống tự migrate/seed, URL SPA và Swagger UI công khai | Cách chạy từ đầu, cách xử lý secret/deploy, đóng góp cá nhân có thể đối chiếu. |
| PDF báo cáo và video ≤ 15 phút | TV1 tổng hợp; mỗi TV viết phần mình | PDF đủ user story/use case, SOA, CSR/SSR có số đo, API/OpenAPI, ERD/index, route/Flux, ảnh, security/test/coverage/perf, quy trình; video 5 luồng trên cloud | Giải thích số liệu thật và phần mình đã làm; không đọc thuộc lòng một đoạn chung. |

## 5. Mỗi TV cần hiểu để trả lời khi bảo vệ

| TV | Kiến thức phải tự giải thích | Minh chứng cá nhân tối thiểu cần giữ |
|---|---|---|
| **TV1 – Võ Minh Khoa (trưởng nhóm)** | SOA/3 DB, Core bootstrap/MVC, JWT–refresh–RBAC–cluster scope, CORS/CSRF, OpenAPI/CI/Compose, CSR/SSR và state Front-end. | PR/commit auth và nền tảng; sơ đồ kiến trúc; test JWT/refresh/IDOR; CI/coverage; Compose/cloud; số đo CSR/SSR. |
| **TV2 – Bùi Nhật Bảo** | ERD cluster–cinema–room–seat, ghế đôi và giá theo nhóm, constraint/index/migration, snapshot giá, admin quyền cấu hình. | PR/commit module, ERD phần mình, API/test giá/ghế, ảnh admin/seat layout, `EXPLAIN ANALYZE`. |
| **TV3 – Lê Hoàng Nam** | Tìm kiếm/autocomplete/filter, phân trang/index, UTC và ngày Việt Nam, chống suất chồng lấn, quyền manager theo cluster. | PR/commit module, mock/contract showtime, test overlap/filter, ảnh mobile, số đo API danh sách. |
| **TV4 – Trương Lê Vũ Hoàng** | Hold nguyên tử/TTL, concurrency, idempotency, booking state, guest bảo mật, QR/check-in, Flux Context/reducer. | PR/commit module, test hai khách tranh ghế/callback lặp/check-in lặp, E2E booking, sơ đồ Flux, số đo API ghế. |
| **TV5 – Huỳnh Vĩnh An** | Hai service/DB riêng, so sánh API key–HMAC–service token và vì sao dùng ở từng chiều gọi, webhook/retry/refund, Mailpit/QR, payment facts và công thức KPI. | PR/commit Payment/Notification/Reports, test HMAC/replay/scope, Mailpit, dashboard, E2E payment/email và số liệu KPI. |

Mỗi người nên trả lời được: **mình sở hữu gì, quyết định kỹ thuật quan trọng nhất là gì, đã kiểm thử trường hợp lỗi nào, số liệu lấy bằng cách nào, và giới hạn hiện tại là gì**. TV1 tổng hợp bộ minh chứng nhưng không thay các TV trình bày phần đóng góp của họ; điểm cá nhân dựa trên đóng góp và phần trả lời theo mục 4.2 của đề.

## 6. Cách theo dõi khi triển khai

Tạo một bảng theo dõi với các cột `yêu cầu | owner | PR/code | test/ảnh/số đo | PDF mục/trang | trạng thái | người review`. Chỉ đánh dấu hoàn thành khi có liên kết hoặc số liệu thực tế. Nếu một yêu cầu bị bỏ hoặc đổi cách làm, ghi lý do và ảnh hưởng tới tiêu chí chấm; không xóa yêu cầu khỏi bảng.

| Tiêu chí chấm | Owner tổng hợp | PR/code | Test/ảnh/số đo | PDF mục/trang | Trạng thái | Reviewer |
|---|---|---|---|---|---|---|
| Chức năng 40% và 5 luồng | TV1 + TV2–TV5 | PR #96, #99, #100, #101, #102, #114, #118, #137–#142 (`origin/develop @ 6affd8d`) | CI `Compose E2E & Verification` run `52569916277` (5/5 luồng Playwright + Mailpit) PASS | Chốt khi dàn PDF cuối | Hoàn thành code & CI | TV1–TV5 |
| API/kiến trúc/tài liệu 15% | TV1 + owner API | 3 services SOA + OpenAPI 3.1 generated (`openapi:check` PASS) | `npm run openapi:check`, `docs:check`, Swagger UI & Cloud URLs (`cloud-cd-runbook.md`) | Chốt khi dàn PDF cuối | Hoàn thành code & CI | TV1 + owner API |
| Front-end 10% | TV1 + owner UI | SPA React 19 + Data Router + TanStack Query + Flux Booking + SSR `/share/movies/:id` | CI `52569916289` (`web` line coverage `75.79%`), Compose `52569916277` initial JS+CSS `206,989 B < 250,000 B`, `measure-csr-ssr-and-assets.mjs` PASS | Chốt khi dàn PDF cuối | Hoàn thành code & CI | TV1 + owner UI |
| Bảo mật/kiểm thử 15% | TV1 + owner module | `docs/reports/testing-security-lighthouse-evidence.md`, `GOV.1`/`GOV.2`, `vitest.config.js` (`lines ≥ 60%`) | CI `52569916289` (artifact `18166290860`): Web `75.79%`, Core `83.15%` (`820 pass/24 skipped`), Notification `89.24%`, Payment `94.43%` (`172 pass`); `npm audit`: 0 vulns; `dist/` 0 secrets trong SPA bundle & Git pathspec `.env`: 0 tệp | Chốt khi dàn PDF cuối | Hoàn thành minh chứng (theo phạm vi ghi rõ) | TV1 + TV2 |
| UI/responsive 5% | TV1 + owner UI | PR #114, #118, #141 (`DESIGN.md` + WCAG AA + responsive 360/768/1280 px) | Lighthouse `13.9.1` Desktop trên Cloud RC.4 (`main @ a5279ed`): Performance **85/100**, Accessibility **100/100** (audit tự động trang chủ `/`), Best Practices **100/100**; kèm `tokens.test.js` (98 cặp WCAG AA) & keyboard tests | Chốt khi dàn PDF cuối | Hoàn thành minh chứng (theo phạm vi ghi rõ) | TV1 + owner UI |
| Quy trình/triển khai 10% | TV1 + cả nhóm | GitHub PR/review đủ 5 TV, Docker Compose, Cloud CD (`deploy-cloud.yml`) | `https://cinebook-web.cinebook-hoang.workers.dev/` (RC.4 `a5279ed`), CI `52569916289` & `52569916277` PASS | Chốt khi dàn PDF cuối | Hoàn thành code & Cloud | TV1 + TV4 |
| Báo cáo/demo 5% | TV1 + cả nhóm | Bộ báo cáo `docs/reports/*` (`EXPLAIN ANALYZE`, Autocannon, Lighthouse, Security, Coverage) | Đủ số liệu thực đo có provenance rõ; còn bước xuất PDF tổng & quay video ≤ 15 phút | Đang biên soạn PDF | Đang tổng hợp PDF/Video | Cả nhóm |

Tách thêm dòng cho từng yêu cầu ở các mục 1–4 khi bắt đầu triển khai; bảng trên chỉ là mục lục tiến độ theo tiêu chí chấm.
