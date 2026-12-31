# Combos Module (`TV2`)

Quản lý **Combo bắp nước (`combos`)** và **Thành phần combo (`combo_items`)** trong `core-service`.

## Endpoints (theo runtime hiện tại)

- Public Read (đã mount tại `app.js` qua `createPublicCombosRouter`):
  - `GET /api/v1/combos` (chỉ trả combo `ACTIVE`)
- Protected Admin CRUD (mounted qua `shared/runtime-assembly.js` với `authenticate`/`authorize('admin')`, đã đăng ký đầy đủ trong OpenAPI 3.1 kèm `bearerAuth`):
  - `GET /api/v1/admin/combos` (hỗ trợ lọc `ACTIVE`/`INACTIVE`, `Cache-Control: no-store`)
  - `POST /api/v1/admin/combos`, `PATCH /api/v1/admin/combos/:comboId`

## Invariants & Performance

- **Zero N+1:** `listCombos` chạy trong `REPEATABLE READ READ ONLY` và nạp toàn bộ `combo_items` bằng 1 truy vấn batch `WHERE combo_id IN (...)` (tận dụng prefix `combo_id` của `uq_combo_items_combo_name`).
- **Validation & PG int32 bounds:** Chặn trùng `itemName` (case-insensitive) trong cùng combo, bắt buộc `items.length >= 1`, `quantity` thuộc `1..2147483647`, `priceVnd` thuộc `0..2147483647`.
- **Timestamp consistency:** `updateComboWithItems` luôn cập nhật `combos.updated_at = trx.fn.now()` kể cả khi `PATCH` chỉ thay đổi `items`.
- **Tương thích TV4 (`bookings`):** `createDatabasePricingProvider` đọc trực tiếp bảng `combos` trong transaction checkout và chặn combo `INACTIVE` (`422 COMBO_UNAVAILABLE`).

## Tests

- Unit: `src/modules/combos/combos.test.js`
- Route/OpenAPI & PG17 Integration: `tests/tv2-pricing-combo.routes.test.js`, `tests/tv2-pricing-combo.api.db.test.js`
