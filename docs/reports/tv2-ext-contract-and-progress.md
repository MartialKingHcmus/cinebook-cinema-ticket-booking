# TV2 — Hợp đồng Mở rộng (EXT-03 / EXT-01 / EXT-04), Kịch bản Playwright E2E, Showcase Manifest & Báo cáo Tiến độ (§9)

**Thành viên:** TV2 — Bùi Nhật Bảo (`@kioma1305`)  
**Phạm vi:** Cinema Clusters, Cinemas, Rooms, Seat Layout, Pricing Rules/Quote, Combos  
**Tham chiếu kế hoạch:** `CINEBOOK_KE_HOACH_BO_SUNG_VA_PHAN_CONG_TV1_TV5.md` (§4.2, §5, §9)  
**Ngày cập nhật:** 27/12/2026

---

## 1. Hợp đồng Dữ liệu Hình học Ghế cho EXT-03 Seat POV (TV2 ↔ TV4)

TV2 xác nhận schema hiện tại (`rooms`, `seats`, `seat_types`) và DTO `GET /api/v1/rooms/:roomId/seats` (`roomSeatLayoutDtoSchema`) **đã cung cấp đầy đủ dữ liệu hình học cho `SeatPovPreview.jsx` của TV4 — không cần thêm migration hay cột mới**.

| Trường từ TV2 (`roomSeatLayoutDtoSchema`)        | Ánh xạ sang TV4 (`SeatMap` / `booking.helpers.js`) | Quy ước hình học & bất biến                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `totalRows` (`0..50`)                            | `maxRow`                                           | Tổng số hàng của phòng chiếu; dùng tính `yRatio` (độ gần/xa màn hình) và độ cao bậc ghế.                                                                        |
| `totalCols` (`0..50`)                            | `maxCol`                                           | Tổng số cột của phòng chiếu; dùng tính `colCenter`, `xRatio` (chếch trái/trung tâm/chếch phải) và góc nghiêng `tiltDeg`.                                        |
| `seats[].positionY` (`0..totalRows-1`)           | `seat.positionY`                                   | Chỉ số hàng tăng dần từ **màn hình về cuối rạp** (`positionY = 0` là hàng `A`, gần màn hình nhất).                                                              |
| `seats[].positionX` (`0..totalCols-1`)           | `seat.positionX`                                   | Chỉ số cột tăng dần từ trái sang phải; **lối đi / vùng trống** được biểu diễn tự nhiên bằng tọa độ `(positionX, positionY)` không có bản ghi ghế (sparse grid). |
| `seats[].rowLabel`, `seatNumber`, `seatCode`     | `rowLabel`, `seatNumber`, `seatCode`               | Nhãn hiển thị duy nhất theo phòng (`uq_seats_room_code`, `uq_seats_room_row_num`).                                                                              |
| `seats[].seatTypeCode` (`NORMAL`/`VIP`/`COUPLE`) | `seat.seatType`                                    | Phân loại ghế; ảnh hưởng nhãn POV và báo giá theo loại ghế.                                                                                                     |
| `seats[].seatGroupId` (`UUID \| null`)           | `seat.seatGroupId`                                 | Bắt buộc có đúng 2 ghế `COUPLE` liền kề cùng `rowLabel`/`positionY` (`                                                                                          | x1 - x2 | = 1`) và cùng `status`; `NORMAL`/`VIP`bắt buộc`null`. |
| `seats[].status` (`ACTIVE`/`INACTIVE`)           | `seat.physicalStatus`                              | Ghế `INACTIVE` bị khóa bán (`BLOCKED`); thay đổi trạng thái ghế đôi luôn thực hiện nguyên tử cho cả cặp (`toggleSeatStatusAtomic`).                             |

**Kiểm chứng tự động:** `apps/web/src/features/seat-layout/ext03-geometry-compat.test.js` đã kiểm thử trực tiếp đầu ra TV2 (`buildDefaultSeatGrid`, `setSingleSeatType`, `pairCoupleSeats`, `toggleSeatStatusAtomic`, lối đi sparse `positionX`, ghế `INACTIVE`) bằng cách truyền trực tiếp `seats: showtimeSeats` vào `buildPovSceneGeometry` và `computeSeatPovMetrics` (kích hoạt trực tiếp nhánh real-layout khi PR #97 của TV4 được merge), đồng thời xác nhận `groupSeatsByRow`, `getCoupleGroupSeatIds` và `reconcileSelectedSeatIds`.

---

## 2. Bảo toàn Danh mục, Định danh Ghế và Giá Server-side cho EXT-01 (VNPAY) & EXT-04 (WebSocket)

1. **Bất biến định danh ghế (`seats.id`) & lịch sử đặt vé:**
   - `PUT /api/v1/admin/rooms/:roomId/seats` khóa phòng `FOR UPDATE`, chặn sửa khi phòng còn suất chiếu đã publish chưa kết thúc và chặn xóa/đổi mọi ghế đã từng tham chiếu trong `showtime_seats` (`409 SEAT_IN_USE`).
   - Dưới governed PostgreSQL 17 ACL (PR #84), role `cb_core_app` chỉ có quyền `DELETE` trên `public.seats` cho ghế chưa từng sử dụng; toàn bộ bảng lịch sử (`showtime_seats`, `seat_holds`, `bookings`, `booking_seats`, `booking_combos`, `tickets`) đều không có quyền `DELETE` và được bảo vệ thêm bởi khóa ngoại `ON DELETE RESTRICT`.
2. **Cách ly giá & snapshot cho đơn đang chờ thanh toán (Mock / VNPAY):**
   - `pricing_rules` và `combos` được truy vấn trực tiếp từ server (`POST /api/v1/pricing/quote` và `createDatabasePricingProvider` trong transaction checkout của TV4). Trình duyệt không bao giờ là nguồn xác thực số tiền.
   - Chỉnh sửa hoặc vô hiệu hóa `pricing_rules` / `combos` (`ACTIVE → INACTIVE`) chỉ áp dụng cho lượt giữ ghế / checkout mới (`422 COMBO_UNAVAILABLE` nếu combo đã ngừng bán); không làm sai lệch giá snapshot của các đơn đã tạo hoặc đang chờ IPN/callback từ VNPAY.
3. **Cách ly route Public vs Admin:**
   - Public `GET /api/v1/cinemas` và `GET /api/v1/combos` chỉ trả bản ghi `ACTIVE`.
   - Admin `GET /api/v1/admin/cinemas` và `GET /api/v1/admin/combos` (PR #84 + FE PR #85) yêu cầu role `admin`, trả `Cache-Control: no-store`, cho phép lọc `INACTIVE` và kích hoạt lại.

---

## 3. Danh mục Kịch bản Playwright E2E TV2 (`e2e/tv2-admin-catalog.spec.js`)

Chuẩn bị sẵn để gắn vào **shared Playwright harness / accepted B43 runner của TV1** trên Docker Compose (G4) — không tạo harness độc lập, không chạy trùng kịch bản.

- **Tách biến môi trường (TV2-01):** `E2E_BASE_URL` (frontend web origin, mặc định `http://localhost:5173`) tách biệt hoàn toàn với `E2E_API_BASE_URL` (Core Service API origin, mặc định `http://localhost:3001`), không giả định frontend phục vụ `/api/v1`.
- **Repeatability & Verified Cleanup (TV2-04, TV2-05):** Mỗi lần chạy sinh hậu tố duy nhất, xác minh xác thực cleanup (`requireAdminApiToken`) trước khi tạo mutating fixtures, kiểm tra bản ghi public bằng lọc `q` và duyệt đủ `meta.totalPages` (`findPublicItemById`), đồng thời dọn fixture (`cleanupEntityStatus`) có kiểm tra HTTP `200` + trạng thái lưu `INACTIVE`, không nuốt lỗi mạng/HTTP, ghi rõ `fixtureId` chưa dọn được và tách biệt `[SCENARIO_FAILURE]` với `[CLEANUP_FAILURE]`.

| STT | Kịch bản E2E TV2                                                                         | Vai trò | Điều kiện & xác minh chính                                                                                                                                                                                                                                                                                                                                             | Trạng thái hiện tại | Mục tiêu G4                                         |
| --- | ---------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------- |
| 1   | Admin CRUD Cụm rạp & Rạp + lọc `INACTIVE` & kích hoạt lại                                | Admin   | Cần `E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD`; tạo cụm & rạp hậu tố duy nhất (`201`), vô hiệu hóa (`PATCH 200`), xác nhận public `GET /api/v1/cinemas` (qua `E2E_API_BASE_URL` + `findPublicItemById`) ẩn rạp `INACTIVE`, lọc `GET /api/v1/admin/cinemas?status=INACTIVE`, kích hoạt lại qua `ConfirmDialog`, xác nhận public hiển thị lại và dọn fixture trong `finally` | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |
| 2   | Admin tạo phòng mới + lưu Seat Layout hợp lệ dưới governed DB ACL                        | Admin   | Tạo phòng mới (0 suất chiếu), mở `SeatLayoutEditorPage`, tạo lưới `4×6`, gắn `VIP` (`A02`), ghép cặp `COUPLE` (`B01`–`B02`), lưu `PUT /api/v1/admin/rooms/:id/seats` (`200`, `layoutVersion >= 2`), dọn phòng test sang `INACTIVE` trong `finally`                                                                                                                     | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |
| 3   | Chặn sửa Seat Layout trên phòng đã có suất chiếu / ghế tham chiếu (`409 SEAT_IN_USE`)    | Admin   | Mở phòng seed `40000000-0000-4000-8000-000000000001` (`Phòng IMAX 01`), thử lưu thay đổi và xác nhận HTTP `409` + `error.code === 'SEAT_IN_USE'` + cảnh báo UI                                                                                                                                                                                                         | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |
| 4   | Admin Pricing Rules create/deactivate CRUD & báo giá server-side (`POST /pricing/quote`) | Admin   | Tạo quy tắc giá mới (`POST /api/v1/admin/pricing-rules` → `201`), vô hiệu hóa qua `ConfirmDialog` (`PATCH → 200 INACTIVE`), sau đó tra báo giá `POST /api/v1/pricing/quote` (`200`, `NORMAL.priceVnd > 0`, `COUPLE.groupPriceVnd === priceVnd * 2`)                                                                                                                    | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |
| 5   | Admin Combo CRUD + lọc `INACTIVE` & mở bán lại qua `/admin/combos`                       | Admin   | Tạo combo 2 món (`201`), ngừng bán (`PATCH 200`), xác nhận public `GET /api/v1/combos` (qua `E2E_API_BASE_URL` + `findPublicItemById`) ẩn combo `INACTIVE`, lọc `GET /api/v1/admin/combos?status=INACTIVE`, mở bán lại qua `ConfirmDialog`, xác nhận public hiển thị lại và dọn fixture trong `finally`                                                                | `NOT RUN`           | `PASS` khi đủ env; `SKIPPED` rõ lý do nếu thiếu env |

---

## 4. Phụ lục — G3 Showcase Data & Media Manifest (Chuẩn bị trước, triển khai ở G3 cùng TV1)

> Theo §1 & §6 của kế hoạch nhóm, mục này **chưa thêm seed production** trước khi qua mốc nghiệm thu G1 Local Demo; giữ nguyên toàn bộ UUID trong `02_tv2_cinema_room_seat.js` và `04_tv2_pricing_combo.js` cho CI/regression tests.

| Hạng mục Showcase TV2            | Quy chuẩn kỹ thuật                                                                                                                                                                                                               | Phối hợp      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Seed tier tách biệt**          | Bổ sung dữ liệu mở rộng trong seed tier riêng (`showcase`) do TV1 đăng ký; không đổi UUID của `02_tv2_cinema_room_seat.js` và `04_tv2_pricing_combo.js`.                                                                         | TV1           |
| **Cụm rạp & Rạp Showcase**       | 3 cụm rạp (TP.HCM, Hà Nội, Đà Nẵng) với 5–6 rạp `ACTIVE` + 1 rạp `INACTIVE` phục vụ demo lọc/kích hoạt lại.                                                                                                                      | TV1, TV3      |
| **Phòng chiếu & Sơ đồ ghế**      | 8–10 phòng đủ định dạng `2D`, `3D`, `IMAX` với bố cục có lối đi giữa (`positionX` gap), khu vực `VIP` giữa rạp và hàng `COUPLE` cuối rạp để demo trực quan EXT-03 Seat POV.                                                      | TV4           |
| **Bảng giá & Combo + Ảnh Combo** | 6–8 combo đa dạng (`ACTIVE` + 1 `INACTIVE`) kèm ảnh minh họa cục bộ tối ưu dung lượng (SVG/WebP `4:3` hoặc `1:1`, `loading="lazy"`, không hotlink vi phạm bản quyền) và quy tắc giá `CLUSTER`/`CINEMA` theo khung giờ/định dạng. | TV1, TV4, TV5 |

---

## 5. Báo cáo Tiến độ TV2 (Chuẩn §9)

```markdown
## TV2 — Bùi Nhật Bảo

- Đầu việc đã hoàn thành:
  - Functional MVP (100% MERGED): CRUD Cinema Cluster/Cinema/Room, Seat Layout (SEAT_IN_USE + governed DB ACL), Pricing Rules/Quote, Combos (BE + FE Shared UI v1.0), DB-PERF-01 EXPLAIN ANALYZE + READMEs (PR #83), FE Admin Catalog Lists `/admin/cinemas` & `/admin/combos` (PR #85).
  - Hỗ trợ G2/EXT: chốt hợp đồng EXT-03 Seat Geometry + test tương thích tự động (`ext03-geometry-compat.test.js`), tài liệu bảo toàn seat identity/giá/combo cho EXT-01 & EXT-04, 5 kịch bản Playwright E2E TV2 (`e2e/tv2-admin-catalog.spec.js`), G3 Showcase Manifest và đồng bộ README `cinemas`/`combos`/`seats` theo PR #84/#85.
- PR / commit / develop base:
  - Merged trên `develop`: PR #6, #12, #17, #25, #31, #71, #83 (`49fe998`), #85 (`f362139`).
  - PR G2 hiện tại: `feat/tv2-ext03-contract-e2e-and-progress` (PR #96, đã sync `develop @ 3217214` gồm PR #95).
- Test thực tế / CI và kết quả (ghi riêng SKIP/NOT RUN):
  - `npm run lint`, `npm run format:check`, `npm run docs:check`, `npm run build -w @cinebook/web`: PASS.
  - `npm run test -w @cinebook/web` (bao gồm `ext03-geometry-compat.test.js`): PASS.
  - `e2e/tv2-admin-catalog.spec.js`: NOT RUN (chờ TV1 gắn vào Playwright Docker Compose harness ở G4).
  - Showcase seed tier: NOT RUN (hoãn sang G3 sau Local Demo theo §6).
- Evidence / tài liệu: `docs/reports/tv2-performance-benchmark.md`, `docs/reports/tv2-ext-contract-and-progress.md`, `e2e/tv2-admin-catalog.spec.js`, `apps/web/src/features/seat-layout/ext03-geometry-compat.test.js`.
- Contract cần phối hợp: EXT-03 Seat Geometry đã sẵn sàng xác nhận với TV4 (`@tlvhoang06`); Playwright harness chờ TV1 (`@MartialKingHcmus`).
- Blocker thực tế: Không có.
- Công việc tiếp theo: Chạy nghiệm thu `e2e/tv2-admin-catalog.spec.js` trong harness Docker Compose của TV1 và bổ sung Showcase seed tier TV2 ở G3.
- Trạng thái: READY FOR REVIEW
```
