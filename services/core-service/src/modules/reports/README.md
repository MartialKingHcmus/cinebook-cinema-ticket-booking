# Core Reports · phạm vi T5-04

Router báo cáo đang được thử độc lập, chưa gắn vào Core. Chưa công bố DTO hay thay đổi hợp đồng Payment. Các điều kiện tích hợp nằm ở [M08](../../../../../docs/implementation-backlog.md).

## Nguồn quyền

Caller phải xác thực và phân quyền trước, rồi truyền nguyên `req.user` do middleware TV1 tạo theo [hợp đồng Auth](../../../../../docs/api-contracts/tv1-auth-api.md). Danh sách role và cụm được đọc lại từ DB trong request. Zod chỉ kiểm tra cấu trúc, không xác thực nguồn gốc của object. Không ghép body, query hoặc claim cũ vào principal. Admin phải có role admin rõ ràng. Manager không có phân công nhận tập rỗng. Filter chỉ thu hẹp scope. Cả hai truy vấn đều giới hạn cụm trước khi đọc kết quả hay gọi Payment.

## Mốc dữ liệu

Core đọc danh sách booking và suất chiếu trong cùng transaction PostgreSQL REPEATABLE READ, READ ONLY. `metadata.coreReadAt` là thời điểm lấy mẫu trong transaction Core. Sau khi transaction đóng, mỗi batch Payment có thể thấy thay đổi mới hơn. Báo cáo có tính nhất quán sau cùng. Refund phát sinh giữa hai batch có thể chỉ hiện đầy đủ khi chạy lại. Không dùng kết quả này làm sổ chốt tài chính. Muốn chốt đồng thời cần thống nhất watermark với Payment ở M08.

- Ngày theo Asia/Ho_Chi_Minh, từ 00:00 ngày đầu đến trước 00:00 ngày sau ngày cuối. `revenueVnd` theo occurredAt, CAPTURE trừ REFUND. Thu trước kỳ nhưng hoàn trong kỳ cho doanh thu âm. Không lọc bỏ booking cũ. Thiếu dòng phản hồi hoặc dữ liệu xung đột thì dừng toàn báo cáo.
- Vé và tỷ lệ lấp đầy theo ngày chiếu startAt, căn cứ trạng thái vé lúc Core đọc. Đếm VALID và CHECKED_IN, loại CANCELLED. Mẫu số là tổng sức chứa lịch sử của suất đã công bố. Không chia cho 0, thiếu sức chứa hay số bán vượt sức chứa thì tỷ lệ là null. Schema hiện tại có draft, on_sale, started, completed. Không có trạng thái hủy suất. Nếu TV3 bổ sung, phải thống nhất lại cách tính trước khi tích hợp.
- `daily` trả những ngày có suất hoặc biến động tiền. Ngày chỉ có doanh thu có sold bằng 0 và occupancyPercent bằng null. Phim và rạp sắp xếp theo ID, ngày tăng dần.

## Giới hạn và bước nghiệm thu còn lại

Caller phải cấp `limits` từ cấu hình tin cậy gồm maxDays, maxBookings, maxBatches và timeoutMs. Không có giá trị production mặc định. Các số trong test chỉ phục vụ fixture. Truy vấn lấy tối đa min(maxBookings, maxBatches × 100) + 1 dòng để phát hiện vượt giới hạn trước HTTP. Không trả một phần. Có giới hạn thời gian câu lệnh SQL và ngân sách chung cho đọc facts. Adapter phải truyền AbortSignal xuống HTTP, đồng thời tuân thủ timeout liên service. Cần cấu hình timeout lấy connection ở tầng pool khi tích hợp.

LIMIT chặn số reference đưa vào bộ nhớ và số lượt gọi Payment, không chặn tuyệt đối số dòng PostgreSQL phải quét hoặc sắp xếp. Lượng booking lịch sử vẫn có thể tăng dù chỉ xem một ngày. Trước khi mount API, TV1 và owner cần chốt ngưỡng theo bộ dữ liệu đại diện, đo EXPLAIN (ANALYZE, BUFFERS) cho hai truy vấn với admin và manager, so số dòng lọc, sort, buffer, độ trễ và số batch. Fixture hai cụm chỉ kiểm tra tính đúng. Không thêm index hoặc migration ở đây. M08 còn phải kiểm tra middleware thật, service token, ánh xạ lỗi đối soát sang 503 và công bố contract trước khi nối dashboard.

## M08 · Giả định để kiểm thử client Payment

Phạm vi độc lập dựa trên [contract nháp của PR #57](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/57) và [fixture TV5](../../../../../docs/api-contracts/examples/tv5-review.json). Chưa đăng ký endpoint Reports hoặc khởi tạo client trong ứng dụng. Chờ TV1 duyệt M06.5, TV4 xác nhận booking reference và các bên duyệt M08.

- Caller tạo readFacts cho từng request bằng createPaymentFactsReader với origin từ cấu hình tin cậy, requestId do Core cấp, timeoutMs tối đa 5000 và hàm cấp service token Ed25519. Hàm này nhận audience payment-service, scope payments:facts:read và signal. TV1 cần xác nhận khóa, issuer và hạn tối đa 60 giây. Không truyền token người dùng.
- Mỗi lô gửi một POST /internal/payments/facts/batch với 1–100 mã khác nhau. Không theo redirect, không tự retry. Timeout bao gồm cấp token, gửi và đọc body, luôn chịu giới hạn thời gian còn lại của báo cáo.
- Chỉ nhận 200 JSON có X-Request-Id và meta.requestId trùng với request. Mỗi mã phải có đúng một dòng, thứ tự tùy ý. Mảng rỗng cho biết chưa có biến động. Core gửi cả mã đơn EXPIRED chưa đồng bộ payment_id. Nếu Payment trả facts là null cho đúng mã, chỉ bỏ qua khi đơn đã hết hạn và Core không có dấu hiệu thanh toán, hoàn tiền, vé hoặc webhook. Mọi biến động Payment trả về đều được đối soát, kể cả khi Core thiếu liên kết. Các trường hợp null khác, thiếu dòng, sai mã, lỗi HTTP hoặc dữ liệu không hợp lệ làm dừng báo cáo. Lỗi PaymentFactsUnavailable cần được ánh xạ sang 503 khi tích hợp HTTP. Không đưa nội dung lỗi từ Payment vào log hoặc response.
- Kiểm tra bằng npm run test -w @cinebook/core-service -- tests/reports-payment-client.test.js. Test dùng dữ liệu giả, không cần khóa thật. OpenAPI phía provider nằm trong PR #57. Client không bổ sung API công khai.

## Kiểm thử tích hợp M08 qua HTTP

Cần router Payment của [PR #57](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/57) và client Reports. Chuẩn bị hai PostgreSQL 17 riêng theo [hướng dẫn database test](../../../../../docs/database/test-infrastructure.md), đặt `CORE_TEST_DATABASE_URL` và `PAYMENT_TEST_DATABASE_URL` cho `cinebook_core_test` và `cinebook_payment_test`. Core cần extension `btree_gist`. Không dùng database runtime. Chạy từ root:

```sh
npm run test -w @cinebook/core-service -- tests/reports-payment-http.test.js
```

Xác nhận một test thực sự chạy. Khi thiếu URL ở local, Vitest bỏ qua ca này. Trong CI, thiếu URL sẽ làm test thất bại. Test dùng schema tạm của từng database, Payment Express trên cổng loopback tự cấp, API key và cặp khóa Ed25519 sinh trong bộ nhớ. Core đọc booking theo quyền từ database Core và gọi Payment bằng HTTP với token 45 giây. Gateway giả lập được gọi nội bộ. Test không kích hoạt webhook, không mở API Reports và không xác thực người dùng thật.

Hai cụm có mỗi cụm một giao dịch 95.000 đồng. Báo cáo admin phải dừng khi một mã chưa có giao dịch, còn manager chỉ gửi mã thuộc cụm mình. Token sai scope nhận 401. Sau hai lần thu, tổng là 190.000 đồng. Hoàn giao dịch đầu và gửi lại cùng idempotency key phải cho cùng kết quả, tổng còn 95.000 đồng.

## HTTP M08 chờ duyệt

Router nhận middleware xác thực từ Core, repository, limits và hàm tạo reader theo requestId (đã hỗ trợ adapter `createM065PaymentFactsReader` để bọc trực tiếp `createHttpPaymentFactsClient().getPaymentFactsBatch` của M06.5 khi PR #60 merge). Sáu đường dẫn GET dưới `/api/v1/reports` theo registry gồm `overview`, `revenue`, `tickets`, `occupancy`, `by-movie` và `by-cinema`. `overview` trả `metadata`, `totals`, `daily`, `byMovie`, `byCinema`. Ba đường chuỗi ngày trả `metadata`, `total` và `daily`. Hai đường cuối trả `metadata` và `rows` theo phim hoặc rạp. Cần TV1 duyệt DTO, middleware, giới hạn và chi phí truy vấn trước khi gắn vào Core. Xem `reports.openapi.js` và `tests/reports-http.test.js`.

Filter lỗi trả 400 (`ReportValidationError`), thiếu xác thực 401, sai vai trò 403, cụm ngoài quyền 404. Vượt ngân sách số đơn trả 400 để thu hẹp bộ lọc. Manager chọn cụm hoặc rạp ngoài phạm vi nhận 404 RESOURCE_NOT_FOUND. Timeout và lỗi phụ thuộc tạm thời trả 503. Lỗi lập trình hoặc schema kết quả đi qua middleware lỗi chung, không trả số liệu một phần.

## Baseline EXPLAIN (ANALYZE, BUFFERS) trên PostgreSQL 17 (chưa thêm index)

Đo trên `cinebook_core_test` cô lập (schema tạm đã `ANALYZE`, sau migration C01–C16): 3 cụm, 6 rạp, 12 phòng, 10 phim, 120 suất (`on_sale`/`completed`), 1.500 booking, 3.000 vé (`VALID`/`CHECKED_IN`/`CANCELLED`), khoảng báo cáo 31 ngày (`2026-12-01` → `2027-01-01` giờ Việt Nam):

| Truy vấn                                      | Planning | Execution | Buffers (`shared hit`) | Dòng / Ghi chú                                                |
| --------------------------------------------- | -------: | --------: | ---------------------: | ------------------------------------------------------------- |
| Bookings — admin (31 ngày)                    | 3,902 ms |  3,982 ms |                     42 | 1.500 dòng; quicksort 248 kB; Seq Scan `bookings`/`showtimes` |
| Bookings — manager 1 cụm (31 ngày)            | 1,371 ms |  2,363 ms |                     42 | 500 dòng; quicksort 91 kB; Seq Scan toàn bộ 1.500 `bookings`  |
| Showtimes + Tickets — admin (31 ngày)         | 2,580 ms | 12,224 ms |                    142 | 120 nhóm / 3.000 vé; GroupAggregate + quicksort 401 kB        |
| Showtimes + Tickets — manager 1 cụm (31 ngày) | 1,689 ms |  4,094 ms |                    117 | 40 nhóm / 1.000 dòng join; HashAggregate 105 kB               |

Đề xuất cấu hình ban đầu để TV1/owner xác nhận khi mount M08: `maxDays = 31`, `maxBookings = 5000`, `maxBatches = 50` (tối đa 100 mã/batch), `timeoutMs = 5000`. Khi dữ liệu thực tế lớn hơn, đề xuất đánh giá các index sau trong `DB-PERF-01` (không thêm migration trong nhánh này): `bookings(created_at, showtime_id)`, `bookings(showtime_id)`, `tickets(booking_id)`, `showtimes(start_at, cinema_id)` và `cinemas(cluster_id)`.

### Bàn giao cho TV1

TV1 truyền authenticate, authorize dạng factory, resolveManagerScope từ createReportsIntegrationContext (#72), repository, createReader và limits vào createReportsRouter. Hàm resolveManagerScope sử dụng resolveRoleScopedClusterIds cho manager và admin. buildReport chỉ nhận phạm vi đã xác thực. Manager chỉ xem các cụm được gán vai trò manager kể cả khi không lọc. Thiếu clusterIdsByRole thì không cấp cụm nào. Không dùng danh sách clusterIds tổng hợp. Admin giữ quyền toàn hệ thống. Dùng createM065PaymentFactsReader với client của Core. Giới hạn HTTP bắt buộc gồm maxDays 1–31, maxBookings 1–5000, maxBatches 1–50 (100 mã mỗi batch, đủ cho maxBookings) và timeoutMs 500–5000. TV1 đăng ký OpenAPI và gắn router tại /api/v1/reports. UI dùng /manager/reports.
