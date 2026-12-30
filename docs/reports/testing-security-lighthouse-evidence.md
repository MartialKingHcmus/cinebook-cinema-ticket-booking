# Báo cáo Tổng hợp Minh chứng Kiểm thử, Bảo mật & Hiệu năng (Mục 3.1 – 3.3 & 4.1)

> **Cơ sở đối chiếu:** Tài liệu yêu cầu gốc `web-project-short.pdf` ([docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)).
> **Provenance (tách bạch nguồn local và bản cloud):**
>
> - **Local / CI source:** `origin/develop @ 6affd8d` (CI `checks` run **`52569916289`**, coverage artifact **`18166290860`**, `Compose E2E & Verification` run **`52569916277`**).
> - **Cloud deployed target:** `https://cinebook-web.cinebook-hoang.workers.dev/` — bản phát hành **RC.4 (`origin/main @ a5279ed`)**.
>
> **Mục đích:** Tổng hợp số liệu thực đo và nêu rõ phạm vi/giới hạn từng phép kiểm chứng cho **Mục 3.1 (Bảo mật)**, **Mục 3.2 (Kiểm thử & Độ bao phủ mã)** và **Mục 3.3 (Hiệu năng & Lighthouse)** để trích dẫn trung thực vào Báo cáo PDF cuối kỳ (§4.1).

---

## 1. Kiểm thử Hiệu năng Trang chủ bằng Lighthouse & Bundle (Mục 3.3 & 4.1)

- **URL kiểm thử (Cloud RC.4):** `https://cinebook-web.cinebook-hoang.workers.dev/` (`origin/main @ a5279ed`)
- **Công cụ & phiên bản:** Lighthouse CLI **`13.9.1`** trên Google Chrome Headless (`--preset=desktop`)
- **Lệnh tái lập:**
  `npx lighthouse https://cinebook-web.cinebook-hoang.workers.dev --preset=desktop --chrome-flags="--headless=new --no-sandbox --disable-gpu" --output=json`
- **Thời điểm đo:** `2026-12-29T23:55:56.457Z` (tệp JSON chuẩn hóa tại [lighthouse-cloud-desktop.json](benchmarks/lighthouse-cloud-desktop.json))

| Chỉ số Lighthouse (Desktop — Trang chủ `/`) | Kết quả thực đo (RC.4 `a5279ed`) | Mục tiêu đề bài (`§3.3`) | Phạm vi & Ghi chú                                                                           |
| :------------------------------------------ | :------------------------------: | :----------------------: | :------------------------------------------------------------------------------------------ |
| **Performance**                             |           **85 / 100**           |         **≥ 80**         | **PASS** (đo trực tiếp trên Cloud RC.4; SI chịu ảnh hưởng cold-start API Render)            |
| **Accessibility**                           |          **100 / 100**           |            —             | **Chỉ áp dụng kiểm tra tự động trang chủ (`/`)**, không tự chứng minh WCAG AA toàn ứng dụng |
| **Best Practices**                          |          **100 / 100**           |            —             | PASS                                                                                        |
| **SEO**                                     |           **83 / 100**           |            —             | Tham chiếu                                                                                  |
| First Contentful Paint (FCP)                |             `0.3 s`              |            —             | Tốt                                                                                         |
| Largest Contentful Paint (LCP)              |             `1.1 s`              |        `< 2.5 s`         | Tốt                                                                                         |
| Total Blocking Time (TBT)                   |             `160 ms`             |        `< 200 ms`        | Đạt                                                                                         |
| Cumulative Layout Shift (CLS)               |             `0.028`              |         `< 0.1`          | Tốt                                                                                         |
| Speed Index (SI)                            |             `9.4 s`              |            —             | Ghi nhận cold-start từ Render Free                                                          |

> _Ghi chú đối chiếu WCAG AA & bàn phím ngoài Lighthouse:_ Điểm Accessibility 100 ở trên chỉ phản ánh audit tự động của trang chủ `/`. Kiểm chứng tương phản màu và thao tác bàn phím mức component/E2E được bổ trợ bởi `apps/web/src/styles/tokens.test.js` (40 semantic tokens / 98 cặp tương phản WCAG AA), `apps/web/src/features/booking/SeatPovPreview.test.jsx`, `apps/web/src/features/booking/SeatMapBeam.test.jsx`, `apps/web/src/components/ui/button.test.jsx` và `e2e/responsive.spec.js`.
> _Ghi chú mốc đo trước:_ Lần đo lúc `2026-12-29T16:54:06Z` (trước khi RC.4 #143 merge lúc `17:00Z`) phản ánh bản Cloud RC.3 (`main @ e8db99a`, Performance 100 / Accessibility 100 / Best Practices 96 / SEO 83).

### Dung lượng Initial Bundle & CSR vs SSR (Compose Run `52569916277`)

- **Chỉ số tổng Initial JS + CSS (nguồn chuẩn CI Compose `52569916277`):** **`206,989 B`** (`~202.14 kB`) `< 250,000 B` (**PASS**).
- _Chi tiết phân rã build local (`npm run build -w @cinebook/web`):_ entry JS `dist/assets/index-*.js` = `174.85 kB` gzip, CSS chính `dist/assets/index-*.css` = `31.56 kB` gzip, chunk lazy trang chủ `dist/assets/home-*.js` = `6.63 kB` gzip.
- **Đo CSR vs SSR:** Chạy tự động trong `Compose E2E & Verification` (`52569916277`) qua `scripts/verification/measure-csr-ssr-and-assets.mjs` (**PASS**).

### Tổng hợp Benchmark DB (`EXPLAIN ANALYZE`) & Đo tải HTTP (`Autocannon`)

- **TV2 (`DB-PERF-01`):** [tv2-performance-benchmark.md](tv2-performance-benchmark.md) — Cinema, Room, Seat, Pricing, Combo indexes.
- **TV3 (`DB-PERF-01` & `EXT-05`):** [tv3-performance-benchmark.md](tv3-performance-benchmark.md), [tv3-ext05-http-benchmark.md](tv3-ext05-http-benchmark.md) — API danh sách phim/lịch chiếu.
- **TV4 (`DB-PERF-01` & `EXT-05`):** [tv4-performance-benchmark.md](tv4-performance-benchmark.md), [tv4-ext05-http-benchmark.md](tv4-ext05-http-benchmark.md) — API trạng thái ghế & concurrency giữ chỗ.
- **TV5 (Worker & NFR):** [tv5-nfr-evidence.md](tv5-nfr-evidence.md) — Webhook delivery worker, Payment/Notification latency.

---

## 2. Kết quả Kiểm thử Bảo mật theo Danh mục (Mục 3.1)

|  #  | Hạng mục bảo mật (`§3.1`)      | Phạm vi kiểm thử đã có trong mã nguồn & CI                                                                                                                                           | Tệp test / Minh chứng cụ thể                                                                                                    | Phạm vi xác minh                          |
| :-: | :----------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------- |
|  1  | **Xác thực bằng JWT**          | Access token 15 phút trong bộ nhớ; kiểm tra chữ ký, `iss`, `aud`, `exp`, danh sách thuật toán; test sửa payload, token hết hạn, `alg: none` → `401`.                                 | `services/core-service/tests/auth.test.js`                                                                                      | Unit/API test PASS trong CI `52569916289` |
|  2  | **Refresh token**              | Lưu dạng băm, cookie `HttpOnly`, `Secure`, `SameSite=Strict`, giới hạn `Path`; xoay vòng, phát hiện dùng lại thu hồi cả họ token.                                                    | `services/core-service/tests/auth.test.js`, `auth-api.db.test.js`, `tv1-auth-db.test.js`                                        | Unit/DB test PASS trong CI `52569916289`  |
|  3  | **Phân quyền & IDOR**          | `authorize`, `scopeToCinema` phía server; customer gọi API quản trị → `403`; manager rạp A thao tác rạp B / đổi mã đặt chỗ → `404`/`403`; thu hồi cụm có hiệu lực tức thì.           | `admin-bookings.api.test.js`, `admin-bookings.db.test.js`, `tv2-cinema-room-seat.api.db.test.js`, `booking-tickets.api.test.js` | Unit/DB test PASS trong CI `52569916289`  |
|  4  | **Injection & XSS**            | Knex parameterized query, whitelist cột `sort`, Zod validate đầu vào; test `' OR 1=1 --` vào `q`/`sort` và `<script>alert(1)</script>` trong SSR share page / email.                 | `movie-genre.api.db.test.js`, `movie-share.routes.test.js`, `template-renderer.test.js`                                         | Unit/DB test PASS trong CI `52569916289`  |
|  5  | **CSRF & CORS**                | API dùng header `Authorization`; endpoint cookie (`/auth/refresh`, `/auth/logout`) kiểm tra `Origin` → `403`; CORS whitelist cố định, không dùng `*` khi bật credentials.            | `auth.test.js`, `http-errors.test.js`, `b43-04-rate-limit-and-log-redaction.test.js`                                            | Unit/API test PASS trong CI `52569916289` |
|  6  | **Denial of Service (DoS)**    | Rate limit toàn cục và theo route → `429` (`Retry-After`); giới hạn body → `413 PAYLOAD_TOO_LARGE`; `pageSize ≤ 100`; `statement_timeout`; timeout S2S; chống giữ ghế ảo.            | `http-errors.test.js`, `auth.test.js`, `b43-04-rate-limit-and-log-redaction.test.js`                                            | Unit/API test PASS trong CI `52569916289` |
|  7  | **Bảo mật Server-to-Server**   | API key (timing-safe), Webhook ký HMAC kèm timestamp & event ID (sai chữ ký / quá 5 phút → `401`), Token dịch vụ ký Ed25519 kiểm tra `aud`/`scope`/TTL 60s.                          | `s2s-m065.test.js` & `service-auth.test.js` (`core`, `payment`, `notification`)                                                 | Unit/API test PASS trong CI `52569916289` |
|  8  | **Dữ liệu server → client**    | DTO chỉ trả trường cho phép (không lộ `password_hash`, `token_hash`), che PII trang tra cứu, lỗi `500` trả `INTERNAL_ERROR` không lộ stack trace, Helmet, `Cache-Control: no-store`. | `http-errors.test.js`, `admin-bookings.db.test.js`, `ext02-group17-redaction.test.js`                                           | Unit/DB test PASS trong CI `52569916289`  |
|  9  | **Bí mật cấu hình & thư viện** | `npm audit --audit-level=high` trong CI; kiểm tra pathspec `.env` trong lịch sử Git và quét regex 6 mẫu bí mật trên `apps/web/dist`.                                                 | Xem chi tiết lệnh, mẫu quét và giới hạn phạm vi ở mục 2.1                                                                       | PASS trong phạm vi mẫu đã quét            |

### 2.1. Chi tiết Quét `apps/web/dist`, Pathspec `.env` trong Git & `npm audit` (2026-12-29)

1. **Kiểm tra pathspec `.env` trong lịch sử Git:**
   - **Lệnh đã chạy:** `git log --all --name-only --pretty=format: -- ".env" "**/.env" ".env.local" ".env.production"`
   - **Kết quả:** **`0` tệp** khớp các pathspec `.env` nêu trên trong toàn bộ lịch sử Git.
   - **Giới hạn phạm vi:** Phép kiểm tra này chỉ rà soát **tên tệp theo pathspec**, không quét toàn bộ nội dung blob lịch sử cho các chuỗi khóa nhúng tùy ý; nếu cần quét nội dung blob toàn lịch sử cần bổ sung công cụ chuyên dụng (ví dụ `gitleaks` / `trufflehog`) và chỉ xuất thống kê đã che bí mật.
2. **Quét chuỗi bí mật trên thư mục `apps/web/dist` sau `npm run build -w @cinebook/web`:**
   - **Phạm vi quét:** `93` tệp văn bản/bundle (`.js`, `.mjs`, `.html`, `.css`, `.json`, `.map`) trong `apps/web/dist` (`92` tệp SPA bundle `dist/index.html` + `dist/assets/*`, và `1` tệp tài liệu tĩnh `dist/docs/index.html`).
   - **6 mẫu regex đã quét (`Select-String`):**
     - `-----BEGIN [A-Z ]*PRIVATE KEY-----` → **`0`**
     - `eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}` → **`0`**
     - `GOCSPX-|GOOGLE_CLIENT_SECRET` → **`0`**
     - `postgres(ql)?://[^"'\s]+:[^"'\s]+@` → **`0` trong `92/92` tệp SPA bundle** (`7` chuỗi ví dụ placeholder `postgresql://<user>:<password>@127.0.0.1:5432/...` trong `dist/docs/index.html`)
     - `JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|PAYMENT_WEBHOOK_SECRET|NOTIFICATION_API_KEY|SERVICE_AUTH_PRIVATE` → **`0` trong `92/92` tệp SPA bundle** (`2` chuỗi ví dụ `PAYMENT_WEBHOOK_SECRET=replace-me` trong `dist/docs/index.html`)
     - `xkeysib-|xsmtpsib-|BREVO_API_KEY|SMTP_PASS` → **`0` trong `92/92` tệp SPA bundle** (`3` chuỗi tên biến cấu hình `SMTP_PASSWORD=` trong `dist/docs/index.html`)
   - **Source map (`.map`) trong `dist/`:** **`0` tệp**.
3. **Kiểm tra lỗ hổng thư viện (`npm audit --audit-level=high`):**
   - **Kết quả:** Exit code `0` (`info: 0`, `low: 0`, `moderate: 0`, `high: 0`, `critical: 0`).

---

## 3. Kiểm thử Tự động & Độ bao phủ Mã nguồn (Mục 3.2)

### 3.1. Độ bao phủ mã thực đo từ CI (`checks` run `52569916289`, artifact `18166290860`)

Cả **4/4 workspace** đều đặt ngưỡng tối thiểu `thresholds: { lines: 60 }` trong `vitest.config.js` (kèm script đối soát `scripts/verification/verify-coverage-reports.mjs`). Kết quả thực chạy trên CI **`52569916289`** (`origin/develop @ 6affd8d`):

| Workspace                           | Line Coverage thực đo (CI `52569916289`) | Ngưỡng bắt buộc (`§3.2`) | Ghi chú thực thi test                                                                   | Trạng thái |
| :---------------------------------- | :--------------------------------------: | :----------------------: | :-------------------------------------------------------------------------------------- | :--------: |
| **`services/core-service`**         |                **83.15%**                |          ≥ 60%           | **820 passed / 24 skipped** (`5` test files skipped cho các kịch bản tách biệt/đặc thù) |  **PASS**  |
| **`services/payment-service`**      |                **94.43%**                |          ≥ 60%           | **172 passed**                                                                          |  **PASS**  |
| **`services/notification-service`** |                **89.24%**                |          ≥ 60%           | PASS toàn bộ suite trong CI `52569916289`                                               |  **PASS**  |
| **`apps/web`**                      |                **75.79%**                |          ≥ 60%           | PASS toàn bộ suite trong CI `52569916289`                                               |  **PASS**  |

- **Artifact coverage đính kèm từ CI:** `coverage-reports` — ID **`18166290860`** (run `https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/actions/runs/52569916289`).

### 3.2. Phân biệt Tệp kiểm thử tồn tại vs. Phạm vi Thực chạy trong CI (`§3.2`)

| Loại kiểm thử (`§3.2`) | Công cụ                                    | Tệp test trong repo vs. Thực chạy trong CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :--------------------- | :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Đơn vị (Unit)**      | Vitest                                     | Toàn repo có `206` tệp test (`core`: 93, `web`: 66, `payment`: 22, `notification`: 19, `infra`: 6). Mọi module nghiệp vụ chính đều có ≥ 8 cases (`cinemas`: 10, `rooms`: 9, `seats`: 14, `pricing`: 13, `combos`: 9, `genres`: 11, `movies`: 14, `showtimes`: 16). Trong CI `52569916289`: Core chạy `820 passed / 24 skipped` (`5` file skipped), Payment `172 passed`, tất cả cổng CI PASS.                                                                                                                                                                                                                                                                                                                  |
| **Tích hợp API**       | Vitest + Supertest + 3 DB PG17 riêng       | Chạy trong CI `52569916289` trên 3 container PostgreSQL 17 độc lập (`npm run test:db:validate` + `npm run test:coverage`), kiểm thử cả trường hợp thành công và lỗi (`400/401/403/404/409/422`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Component**          | React Testing Library                      | `apps/web` phủ đủ 3 nhóm: Biểu mẫu validation/server error (Auth, Admin, Checkout), `SeatMap`/`SeatPovPreview`, và `DataTable` (`shared-primitives.test.jsx` + các bảng quản trị).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **End-to-End (E2E)**   | Playwright + Docker Compose                | **Thực chạy trong CI (`Compose E2E & Verification` run `52569916277`):** chạy `scripts/verification/playwright-mvp-e2e.mjs` cho **5/5 luồng nghiệp vụ chính (§2.2)** trên Docker Compose + Mailpit (**PASS**).<br>**Spec mở rộng trong `e2e/` (`responsive.spec.js`, `tv2-admin-catalog.spec.js`, `tv3-movie-showtime.spec.js`, `tv4-booking-checkin.spec.js`):** tồn tại trong repo để chạy bổ sung thủ công/theo yêu cầu; **CI 5-flow không chạy các spec mở rộng này**. Trong PR #144, `e2e/tv2-admin-catalog.spec.js` đã được chỉnh fixture `DEMO_USED_ROOM_NAME` về `'Phòng 01 - IMAX'` để khớp seed `02_tv2_cinema_room_seat.js`, nhưng cần chạy riêng để có minh chứng PASS của riêng spec mở rộng này. |
| **Bảo mật**            | Checklist §3.1 + `npm audit` + GOV.1/GOV.2 | `GOV.1` & `GOV.2` PostgreSQL 17 Security Gates PASS trong CI; `npm audit --audit-level=high`: 0 lỗ hổng; các mục 1–8 §3.1 có test tự động tương ứng chạy trong CI `52569916289` và mục 9 có kết quả quét thực tế theo phạm vi nêu ở mục 2.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
