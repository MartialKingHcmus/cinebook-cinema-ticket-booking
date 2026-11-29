# CINEMA TICKET BOOKING SYSTEM – TOÀN BỘ YÊU CẦU ĐỒ ÁN GỐC

> Tài liệu này chép lại toàn bộ nội dung chữ và bảng đọc được từ 11 hình ảnh người dùng cung cấp. Nội dung yêu cầu được giữ đầy đủ, không tóm tắt. Các tiêu đề, gạch đầu dòng và bảng được định dạng lại bằng Markdown để dễ đọc và tra cứu.
>
> Lưu ý: watermark, hình nền và cách trình bày đồ họa của ảnh không phải nội dung yêu cầu nên không được đưa vào văn bản.

---

# 1. Mục tiêu

- Vận dụng tổng hợp kiến thức của học phần để phân tích, thiết kế, xây dựng, kiểm thử và triển khai một ứng dụng web hoàn chỉnh gồm front-end SPA bằng ReactJS và back-end RESTful API bằng Node.js, Express.js, PostgreSQL theo kiến trúc hướng dịch vụ (SOA).
- Xây dựng giao diện có cấu trúc rõ ràng, responsive bằng HTML, CSS (Flexbox, Grid), Tailwind CSS và thư viện shadcn/ui, tuân thủ các nguyên lý thiết kế web; phân biệt và lựa chọn hợp lý giữa CSR và SSR.
- Tổ chức front-end thành các component module hóa, tái sử dụng được; quản lý vòng đời, hooks, side effects, component thuần khiết; tổ chức luồng dữ liệu theo mẫu Flux với Context và `useReducer`; đồng bộ dữ liệu giữa các thành phần; xây dựng biểu mẫu với react-hook-form và zod; xây dựng SPA với React Router (route object, Data Router, route lồng nhau).
- Thiết kế API chuẩn mực (phương thức HTTP, mã trạng thái, phân trang, lọc), kiểm chứng dữ liệu đầu vào phía server, ghi nhật ký giám sát, tài liệu hóa API bằng OpenAPI/Swagger và tự động hóa việc cập nhật tài liệu.
- Xây dựng cơ chế xác thực, phân quyền nâng cao với JWT và refresh token; bảo mật lời gọi giữa các dịch vụ (server-to-server) bằng API key, chữ ký HMAC và token dịch vụ.
- Đóng gói ứng dụng bằng Docker, cấu hình qua biến môi trường, triển khai lên cloud (Vercel, Render hoặc DigitalOcean); kiểm thử toàn diện và bảo đảm an toàn, bảo mật cho ứng dụng.

# 2. Yêu cầu

- Xây dựng ứng dụng web “Cinema Ticket Booking System” – nền tảng đặt vé xem phim trực tuyến cho một chuỗi rạp chiếu phim tại Việt Nam, cho phép:
  - Khách hàng tìm phim và suất chiếu với gợi ý tự động (autocomplete), lọc theo rạp, ngày, định dạng (2D, 3D, IMAX), khung giờ.
  - Chọn ghế trên sơ đồ phòng chiếu trực quan (ghế thường, VIP, ghế đôi); trạng thái ghế được đồng bộ liên tục trong lúc chọn.
  - Đặt vé trọn vẹn: chọn ghế, chọn bắp nước, nhập thông tin, thanh toán qua dịch vụ thanh toán giả lập và nhận vé điện tử có mã QR qua email; hủy vé theo chính sách.
  - Đặt vé không cần tài khoản (guest checkout) và tra cứu vé bằng mã đặt chỗ.
  - Quản trị viên quản lý cụm rạp, phòng chiếu, phim, suất chiếu, bảng giá, đặt chỗ, người dùng; quản lý rạp vận hành cụm rạp của mình; nhân viên soát vé (check-in) khán giả.
  - Thống kê doanh thu, số vé bán, tỉ lệ lấp đầy theo phim, theo rạp và theo thời gian.
- Quy mô: nhóm 4–5 sinh viên, tổng thời lượng 160 giờ cho cả nhóm.
- Hệ thống gồm một SPA React và 3 dịch vụ Express (dịch vụ lõi, dịch vụ thanh toán, dịch vụ thông báo) giao tiếp qua RESTful API có đặc tả OpenAPI; chạy được bằng lệnh `docker compose up` và được triển khai lên cloud với URL công khai.
- Các yêu cầu bắt buộc bao phủ mọi nội dung học phần và các luồng nghiệp vụ chính; những tính năng nâng cao hơn (cập nhật ghế thời gian thực bằng WebSocket, cổng thanh toán thật, trợ lý ảo dùng LLM, đăng nhập Google, ...) được xếp vào nhóm mở rộng.

## 2.1. Vai trò người dùng

| Vai trò | Mô tả | Quyền chính |
|---|---|---|
| Khách vãng lai (guest) | Người dùng chưa đăng nhập | Xem phim, lịch chiếu; tìm kiếm; đặt vé không cần tài khoản; tra cứu và hủy vé bằng mã đặt chỗ. |
| Khách hàng (customer) | Người dùng đã đăng ký và xác thực email | Các quyền của khách vãng lai; quản lý hồ sơ; xem lịch sử đặt vé; thông tin đặt vé được điền sẵn. |
| Nhân viên rạp (staff) | Nhân viên được gán cho một cụm rạp | Soát vé và xem danh sách khán giả của các suất chiếu của cụm rạp mình. |
| Quản lý rạp (manager) | Người quản lý một cụm rạp | Quyền của nhân viên; quản lý suất chiếu, xem đặt chỗ và báo cáo của cụm rạp mình. |
| Quản trị viên (admin) | Người quản lý toàn hệ thống | Toàn quyền: cụm rạp, phòng chiếu, phim, bảng giá, suất chiếu, đặt chỗ, người dùng, báo cáo. |

## 2.2. Luồng nghiệp vụ chính

- **Thiết lập hệ thống:** admin đăng nhập → tạo cụm rạp → tạo phòng chiếu và sơ đồ ghế → nhập thể loại, phim → cấu hình bảng giá, combo bắp nước → lập lịch suất chiếu.
- **Đăng ký tài khoản:** đăng ký → xác thực email → đăng nhập → xem lịch sử đặt vé.
- **Đặt vé (khách hàng):** tìm phim/suất chiếu → chọn suất chiếu → chọn ghế → chọn bắp nước → kiểm tra thông tin → thanh toán → nhận vé điện tử.
- **Đặt vé (khách vãng lai):** tìm phim/suất chiếu → chọn suất chiếu → chọn ghế → chọn bắp nước → nhập thông tin (không cần tài khoản) → thanh toán → nhận vé điện tử → tra cứu vé bằng mã đặt chỗ.
- **Vận hành suất chiếu:** quản lý rạp tạo suất chiếu → gán phòng chiếu → mở bán (on_sale) → khán giả đặt vé → nhân viên soát vé → suất chiếu bắt đầu (started) → kết thúc (completed).

## 2.3. Công nghệ sử dụng

| Thành phần | Công nghệ | Ghi chú |
|---|---|---|
| Front-end | React 19, Vite; JavaScript (ES2023, JSX) | Có thể dùng TypeScript nếu cả nhóm thống nhất. |
| Định tuyến, dữ liệu | React Router 8 (Data Router); TanStack Query 5 | Route object, loader, action, route lồng nhau; cache và đồng bộ dữ liệu server. |
| Giao diện | HTML5, CSS3 (Flexbox, Grid); Tailwind CSS 4; shadcn/ui; Recharts | Thành phần shadcn/ui được sao chép vào mã nguồn và tùy biến. |
| Biểu mẫu | react-hook-form, zod (`@hookform/resolvers`) | Có thể thay react-hook-form bằng Formik. |
| Back-end | Node.js 22 LTS trở lên, Express.js 5 | Dùng ES Module (`"type": "module"`). |
| CSDL | PostgreSQL 17; Knex 3 (query builder, migration, seed) | Có thể thay Knex bằng ORM/query builder khác nếu giảng viên đồng ý. |
| Kiểm chứng, tài liệu API | zod 4 (dùng chung FE/BE); zod-to-openapi; swagger-ui-express; Redocly CLI | Đặc tả OpenAPI 3.1 sinh tự động từ schema. |
| Xác thực, bảo mật | bcrypt, jose (JWT), cookie-parser, helmet, cors, express-rate-limit | Chi tiết tại mục 3.1. |
| Ghi nhật ký | pino, pino-http | Log dạng JSON, có mã request. |
| Email, vé điện tử | Nodemailer, qrcode; Mailpit (hộp thư giả lập) | Không cần tài khoản email thật để demo. |
| Kiểm thử | Vitest, Supertest, React Testing Library, Playwright | Chi tiết tại mục 3.2. |
| Triển khai | Git (GitHub), Docker, Docker Compose, GitHub Actions; Vercel (SPA); Render hoặc DigitalOcean (dịch vụ, PostgreSQL) | Đóng gói bằng Docker và triển khai lên cloud. |

### Ràng buộc chung

- Giao diện chính là SPA React render phía client; không dùng framework full stack (Next.js, React Router ở chế độ framework) cho phần chính; SSR chỉ dùng cho trang chia sẻ.
- Mọi dữ liệu trao đổi qua REST API dạng JSON được mô tả trong đặc tả OpenAPI; SPA không truy cập CSDL trực tiếp; mỗi dịch vụ chỉ đọc, ghi CSDL của chính nó.
- Không lưu bí mật (mật khẩu CSDL, khóa ký JWT, API key, SMTP) trong mã nguồn; dùng biến môi trường, chỉ commit `.env.example`. Biến `VITE_*` được nhúng vào bundle phía client nên không được chứa bí mật.
- Giao diện hiển thị thời gian theo múi giờ `Asia/Ho_Chi_Minh` và số tiền bằng đồng Việt Nam (VND).
- Giao diện tiếng Việt có dấu; mã nguồn, tên bảng, cột, endpoint và trường JSON đặt tên tiếng Anh.

# 3. Yêu cầu phi chức năng

## 3.1. Bảo mật

Mỗi vấn đề bảo mật dưới đây phải có biện pháp xử lý trong mã nguồn và được kiểm thử, ghi kết quả vào báo cáo:

| Vấn đề | Yêu cầu bắt buộc | Cách kiểm thử |
|---|---|---|
| Xác thực bằng JWT | Access token hạn 15 phút, chỉ giữ trong bộ nhớ; khóa ký từ biến môi trường (≥ 32 byte); kiểm tra chữ ký, `iss`, `aud`, `exp`, danh sách thuật toán cho phép. | Sửa payload, dùng token hết hạn, token `alg: none` → 401. |
| Refresh token | Chuỗi ngẫu nhiên lưu dạng băm; cookie `HttpOnly`, `Secure`, `SameSite=Strict`, giới hạn `Path`; xoay vòng, phát hiện dùng lại và thu hồi cả họ token; thu hồi khi đăng xuất, đổi mật khẩu, khóa tài khoản. | Dùng lại refresh token cũ → 401 và các phiên cùng họ bị đăng xuất. |
| Phân quyền, IDOR | `authorize`, `scopeToCinema` trên mọi endpoint cần bảo vệ (kiểm tra ở server, không chỉ ẩn nút); kiểm tra quyền sở hữu đặt chỗ, vé; trả 404 cho tài nguyên của người khác. | Customer gọi API quản trị; manager rạp A sửa dữ liệu rạp B; đổi mã đặt chỗ trên URL. |
| Injection, XSS | Truy vấn qua Knex với tham số ràng buộc; cột sắp xếp lấy từ danh sách cho phép; kiểm chứng mọi đầu vào bằng zod; React tự escape, không dùng `dangerouslySetInnerHTML` với dữ liệu người dùng; escape dữ liệu trong trang SSR và email. | Nhập `' OR 1=1 --` vào `q`, `sort`; nhập `<script>` vào tên phim, họ tên người đặt. |
| CSRF, CORS | API dùng header `Authorization` nên không bị CSRF; các endpoint dùng cookie (`/auth/refresh`, `/auth/logout`) kiểm tra `Origin`; CORS chỉ cho phép origin cấu hình sẵn, không dùng `*` khi bật credentials. | Gửi request từ origin lạ → bị từ chối; biểu mẫu từ trang khác gọi `/auth/refresh` → 403. |
| Denial of Service | Rate limit toàn cục và theo route (đăng nhập, quên mật khẩu, tra cứu, giữ ghế, soát vé); giới hạn kích thước body, `pageSize` ≤ 100; `statement_timeout` của PostgreSQL; timeout cho lời gọi giữa các dịch vụ; chống giữ ghế ảo. | Gửi liên tục request đăng nhập → 429; body quá lớn → 413. |
| Bảo mật server-to-server | API key (so sánh an toàn thời gian), webhook ký HMAC có thời điểm và mã sự kiện (chống giả mạo, phát lại), token dịch vụ ký Ed25519 có `aud`, `scope`, hạn 60 giây; mỗi môi trường dùng bí mật riêng. | Webhook sai chữ ký hoặc quá 5 phút → 401; token dịch vụ sai `aud` → 401. |
| Dữ liệu từ server đến client | DTO chỉ trả trường cho phép; che bớt thông tin cá nhân ở trang tra cứu; không lộ stack trace, thông điệp lỗi CSDL; helmet (CSP, HSTS, nosniff); HTTPS; `Cache-Control: no-store` cho dữ liệu cá nhân. | Kiểm tra response không có `password_hash`, `token_hash`; gây lỗi 500 và xem nội dung trả về. |
| Bí mật cấu hình, thư viện | Biến môi trường; `.env` không được commit; không ghi log mật khẩu, token, API key; `npm audit` trong CI. | Rà soát lịch sử Git, log; tìm chuỗi bí mật trong thư mục `dist` của SPA. |

## 3.2. Kiểm thử

Các module phải được kiểm thử; CI chạy toàn bộ kiểm thử ở mỗi Pull Request:

| Loại kiểm thử | Công cụ | Yêu cầu tối thiểu |
|---|---|---|
| Đơn vị (unit) | Vitest | Hàm thuần khiết: reducer, quy tắc ghế lẻ, tính giá, xác minh chữ ký, schema zod; mỗi module ≥ 8 trường hợp. |
| Tích hợp API | Vitest + Supertest, CSDL kiểm thử riêng | Mỗi endpoint chính có ít nhất một trường hợp thành công và một trường hợp lỗi (400, 401, 403, 404, 409 hoặc 422). |
| Component | React Testing Library | Tối thiểu 2 component: biểu mẫu (kiểm chứng, hiển thị lỗi từ server), SeatMap, DataTable. |
| End-to-end | Playwright | Các luồng nghiệp vụ chính tại mục 2.2; chạy trên bản Docker Compose. |
| Bảo mật | Danh sách kiểm thử mục 3.1, `npm audit` | Ghi kết quả từng mục vào báo cáo. |

- Độ bao phủ mã (coverage) của `services/api` tối thiểu 60%; báo cáo coverage đính kèm trong báo cáo cuối.

## 3.3. Hiệu năng

- Chỉ mục cho các cột dùng để lọc, sắp xếp, nối bảng; mọi danh sách đều phân trang; tránh truy vấn N+1; dùng connection pool của Knex; nén response (`compression`).
- Front-end: tách bundle theo route (`lazy`); bundle tải ban đầu ≤ 250 KB (gzip); ảnh poster có `loading="lazy"` và kích thước cố định để tránh xô lệch bố cục; cache dữ liệu bằng TanStack Query, không gọi lại API không cần thiết.
- Mục tiêu với dữ liệu mẫu: API danh sách dưới 200 ms, API trạng thái ghế dưới 100 ms; điểm Lighthouse Performance của trang chủ trên desktop từ 80 trở lên.
- Đo tải đơn giản bằng autocannon cho API lịch chiếu và API trạng thái ghế, ghi kết quả vào báo cáo [mở rộng].

## 3.4. Giao diện và khả năng sử dụng

- Áp dụng nguyên lý thiết kế web: phân cấp thị giác rõ (tiêu đề, nút chính nổi bật), nhất quán (một bộ thành phần shadcn/ui, một thang khoảng cách), căn lề và khoảng trắng hợp lý, phản hồi tức thì cho mọi thao tác (trạng thái đang tải, thông báo thành công/lỗi), phòng tránh lỗi (xác nhận trước thao tác không hoàn tác được).
- Mọi trang khách hàng responsive (360, 768, 1280 px), thiết kế mobile-first; trang quản trị dùng tốt từ máy tính bảng trở lên.
- Biểu mẫu có `label`, thông báo lỗi cạnh trường nhập; độ tương phản đạt WCAG AA; các chức năng chính thao tác được bằng bàn phím; ảnh có `alt`.
- Định dạng thống nhất bằng `Intl`: tiền 95.000 đ, ngày 20/12/2026, giờ 19:30 theo múi giờ `Asia/Ho_Chi_Minh`.

## 3.5. Vận hành và chất lượng mã nguồn

- Cấu hình qua biến môi trường được kiểm chứng khi khởi động; health check cho mỗi dịch vụ; log có cấu trúc và mã request xuyên dịch vụ.
- Đặc tả OpenAPI luôn khớp mã nguồn; mỗi dịch vụ và mỗi module có README ngắn: chức năng, endpoint, bảng dữ liệu, cách kiểm thử.

# 4. Sản phẩm nộp và đánh giá

## 4.1. Sản phẩm nộp

- Liên kết kho mã nguồn (cấp quyền cho giảng viên) có lịch sử commit, Pull Request của đủ các thành viên; README hướng dẫn cài đặt, biến môi trường và tài khoản demo cho từng vai trò.
- URL của bản triển khai trên cloud (SPA, Swagger UI); ứng dụng cũng chạy được bằng `docker compose up`, tự tạo CSDL và nạp dữ liệu mẫu.
- Báo cáo (PDF) gồm:
  - Giới thiệu, phân tích yêu cầu (user story, use case chính).
  - Kiến trúc: sơ đồ, phân tích lựa chọn SOA, so sánh CSR và SSR bằng số liệu đo được.
  - Thiết kế API (quy ước, trích đoạn đặc tả OpenAPI) và thiết kế CSDL (ERD, mô tả bảng, ràng buộc, chỉ mục).
  - Kiến trúc front-end: cây route, sơ đồ component chính, luồng dữ liệu Flux của luồng đặt vé, nơi lưu từng loại state (server state, URL, Context, state cục bộ).
  - Mô tả các chức năng chính, kèm ảnh chụp màn hình trên desktop và mobile.
  - Bảo mật (kết quả kiểm thử theo mục 3.1, so sánh các kỹ thuật server-to-server); kiểm thử (mục 3.2, độ bao phủ); hiệu năng (`EXPLAIN ANALYZE`, Lighthouse).
  - Quy trình làm việc: phân công, thống kê commit/Pull Request, khó khăn và bài học kinh nghiệm.
- Video demo (tối đa 15 phút) trình bày 5 luồng nghiệp vụ chính trên bản triển khai.

## 4.2. Tiêu chí đánh giá

| Tiêu chí | Tỉ lệ | Nội dung đánh giá |
|---|---:|---|
| Chức năng | 40% | Mức độ hoàn thành phạm vi chức năng tổng quát và các luồng nghiệp vụ chính. |
| Kiến trúc API, tài liệu | 15% | SOA, MVC, quy ước REST, kiểm chứng dữ liệu, đặc tả OpenAPI khớp mã nguồn. |
| Kiến trúc front-end | 10% | Tổ chức component, hooks, quản lý state, router, đồng bộ dữ liệu. |
| Bảo mật, kiểm thử | 15% | Các biện pháp tại mục 3.1 và kết quả kiểm thử; kiểm thử tự động theo mục 3.2. |
| Giao diện, responsive | 5% | Nguyên lý thiết kế, tính nhất quán, hiển thị đúng trên 3 kích thước màn hình. |
| Quy trình, triển khai | 10% | Git (nhánh, Pull Request, commit đều đặn), Docker, CI/CD, bản triển khai trên cloud. |
| Báo cáo, demo | 5% | Nội dung báo cáo, trình bày, trả lời câu hỏi. |
| Điểm cộng | tối đa +10% | Các tính năng mở rộng hoàn thành tốt. |

- Điểm cá nhân = điểm nhóm × hệ số đóng góp (0–1,2; điểm cuối không vượt quá 10), xác định theo mức độ đóng góp thực tế, lịch sử commit/Pull Request và phần trả lời khi demo.

---

# Ghi chú đối chiếu nguồn

- Tài liệu được biên soạn từ 11 ảnh được gửi trong cuộc trò chuyện, theo thứ tự từ ảnh có tiêu đề “1 Mục tiêu” đến ảnh có tiêu đề “4.2 Tiêu chí đánh giá”.
- Nội dung ở các bảng được chuyển thành bảng Markdown; các thuật ngữ kỹ thuật, tên công nghệ, endpoint minh họa và các con số được giữ theo ảnh.
