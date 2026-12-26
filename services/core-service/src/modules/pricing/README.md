# Pricing Module (`TV2`)

Quản lý **Quy tắc giá vé (`pricing_rules`)** và dịch vụ **Server Quote (`POST /api/v1/pricing/quote`)** làm nguồn giá duy nhất cho TV3 (`showtimes`) và TV4 (`seat-reservations`, `bookings`).

## Endpoints (theo runtime hiện tại)

- Public Quote (đã mount tại `app.js` qua `createPublicPricingRouter`):
  - `POST /api/v1/pricing/quote`
- Admin CRUD (factory `createAdminPricingRouter` trong `pricing.routes.js`, nhận guards `authenticate`/`authorize('ADMIN')` từ Auth module; chưa mount trực tiếp trong `app.js`):
  - `GET /api/v1/admin/pricing-rules`, `POST /api/v1/admin/pricing-rules`
  - `PATCH /api/v1/admin/pricing-rules/:ruleId`

## Pricing Precedence & Integration Contract

- **Thứ tự ưu tiên tất định:** `CINEMA > CLUSTER > GLOBAL` → `format` khớp chính xác `> NULL` → `priority DESC` → `created_at DESC` → `id ASC`, trong cửa sổ hiệu lực `[valid_from, valid_to)`.
- **Subset response schema (`pricesBySeatTypeSchema`):** Hỗ trợ trả 1, 2 hoặc đủ 3 loại ghế (`NORMAL`/`VIP`/`COUPLE`), `.strict()`, từ chối map rỗng hoặc key ngoài danh sách.
- **Ghế đôi (`COUPLE`) & chia giá lẻ:** Trả `groupPriceVnd` (giá nguyên cặp) cùng `priceVnd = Math.floor(groupPriceVnd / 2)` và helper `allocateCoupleSeatPrices(groupPriceVnd)` chia `[base + remainder, base]` khớp 100% với TV4.
- **Caller transaction boundary (`T4-02`):** `pricingService.quoteSeatPrices(body, { trx, atTime })` hỗ trợ tái sử dụng transaction & server clock của caller nội bộ (không mở connection PG thứ hai khi đang giữ `FOR UPDATE`); HTTP route giữ strict schema, không cho client truyền `atTime`.
- **PostgreSQL int32 bounds:** Chặn vượt `PG_INT32_MAX` (`2147483647`) cho `priceVnd` và `PG_INT32_MIN..PG_INT32_MAX` cho `priority` → trả `400 VALIDATION_ERROR`.

## Tests

- Unit: `src/modules/pricing/pricing.test.js`
- Route/OpenAPI & PG17 Integration: `tests/tv2-pricing-combo.routes.test.js`, `tests/tv2-pricing-combo.api.db.test.js`
