# EXT-03 — Seat POV Preview Geometry & Accessibility Contract

- **Trạng thái:** Proposed / Needs TV2 + TV1 Review
- **Owner nghiệp vụ:** TV4 — Trần Lê Vũ Hoàng
- **Phối hợp:** TV2 (layout rạp/phòng/ghế), TV1 (shared UI `<Dialog>` & nghiệm thu)
- **Migration / REST API:** **Không thay đổi** — suy dẫn trực tiếp từ payload hiện có của `GET /api/v1/showtimes/:showtimeId/seats`.

## 1. Nguồn dữ liệu đầu vào

Sử dụng đúng các trường đã chuẩn hóa trong `seatMap.seats[]`:

| Trường                     | Vai trò trong mô phỏng phối cảnh                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `seatId`, `seatCode`       | Định danh và hiển thị nhãn ghế đang xem trước                                                                                  |
| `rowLabel`, `seatNumber`   | Nhãn hàng/số ghế phục vụ `aria-label` và mô tả vị trí                                                                          |
| `positionX`, `positionY`   | Tọa độ cột/hàng gốc của sơ đồ phòng TV2 (`positionY = 0` gần màn chiếu nhất)                                                   |
| `seatType`                 | Phân biệt trực quan `NORMAL`, `VIP` (tựa đầu cao hơn + viền vàng nhẹ), `COUPLE`                                                |
| `seatGroupId`              | Ghép cặp ghế đôi thành một băng ghế liền mạch khi hai ghế cùng hàng                                                            |
| `physicalStatus`, `status` | Chỉ dựng vật thể ghế trước mặt cho ghế `physicalStatus === 'ACTIVE'`; ô trống/ghế `INACTIVE` được để hở thành lối đi/sàn trống |

> Không thêm metadata mới vào database nếu dữ liệu layout TV2 hiện tại đã đủ. Nếu TV2 bổ sung hướng màn chiếu hoặc độ dốc sàn riêng trong tương lai, sẽ cập nhật contract qua PR riêng có TV1 duyệt.

## 2. Quy ước hình học & giới hạn mô phỏng

- **Hệ trục:** `positionY` tăng dần từ màn chiếu về cuối rạp (`minY → z = 3.8`, `maxY → z = 13.0`). `positionX` được chuẩn hóa tuyến tính vào khoảng `[-4.5, +4.5]` theo biên `[minX..maxX]` thực tế của phòng, nên các cột bị bỏ trống trên layout sẽ tự tạo **lối đi thật** trong phối cảnh.
- **Ghế đơn / đôi / VIP:**
  - `COUPLE`: hai ghế cùng `seatGroupId` và cùng `positionY` được hợp nhất thành một khối ghế đôi liên tục phủ từ mép ngoài ghế trái tới mép ngoài ghế phải.
  - `VIP`: chiều cao lưng ghế nhô cao hơn nhẹ so với `NORMAL` và có đường viền màu nhấn nhẹ để phân biệt tầng ghế.
  - `INACTIVE`: không render lưng ghế chắn tầm nhìn.
- **Phòng nhỏ / biên đặc biệt:** Với phòng chỉ có 1 ghế (`1×1`), 1 hàng hoặc 1 cột, demo `2×2`/`3×4` của TV2, hoặc layout có offset `minX > 0` / `minY > 0` và hàng lối đi bị bỏ trống, mọi phép chuẩn hóa đều tính trên biên `[minX..maxX]`, `[minY..maxY]` thực tế kèm guard chống chia cho `0`, chỉ render hàng có ghế `ACTIVE` và đảm bảo không phát sinh tọa độ `NaN`.
- **Nhãn trung tính & giá ghế đôi:** Khi thiếu `movieTitle`, màn hình mô phỏng hiển thị nhãn trung tính **`MÀN HÌNH CHIẾU`** (không gắn cứng `IMAX` cho phòng 2D/3D). Với ghế `COUPLE`, phần giá trên tiêu đề hiển thị kèm hậu tố **`/ cặp`** để đồng nhất với `SeatMapPage.jsx`.
- **Giới hạn minh họa (bắt buộc hiển thị rõ trên UI):** Đây là **mô phỏng phối cảnh 2D SVG chiếu lỗ kim từ tọa độ sơ đồ ghế**, _không phải_ ảnh chụp thực tế của phòng chiếu và _không phải_ mô hình 3D kiến trúc thật. Vì vậy nút mở rộng dùng nhãn **"Phóng to góc nhìn"** (không dùng nhãn `"Phóng to 3D"`).

## 3. Tương tác, khả năng truy cập & cô lập state

- Mở / đóng modal phóng to tái sử dụng shared `<Dialog>` (`apps/web/src/components/ui/overlay.jsx`), giữ focus trap và trả focus về nút kích hoạt khi nhấn `Escape` hoặc nút **Đóng**.
- Trong vùng xem phóng to (`tabIndex={0}`): hỗ trợ phím mũi tên (`ArrowLeft` / `ArrowRight` / `ArrowUp` / `ArrowDown`) để xoay nhẹ góc nhìn trong biên an toàn và `Home` / `0` để đặt lại chính diện.
- Tôn trọng `prefers-reduced-motion: reduce` (chuyển camera tức thời, không nội suy `requestAnimationFrame`).
- Mọi thao tác rê chuột, mở/đóng modal hay xoay góc nhìn **không bao giờ** thay đổi `selectedSeatIds`, `activeHold` hay bất kỳ booking state nào.
- Tương thích responsive qua khung `aspect-[16/9]` và `max-h-[70dvh]` trong `<Dialog>`.

## 4. Đầu ra của helper `computeSeatPovMetrics`

```js
{
  seatCode,       // Ví dụ: "C04" hoặc "---" khi chưa chọn ghế
  seatType,       // "NORMAL" | "VIP" | "COUPLE"
  rowLabel,       // Ví dụ: "C"
  positionLabel,  // "Trái" | "Giữa" | "Phải"
  depthLabel,     // "Hàng gần" | "Hàng trung tâm" | "Hàng cuối"
  shiftXPercent,  // Độ lệch ngang tương đối
  tiltDeg,        // Góc nghiêng xấp xỉ so với trục tâm màn chiếu
  scaleFactor,    // Tỷ lệ thu phóng phối cảnh theo chiều sâu hàng
  zoneLabel,      // Nhãn vùng nhìn thân thiện tiếng Việt
}
```

## 5. Lệnh kiểm chứng

```powershell
npx prettier --check --end-of-line lf apps/web/src/features/booking/SeatPovPreview.jsx apps/web/src/features/booking/SeatPovPreview.test.jsx apps/web/src/features/booking/booking.helpers.js apps/web/src/features/booking/BookingFlow.test.jsx apps/web/src/features/booking/SeatMapPage.jsx docs/api-contracts/tv4-ext03-seat-pov-geometry.md
npx eslint apps services packages scripts infra
npm test -w @cinebook/web -- --maxWorkers=2
npm run build
npm run docs:check
```
