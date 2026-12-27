# TV4 — Playwright E2E Readiness & Tiến độ Giai đoạn Mở rộng

- **Owner:** TV4 — Trương Lê Vũ Hoàng (`tlvhoang06`)
- **Base nhánh `develop`:** `a541709` (đã gồm `7e1332b` PR #101 Showcase, `578b615` PR #94 EXT-04 WS, `3ef735e` PR #97 EXT-03 POV, `a2b3b5a` PR #98 EXT-05, `4175b3b` PR #96 TV2, `a541709` PR #89 TV3)
- **Tài liệu đối chiếu:** `CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md` (§4.4, §9), `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/api-contracts/tv4-ext04-seat-availability-ws.md`, `docs/reports/tv4-evidence-and-flux.md`
- **File kịch bản E2E:** `e2e/tv4-booking-checkin.spec.js` (cùng quy ước thư mục `e2e/` với TV2 `e2e/tv2-admin-catalog.spec.js` và TV3 `e2e/tv3-movie-showtime.spec.js`, tách khỏi Vitest trong `apps/web/`)

> **Lưu ý trung thực về trạng thái thực thi:** `@playwright/test` chưa nằm trong root `package.json` trên `develop` và bộ E2E chạy qua Docker Compose harness của TV1 tại mốc **G4**. Do đó, toàn bộ 8 kịch bản trong `e2e/tv4-booking-checkin.spec.js` đang ở trạng thái **`NOT RUN`** tại local; **không** đánh dấu `PASS` cho tới khi được chạy thực tế trên Compose stack.

---

## 1. Ma trận kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js`)

| #   | Kịch bản                                                                                                                                            | Vai trò          | Điều kiện env                                                                             | Cô lập / dọn dữ liệu                                                                                            | Trạng thái chạy |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------- |
| 1   | `BLOCKED` (`Ngưng bán`) disabled, chọn `COUPLE` nguyên cặp, `SeatPovPreview` (`Phóng to mô phỏng góc nhìn từ ghế`) đóng bằng `Escape`, hold/release | Guest            | Chỉ cần stack chạy + seed `02`/`06`/`07` (suất có `BLOCKED`, `COUPLE`)                    | UI release + fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`                             | `NOT RUN`       |
| 2   | Two-browser concurrency / race condition (`409` khi browser B giữ trùng ghế browser A)                                                              | Guest (2 ctx)    | Stack chạy + suất `on_sale` có ghế trống đơn                                              | Chỉ 1 holder hợp lệ; release hold trong `finally` & xác nhận ghế về `AVAILABLE`                                 | `NOT RUN`       |
| 3   | EXT-04 WebSocket delivery (`seat_availability.connected`/`changed` `HOLD_CREATED` & `HOLD_RELEASED`, không lộ PII) & cô lập chéo suất chiếu         | Guest (3 ctx)    | **`ENABLE_TV4_SEAT_AVAILABILITY_WS=true`** & **`VITE_SEAT_AVAILABILITY_WS_ENABLED=true`** | Tự `test.skip` nếu thiếu 1 trong 2 cờ; assert 0 frame `primary` rò sang `secondary` & 0 cross-ref HTTP requests | `NOT RUN`       |
| 4   | Guest end-to-end: Hold → Checkout → Mock `SUCCEEDED` → `/bookings` → `/tickets/:code` (`403/404` & QR) → Hủy/hoàn tiền                              | Guest (2 ctx)    | Stack chạy + Mock Payment proxy bật                                                       | Xác nhận không gửi `Authorization`; email duy nhất; hủy/hoàn tiền trong test & `finally`                        | `NOT RUN`       |
| 5   | Guest Mock Payment `FAILED` trả ghế về `AVAILABLE` và giữ trạng thái lỗi khi tra cứu `/bookings` (không có vé)                                      | Guest            | Stack chạy + Mock Payment proxy bật                                                       | Xác nhận không gửi `Authorization`; poll xác nhận ghế về `AVAILABLE`; fallback release hold                     | `NOT RUN`       |
| 6   | Customer `/account/bookings` (`Lịch sử đặt vé`) & hủy/hoàn tiền từ `/bookings/:bookingCode`                                                         | Customer         | `E2E_CUSTOMER_EMAIL` + `E2E_CUSTOMER_PASSWORD`                                            | Pre-flight API login; tự `test.skip` khi thiếu env; hủy/hoàn tiền trong `finally` nếu còn mở                    | `NOT RUN`       |
| 7   | Staff `/staff/check-ins` (`200`) + check-in trùng (`409`) + `/staff/showtimes/:id/attendees`                                                        | Mgr/Cust/Staff   | `E2E_MANAGER_*`, `E2E_CUSTOMER_*`, `E2E_STAFF_*`                                          | Suất gần giờ tại HCM-CENTRAL; hủy đơn nếu abort trước check-in; vé `CHECKED_IN` bất biến trên DB ephemeral      | `NOT RUN`       |
| 8   | Scoped PII-masked table trên `/manager/bookings` và `/admin/bookings` (không lộ QR)                                                                 | Manager (+Admin) | `E2E_MANAGER_*` (tùy chọn `E2E_ADMIN_*`)                                                  | Tự `test.skip` khi thiếu env; kiểm tra HTTP `200` `GET /manager/bookings` và không có `ticket-qr-token`         | `NOT RUN`       |

---

## 2. Chính sách cô lập dữ liệu & dọn dẹp (Fixture Isolation & Cleanup Policy)

> Kịch bản `e2e/tv4-booking-checkin.spec.js` **chỉ chạy trên database ephemeral cô lập** (Docker Compose / CI run riêng), **tuyệt đối không** chạy lên shared dev hoặc production.

| Thực thể / dữ liệu                  | Kịch bản tạo | Cơ chế dọn dẹp & lý do                                                                                                                                              |
| ----------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active `seat_holds`                 | #1, #2, #3   | Giải phóng chủ động qua UI hoặc fallback `DELETE /seat-holds/:holdId` (`X-Hold-Token`) trong `finally`, poll xác nhận ghế về `AVAILABLE`.                           |
| `CONFIRMED` booking (chưa check-in) | #4, #6, #7*  | Hủy/hoàn tiền qua UI hoặc fallback `POST /bookings/:bookingCode/cancel` trong `finally` để trả ghế về `AVAILABLE`; dòng audit giữ bất biến theo governance.         |
| `PAYMENT_FAILED` guest booking      | #5           | Ghế tự giải phóng về `AVAILABLE`. Dòng đơn lỗi giữ bất biến (không hard-delete qua API runtime), dùng email giả có hậu tố duy nhất `qa-tv4-fail-<tag>`.             |
| Suất gần giờ & vé đã `CHECKED_IN`   | #7           | Không thể xóa cứng qua API runtime (bảo toàn lịch sử check-in/tài chính). Khi chạy lặp trùng khung giờ phòng chiếu trên DB cũ sẽ báo `[FIXTURE_ISOLATION_FAILURE]`. |

_\*Ở kịch bản #7, `finally` chỉ gọi cancel/refund khi test dừng trước lúc check-in thành công._

---

## 3. Hợp đồng biến môi trường khi tích hợp vào harness TV1 (G4)

Kịch bản không tạo runner độc lập, không sửa `package.json`, `compose.yaml` hay workflow CI. Khi TV1 chạy với `@playwright/test`:

| Biến môi trường                                | Mặc định / Hành vi                                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `E2E_BASE_URL` / `WEB_BASE_URL`                | `http://localhost:5173` (origin frontend)                                                                                        |
| `E2E_API_BASE_URL` / `CORE_API_BASE_URL`       | `http://localhost:3001` (tự chuẩn hóa `/api/v1`, không bị lặp `/api/v1/api/v1`)                                                  |
| `VITE_API_BASE_URL` / `VITE_WS_BASE_URL`       | Theo contract EXT-04 khi chạy Docker: `VITE_API_BASE_URL=http://localhost:3001/api/v1`, `VITE_WS_BASE_URL=http://localhost:5173` |
| `E2E_SHOWTIME_ID`                              | Tùy chọn ghi đè suất chiếu `on_sale` (mặc định ưu tiên seed `31000000-...-0001`)                                                 |
| `ENABLE_TV4_SEAT_AVAILABILITY_WS`              | `true`/`1` — cờ bật WebSocket phía Core (cần `ENABLE_TV4_SEAT_RESERVATIONS=true`)                                                |
| `VITE_SEAT_AVAILABILITY_WS_ENABLED`            | `true`/`1` — cờ bật WebSocket phía Web (**cần bật cả hai cờ** để chạy kịch bản #3)                                               |
| `E2E_CUSTOMER_EMAIL` / `E2E_CUSTOMER_PASSWORD` | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email                                              |
| `E2E_STAFF_EMAIL` / `E2E_STAFF_PASSWORD`       | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email                                              |
| `E2E_MANAGER_EMAIL` / `E2E_MANAGER_PASSWORD`   | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email                                              |
| `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD`       | Không hardcode; fallback `CORE_SEED_DEMO_PASSWORD` **chỉ khi** đã truyền biến email                                              |

> **Quy ước lỗi:** Tách rõ tiền tố `[SCENARIO_FAILURE]`, `[CLEANUP_FAILURE]`, `[AUTH_PREFLIGHT_FAILURE]` và `[FIXTURE_ISOLATION_FAILURE]` để không che khuất nguyên nhân gốc khi debug CI.

---

## 4. Sổ cái bàn giao TV4 (MVP + Extensions)

| Hạng mục                  | PR / Branch                                      | Trạng thái                         |
| ------------------------- | ------------------------------------------------ | ---------------------------------- |
| EXT-05 SeatMap Benchmark  | PR #98 (`feat/tv4-ext05-seatmap-benchmark`)      | `MERGED` vào `develop` (`a2b3b5a`) |
| EXT-03 Seat POV Preview   | PR #97 (`feat/tv4-ext03-seat-pov`)               | `MERGED` vào `develop` (`3ef735e`) |
| EXT-04 WS Availability    | PR #94 (`feat/tv4-ext04-ws-seat-availability`)   | `MERGED` vào `develop` (`578b615`) |
| Playwright E2E TV4 & Docs | PR #102 (`test/tv4-playwright-e2e-and-progress`) | `READY FOR REVIEW` (E2E `NOT RUN`) |

---

## 5. Báo cáo Tiến độ TV4 (Chuẩn §9)

```markdown
## TV4 — Trương Lê Vũ Hoàng

- Đầu việc đã hoàn thành:
  - EXT-05 HTTP SeatMap Benchmark (`services/core-service/scripts/tv4-http-benchmark.mjs` + raw JSON clean-tree) đã merge vào `develop` (PR #98, `a2b3b5a`).
  - EXT-03 Seat POV Preview đã merge vào `develop` (PR #97, `3ef735e`).
  - EXT-04 WebSocket Seat Availability đã merge vào `develop` (PR #94, `578b615`).
  - Bổ sung bộ kịch bản Playwright E2E TV4 (`e2e/tv4-booking-checkin.spec.js`, 8 kịch bản đầy đủ luồng Guest/Customer/Staff/Manager/Admin/Concurrency/WS với oracle WS delivery & cross-showtime isolation) và báo cáo readiness này.
  - Đã xử lý đầy đủ findings TV4-E2E-01..TV4-E2E-05 trên PR #102 (đồng bộ `develop @ a541709`, gồm `7e1332b`, `578b615`, `4175b3b`, `a541709`).
- PR / commit / develop base:
  - Base: `origin/develop @ a541709`.
  - Branch hiện tại: `test/tv4-playwright-e2e-and-progress` (PR #102).
- Test thực tế / CI và kết quả (ghi riêng SKIP/NOT RUN):
  - `npx prettier --check e2e/tv4-booking-checkin.spec.js docs/reports/tv4-e2e-and-progress.md`: PASS (LF).
  - `npx eslint e2e/tv4-booking-checkin.spec.js`: PASS (0 errors, 0 warnings); `npx eslint apps services packages scripts infra e2e`: PASS (0 errors, 10 warnings có sẵn ở file ngoài phạm vi); `npm run docs:build` & `npm run docs:check`: PASS (53 Markdown files); `npm run build -w @cinebook/web`: PASS (2454 modules); `npm test -w @cinebook/web -- --maxWorkers=2`: PASS (51/51 files, 505/505 tests, không lẫn `e2e/`).
  - `e2e/tv4-booking-checkin.spec.js` (8 kịch bản): NOT RUN (chờ tích hợp vào Playwright Docker Compose harness của TV1 ở G4).
- Evidence / tài liệu: `e2e/tv4-booking-checkin.spec.js`, `docs/reports/tv4-e2e-and-progress.md`, `docs/reports/tv4-evidence-and-flux.md`, `docs/reports/tv4-ext05-http-benchmark.md`.
- Contract cần phối hợp: TV1 (`@MartialKingHcmus`) gắn `e2e/tv4-booking-checkin.spec.js` vào Playwright Compose harness (G4) và truyền env vars (`ENABLE_TV4_SEAT_AVAILABILITY_WS`, `VITE_SEAT_AVAILABILITY_WS_ENABLED`, credentials test).
- Blocker thực tế: Chưa có `@playwright/test` & Compose harness runner trên `develop` để chạy trực tiếp 8 kịch bản tại local.
- Công việc tiếp theo: Chờ re-review/CI xanh cho PR #102, phối hợp TV1 chạy `e2e/tv4-booking-checkin.spec.js` tại G4 và hỗ trợ TV5 khi EXT-01 VNPAY contract sẵn sàng.
- Trạng thái: READY FOR REVIEW
```
