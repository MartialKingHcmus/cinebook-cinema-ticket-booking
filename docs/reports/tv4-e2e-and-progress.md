# TV4 — Playwright E2E Readiness & Tiến độ Giai đoạn Mở rộng

- **Owner:** TV4 — Trần Lê Vũ Hoàng (`tlvhoang06`)
- **Base nhánh `develop`:** `a2b3b5a` (đã gồm PR #90 UI.8, PR #95 OpenAPI fix, PR #98 EXT-05)
- **Tài liệu đối chiếu:** `CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md` (§4.4, §9), `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/reports/tv4-evidence-and-flux.md`
- **File kịch bản E2E:** `e2e/tv4-booking-checkin.spec.js` (cùng quy ước thư mục `e2e/` với TV2 `e2e/tv2-admin-catalog.spec.js` và TV3 `e2e/tv3-movie-showtime.spec.js`, tách khỏi Vitest trong `apps/web/`)

> **Lưu ý trung thực về trạng thái thực thi:** `@playwright/test` chưa nằm trong root `package.json` trên `develop` và bộ E2E chạy qua Docker Compose harness của TV1 tại mốc **G4**. Do đó, toàn bộ 8 kịch bản trong `e2e/tv4-booking-checkin.spec.js` đang ở trạng thái **`NOT RUN`** tại local; **không** đánh dấu `PASS` cho tới khi được chạy thực tế trên Compose stack.

---

## 1. Ma trận kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js`)

| #   | Kịch bản                                                                                                           | Vai trò          | Điều kiện env                                                          | Cô lập / dọn dữ liệu                                                                           | Trạng thái chạy |
| --- | ------------------------------------------------------------------------------------------------------------------ | ---------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------- |
| 1   | `BLOCKED` (`Ngưng bán`) disabled, chọn `COUPLE` nguyên cặp, `SeatPovPreview` mở/đóng bằng `Escape`, hold & release | Guest            | Chỉ cần stack chạy + seed `02`/`06`/`07` (suất có `BLOCKED`, `COUPLE`) | UI release + fallback `DELETE /seat-holds/:holdId` với `X-Hold-Token` trong `finally`          | `NOT RUN`       |
| 2   | Two-browser concurrency / race condition (`409` khi browser B giữ trùng ghế browser A)                             | Guest (2 ctx)    | Stack chạy + suất `on_sale` có ghế trống đơn                           | Chỉ 1 holder hợp lệ; release hold trong `finally` & xác nhận ghế về `AVAILABLE`                | `NOT RUN`       |
| 3   | EXT-04 WebSocket realtime hold/release trong `2500ms` & cô lập suất chiếu khác                                     | Guest (3 ctx)    | `E2E_WS_ENABLED=true` + Core bật `ENABLE_WS_SEAT_AVAILABILITY=true`    | Tự `test.skip` rõ lý do khi tắt cờ; fallback release hold trong `finally`                      | `NOT RUN`       |
| 4   | Guest end-to-end: Hold → Checkout → Mock `SUCCEEDED` → `/bookings` → `/tickets/:code` (`403/404` & QR) → Hủy/hoàn  | Guest (2 ctx)    | Stack chạy + Mock Payment proxy bật                                    | Xác nhận không gửi `Authorization`; email duy nhất; hủy/hoàn tiền trong test & `finally`       | `NOT RUN`       |
| 5   | Guest Mock Payment `FAILED` trả ghế về `AVAILABLE` và giữ trạng thái lỗi khi tra cứu `/bookings` (không có vé)     | Guest            | Stack chạy + Mock Payment proxy bật                                    | Xác nhận không gửi `Authorization`; poll xác nhận ghế về `AVAILABLE`; fallback release hold    | `NOT RUN`       |
| 6   | Customer `/account/bookings` (`Lịch sử đặt vé`) & hủy/hoàn tiền từ `/bookings/:bookingCode`                        | Customer         | `E2E_CUSTOMER_EMAIL` + `E2E_CUSTOMER_PASSWORD`                         | Pre-flight API login; tự `test.skip` khi thiếu env; hủy/hoàn tiền trong `finally` nếu còn mở   | `NOT RUN`       |
| 7   | Staff `/staff/check-ins` (`200`) + check-in trùng (`409`) + `/staff/showtimes/:id/attendees`                       | Mgr/Cust/Staff   | `E2E_MANAGER_*`, `E2E_CUSTOMER_*`, `E2E_STAFF_*`                       | Tạo suất chiếu mới bắt đầu sau ~35 phút tại HCM-CENTRAL; không log `qrToken`                   | `NOT RUN`       |
| 8   | Scoped PII-masked table trên `/manager/bookings` và `/admin/bookings` (không lộ QR)                                | Manager (+Admin) | `E2E_MANAGER_*` (tùy chọn `E2E_ADMIN_*`)                               | Tự `test.skip` khi thiếu env; kiểm tra HTTP `200` `GET /manager/bookings` và không có QR token | `NOT RUN`       |

---

## 2. Hợp đồng biến môi trường khi tích hợp vào harness TV1 (G4)

Kịch bản không tạo runner độc lập, không sửa `package.json`, `compose.yaml` hay workflow CI. Khi TV1 chạy với `@playwright/test`:

| Biến môi trường                                | Mặc định / Hành vi                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `E2E_BASE_URL` / `WEB_BASE_URL`                | `http://localhost:5173` (origin frontend)                                           |
| `E2E_API_BASE_URL` / `CORE_API_BASE_URL`       | `http://localhost:3001` (tự chuẩn hóa `/api/v1`, không bị lặp `/api/v1/api/v1`)     |
| `E2E_SHOWTIME_ID`                              | Tùy chọn ghi đè suất chiếu `on_sale` (mặc định ưu tiên seed `31000000-...-0001`)    |
| `E2E_WS_ENABLED`                               | `true`/`1` để bật kịch bản #3 EXT-04 WebSocket (mặc định skip an toàn)              |
| `E2E_CUSTOMER_EMAIL` / `E2E_CUSTOMER_PASSWORD` | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email |
| `E2E_STAFF_EMAIL` / `E2E_STAFF_PASSWORD`       | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email |
| `E2E_MANAGER_EMAIL` / `E2E_MANAGER_PASSWORD`   | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email |
| `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD`       | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email |

> **Quy ước lỗi dọn dẹp:** Lỗi kịch bản và lỗi cleanup được tách rõ qua tiền tố `[SCENARIO_FAILURE]` và `[CLEANUP_FAILURE]` để không che khuất nguyên nhân gốc khi debug CI.

---

## 3. Sổ cái bàn giao TV4 (MVP + Extensions)

| Hạng mục                  | PR / Branch                                    | Trạng thái                                       |
| ------------------------- | ---------------------------------------------- | ------------------------------------------------ |
| EXT-05 SeatMap Benchmark  | PR #98 (`feat/tv4-ext05-seatmap-benchmark`)    | `MERGED` vào `develop` (`a2b3b5a`)               |
| EXT-03 Seat POV Preview   | PR #97 (`feat/tv4-ext03-seat-pov`)             | `READY FOR REVIEW` / `HOLD` (chờ MVP Freeze)     |
| EXT-04 WS Availability    | PR #94 (`feat/tv4-ext04-ws-seat-availability`) | `READY FOR REVIEW` / `HOLD` (chờ Ext Acceptance) |
| Playwright E2E TV4 & Docs | `test/tv4-playwright-e2e-and-progress`         | `READY FOR REVIEW` (local commit; E2E `NOT RUN`) |

---

## 4. Báo cáo Tiến độ TV4 (Chuẩn §9)

```markdown
## TV4 — Trần Lê Vũ Hoàng

- Đầu việc đã hoàn thành:
  - EXT-05 HTTP SeatMap Benchmark (`services/core-service/scripts/tv4-http-benchmark.mjs` + raw JSON clean-tree) đã merge vào `develop` (PR #98, `a2b3b5a`).
  - EXT-03 Seat POV Preview (PR #97, `bb671fb`) đã sync `develop @ a2b3b5a`, kiểm thử 25/25 unit/component PASS, chờ Functional MVP Freeze.
  - EXT-04 WebSocket Seat Availability (PR #94, `29e180b`) đã xử lý toàn bộ finding WS-01..WS-07 của TV1 & finding P1/P2 của TV5, giữ HOLD chờ Extension Acceptance.
  - Bổ sung bộ kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js`, 8 kịch bản đầy đủ luồng Guest/Customer/Staff/Manager/Admin/Concurrency/WS) và báo cáo readiness này.
- PR / commit / develop base:
  - Base: `origin/develop @ a2b3b5a`.
  - Branch hiện tại: `test/tv4-playwright-e2e-and-progress`.
- Test thực tế / CI và kết quả (ghi riêng SKIP/NOT RUN):
  - `npx prettier --check e2e/tv4-booking-checkin.spec.js docs/reports/tv4-e2e-and-progress.md`: PASS.
  - `npx eslint e2e/tv4-booking-checkin.spec.js`: PASS (0 errors, 0 warnings); `npx eslint apps services packages scripts infra e2e`: PASS (0 errors, 10 warnings có sẵn ở file ngoài phạm vi); `npm run docs:build` & `npm run docs:check`: PASS (48 Markdown files); `npm run build -w @cinebook/web`: PASS (2453 modules); `npm test -w @cinebook/web -- --maxWorkers=2`: PASS (48/48 files, 487/487 tests, không lẫn `e2e/`).
  - `e2e/tv4-booking-checkin.spec.js` (8 kịch bản): NOT RUN (chờ tích hợp vào Playwright Docker Compose harness của TV1 ở G4).
- Evidence / tài liệu: `e2e/tv4-booking-checkin.spec.js`, `docs/reports/tv4-e2e-and-progress.md`, `docs/reports/tv4-evidence-and-flux.md`, `docs/reports/tv4-ext05-http-benchmark.md`.
- Contract cần phối hợp: TV1 (`@MartialKingHcmus`) gắn `e2e/tv4-booking-checkin.spec.js` vào Playwright Compose harness (G4) và xác nhận env vars cho kịch bản auth/WS.
- Blocker thực tế: Chưa có `@playwright/test` & Compose harness runner trên `develop` để chạy trực tiếp 8 kịch bản tại local.
- Công việc tiếp theo: Theo dõi CI/re-review PR #94 & PR #97, phối hợp TV1 chạy `e2e/tv4-booking-checkin.spec.js` tại G4 và hỗ trợ TV5 khi EXT-01 VNPAY contract sẵn sàng.
- Trạng thái: READY FOR REVIEW
```
