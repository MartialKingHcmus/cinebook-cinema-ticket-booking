# Báo cáo Tổng hợp Minh chứng Kiểm thử, Bảo mật & Hiệu năng (Mục 3.1 – 3.3 & 4.1)

> **Cơ sở đối chiếu:** Tài liệu yêu cầu gốc `web-project-short.pdf` ([docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md)) trên nhánh `origin/develop` tại commit `4c04ddf` (sau PR #141).
> **Mục đích:** Tổng hợp toàn bộ số liệu thực đo (không ước lượng) cho **Mục 3.1 (Bảo mật)**, **Mục 3.2 (Kiểm thử & Độ bao phủ mã)** và **Mục 3.3 (Hiệu năng & Lighthouse)** để trích dẫn trực tiếp vào Báo cáo PDF cuối kỳ (§4.1).

---

## 1. Kiểm thử Hiệu năng Trang chủ bằng Lighthouse (Mục 3.3 & 4.1)

- **URL kiểm thử (Cloud Deploy thật):** `https://cinebook-web.cinebook-hoang.workers.dev/`
- **Chế độ:** Google Chrome Headless — Lighthouse Desktop Preset (`--preset=desktop`)
- **Thời điểm đo:** `2026-12-29T16:54:06Z` (lưu tại [lighthouse-cloud-desktop.json](benchmarks/lighthouse-cloud-desktop.json))

| Chỉ số Lighthouse (Desktop)    | Kết quả thực đo | Mục tiêu đề bài (`§3.3`) | Trạng thái |
| :----------------------------- | :-------------: | :----------------------: | :--------: |
| **Performance**                |  **100 / 100**  |         **≥ 80**         |  **PASS**  |
| **Accessibility**              |  **100 / 100**  |         WCAG AA          |  **PASS**  |
| **Best Practices**             |  **96 / 100**   |            —             |  **PASS**  |
| **SEO**                        |  **83 / 100**   |            —             |  **PASS**  |
| First Contentful Paint (FCP)   |     `0.3 s`     |            —             |    Tốt     |
| Largest Contentful Paint (LCP) |     `0.7 s`     |        `< 2.5 s`         |    Tốt     |
| Total Blocking Time (TBT)      |     `0 ms`      |        `< 200 ms`        |    Tốt     |
| Cumulative Layout Shift (CLS)  |     `0.029`     |         `< 0.1`          |    Tốt     |
| Speed Index (SI)               |     `0.9 s`     |            —             |    Tốt     |

### Dung lượng Production Bundle SPA (`npm run build -w @cinebook/web`)

- Entry bundle khởi tạo (`dist/assets/index-*.js`): **`174.85 kB` gzip** (`<= 250 kB` gzip — **PASS**).
- Chunk lazy trang chủ (`dist/assets/home-*.js`): **`6.63 kB` gzip**.
- CSS chính (`dist/assets/index-*.css`): **`31.56 kB` gzip**.
- Đo CSR vs SSR tự động trong CI (`Compose E2E & Verification`, run `52561832729`): `scripts/verification/measure-csr-ssr-and-assets.mjs` → artifact `compose-e2e-artifacts` (**PASS**).

### Tổng hợp Benchmark DB (`EXPLAIN ANALYZE`) & Đo tải HTTP (`Autocannon`)

- **TV2 (`DB-PERF-01`):** [tv2-performance-benchmark.md](tv2-performance-benchmark.md) — Cinema, Room, Seat, Pricing, Combo indexes.
- **TV3 (`DB-PERF-01` & `EXT-05`):** [tv3-performance-benchmark.md](tv3-performance-benchmark.md), [tv3-ext05-http-benchmark.md](tv3-ext05-http-benchmark.md) — API danh sách phim/lịch chiếu.
- **TV4 (`DB-PERF-01` & `EXT-05`):** [tv4-performance-benchmark.md](tv4-performance-benchmark.md), [tv4-ext05-http-benchmark.md](tv4-ext05-http-benchmark.md) — API trạng thái ghế & concurrency giữ chỗ.
- **TV5 (Worker & NFR):** [tv5-nfr-evidence.md](tv5-nfr-evidence.md) — Webhook delivery worker, Payment/Notification latency.

---

## 2. Kết quả Kiểm thử Bảo mật — 9/9 Hạng mục (Mục 3.1)

|  #  | Hạng mục bảo mật (`§3.1`)      | Biện pháp & Kiểm thử đã thực hiện                                                                                                                                                                         | Minh chứng mã nguồn / Kết quả đo thực tế                                                                                                           | Trạng thái |
| :-: | :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- | :--------: |
|  1  | **Xác thực bằng JWT**          | Access token 15 phút trong bộ nhớ; kiểm tra chữ ký, `iss`, `aud`, `exp`, thuật toán; test sửa payload, token hết hạn, `alg: none` → `401`.                                                                | `services/core-service/tests/auth.test.js` (`rejects alg=none, wrong signature, expired, wrong iss/aud, and revoked session families`)             |  **PASS**  |
|  2  | **Refresh token**              | Lưu dạng băm, cookie `HttpOnly`, `Secure`, `SameSite=Strict`, giới hạn `Path`; xoay vòng, phát hiện dùng lại thu hồi cả họ token.                                                                         | `services/core-service/tests/auth.test.js`, `auth-api.db.test.js`, `tv1-auth-db.test.js`                                                           |  **PASS**  |
|  3  | **Phân quyền & IDOR**          | `authorize`, `scopeToCinema` phía server; customer gọi API quản trị → `403`; manager rạp A thao tác rạp B / đổi mã đặt chỗ → `404`/`403`; thu hồi cụm có hiệu lực tức thì.                                | `admin-bookings.api.test.js`, `admin-bookings.db.test.js`, `tv2-cinema-room-seat.api.db.test.js`, `booking-tickets.api.test.js`                    |  **PASS**  |
|  4  | **Injection & XSS**            | Knex parameterized query, whitelist cột `sort`, Zod validate đầu vào; test `' OR 1=1 --` vào `q`/`sort` và `<script>alert(1)</script>` trong tên phim / SSR share page / email.                           | `movie-genre.api.db.test.js`, `movie-share.routes.test.js` (`expect(res.text).not.toContain('<script>')`), `template-renderer.test.js`             |  **PASS**  |
|  5  | **CSRF & CORS**                | API dùng header `Authorization`; endpoint cookie (`/auth/refresh`, `/auth/logout`) kiểm tra `Origin` → từ chối origin lạ (`403`); CORS whitelist cố định, không dùng `*` khi bật credentials.             | `auth.test.js`, `http-errors.test.js`, `b43-04-rate-limit-and-log-redaction.test.js`                                                               |  **PASS**  |
|  6  | **Denial of Service (DoS)**    | Rate limit toàn cục và theo route → `429` (`Retry-After`); giới hạn body → `413 PAYLOAD_TOO_LARGE`; `pageSize ≤ 100`; PostgreSQL `statement_timeout`; timeout S2S; chống giữ ghế ảo.                      | `http-errors.test.js` (`413 PAYLOAD_TOO_LARGE`, `429`), `auth.test.js` (`rate limit + Retry-After`), `b43-04-rate-limit-and-log-redaction.test.js` |  **PASS**  |
|  7  | **Bảo mật Server-to-Server**   | API key (timing-safe), Webhook ký HMAC kèm timestamp & event ID (sai chữ ký hoặc quá 5 phút → `401`), Token dịch vụ ký Ed25519 kiểm tra `aud`/`scope`/TTL 60s.                                            | `s2s-m065.test.js` & `service-auth.test.js` trên cả 3 service (`core`, `payment`, `notification`)                                                  |  **PASS**  |
|  8  | **Dữ liệu server → client**    | DTO chỉ trả trường cho phép (không lộ `password_hash`, `token_hash`), che PII trang tra cứu, lỗi `500` trả `INTERNAL_ERROR` không lộ stack trace, Helmet (CSP, HSTS, nosniff), `Cache-Control: no-store`. | `http-errors.test.js` (`500 INTERNAL_ERROR` + redaction `stack_synth_pw_888` + `cache-control: no-store`), `admin-bookings.db.test.js`             |  **PASS**  |
|  9  | **Bí mật cấu hình & thư viện** | Biến môi trường, `.env` không commit, log redaction, `npm audit --audit-level=high` trong CI, rà soát lịch sử Git và quét bí mật trong `apps/web/dist`.                                                   | Xem kết quả quét thực tế ở mục 2.1 bên dưới                                                                                                        |  **PASS**  |

### 2.1. Kết quả Quét Bí mật `apps/web/dist`, Lịch sử Git & `npm audit` (2026-12-29)

1. **Rà soát lịch sử Git (`git log --all --name-only -- ".env" "**/.env" ".env.local" ".env.production"`):**
   - Số tệp `.env` thật từng được commit trong toàn bộ lịch sử Git: **`0`** (**PASS**).
2. **Quét chuỗi bí mật trên Production Bundle `apps/web/dist` (93 tệp `.js`, `.html`, `.css`, `.json`):**
   - PEM Private Key (`-----BEGIN ... PRIVATE KEY-----`): **`0`**
   - Hardcoded Bearer JWT (`eyJ...`): **`0`**
   - Google Client Secret (`GOCSPX-`): **`0`**
   - Postgres URL / JWT Secret / Brevo / SMTP Secret trong toàn bộ **92/92 tệp ứng dụng SPA** (`dist/index.html`, `dist/assets/*.js`, `dist/assets/*.css`): **`0`** _(các chuỗi khớp mẫu duy nhất nằm trong tài liệu tĩnh `dist/docs/index.html` là ví dụ placeholder `postgresql://<user>:<password>@127.0.0.1:5432/...` và `PAYMENT_WEBHOOK_SECRET=replace-me`, không phải bí mật thật)_.
   - Số tệp source map (`.map`) đóng gói trong `dist/`: **`0`** (**PASS**).
3. **Kiểm tra lỗ hổng thư viện (`npm audit --audit-level=high`):**
   - Mã thoát: **`0`** (`info: 0`, `low: 0`, `moderate: 0`, `high: 0`, `critical: 0` — **0 lỗ hổng**).

---

## 3. Kiểm thử Tự động & Độ bao phủ Mã nguồn (Mục 3.2)

### 3.1. Tổng hợp 5 tầng kiểm thử trên `origin/develop` (`4c04ddf`)

| Loại kiểm thử (`§3.2`) | Công cụ                                    | Số lượng thực tế & Minh chứng                                                                                                                                                                                                                                                                                                                                              | Trạng thái |
| :--------------------- | :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------: |
| **Đơn vị (Unit)**      | Vitest                                     | **206 tệp test** toàn repo (`core-service`: 93, `apps/web`: 66, `payment-service`: 22, `notification-service`: 19, `infra/postgres/governance`: 6). Mọi module nghiệp vụ đều vượt chuẩn ≥ 8 cases (`cinemas`: 10, `rooms`: 9, `seats`: 14, `pricing`: 13, `combos`: 9, `genres`: 11, `movies`: 14, `showtimes`: 16, cùng reducer đặt vé, HMAC, Ed25519, Zod).              |  **PASS**  |
| **Tích hợp API**       | Vitest + Supertest + 3 DB PG17 riêng       | Chạy tự động trên 3 container PostgreSQL 17 độc lập trong CI (`npm run test:db:validate` + `npm run test:coverage`); bao phủ cả luồng thành công và lỗi (`400/401/403/404/409/422`) cho các endpoint chính của 3 services.                                                                                                                                                 |  **PASS**  |
| **Component**          | React Testing Library                      | Phủ đủ **3/3 nhóm yêu cầu** trong 66 file test của `apps/web`: Biểu mẫu validation + lỗi server (Auth, Admin, Checkout), `SeatMap` + `SeatPovPreview` (`BookingFlow.test.jsx`, `SeatPovPreview.test.jsx`), và `DataTable` (`shared-primitives.test.jsx` + bảng quản trị TV2/TV3/TV4/TV5).                                                                                  |  **PASS**  |
| **End-to-End (E2E)**   | Playwright + Docker Compose                | Workflow `.github/workflows/compose-e2e.yml` chạy `scripts/verification/playwright-mvp-e2e.mjs` cho **đủ 5 luồng nghiệp vụ chính (§2.2)** trên Docker Compose + Mailpit (Run `52561832729` trên `4c04ddf`: **PASS**). Kèm 4 bộ spec mở rộng trong `e2e/` (`responsive.spec.js`, `tv2-admin-catalog.spec.js`, `tv3-movie-showtime.spec.js`, `tv4-booking-checkin.spec.js`). |  **PASS**  |
| **Bảo mật**            | Checklist §3.1 + `npm audit` + GOV.1/GOV.2 | 9/9 mục §3.1 PASS, `npm audit`: 0 lỗ hổng, cổng bảo mật PostgreSQL 17 `GOV.1` & `GOV.2` PASS trong CI.                                                                                                                                                                                                                                                                     |  **PASS**  |

### 3.2. Độ bao phủ mã (Coverage Gate `≥ 60%`)

- Cả **4/4 workspace** (`services/core-service`, `services/payment-service`, `services/notification-service`, `apps/web`) đều cấu hình bắt buộc `thresholds: { lines: 60 }` trong `vitest.config.js` (và có script đối soát độc lập `scripts/verification/verify-coverage-reports.mjs`).
- Trên GitHub Actions CI run **`52561832556`** (`origin/develop @ 4c04ddf`), bước `npm run test:coverage` **PASS 100%** cho cả 4 workspace (tức mọi workspace đều đạt `≥ 60%` line coverage) và đã xuất artifact `coverage-reports` (`4.29 MB`) để đính kèm vào báo cáo PDF cuối.
