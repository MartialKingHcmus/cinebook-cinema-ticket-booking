# TV5 — Đối soát báo cáo và minh chứng phi chức năng

Ngày đo 26/12/2026. Mốc mã nguồn `edc804c` cộng bài kiểm thử `services/core-service/tests/reports-performance.test.js`. Phạm vi gồm Payment, Notification và Reports. Xem [đề bài mục 3](../00_YEU_CAU_DO_AN_GOC_DAY_DU.md), [phân công TV5](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md) và [ma trận minh chứng](../10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md).

## 1. Kết quả kiểm thử

PostgreSQL 17.12 trên Docker local, Node.js 24.16.0. Các schema test được tạo riêng. Máy chủ SMTP thử nghiệm là Mailpit. Không sử dụng database vận hành.

| Phạm vi      |          Kết quả | Minh chứng trong repo                                                                                                               |
| ------------ | ---------------: | ----------------------------------------------------------------------------------------------------------------------------------- |
| Payment      | 140/140, 19 file | `services/payment-service/tests`, gồm `demo-http`, `ledger`, `worker`, `delivery`, `service-auth`, `s2s-m065` và `concurrency`      |
| Notification | 157/157, 15 file | `services/notification-service/tests`, gồm `mail`, `template-renderer`, `smtp-runtime` và `notification-migrations` với Mailpit bật |
| Core Reports |    66/66, 7 file | `services/core-service/tests/reports-*.test.js`, gồm đối soát qua HTTP, KPI, phạm vi, giới hạn và phép đo nhiều batch               |

Tổng 363 test thuộc ba bộ trên. Con số này chỉ tính các test được chọn. Coverage của toàn Core cần lấy từ báo cáo CI trên commit bàn giao.

## 2. Đo GET /api/v1/reports/overview

**Câu hỏi.** Khi số mã đặt chỗ vượt giới hạn 100 của một lần gọi Payment, dashboard có giữ đúng phạm vi từng vai trò và tránh gọi riêng theo từng đơn không?

**Cách đo.** Supertest gọi router Reports trên Express. Bài đo cung cấp sẵn danh tính và phạm vi để tách chi phí đăng nhập, xác minh JWT người dùng và tra quyền. Core dùng repository thật, hai DB độc lập và client M06.5 ký Ed25519 gọi Payment trên loopback. Payment xác minh token bằng khóa công khai thử nghiệm. Không ghép App Shell, reverse proxy hay mạng cloud. Các ca phân quyền riêng nằm trong `reports-http.test.js`.

Dữ liệu ngày 20/12/2026 theo giờ Việt Nam có hai cụm, mỗi cụm một suất đang bán với sức chứa hai ghế, một suất nháp, một vé hợp lệ trị giá 95.000 đồng và 100 lần thanh toán thất bại. Các dòng thất bại tạo tải đối soát mà không làm tăng doanh thu. Dữ liệu được tạo trực tiếp trong từng schema, không mô phỏng toàn bộ vòng đời đặt vé.

| Vai trò       | Mã đối soát | Kích thước từng batch | Vé bán | Doanh thu | Lấp đầy |
| ------------- | ----------: | --------------------- | -----: | --------: | ------: |
| Admin         |         202 | 100, 100, 2           |      2 | 190.000 đ |     50% |
| Manager cụm A |         101 | 100, 1                |      1 |  95.000 đ |     50% |

Mỗi vai trò chạy tuần tự ba lượt làm nóng rồi 20 lượt đo. Đồng hồ `performance.now()` bao quanh lệnh HTTP Supertest, gồm cả xử lý phản hồi. Thời gian batch đo từ lúc gọi reader đến khi reader trả dữ liệu đã kiểm tra. Tính phân vị bằng cách sắp tăng và lấy hạng `ceil(p × n)`.

| Vai trò | Trung vị API (ms) | p95 API (ms) | Số batch đủ 100 mã được đo | Trung vị batch (ms) | p95 batch (ms) |
| ------- | ----------------: | -----------: | -------------------------: | ------------------: | -------------: |
| Admin   |            65,583 |       79,300 |                         40 |              11,752 |         14,278 |
| Manager |            48,921 |       59,154 |                         20 |              10,833 |         13,650 |

Mỗi yêu cầu phát sinh hai SELECT đọc bảng nghiệp vụ Core cho danh sách mã và tổng hợp suất chiếu. Mỗi batch phát sinh một SELECT Payment. Không tính câu lệnh quản lý transaction, đặt timeout và lấy thời điểm snapshot. Test kiểm tra số câu SQL, kích thước batch, KPI và việc không gửi mã của cụm B cho Manager cụm A. Số lần gọi Payment tăng theo `ceil(n/100)`. Kết quả chỉ áp dụng cho bộ lọc ngày đã đo. Ví dụ, nếu Manager lọc một rạp cụ thể, repository còn kiểm tra quyền trên rạp đó.

### Kế hoạch thực thi

Sau vòng đo, phát lại các SELECT có tham số của lượt cuối bằng `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` trên đúng DB. Hàng Payment dùng batch đủ 100 mã đầu tiên. Shared hit/read là số block tại nút gốc, không cộng lặp các nút con.

| Vai trò và truy vấn    | Dòng trả | Hit/read | Execution time (ms) | Kế hoạch đáng chú ý                                             |
| ---------------------- | -------: | -------: | ------------------: | --------------------------------------------------------------- |
| Admin, mã đơn          |      202 |     11/0 |               1,156 | Seq Scan bookings, Index Scan showtimes                         |
| Admin, suất chiếu      |        2 |      9/0 |               2,209 | Seq Scan showtimes, bookings và tickets                         |
| Admin, Payment facts   |      100 |      8/0 |               1,019 | Seq Scan payment_transactions, Bitmap Heap Scan payment_refunds |
| Manager, mã đơn        |      101 |    213/0 |               1,408 | Seq Scan bookings, Bitmap Heap Scan cinemas                     |
| Manager, suất chiếu    |        1 |    211/0 |               1,549 | Seq Scan showtimes và bookings, Bitmap Heap Scan cinemas        |
| Manager, Payment facts |      100 |      8/0 |               0,477 | Seq Scan payment_transactions, Bitmap Heap Scan payment_refunds |

Với 202 giao dịch, một batch đọc gần nửa bảng. Kết quả chưa đủ để đề xuất chỉ mục mới. Cần đo lại với nhiều tháng lịch sử, nhiều cụm và tải đồng thời trước khi chọn index. Mốc dưới 200 ms trong đề dành cho API danh sách trên dữ liệu mẫu. Phép đo overview này không xác nhận SLA hay hiệu năng toàn hệ thống.

### Giới hạn khi tăng tần suất

Trong lần thử riêng với 30 lượt đo mỗi vai trò và ba lượt làm nóng, cùng một tiến trình Payment, cùng địa chỉ nguồn, Payment trả 429 ở lần gọi thứ 121 trong cửa sổ 60 giây. Core trả 503 cho yêu cầu Reports tương ứng. Đây là giới hạn chung trong `services/payment-service/src/app.js`. Khi đối soát gián đoạn, dashboard cần báo lỗi và cho thử lại, tránh hiển thị doanh thu bằng 0.

Phép đo thành công ở bảng trên dùng `23 × (3 + 2) = 115` lần gọi. Không thay đổi rate limit. Trước khi chạy demo đồng thời, TV1 và TV5 cần đánh giá lưu lượng chung của Reports, Checkout và refund từ cùng một Core. Tránh tự động tải lại báo cáo liên tục.

## 3. Tái lập

Chuẩn bị theo [quy trình DB test](../database/test-infrastructure.md), chạy `npm ci` ở root. Dùng ba URL test độc lập có cổng, tài khoản và mật khẩu trên loopback. Core cần extension `btree_gist`. Không sử dụng URL runtime. Trước khi chạy đặt các biến sau trong môi trường local.

| Biến                                       | Giá trị cần chuẩn bị                                               |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `CORE_TEST_DATABASE_URL`                   | DB `cinebook_core_test`                                            |
| `PAYMENT_TEST_DATABASE_URL`                | DB `cinebook_payment_test`                                         |
| `NOTIFICATION_TEST_DATABASE_URL`           | DB `cinebook_notification_test`                                    |
| `TV5_ISOLATED_MAILPIT`                     | `1` khi đã có Mailpit dành riêng cho test                          |
| `MAILPIT_SMTP_PORT` và `MAILPIT_HTTP_PORT` | Cổng host SMTP và HTTP của Mailpit, lần đo này dùng 11286 và 18286 |

Chạy PowerShell từ gốc repo trong phiên test riêng.

```powershell
npm test -w @cinebook/payment-service -- --maxWorkers=3
npm test -w @cinebook/notification-service -- --maxWorkers=3
npm test -w @cinebook/core-service -- tests/reports- --maxWorkers=3
$env:TV5_REPORT_BENCHMARK = '1'
try {
  npm test -w @cinebook/core-service -- tests/reports-performance.test.js --disableConsoleIntercept
} finally {
  Remove-Item Env:TV5_REPORT_BENCHMARK
}
```

Đọc hai dòng `REPORT_BENCH`. Chế độ thường chạy một yêu cầu mỗi vai trò khi có DB test, không áp ngưỡng thời gian cho CI. Chế độ đo yêu cầu có cả hai DB và xuất các chỉ số tổng hợp, không in token hoặc danh sách mã đặt chỗ.

## 4. Minh chứng bảo mật, độ tin cậy và bàn giao

| Rủi ro                                 | Cách đối chiếu                                                                                                                                                                                                       | Phần còn phải nghiệm thu                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Mạo danh Core, sai audience hoặc scope | Đối chiếu `service-auth.test.js` và `s2s-m065.test.js` ở hai service. API key dùng cho nghiệp vụ Payment, Ed25519 dùng cho Payment facts và Notification.                                                            | Kiểm tra khóa theo môi trường và log đã che dữ liệu trên bản triển khai.                  |
| Giao dịch hoặc webhook trùng           | Xem `ledger.test.js`, `demo-http.test.js`, `delivery.test.js`, `worker.test.js`. Core nhận HMAC tại `POST /internal/payment-events`.                                                                                 | TV4 và TV5 thử lại cùng event trên runtime ghép, xác nhận số vé, email và trạng thái đơn. |
| Gửi thư lỗi hoặc lộ dữ liệu            | `mail.test.js`, `template-renderer.test.js`, `smtp-runtime.test.js` và `mailpit-integration.js` được gọi từ bộ migration khi bật Mailpit.                                                                            | Kiểm tra QR với Staff, thử lỗi SMTP và khởi động lại worker trên Compose.                 |
| Báo cáo sai phạm vi                    | `reports-http.test.js` và `reports-performance.test.js` kiểm tra scope, dữ liệu và giới hạn batch.                                                                                                                   | Thử vai trò thật trong App Shell và xác nhận dashboard xử lý 503.                         |
| Hiệu năng hàng đợi                     | [PR #77](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/77) có kế hoạch SQL, chi phí ghi và thử bốn worker.                                                                                 | Xác nhận migration trên bản tích hợp cuối cùng.                                           |
| UI và truy cập                         | [Payment #79](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/79) và [Reports #80](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/80) có ảnh, test và route export. | Chạy lại với Core public proxy, App Shell và phiên guest/customer thật sau reload.        |

Bộ này chưa xác nhận đủ năm luồng Playwright trên Compose, coverage toàn Core, Lighthouse hay cloud. Các mục đó cần kết quả từ bản tích hợp chung.
