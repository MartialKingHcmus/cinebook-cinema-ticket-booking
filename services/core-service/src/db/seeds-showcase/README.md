# TV2 G3 Showcase Seed Tier (`seeds-showcase/`)

Thư mục này chứa bộ dữ liệu **Showcase mở rộng** của TV2 (Cụm rạp, Rạp, Phòng chiếu có lối đi giữa + VIP + hàng `COUPLE` cho EXT-03 Seat POV, Quy tắc giá và Combo kèm ảnh SVG cục bộ).

> **Quy tắc cô lập (G3-02):** Thư mục này **không nằm trong chuỗi seed mặc định của CI/demo** (`src/db/seeds/`) và **tuyệt đối không chạy trên môi trường `NODE_ENV=production`** hay database demo mặc định.

## 1. Điều kiện tiên quyết (Prerequisites)

- Môi trường PostgreSQL 17 governed development/test cô lập (`NODE_ENV !== 'production'`).
- Đã chạy hết [migration Core](../migrations) của phiên bản đang thử. Dải `202612140001` → `202612140016` là 16 migration ban đầu. RC.6 có 25 migration, đến `202612300002_tv4_manual_refund.js`. Xem [quy trình khởi tạo](../../../../../docs/database/README.md).
- Đã nạp các base seed của TV2 (`02_tv2_cinema_room_seat.js` và `04_tv2_pricing_combo.js`) vì dữ liệu Showcase tham chiếu `CLUSTER_IDS` và `SEAT_TYPE_IDS` từ seed `02`.

## 2. Database Principal & Cách chạy được duyệt

Chỉ chạy thông qua governed migrator principal **`cb_core_migrator`** bằng `runGovernedMigrations` (không dùng `cb_core_app` hay superuser):

```js
import path from 'node:path';
import { runGovernedMigrations } from './infra/postgres/governance/migration-runner.js';

await runGovernedMigrations({
  service: 'core',
  action: 'seed',
  seedsDirectory: path.resolve('services/core-service/src/db/seeds-showcase'),
  seedSpecific: '01_tv2_showcase_catalog.js',
});
```

## 3. Thứ tự nạp (Seed Order)

1. Base demo seeds: `01_tv1_roles_and_demo_users.js` → `02_tv2_cinema_room_seat.js` → `03_tv1_demo_cluster_assignments.js` → `04_tv2_pricing_combo.js`
2. TV2 Showcase catalog: `seeds-showcase/01_tv2_showcase_catalog.js`
3. _(Tùy chọn sau này)_ TV3 Showcase showtimes & TV4 Showcase `showtime_seats` import trực tiếp `SHOWCASE_CINEMA_IDS` / `SHOWCASE_ROOM_IDS` từ `01_tv2_showcase_catalog.js`.

## 4. Bảo toàn dữ liệu & Hành vi khi chạy lại (Idempotency — G3-03)

- Toàn bộ UUID Showcase tách biệt hoàn toàn với `02_tv2_cinema_room_seat.js` và `04_tv2_pricing_combo.js` (được kiểm chứng bằng `tv2-showcase-catalog.test.js`).
- `01_tv2_showcase_catalog.js` chạy trong 1 transaction với `.onConflict('id').ignore()`:
  - Chạy lại nhiều lần giữ nguyên toàn bộ ID ghế, hình học `(position_x, position_y)`, nhóm `COUPLE` (`seat_group_id`), quy tắc giá và thành phần combo.
  - Nếu bản ghi Showcase đã được Admin chỉnh sửa sau khi seed hoặc đã có `showtimes`/`showtime_seats` tham chiếu, việc chạy lại seed **không ghi đè dữ liệu đã chỉnh sửa và không phá vỡ snapshot lịch chiếu**.
