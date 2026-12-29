# QUY TẮC CHUNG CỦA NHÓM – CINEMA TICKET BOOKING SYSTEM

> Tài liệu quy ước làm việc chung. Tất cả thành viên phải đọc và tuân thủ trước khi tạo branch hoặc bắt đầu code. Mọi thay đổi ảnh hưởng nhiều module phải được thảo luận và cập nhật tại đây/ADR trước khi triển khai.

Agent/AI cũng phải đọc và làm theo [`AGENTS.md`](../AGENTS.md), [`07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md`](07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md) và [`08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md). Khi tài liệu triển khai mâu thuẫn với yêu cầu gốc, ưu tiên yêu cầu gốc và ghi lại quyết định cần làm rõ; không âm thầm thay yêu cầu.

## 1. Mục tiêu và nguyên tắc chung

1. Cả nhóm xây dựng **một sản phẩm thống nhất**, không phải 5 dự án riêng.
2. Mỗi thành viên sở hữu module nghiệp vụ từ database/API đến UI/test/docs trong phạm vi được giao.
3. API contract, schema, trạng thái nghiệp vụ và quyền sở hữu dữ liệu phải thống nhất trước khi các module phụ thuộc nhau code.
4. Không tự ý sửa file/module/bảng do thành viên khác sở hữu.
5. Không merge code chưa test hoặc làm hỏng build.
6. Tất cả dữ liệu đi qua REST API JSON; Front-end không kết nối PostgreSQL.
7. Mỗi service chỉ đọc/ghi database của chính service đó.
8. Mọi yêu cầu bảo mật, kiểm thử, hiệu năng, giao diện và vận hành trong tài liệu gốc là tiêu chí cần được kiểm tra, không chỉ là phần mô tả.

## 1.1. Cổng bắt đầu code song song

Không cần thiết kế hết mọi chi tiết trước khi code. Quyết định nền đã chốt tại `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`; trước khi nhiều người cùng tạo schema/API/UI phụ thuộc nhau, phải hoàn thiện các đầu ra cụ thể bên dưới. Nếu thiếu contract, chỉ làm scaffold hoặc phần không phụ thuộc; consumer dùng mock theo contract đã được duyệt, không tự đoán.

### Phải chốt trước khi chia feature song song

- [x] **Phạm vi và owner:** mỗi module, bảng, route root, shared component/config có một owner; TV1 điều phối tích hợp, TV4 sở hữu toàn bộ nghiệp vụ booking.
- [x] **Nền repo đã quyết:** JavaScript ES2023, npm workspaces, một lockfile, cấu trúc monorepo và branch/PR theo tài liệu này. Scripts lint/test/build và formatter phải được tạo trong skeleton; không để từng người tự khởi tạo app/service.
- [x] **Mô hình dữ liệu chung đã quyết:** UUID, cluster → cinema → room, UTC, 3 DB; xem `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`. ERD/PK/FK chi tiết vẫn phải được owner vẽ và review.
- [x] **API chung đã quyết:** prefix, JSON naming, response/error envelope, mã HTTP, pagination/sort, auth header/cookie, timeout, request ID và OpenAPI 3.1 sinh từ schema. Endpoint/DTO cụ thể vẫn cần contract.
- [x] **Quyền đã quyết:** 5 role, staff/manager gán theo cluster và guest booking/lookup; xem `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`. Permission matrix theo endpoint vẫn phải được viết.
- [x] **UI chung đã quyết:** owner shared component/route/API client và ranh giới server state/URL/Context/local state. Token/theme cụ thể cần PR đầu tiên; không cần hoàn thiện thiết kế mọi trang.
- [ ] **Local run cần triển khai:** web và 3 service, env example, database/Compose, migrate/seed, health check, test command và dữ liệu demo.
- [ ] **Luồng booking contract cần viết:** quyết định TTL/trạng thái/ghế đôi/giá/hủy/refund/báo cáo đã có ở file `09`; TV2–TV5 vẫn phải viết request/response, event schema, idempotency và state transition chi tiết.

### Có thể chốt sau hoặc quyết trong owner module

- Layout chi tiết của từng trang, nội dung copy, animation và tinh chỉnh visual token sau một mẫu được duyệt.
- Tên hàm/helper nội bộ, cách chia component private, index bổ sung khi đã xem truy vấn; không thay đổi API/schema dùng chung.
- Tính năng mở rộng như WebSocket, đăng nhập Google, cổng thanh toán thật.
- Chi tiết triển khai không ảnh hưởng consumer; owner ghi vào README/module docs khi hoàn thiện.

### Kết quả kickoff tối thiểu

Chỉ mở feature work phụ thuộc lẫn nhau khi có contract/mock cho cặp module đó và owner liên quan đã review. Skeleton chạy được với test/lint cơ bản và một PR mẫu là điều kiện trước khi tích hợp code vào nhánh chung. Quyết định kiến trúc đã ghi ở file `09`; thay đổi mới cần ADR/PR.

**Mục tiêu kickoff không phải khóa mọi lựa chọn:** quyết định nào không ảnh hưởng consumer thì owner tự chọn trong phạm vi đã định; thay đổi contract hoặc shared file phải báo trước và cập nhật cùng các consumer.

## 2. Phân công và quyền sở hữu

Mã thành viên dùng thống nhất trong tài liệu, branch/PR và checklist:

| Mã | Thành viên | Vai trò |
|---|---|---|
| TV1 | Võ Minh Khoa | Trưởng nhóm; điều phối kỹ thuật, Core foundation, Auth, User, RBAC; hỗ trợ TV4 |
| TV2 | Bùi Nhật Bảo | Cinema, Room, Seat Layout, Pricing, Combo |
| TV3 | Lê Hoàng Nam | Movie, Genre, Showtime, Search |
| TV4 | Trương Lê Vũ Hoàng | Seat Reservation, Booking, Ticket, Check-in |
| TV5 | Huỳnh Vĩnh An | Payment, Notification, Reports |

| Thành viên | Module chính | Thư mục Back-end | Thư mục Front-end |
|---|---|---|---|
| TV1 – Võ Minh Khoa | Architecture, Core foundation, Auth, User, RBAC; điều phối tích hợp và hỗ trợ nền tảng/review cho TV4 | `core-service/src/config`, `middlewares`, `modules/auth`, `modules/users`, `shared` | `features/auth`, `features/profile`, `features/admin-users` |
| TV2 – Bùi Nhật Bảo | Cinema, Room, Seat Layout, Pricing, Combo | `core-service/src/modules/cinemas`, `rooms`, `seats`, `pricing`, `combos` | `features/cinemas`, `rooms`, `seat-layout`, `pricing`, `combos` |
| TV3 – Lê Hoàng Nam | Movie, Genre, Showtime, Search | `core-service/src/modules/movies`, `genres`, `showtimes` | `features/movies`, `showtimes` |
| TV4 – Trương Lê Vũ Hoàng | Seat Reservation, Booking, Ticket, Check-in | `core-service/src/modules/seat-reservations`, `bookings`, `tickets`, `check-ins` | `features/booking`, `tickets`, `booking-lookup`, `staff-check-in` |
| TV5 – Huỳnh Vĩnh An | Payment, Notification, Reports | `payment-service/src`, `notification-service/src`, `core-service/src/modules/reports` | `features/payment-result`, `reports` |

### Quyền sở hữu dữ liệu

| Dữ liệu/bảng | Chủ sở hữu | Ghi chú |
|---|---|---|
| Users, Roles, User Roles, Refresh Tokens | TV1 | TV1 quản lý role và `user_cluster_assignments`. |
| Cinema Clusters, Cinemas, Rooms, Seats, Seat Types | TV2 | Ghế vật lý, không lưu booking status của từng suất. |
| Pricing Rules, Combos | TV2 | Giá cuối cùng phải được server tính. |
| Movies, Genres, Showtimes | TV3 | FK tham chiếu cinema/room của TV2. |
| Showtime Seat State, Holds, Bookings, Booking Items, Tickets, Check-ins | TV4 | Trạng thái ghế theo từng suất chiếu. |
| Payment Transactions, Payment Events | TV5 – Payment DB | Không cho Core truy cập trực tiếp DB này. |
| Notification Messages, Attempts, Templates | TV5 – Notification DB | Không cho Core truy cập trực tiếp DB này. |
| Reports module | TV5 | Nằm trong Core Service; query Core DB qua repository và gọi Payment API để lấy tổng hợp thanh toán. |

**Ranh giới đặc biệt cần nhớ:**

- TV2 sở hữu ghế vật lý trong phòng; TV4 sở hữu trạng thái ghế theo suất chiếu.
- TV3 sở hữu showtime; TV4 tham chiếu `showtime_id`, không tự tạo bảng showtime.
- TV4 sở hữu booking; TV5 sở hữu payment transaction. Hai bên liên kết bằng `booking_reference`/`booking_id` qua API contract, không bằng cách đọc database của nhau.
- TV1 sở hữu middleware auth/scope; các module khác phải dùng middleware chung, không tự viết bản phân quyền khác.

### File dùng chung và điểm giao nhau

| Phạm vi | Người tích hợp/review bắt buộc | Cách cộng tác |
|---|---|---|
| Root `package.json`/lockfile, ESLint/Prettier, `apps/web/src/app`, root router, styles/tokens, shared UI, API client | TV1 + owner feature bị ảnh hưởng | Feature chỉ export route/component qua public entry; TV1 ghép app shell và dependency. Không để nhiều branch tự sửa root route/lockfile. |
| Core `app.js`, middleware, DB config, shared helpers, OpenAPI aggregator | TV1 + owner module liên quan | Module export router/schema; TV1 nối vào bootstrap. Shared helper phải có test và API ổn định. |
| Compose, `.env.example`, CI, README root, seed demo chung | TV1 điều phối; TV5 review Payment/Notification; owner liên quan review phần mình | Một PR tích hợp cho từng thay đổi cấu hình; mỗi service cung cấp health/migration/seed và biến môi trường của mình. |
| Contract API/DTO, trạng thái nghiệp vụ, migration phụ thuộc nhiều bảng | Provider và mọi consumer trực tiếp | Chốt contract/ADR trước, đổi đồng bộ schema, OpenAPI, test, mock và consumer trong một chuỗi PR có thứ tự. |
| Booking result/payment result | TV4 giữ booking state/API; TV5 giữ UI payment result và Payment Service | Payment result refetch Core booking status; redirect từ browser không xác nhận thanh toán. |

TV1 điều phối tích hợp, không có nghĩa TV1 phải viết hộ toàn bộ UI/infra/test của thành viên khác. Với TV4, TV1 hỗ trợ middleware, contract, auth/scope, review thiết kế race/idempotency và gỡ lỗi tích hợp; TV4 vẫn sở hữu code, migration, API nghiệp vụ và test của booking/seat/ticket/check-in. Mỗi owner chịu trách nhiệm code, test, tài liệu và bằng chứng module mình; lịch bàn giao chi tiết ở `07`.

## 3. Cấu trúc thư mục chung

Cấu trúc đề xuất cho monorepo:

```text
cinebook-cinema-ticket-booking/
├── apps/
│   └── web/
│       ├── public/
│       └── src/
│           ├── app/                  # router, providers, app bootstrap (TV1 điều phối)
│           ├── components/           # shared UI (PR review bắt buộc)
│           ├── features/
│           │   ├── auth/             # TV1
│           │   ├── profile/          # TV1
│           │   ├── admin-users/      # TV1
│           │   ├── cinemas/          # TV2
│           │   ├── rooms/            # TV2
│           │   ├── seat-layout/      # TV2
│           │   ├── pricing/          # TV2
│           │   ├── combos/           # TV2
│           │   ├── movies/           # TV3
│           │   ├── showtimes/        # TV3
│           │   ├── booking/          # TV4
│           │   ├── tickets/          # TV4
│           │   ├── booking-lookup/   # TV4
│           │   ├── staff-check-in/   # TV4
│           │   ├── payment-result/   # TV5
│           │   └── reports/          # TV5
│           ├── hooks/                # shared hooks, review trước khi thêm
│           ├── lib/                  # API client, format, utilities
│           ├── routes/               # route object/lazy routes
│           └── styles/
│
├── services/
│   ├── core-service/
│   │   └── src/
│   │       ├── app.js
│   │       ├── server.js
│   │       ├── config/
│   │       ├── db/
│   │       │   ├── migrations/
│   │       │   └── seeds/
│   │       ├── middlewares/          # TV1 sở hữu
│   │       ├── modules/
│   │       │   ├── auth/             # TV1
│   │       │   ├── users/            # TV1
│   │       │   ├── cinemas/          # TV2
│   │       │   ├── rooms/            # TV2
│   │       │   ├── seats/            # TV2
│   │       │   ├── pricing/          # TV2
│   │       │   ├── combos/           # TV2
│   │       │   ├── movies/           # TV3
│   │       │   ├── genres/           # TV3
│   │       │   ├── showtimes/         # TV3
│   │       │   ├── seat-reservations/ # TV4
│   │       │   ├── bookings/          # TV4
│   │       │   ├── tickets/           # TV4
│   │       │   ├── check-ins/         # TV4
│   │       │   └── reports/           # TV5
│   │       ├── shared/                # helper chung; không tự ý đổi contract
│   │       └── docs/
│   │
│   ├── payment-service/
│   │   └── src/
│   │       ├── app.js
│   │       ├── server.js
│   │       ├── config/
│   │       ├── db/migrations/
│   │       ├── db/seeds/
│   │       ├── middlewares/
│   │       ├── modules/payments/
│   │       ├── modules/webhooks/
│   │       └── shared/
│   │
│   └── notification-service/
│       └── src/
│           ├── app.js
│           ├── server.js
│           ├── config/
│           ├── db/migrations/
│           ├── db/seeds/
│           ├── middlewares/
│           ├── modules/notifications/
│           ├── modules/email/
│           ├── modules/templates/
│           └── shared/
│
├── packages/
│   └── contracts/                    # Zod schemas/DTO/API contracts dùng chung nếu nhóm chọn
│       └── src/
│           ├── auth/
│           ├── cinemas/
│           ├── movies/
│           ├── showtimes/
│           ├── bookings/
│           ├── payments/
│           └── common/
│
├── infra/
│   └── docker/
├── docs/
│   ├── requirements/
│   ├── architecture/
│   ├── database/
│   ├── api-contracts/
│   ├── adr/                          # Architecture Decision Records
│   ├── testing/
│   └── reports/
├── .github/
│   ├── workflows/
│   └── PULL_REQUEST_TEMPLATE.md
├── .env.example
├── .gitignore
├── compose.yaml                    # chạy `docker compose up` từ root
├── package.json
└── README.md
```

### Quy tắc cấu trúc module Back-end

Mỗi module nên có cấu trúc nhất quán:

```text
module-name/
├── module.routes.js       # khai báo route, middleware
├── module.controller.js  # nhận request, gọi service, trả response
├── module.service.js      # nghiệp vụ
├── module.repository.js  # truy vấn Knex/database
├── module.schema.js       # Zod validation
├── module.constants.js    # enum/hằng số riêng module (nếu cần)
└── module.test.js         # unit/integration test (có thể tách thư mục tests)
```

Không bắt buộc mọi module phải có đủ mọi file nếu module quá nhỏ, nhưng không gộp toàn bộ route/controller/service/database vào một file lớn.

### Quy tắc cấu trúc Front-end

Mỗi feature có thể dùng:

```text
feature-name/
├── api/          # hàm gọi API
├── components/   # component chỉ dùng trong feature
├── hooks/        # hooks của feature
├── pages/        # route pages
├── schemas/      # Zod schemas/form schemas
└── index.js      # public exports nếu cần
```

Component dùng chung toàn hệ thống phải đưa vào `components/` sau khi nhóm thống nhất; không copy-paste component dùng chung vào từng feature.

## 4. Quy tắc công nghệ và coding convention

### 4.1. Công nghệ thống nhất

- Front-end: React 19, Vite, JavaScript ES2023/JSX theo quyết định Giai đoạn 1; không trộn TypeScript vào giữa kỳ.
- Router: React Router Data Router; TanStack Query cho server state.
- UI: Tailwind CSS 4, shadcn/ui, Recharts.
- Form: react-hook-form + zod.
- Back-end: Node.js 22 LTS trở lên, Express 5, ES Module.
- Database: PostgreSQL 17, Knex 3.
- Validation: Zod 4; dùng schema chung hoặc đồng bộ contract FE/BE.
- API docs: OpenAPI 3.1, zod-to-openapi, swagger-ui-express, Redocly CLI.
- Security: bcrypt, jose, cookie-parser, helmet, cors, express-rate-limit.
- Logging: pino, pino-http.
- Testing: Vitest, Supertest, React Testing Library, Playwright.
- Deployment: Docker, Docker Compose, GitHub Actions, Vercel/Render/DigitalOcean theo quyết định nhóm.

### 4.2. Quy tắc đặt tên

| Đối tượng | Quy tắc | Ví dụ |
|---|---|---|
| File JavaScript | kebab-case hoặc convention thống nhất | `booking.service.js` |
| Biến/hàm JS | camelCase | `createBooking` |
| Class | PascalCase | `PaymentService` |
| React component | PascalCase | `SeatMap.jsx` |
| React hook | bắt đầu bằng `use` | `useShowtimes` |
| Database table/column | snake_case, tiếng Anh | `booking_seats`, `created_at` |
| API endpoint | danh từ số nhiều, kebab-case nếu nhiều từ | `/api/v1/showtimes` |
| JSON field | camelCase | `showtimeId`, `createdAt` |
| Environment variable | UPPER_SNAKE_CASE | `CORE_DATABASE_URL` |
| Enum/status | chữ hoa hoặc convention thống nhất | `PENDING_PAYMENT` |

Giao diện hiển thị tiếng Việt có dấu. Source code, table, column, endpoint và JSON field dùng tiếng Anh.

### 4.3. Quy tắc phân tầng Back-end

- **Route:** khai báo URL, HTTP method, middleware; không chứa nghiệp vụ.
- **Controller:** lấy params/query/body, gọi service, trả HTTP response.
- **Service:** chứa business logic và transaction orchestration.
- **Repository:** truy vấn database bằng Knex; không tự quyết định HTTP status.
- **Schema:** Zod validation cho params/query/body.
- **Middleware:** authentication, authorization, scope, request ID, validation, rate limit, error handler.
- Không gọi database trực tiếp trong controller.
- Không trả nguyên row database nếu có trường nội bộ; dùng DTO/mapper.
- Không dùng `SELECT *` trong response nhạy cảm.
- Không tạo một `utils.js` khổng lồ chứa mọi thứ.

### 4.4. Quy tắc Front-end

- Page component chịu trách nhiệm ghép feature components; không chứa toàn bộ logic API và UI trong một file.
- TanStack Query quản lý server state; URL search params quản lý trạng thái filter có thể chia sẻ; Context/useReducer dùng cho state cross-component phù hợp; local state cho tương tác cục bộ.
- Luồng booking phải thể hiện Context + `useReducer` theo yêu cầu học phần; provider chỉ giữ draft UI và lựa chọn, server vẫn quyết định hold/giá/booking. Dùng `08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md` làm chuẩn cho token, component, route, trạng thái màn hình và accessibility.
- Không gọi API trực tiếp trong nhiều component bằng fetch rời rạc; dùng API client/hook thống nhất.
- Không lưu Access Token vào localStorage/sessionStorage.
- Route guard chỉ là trải nghiệm; server phải kiểm tra quyền.
- Form dùng label, validation, lỗi cạnh field.
- Mọi ảnh có `alt`; ảnh poster có `loading="lazy"` và kích thước cố định.
- Có loading/error/empty/success states.
- Dùng `Intl` để format VND và ngày giờ `Asia/Ho_Chi_Minh`.

## 5. API contract – quy tắc bắt buộc trước khi code tích hợp

### 5.1. Quy ước chung

- Base path: `/api/v1` cho public/client API; service-to-service dùng prefix `/internal` hoặc hostname private theo thống nhất.
- Request/response là JSON, trừ upload file nếu có quyết định riêng.
- HTTP method đúng semantics: GET đọc, POST tạo/thực thi action, PATCH cập nhật một phần, PUT thay thế, DELETE xóa/giải phóng.
- Query list thống nhất: `page`, `pageSize`, `sort`, `order`, kèm filter riêng module.
- `pageSize` tối đa 100.
- `sort` chỉ nhận các field allowlist; không nối trực tiếp vào SQL.
- Timestamp trao đổi ISO 8601 có timezone; khuyến nghị API dùng UTC (`Z`), UI hiển thị Asia/Ho_Chi_Minh.
- Tiền VND dùng integer, không dùng float.
- Không trả stack trace hoặc thông báo lỗi database cho client.

### 5.2. Response envelope đã chốt

Thành công:

```json
{
  "data": {},
  "meta": {
    "requestId": "req_example"
  }
}
```

Danh sách:

```json
{
  "data": [],
  "meta": {
    "page": 1,
    "pageSize": 20,
    "totalItems": 0,
    "totalPages": 0,
    "requestId": "req_example"
  }
}
```

Lỗi:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [],
    "requestId": "req_example"
  }
}
```

Đây là format đã chốt trong quyết định Giai đoạn 1. Owner API phải mô tả response/error cụ thể của endpoint trong OpenAPI trước khi Front-end tích hợp.

Chi tiết field validation dùng `details: [{ path, issue }]` theo Draft TV2/TV3. Error nghiệp vụ vẫn có thể mô tả details dạng object theo schema từng mã lỗi. TV1 đồng bộ runtime và timeout đọc body trong Foundation PR (M06).

### 5.3. HTTP status thống nhất

| Status | Ý nghĩa |
|---:|---|
| 200 | Thành công khi đọc/cập nhật/action trả dữ liệu |
| 201 | Tạo mới thành công |
| 204 | Thành công không có response body |
| 400 | JSON sai cú pháp hoặc path/query param không hợp lệ |
| 401 | Chưa xác thực hoặc token không hợp lệ/hết hạn |
| 403 | Đã xác thực nhưng không có quyền thực hiện |
| 404 | Không tìm thấy hoặc tài nguyên không thuộc phạm vi được phép xem theo policy |
| 409 | Xung đột trạng thái/dữ liệu, ví dụ ghế đã được giữ |
| 413 | Body quá lớn |
| 422 | JSON hợp lệ nhưng body không thỏa Zod validation hoặc quy tắc nghiệp vụ không phải xung đột trạng thái |
| 429 | Rate limit |
| 500 | Lỗi nội bộ không dự kiến; không lộ stack trace |
| 503 | Service phụ thuộc tạm thời không khả dụng |

Không tùy tiện dùng status khác nhau giữa các module cho cùng một loại lỗi.

### 5.4. Contract cần chốt giữa các thành viên

| Bên cung cấp | Bên sử dụng | Contract phải chốt |
|---|---|---|
| TV1 Auth | Tất cả | Access token claims, role names, user ID, error 401/403, scope middleware API. |
| TV2 Cinema/Room/Seat | TV3 | Cinema ID, Room ID, room ownership, seat layout response. |
| TV2 Seat/Pricing/Combo | TV4 | Seat ID/type/status physical, price lookup, combo ID/name/price. |
| TV3 Showtime | TV4 | Showtime ID, room ID, cinema ID, start/end, format, status. |
| TV4 Booking | TV5 Payment | Booking reference, amount VND, idempotency key, payment request/response, event schema. |
| TV4 Booking/Ticket | TV5 Notification | Email recipient, booking/ticket DTO, QR payload/token, template code. |
| TV1 Auth | TV5 Notification | Email verification/reset message contract. |
| TV5 Payment | TV5 Reports (Core) | Payment facts theo batch booking reference, auth service token, định nghĩa khoản thu/hoàn tiền; Core lọc phim/rạp/thời gian. |

**Quy tắc:** không tự đổi tên field hoặc trạng thái đã chốt. Nếu cần đổi, tạo issue/PR cập nhật contract và thông báo module phụ thuộc.

Mỗi contract tích hợp tối thiểu ghi: endpoint/method, auth và scope, schema request/response/error, enum/status, ID và timestamp, idempotency/retry/timeout, version hoặc cách đổi tương thích, ví dụ thành công/lỗi. Provider viết contract/OpenAPI và test; consumer dùng contract để mock rồi thay bằng API thật. Không merge tích hợp khi hai bên đang hiểu khác về trường dữ liệu.

TV1 duy trì [registry/permission matrix từng endpoint](api-contracts/endpoint-registry.md), [Auth contract và middleware interface](api-contracts/tv1-auth-api.md), [ERD tổng/thứ tự migration](database/system-erd-and-order.md). Registry/contract ở trạng thái **Proposed/Needs Review**. TV1 đã chọn baseline ERD, owner API/bảng xác nhận điểm giao và migration của mình. Mọi PR đổi route, role, schema, FK hoặc credential phải cập nhật registry và contract nguồn trong cùng PR. Cột quyền UI không thay `authenticate`, `authorize`, `scopeToCinema` và ownership check ở server. Module TV2/TV3/TV4/Reports trong Core gọi nhau bằng service/repository nội bộ; API key/HMAC/service token chỉ dùng khi qua ranh giới Express service.

## 6. Quy tắc Database và migration

### 6.1. Ownership

TV1 Võ Minh Khoa là DBA cho ba database. Owner của module vẫn thiết kế ERD, viết migration/seed và test bảng của mình. Object owner PostgreSQL là role kỹ thuật do TV1 quản lý. TV1 hỗ trợ TV4 về constraint, transaction, locking và consistency. Xem [chính sách quản trị database và AI](database/database-governance-and-security.md).

- Mỗi bảng có một owner duy nhất.
- Chỉ owner tạo/sửa migration của bảng đó.
- Module khác có thể tham chiếu bảng qua repository/API contract, nhưng không tự thêm/sửa cột.
- Muốn đổi schema của module khác: mở issue, nêu lý do, đề xuất migration; owner review và thực hiện.
- Mỗi service chỉ truy cập database của chính mình.

### 6.2. Migration

- Migration filename có timestamp/sequence và mô tả: `202611290001_create_users_table.js`.
- Migration đã merge/chạy ở môi trường chung không được sửa lại; tạo migration mới để điều chỉnh.
- Migration phải có `up` và `down` hợp lý.
- Seed phải idempotent hoặc có hướng dẫn reset database.
- Không commit dữ liệu cá nhân/thật vào seed.
- Không chạy seed phá dữ liệu production.
- Mọi FK, unique constraint, check constraint và index phải được khai báo rõ theo [Database Design Baseline v1](database/system-erd-and-order.md). Chỉ tạo index bảo đảm tính toàn vẹn hoặc chống xung đột trong baseline. Dùng index PostgreSQL sinh từ PK/UNIQUE và GiST exclusion, tránh index trùng. Index tìm kiếm, JOIN, sắp xếp, phân trang và Reports theo [DB-PERF-01](implementation-backlog.md#database-performance-optimization-db-perf-01).
- Kiểm tra migration trên database trống trước khi PR.
- Migration có FK liên module phải chạy sau migration bảng đích; cụ thể TV1 `user_cluster_assignments.cluster_id` tham chiếu `cinema_clusters.id` do TV2 tạo. Owner bảng liên kết tạo migration sau khi bảng đích tồn tại. TV1 điều phối tên và thứ tự timestamp theo ba chain trong ERD. Owner review mọi thay đổi xuyên module trong PR có ERD, contract liên quan và migration tương ứng.

Shared dev áp ma trận quyền giới hạn. Runtime dùng credential DML riêng, dev dùng login cá nhân và chỉ ghi dữ liệu được cấp. DDL/DCL và metadata Knex thuộc TV1 hoặc pipeline đã duyệt; mọi thay đổi quyền phải được review. AI chỉ kết nối DB local/CI cách ly. Trên shared dev/production dùng API/tool có thao tác được cấp và không nhận raw SQL.

### 6.3. Transaction

Baseline TV1 ngày 11/12/2026: khóa theo rooms → showtimes → showtime_seats (id ASC) → seat_holds → bookings → tickets khi các tài nguyên cùng tham gia. Khóa nhiều hàng cùng lớp theo ID tăng dần. Bỏ qua lớp không cần. Đọc ID trước nếu cần để lập tập khóa, đọc lại/kiểm guard dưới lock. Nếu phát hiện phải lấy lại lớp sớm hơn, rollback và thử lại hữu hạn. Quét ứng viên không được giữ khóa booking rồi mới lấy khóa ghế. Chi tiết từng flow ở [contract TV4–TV5](api-contracts/tv4-tv5-booking-payment-notification.md).

- Transaction phải được mở trong service layer.
- Repository nhận transaction (`trx`) khi cần để các thao tác nằm cùng transaction.
- Không gọi network service lâu trong khi giữ DB transaction mở.
- Khi xử lý concurrency, dùng constraint/lock/atomic update; không chỉ kiểm tra bằng SELECT rồi UPDATE không khóa.
- Không tạo foreign key xuyên database giữa các service.

## 7. Bảo mật chung

- Không commit `.env`; chỉ commit `.env.example` với giá trị placeholder.
- `VITE_*` không được chứa secret vì bị bundle vào client.
- Không ghi log password, access/refresh token, API key, HMAC secret, SMTP password.
- JWT phải kiểm tra signature, `iss`, `aud`, `exp`, algorithm allowlist.
- Refresh token hash, cookie HttpOnly/Secure/SameSite Strict/Path giới hạn, rotation và reuse detection.
- Mọi endpoint cần bảo vệ phải kiểm tra role và scope ở server.
- Knex parameter binding; sort column allowlist; Zod validation cho mọi input.
- React escape mặc định; không dùng `dangerouslySetInnerHTML` với dữ liệu người dùng.
- CORS allowlist; cookie endpoints kiểm tra Origin.
- Rate limit toàn cục và route nhạy cảm; body limit; pageSize ≤ 100; DB statement timeout; inter-service timeout.
- Server-to-server API key constant-time compare; HMAC timestamp/event ID; service token Ed25519 `aud`/`scope`, hạn 60 giây.
- DTO allowlist; không trả `password_hash`, `token_hash`, stack trace, DB error.
- Helmet CSP/HSTS/nosniff; HTTPS; `Cache-Control: no-store` cho dữ liệu cá nhân.
- `npm audit` chạy trong CI.

## 8. Quy tắc Testing và Definition of Done

### 8.1. Mức tối thiểu theo đề gốc

- Unit: Vitest; hàm thuần khiết/reducer/quy tắc ghế/tính giá/xác minh chữ ký/Zod schema; mỗi module ≥ 8 trường hợp.
- API Integration: Vitest + Supertest, database test riêng; mỗi endpoint chính ít nhất một ca thành công và một ca lỗi 400/401/403/404/409/422.
- Component: React Testing Library; tối thiểu form (validation + server error), SeatMap, DataTable (đề ghi tối thiểu 2 component và liệt kê các loại này).
- E2E: Playwright; các luồng mục 2.2, chạy trên Docker Compose.
- Security: test mục 3.1 và `npm audit`.
- Coverage `services/api` tối thiểu 60% theo nguyên văn yêu cầu gốc; nhóm cần xác nhận với giảng viên cách áp dụng path coverage cho monorepo 3 services.
- Cho đến khi được giảng viên làm rõ, CI phải báo coverage riêng Core Service và coverage tổng các service; đặt gate Core Service ≥ 60% để không bỏ sót ý định của yêu cầu `services/api`. Không tự sửa path trong tài liệu gốc.
- CI chạy toàn bộ test ở mỗi Pull Request.

### 8.2. Definition of Done cho mỗi task

Một task chỉ được chuyển Done khi:

- [ ] Code đúng phạm vi module và đúng API contract.
- [ ] Có Zod validation cho input.
- [ ] Có authorization/scope nếu endpoint cần bảo vệ.
- [ ] Có unit/integration/component test phù hợp.
- [ ] Có loading/error/empty state nếu là UI.
- [ ] Không có secret hoặc dữ liệu nhạy cảm trong code/log/response.
- [ ] OpenAPI được cập nhật và khớp code.
- [ ] README module được cập nhật nếu thay đổi cách chạy/API/schema.
- [ ] Yêu cầu tương ứng trong `10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` có owner và bằng chứng PR/test/ảnh/số đo thật; chưa có bằng chứng thì giữ trạng thái chưa hoàn thành.
- [ ] Lint/build/test pass.
- [ ] PR đã được ít nhất một thành viên khác review.
- [ ] Không conflict với `develop` và không sửa file ngoài phạm vi mà chưa thống nhất.

## 9. Git workflow – nhánh, commit, Pull Request

### 9.1. Branch strategy

- `main`: bản ổn định, chỉ merge code đã kiểm thử; bật branch protection.
- `develop`: nhánh tích hợp hằng ngày.
- Feature/fix/docs/test branches: tách từ `develop`, PR về `develop`.
- Phát hành `develop` → `main` bằng PR release sau khi kiểm thử tích hợp và review; không gửi PR feature thẳng vào `main`. Hotfix từ `main` phải được đồng bộ ngược về `develop` bằng PR.
- `release/*`: chỉ tạo khi chuẩn bị bản demo/nộp nếu nhóm thấy cần.
- `hotfix/*`: tạo từ `main` cho lỗi nghiêm trọng sau khi đã có release.

Không code trực tiếp trên `main` hoặc `develop`.

### 9.2. Quy tắc đặt tên branch

Format:

```text
<type>/<owner>-<module>-<short-description>
```

Ví dụ:

```text
feat/tv1-auth-register
feat/tv2-seat-layout-editor
feat/tv3-showtime-search
feat/tv4-seat-hold
feat/tv5-payment-webhook
fix/tv4-booking-race-condition
test/tv1-refresh-token
refactor/tv2-pricing-service
docs/team-api-contract
chore/setup-docker-compose
```

`type` gợi ý: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `hotfix`.

### 9.3. Commit convention

Dùng Conventional Commits:

```text
<type>(<scope>): <short imperative description>
```

Ví dụ:

```text
feat(auth): add customer registration endpoint
fix(booking): prevent duplicate seat reservation
feat(cinema): add room seat layout editor
test(payment): cover webhook replay protection
docs(api): update booking contract
refactor(showtime): extract schedule conflict checker
chore(docker): add notification service container
```

Quy tắc:

- Một commit nên tập trung một thay đổi logic.
- Không dùng message mơ hồ như `update`, `fix`, `final`, `code`.
- Không commit file `.env`, build output, log, node_modules.
- Commit thường xuyên; không đợi tới cuối mới gom toàn bộ code.

### 9.4. Pull Request

Tên PR:

```text
[TVx][MODULE] Mô tả ngắn chức năng/thay đổi
```

Ví dụ:

```text
[TV1][AUTH] Implement refresh token rotation
[TV4][BOOKING] Add atomic seat hold flow
[TV5][PAYMENT] Add HMAC webhook verification
```

Mỗi PR cần có:

1. Mục tiêu và mô tả thay đổi.
2. Module/file chính bị ảnh hưởng.
3. API/schema/migration thay đổi (nếu có).
4. Ảnh/video UI nếu có giao diện.
5. Test đã chạy và kết quả.
6. Cách reviewer kiểm tra.
7. Breaking changes hoặc phụ thuộc module khác.
8. Checklist Definition of Done.
9. Dòng yêu cầu/tiêu chí chấm tương ứng trong file `10` và đường dẫn minh chứng hiện có.

Quy tắc review:

- Tối thiểu 1 reviewer khác tác giả.
- PR chạm `shared`, `app.js`, router root, Docker Compose, env schema, API contract hoặc migration chung cần TV1 và owner liên quan review.
- Không tự approve PR của chính mình.
- Comment `LGTM` không thay thế review **Approve** chính thức. PR thay contract/file chung cần TV1 và provider/consumer trực tiếp review; tác giả không tự approve.
- Không merge khi CI đỏ, chưa chạy hoặc chưa có check bắt buộc; nếu GitHub chưa tạo CI run, TV1 phải sửa workflow/cấu hình trước khi merge. Chỉ đánh dấu Done sau khi có bằng chứng, không dựa vào checkbox tự khai.
- Ưu tiên PR nhỏ theo một chức năng; nếu PR quá lớn, tách thành nhiều PR.
- Sau khi merge, xóa branch đã merge.

### 9.5. Cách cập nhật branch để giảm conflict

Trước khi bắt đầu task:

```bash
git switch develop
git pull origin develop
git switch -c feat/tv4-seat-hold
```

Trong quá trình làm:

```bash
git status
git add <files>
git commit -m "feat(booking): add seat hold endpoint"
git fetch origin
git merge origin/develop
```

Nhóm dùng `git merge origin/develop` trên branch đang cộng tác để không viết lại lịch sử. Xử lý conflict theo Markdown/schema nguồn, chạy lại kiểm tra rồi push commit merge bình thường.

Push và tạo PR:

```bash
git push -u origin feat/tv4-seat-hold
```

Không dùng `git push --force` trên branch dùng chung. Nếu buộc phải cập nhật sau rebase, trao đổi trước và dùng `--force-with-lease` khi branch chỉ do mình sở hữu.

## 10. Quy tắc tránh conflict khi code song song

1. **Không cùng sửa một file lớn:** chia router/module theo file riêng; TV1 chỉ giữ app bootstrap và middleware chung, các thành viên tự tạo route module.
2. **Không cùng sửa migration:** mỗi bảng có owner; migration do owner tạo.
3. **Không đổi contract âm thầm:** sửa response field/status phải cập nhật OpenAPI, contract package và thông báo consumer.
4. **Không import sâu vào nội bộ module khác:** dùng public export/service interface hoặc REST API giữa service.
5. **Shared components có owner:** thay đổi Button, FormField, DataTable, API client, route root phải qua PR review.
6. **File generated:** `docs-site/index.html` được sinh từ `docs/**/*.md` bằng `npm run docs:build`; GitHub Pages tự build lại. Feature PR chỉ sửa Markdown nguồn thuộc owner, không commit lại toàn bộ HTML. TV1 hoặc PR tích hợp chuyên trách sinh/commit HTML khi cần drift check; không ghép HTML bằng tay. OpenAPI production sinh từ Zod, các file `*.draft.json` chỉ là bản review. Sau khi hợp nhất Markdown, sinh lại site và kiểm đủ tài liệu/liên kết.
7. **Không chạy formatter khác nhau:** dùng chung ESLint/Prettier config và editor settings.
8. **Không đổi package version tùy tiện:** cập nhật dependency qua PR, không để nhiều người cùng sửa lockfile trong branch song song nếu tránh được.
9. **Tách file theo module:** hạn chế nhiều người chỉnh `App.jsx`, `routes.js`, `index.js`, `package.json` cùng lúc.
10. **Contract-first:** consumer có thể code mock response theo contract trong khi provider đang triển khai; không chờ code xong mới tích hợp.
11. **Thông báo trước khi sửa file chung:** ghi vào nhóm chat/issue và chỉ định người thực hiện.
12. **Merge thường xuyên:** PR nhỏ, merge đều; không giữ branch quá lâu.
13. **Agent/AI trước khi code:** đọc `AGENTS.md`, tài liệu yêu cầu, quy tắc chung, UI context và file phân công; kiểm tra file hiện có bằng tìm kiếm trước khi tạo; nêu rõ owner và contract bị ảnh hưởng trong PR.
14. **Không sửa rộng vì tiện tay:** không chạy formatter/rename toàn repo, không thay đổi cấu trúc/stack/lockfile khi task chỉ thuộc một feature; giữ nguyên thay đổi chưa commit của người khác.
15. **Tích hợp theo thứ tự:** provider contract → migration/schema → API/test → consumer UI → E2E; nếu cần thay contract, mở PR riêng hoặc ghi thay đổi rõ để consumer cập nhật cùng đợt.
16. **Đồng bộ nhánh:** TV1 kiểm tra commit `main` chưa có trong `develop`, đưa về PR tích hợp mà không cherry-pick trùng; không sửa lịch sử nhánh dùng chung. PR phụ thuộc cập nhật từ `develop` sau khi provider được duyệt. Generated conflict giải bằng nguồn và regenerate.
17. **Giao diện contract chuẩn:** JSON camelCase, DB snake_case. Showtime dùng `startAt/endAt` ↔ `start_at/end_at`, UTC `Z`; lọc ngày theo `Asia/Ho_Chi_Minh`. Ghế vật lý TV2 có `status: ACTIVE|INACTIVE`; ghế theo suất TV4 có `AVAILABLE|HELD|BOOKED|BLOCKED`. `isActive` chỉ derive, không lưu song song. Ghế inactive không bán và không vào mẫu số occupancy.
18. **ID:** entity ID trao đổi qua API/service là UUID (bao gồm bookingId, paymentId, refundId, eventId, ticketId). Booking code, ticket code, QR token, idempotency key và provider reference là mã riêng, có tên field riêng; không dùng `pay_`/`ref_`/`evt_` làm ví dụ UUID. Schema/DB/API/mock phải đồng bộ sau owner review.
19. **Giá:** Core áp dụng phiên bản pricing rule hiệu lực tại thời điểm **server tính giá checkout**; điều kiện khung giờ/ngày chiếu nếu có tính theo giờ Việt Nam của suất. Client không quyết định giá hay `atTime`; giá hiển thị trước checkout là tham khảo. Nếu giá đổi, yêu cầu xác nhận lại trước payment. Booking lưu snapshot VND integer; Payment dùng amount Core đã chốt; ghế đôi tính một giá nhóm, phân bổ từng ghế không làm tăng tổng.
20. **Luồng tiền:** Core commit hold/booking trước HTTP Payment; xác nhận tiền chỉ qua event server đã xác thực/đối soát, không qua browser redirect. Callback trễ/lặp/sai thứ tự cần event ID và idempotency; thu tiền khi hold hết hạn phải hoàn tiền/đối soát, không cấp vé. Refund lỗi giữ booking/vé/ghế; chỉ gửi email sau `CONFIRMED`, email lỗi không rollback. Core→Payment tạo/tra dùng API key, facts dùng service token Ed25519; Core→Notification dùng service token; Payment→Core dùng HMAC raw body/timestamp/event ID. Token dịch vụ tối đa 60 giây, kiểm `aud/scope/exp`, truyền request ID, timeout/retry hữu hạn.
21. **Cổng Giai đoạn 1:** TV1 tổng hợp user stories, ERD tổng/owner/thứ tự migration, sơ đồ SOA và danh sách contract. Provider + consumer duyệt DTO, enum, success/error mock và bảng chuyển trạng thái trước khi code tích hợp; module độc lập có thể code theo phạm vi đã chốt. PR tài liệu Draft không tự biến thành contract Accepted hoặc task Done. TV1 chịu trách nhiệm root config, Core/shared bootstrap, auth/RBAC/scope, route/app shell, CI và tích hợp; TV2–TV5 vẫn tự triển khai module/migration/test của mình. Trạng thái, quyết định chờ review và thứ tự unblock hiện tại nằm ở [`architecture/tv1-readiness.md`](architecture/tv1-readiness.md).

## 11. Docker, môi trường và triển khai

### 11.1. Environment variables

- Mỗi service có env riêng hoặc prefix rõ ràng.
- Chỉ commit `.env.example`.
- Không commit `.env`, secret, private key, API key, SMTP password.
- Validate env khi khởi động; thiếu biến bắt buộc thì fail fast.
- `VITE_*` chỉ chứa thông tin public như API base URL; tuyệt đối không chứa secret.

Tên biến gợi ý:

```dotenv
NODE_ENV=development
WEB_PORT=5173
CORE_PORT=3001
PAYMENT_PORT=3002
NOTIFICATION_PORT=3003
CORE_DATABASE_URL=postgres://...
PAYMENT_DATABASE_URL=postgres://...
NOTIFICATION_DATABASE_URL=postgres://...
JWT_ISSUER=cinema-core
JWT_AUDIENCE=cinema-web
JWT_PRIVATE_KEY_PATH=./secrets/jwt-private.pem
JWT_PUBLIC_KEY_PATH=./secrets/jwt-public.pem
PAYMENT_API_KEY=replace-me
PAYMENT_WEBHOOK_SECRET=replace-me
SERVICE_TOKEN_PRIVATE_KEY_PATH=./secrets/service-private.pem
SERVICE_TOKEN_PUBLIC_KEY_PATH=./secrets/service-public.pem
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_USER=
SMTP_PASSWORD=
VITE_API_BASE_URL=http://localhost:3001/api/v1
```

Đây chỉ là ví dụ tên biến; nhóm điều chỉnh theo code thật. Không đặt secret thật trong file này.

### 11.2. Docker Compose

Compose cần chạy tối thiểu:

- Web SPA (có thể chạy ngoài compose ở dev nhưng bản demo cần hướng dẫn rõ).
- Core Service.
- Payment Service.
- Notification Service.
- Core PostgreSQL.
- Payment PostgreSQL.
- Notification PostgreSQL.
- Mailpit.

Yêu cầu:

- Health check cho mỗi service và database.
- Service phụ thuộc database phải đợi database healthy trước khi migrate/start.
- Migration tự chạy hoặc có lệnh rõ ràng trong README.
- Seed dữ liệu demo tự động hoặc có lệnh hướng dẫn.
- `docker compose up` phải khởi động được theo yêu cầu đề.
- Không bind database ra public trong môi trường production.

### 11.3. CI pipeline

Mỗi PR chạy tối thiểu:

1. Install dependencies bằng lockfile.
2. Lint/format check.
3. Unit tests.
4. Integration tests với test DB/service dependencies.
5. Build Front-end.
6. Build từng service.
7. OpenAPI validation/lint.
8. `npm audit`.
9. Coverage report.

CI phải fail nếu test/build/lint bắt buộc không đạt.

## 12. Kế hoạch triển khai chung – 160 giờ

Đề gốc quy định tổng thời lượng 160 giờ cho cả nhóm. Bảng dưới là phân bổ đề xuất, không phải số giờ bắt buộc theo từng cá nhân trong đề.

| Thành viên | Phạm vi | Giờ đề xuất |
|---|---|---:|
| TV1 | Foundation, Auth, User, RBAC | 30 |
| TV2 | Cinema, Room, Seat Layout, Pricing, Combo | 32 |
| TV3 | Movie, Genre, Showtime, Search | 32 |
| TV4 | Seat Reservation, Booking, Ticket, Check-in | 36 |
| TV5 | Payment, Notification, Reports | 30 |
| **Tổng** | | **160** |

### Giai đoạn 1 – Chốt thiết kế

Cả nhóm:
- Đọc tài liệu yêu cầu gốc.
- Chốt user stories/use cases.
- Chốt ERD và owner từng bảng.
- Chốt kiến trúc 3 services và 3 database.
- Chốt API contracts, response envelope, error codes, enum/status.
- Chốt cấu trúc thư mục, branch strategy, lint/format.

**Điều kiện qua giai đoạn:** có user stories/use cases và tiêu chí nghiệm thu cho 5 luồng chính, ERD tổng và owner bảng, sơ đồ 3 service/3 DB, quy ước repo, cùng contract và mock data đã được provider/consumer liên quan duyệt. Các quyết định nền đã chốt tại `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`; các đầu ra cụ thể vẫn phải được tạo và review.

### Giai đoạn 2 – Foundation và skeleton

TV1 điều phối, mọi người cùng tham gia:
- Tạo monorepo.
- Tạo React SPA.
- Tạo 3 Express service skeleton.
- Tạo Docker Compose và PostgreSQL databases.
- Tạo health checks, env validation, logger, error handler.
- Tạo OpenAPI base.

**Điều kiện qua giai đoạn:** tất cả service chạy local và trả health check.

### Giai đoạn 3 – Phát triển module song song

- TV1: auth/user/RBAC.
- TV2: cinema/room/seat layout/pricing/combo.
- TV3: movie/genre/showtime/search.
- TV4: reservation/booking/ticket/check-in.
- TV5: payment/notification/reports.

Mỗi người làm API và UI theo feature ownership; dùng mock contract khi module phụ thuộc chưa xong.

### Giai đoạn 4 – Tích hợp dọc luồng nghiệp vụ

Ưu tiên theo thứ tự:
1. Admin tạo rạp/phòng/ghế/phim/suất chiếu.
2. Khách tìm phim và suất chiếu.
3. Khách lấy sơ đồ ghế và giữ ghế.
4. Khách checkout guest/customer.
5. Payment success/failure.
6. Notification email QR.
7. Staff check-in.
8. Manager xem report.

### Giai đoạn 5 – Hardening, test, deploy, báo cáo

- Chạy unit/integration/component/E2E.
- Chạy security checklist mục 3.1.
- Coverage tối thiểu theo đề.
- Kiểm tra hiệu năng và Lighthouse.
- Kiểm tra OpenAPI khớp code.
- Docker Compose chạy từ database trống.
- Deploy cloud.
- Chuẩn bị tài khoản demo và video ≤ 15 phút.
- Hoàn thiện PDF report.

## 13. Các luồng demo chung

1. Admin đăng nhập, tạo cụm rạp/rạp/phòng/sơ đồ ghế, thêm phim, cấu hình giá/combo, tạo suất chiếu.
2. Customer tìm phim, lọc lịch chiếu, chọn ghế/combo, thanh toán và xem vé điện tử.
3. Guest checkout không cần tài khoản, nhận email QR, tra cứu bằng mã đặt chỗ.
4. Staff check-in QR; thử quét lại để chứng minh chống check-in trùng.
5. Manager xem doanh thu, số vé, tỷ lệ lấp đầy theo rạp/phim/thời gian.

## 14. Tài liệu và sản phẩm cuối kỳ cần có

- GitHub repository có commit/PR của đủ 5 thành viên.
- README cài đặt, env, tài khoản demo từng vai trò.
- URL SPA và Swagger UI trên cloud.
- `docker compose up` chạy được, tự tạo DB và seed.
- PDF report gồm giới thiệu, yêu cầu, kiến trúc SOA, CSR/SSR measurement, API/OpenAPI, ERD, Front-end route/component/Flux, ảnh desktop/mobile, bảo mật, testing/coverage, hiệu năng EXPLAIN ANALYZE/Lighthouse, quy trình Git và bài học.
- Video demo tối đa 15 phút cho 5 luồng nghiệp vụ.

## 15. Tài liệu tham khảo chung

- React: https://react.dev/learn
- React Router: https://reactrouter.com/
- TanStack Query: https://tanstack.com/query/latest/docs/framework/react/overview
- Tailwind CSS: https://tailwindcss.com/docs
- shadcn/ui: https://ui.shadcn.com/docs
- Node.js: https://nodejs.org/docs/latest/api/
- Express 5: https://expressjs.com/en/5x/api.html
- PostgreSQL 17: https://www.postgresql.org/docs/17/
- Knex: https://knexjs.org/guide/
- Zod: https://zod.dev/
- OpenAPI 3.1: https://spec.openapis.org/oas/v3.1.0
- Redocly CLI: https://redocly.com/docs/cli/
- Vitest: https://vitest.dev/guide/
- Supertest: https://github.com/ladjs/supertest
- React Testing Library: https://testing-library.com/docs/react-testing-library/intro/
- Playwright: https://playwright.dev/docs/intro
- Docker Compose: https://docs.docker.com/compose/
- GitHub Actions: https://docs.github.com/en/actions
- OWASP Cheat Sheet Series: https://cheatsheetseries.owasp.org/

## 16. Quyết định đã chốt và việc còn phải triển khai

Quyết định nền có hiệu lực tại `09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md` theo xác nhận của TV1 ngày 29/11/2026. Tài liệu này thay cho các câu hỏi lựa chọn trước đây: UUID, hai cấp cluster–cinema, EdDSA cho access JWT, 7 phút giữ ghế, chọn ghế đôi theo cặp, hủy trước 2 tiếng kèm hoàn tiền giả lập, response envelope, UTC, trạng thái nghiệp vụ và nguồn dữ liệu báo cáo. Không tự chọn lại các phương án đó trong từng module; thay đổi cần ADR/PR và owner liên quan review.

Những đầu ra cụ thể vẫn phải viết và kiểm tra:

- [ ] Permission matrix theo endpoint, cookie `Path`/domain theo URL triển khai thật, cách quản lý khóa ở từng môi trường.
- [ ] ERD tổng, thứ tự migration và seed chạy từ database trống.
- [ ] OpenAPI contract, mock success/error, bảng chuyển trạng thái và event schema/credential theo endpoint.
- [ ] Polling interval trạng thái ghế; WebSocket để ngoài MVP.
- [ ] Design tokens cụ thể, root route và Query key convention; xem `08`.
- [ ] Quy trình release, môi trường deploy và URL công khai.
- [ ] Xác nhận với giảng viên cách áp dụng coverage `services/api` trong monorepo; giữ gate Core ≥ 60% trong lúc chờ.

## 17. Cam kết trước khi merge

Mỗi thành viên xác nhận:

- [ ] Tôi chỉ sửa module/bảng thuộc quyền sở hữu hoặc đã được owner đồng ý.
- [ ] Tôi đã cập nhật contract nếu thay đổi API.
- [ ] Tôi đã tạo migration mới, không sửa migration đã merge.
- [ ] Tôi đã chạy test/lint/build cần thiết.
- [ ] Tôi không commit secret hoặc dữ liệu nhạy cảm.
- [ ] Tôi đã cập nhật OpenAPI/README.
- [ ] Tôi đã tạo PR mô tả rõ thay đổi và yêu cầu review.
- [ ] Tôi đã giải quyết conflict và xác nhận không làm hỏng module khác.

## 18. Giao thức tích hợp tối thiểu cho luồng đặt vé

Quy tắc dưới đây là **invariant triển khai**, còn tên trạng thái/endpoint chi tiết phải chốt bằng contract/ADR trước khi code:

1. TV4 tạo hold và booking chờ thanh toán bằng transaction Core DB, commit trước khi gọi Payment. TV4 gửi `bookingReference`, số tiền VND do Core tính và idempotency key; TV5 trả cùng payment transaction cho cùng key. Không giữ transaction DB mở qua lời gọi mạng.
2. TV5 là nguồn trạng thái payment. Sự kiện kết quả gửi đến TV4 có event ID, timestamp, HMAC và booking reference; TV4 xác minh, lưu dấu event đã xử lý và cập nhật booking/ghế/vé đúng một lần. Event trễ, lặp, sai thứ tự hoặc sau khi hold hết hạn phải có kết quả xác định, không tự tạo vé trùng.
3. Chỉ booking đã được Core xác nhận mới được cấp ticket/QR và gọi TV5 Notification. Nếu email lỗi, giữ booking/ticket đã xác nhận và retry thông báo; không rollback thanh toán. Notification nhận idempotency key để retry không gửi trùng vô hạn.
4. Hủy/hoàn tiền giả lập là một state transition có chủ sở hữu: TV4 quyết định booking/ticket/seat và policy cutoff; TV5 xử lý giao dịch hoàn tiền, gửi event và cung cấp số liệu cho báo cáo. Không mở bán lại ghế hoặc trừ doanh thu theo suy đoán từ browser; ghi rõ thời điểm và trạng thái cho từng nhánh trong ADR.
5. Báo cáo TV5 dùng dữ liệu Core cho vé/số ghế và Payment API theo batch booking reference cho tiền; manager được lọc theo cluster scope của TV1. Xử lý payment đã thu nhưng booking không xác nhận, cancellation và refund theo quyết định Giai đoạn 1 và state transition contract do TV4/TV5 viết.
6. TV4 sở hữu trang checkout/vé và trạng thái booking. TV5 sở hữu trang kết quả payment; trang này chỉ truy vấn trạng thái booking từ Core qua API đã chốt, có loading/pending/failure/retry phù hợp. Query parameter hoặc redirect từ Payment chỉ là tín hiệu điều hướng.

Test tích hợp tối thiểu: success, failure, timeout, callback lặp, callback trễ sau expiry, hủy/refund, email lỗi/retry, hai khách giữ cùng ghế, hai lần check-in và manager ngoài scope. Mỗi bên thêm unit/API test ở service mình; TV4 và TV5 cùng giữ E2E cho luồng xuyên dịch vụ.
