# Cinemas Module (`TV2`)

Quản lý **Cụm rạp (`cinema_clusters`)** và **Rạp chiếu (`cinemas`)** trong `core-service`.

## Endpoints (theo runtime hiện tại)

- Public Read (đã mount tại `app.js` qua `createPublicCinemasRouter`):
  - `GET /api/v1/cinemas` (chỉ trả rạp `ACTIVE` thuộc cụm `ACTIVE`, `ORDER BY c.name ASC, c.id ASC`)
- Protected Admin & Manager Routes (mounted qua `shared/runtime-assembly.js` với `authenticate`/`authorize`, đã đăng ký đầy đủ trong OpenAPI 3.1 kèm `bearerAuth`):
  - `GET /api/v1/admin/cinema-clusters`, `POST /api/v1/admin/cinema-clusters`
  - `GET /api/v1/admin/cinema-clusters/:clusterId`, `PATCH /api/v1/admin/cinema-clusters/:clusterId`
  - `GET /api/v1/admin/cinemas` (hỗ trợ lọc `ACTIVE`/`INACTIVE`, `Cache-Control: no-store`), `POST /api/v1/admin/cinemas`, `PATCH /api/v1/admin/cinemas/:cinemaId`
  - `GET /api/v1/manager/cinemas` (role-scoped theo cluster assignment từ server, chặn `clusterIds` từ client)

## Concurrency & Invariants

- **Thứ tự khóa thống nhất (Movie-first):** `movies -> cinema_clusters -> cinemas -> rooms -> showtimes` (khóa `FOR UPDATE` theo ID tăng dần trong cùng lớp).
- **Bảo vệ suất chiếu đang dùng:** Trước khi chuyển `cinema_clusters` hoặc `cinemas` sang `INACTIVE`, kiểm tra suất chiếu `on_sale`/`started` trong cùng transaction (`409 CLUSTER_IN_USE` / `409 CINEMA_IN_USE`).
- **Unique constraints:** `uq_cinema_clusters_code` (`409 CLUSTER_CODE_CONFLICT`) và `uq_cinemas_cluster_name` (`409 CINEMA_NAME_CONFLICT`).

## Tests

- Unit: `src/modules/cinemas/cinemas.test.js`
- Route/OpenAPI & PG17 Concurrency: `tests/tv2-cinema-room-seat.routes.test.js`, `tests/tv2-cinema-room-seat.api.db.test.js`
