# Core Reports (`TV5` · `/api/v1/reports/*`)

Module báo cáo được gắn vào Core runtime qua [runtime-assembly.js](../../shared/runtime-assembly.js) (cờ `ENABLE_TV5_REPORTS_CLIENT`), bảo vệ bằng `authenticate`, `authorize('manager', 'admin')` và `scopeToCinema` (`clusterIdsByRole`), phục vụ 6 endpoint `GET`: `overview`, `revenue`, `tickets`, `occupancy`, `by-movie` và `by-cinema`. Đặc tả OpenAPI nằm tại `reports.openapi.js`.

## Endpoints (`/api/v1/reports`)

| Method | Path         | Dữ liệu trả về                                       |
| ------ | ------------ | ---------------------------------------------------- |
| `GET`  | `/overview`  | `metadata`, `totals`, `daily`, `byMovie`, `byCinema` |
| `GET`  | `/revenue`   | `metadata`, `total`, `daily`                         |
| `GET`  | `/tickets`   | `metadata`, `total`, `daily`                         |
| `GET`  | `/occupancy` | `metadata`, `total`, `daily`                         |
| `GET`  | `/by-movie`  | `metadata`, `rows` (nhóm theo phim)                  |
| `GET`  | `/by-cinema` | `metadata`, `rows` (nhóm theo rạp)                   |

Ánh xạ mã lỗi HTTP: `400` khi filter lỗi (`ReportValidationError`) hoặc vượt ngân sách số đơn, `401` khi thiếu xác thực, `403` khi sai vai trò, `404` (`RESOURCE_NOT_FOUND`) khi Manager chọn cụm hoặc rạp ngoài phạm vi, `503` khi timeout hoặc Payment Service tạm thời không sẵn sàng.

## Nguồn quyền và phạm vi cụm

- Middleware `authenticate` đọc lại vai trò và danh sách cụm từ DB cho mỗi request (`req.user.clusterIdsByRole` theo [hợp đồng Auth](../../../../../docs/api-contracts/tv1-auth-api.md)).
- `admin` có quyền xem báo cáo toàn hệ thống.
- `manager` chỉ xem các cụm được gán vai trò `manager` kể cả khi không truyền bộ lọc; thiếu `clusterIdsByRole` trả tập rỗng.
- Filter từ client chỉ thu hẹp phạm vi, không mở rộng quyền.

## Mốc dữ liệu và quy tắc tính toán

- Core đọc danh sách booking và suất chiếu trong cùng một transaction PostgreSQL `REPEATABLE READ, READ ONLY`. `metadata.coreReadAt` ghi nhận thời điểm lấy mẫu; dữ liệu thanh toán được đối soát theo từng batch qua Payment Service (nhất quán sau cùng).
- Ngày tính theo múi giờ **`Asia/Ho_Chi_Minh`**, từ `00:00` ngày đầu đến trước `00:00` ngày sau ngày cuối.
- **`revenueVnd`** tính theo `occurredAt` trong kỳ, bằng tổng `CAPTURE` trừ tổng `REFUND`. Thu trước kỳ nhưng hoàn trong kỳ có thể làm doanh thu âm.
- **Hoàn mô phỏng:** [Reports](reports.service.js) trừ cả `REFUND` có `simulated: true` khỏi doanh thu demo. Khi tổng hoàn mô phỏng lớn hơn 0, `metadata.simulatedRefundVnd` cho biết số tiền đã trừ, không trừ lần nữa. Ví dụ, thu 150.000 đồng và hoàn mô phỏng 50.000 đồng trong cùng kỳ cho doanh thu 100.000 đồng. KPI này không xác nhận VNPAY đã chuyển tiền.
- **Vé và tỷ lệ lấp đầy:** tính theo ngày chiếu `startAt` từ trạng thái vé tại thời điểm đọc (`VALID` và `CHECKED_IN`, loại `CANCELLED`). Mẫu số là tổng sức chứa lịch sử của suất đã công bố; trả `null` nếu chia cho `0`, thiếu sức chứa hoặc vượt sức chứa.
- `daily` gồm các ngày có suất chiếu hoặc biến động tiền; `byMovie` và `byCinema` sắp xếp theo ID, ngày tăng dần.

## Giới hạn truy vấn và tích hợp Payment Service

- Cấu hình giới hạn mặc định: `maxDays = 31`, `maxBookings = 5000`, `maxBatches = 50` (tối đa `100` mã/batch), `timeoutMs = 5000`.
- Truy vấn đọc tối đa `min(maxBookings, maxBatches × 100) + 1` dòng để phát hiện vượt ngưỡng trước khi gọi HTTP, không trả kết quả một phần.
- Gọi `POST /internal/payments/facts/batch` trên Payment Service bằng **service token Ed25519** (`audience: payment-service`, `scope: payments:facts:read`, hạn tối đa 60 giây), không theo redirect, không tự retry và không truyền token người dùng.
- Chỉ chấp nhận HTTP `200` JSON có `X-Request-Id` và `meta.requestId` khớp request; mọi lỗi phụ thuộc được ánh xạ sang `503` mà không ghi nội dung lỗi thô vào log hoặc response.

## Baseline `EXPLAIN (ANALYZE, BUFFERS)` trên PostgreSQL 17

Đo trên database kiểm thử cô lập (`ANALYZE`, 3 cụm, 6 rạp, 12 phòng, 10 phim, 120 suất, 1.500 booking, 3.000 vé, khoảng 31 ngày):

| Truy vấn                                      | Planning | Execution | Buffers (`shared hit`) | Dòng / Ghi chú                                                |
| --------------------------------------------- | -------: | --------: | ---------------------: | ------------------------------------------------------------- |
| Bookings — admin (31 ngày)                    | 3,902 ms |  3,982 ms |                     42 | 1.500 dòng; quicksort 248 kB; Seq Scan `bookings`/`showtimes` |
| Bookings — manager 1 cụm (31 ngày)            | 1,371 ms |  2,363 ms |                     42 | 500 dòng; quicksort 91 kB; Seq Scan toàn bộ 1.500 `bookings`  |
| Showtimes + Tickets — admin (31 ngày)         | 2,580 ms | 12,224 ms |                    142 | 120 nhóm / 3.000 vé; GroupAggregate + quicksort 401 kB        |
| Showtimes + Tickets — manager 1 cụm (31 ngày) | 1,689 ms |  4,094 ms |                    117 | 40 nhóm / 1.000 dòng join; HashAggregate 105 kB               |

## Kiểm thử

```powershell
# Unit & HTTP tests (không cần DB)
npm run test -w @cinebook/core-service -- tests/reports-payment-client.test.js tests/reports-http.test.js

# Integration test xuyên Core + Payment với 2 DB PostgreSQL 17 cô lập
$env:CORE_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_core_test'
$env:PAYMENT_TEST_DATABASE_URL = 'postgresql://<user>:<password>@127.0.0.1:5432/cinebook_payment_test'
npm run test -w @cinebook/core-service -- tests/reports-payment-http.test.js
Remove-Item Env:CORE_TEST_DATABASE_URL, Env:PAYMENT_TEST_DATABASE_URL
```
