# VNPAY Sandbox 2.1.0

Hợp đồng đề xuất của TV5 cho TV1 và TV4. Xem [ADR-0002](../adr/0002-vnpay-sandbox.md), [OpenAPI Payment](tv5-payment-openapi.draft.json) và [JSON mẫu](examples/tv5-vnpay-sandbox.json).

## Luồng thanh toán

1. Core kiểm tra quyền đặt chỗ, tính giá và gọi `POST /internal/payments` với `X-Api-Key`, `X-Request-Id` và `Idempotency-Key` như hiện tại. Khi người dùng chọn VNPAY, gửi thêm `provider: "VNPAY"` và `customerIp` (IPv4 hoặc IPv6 do Core xác định từ cấu hình proxy tin cậy). Core giữ nguyên provider và IP của lệnh tạo trong lần retry dùng cùng khóa. Khi bỏ hai trường, dùng Mock.
2. `201` tạo và `200` replay trả `data.paymentUrl`. Checkout cho phép chuyển trang tới đúng `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html` sau khi nhận từ API. Khi hết hạn, trả lỗi `409 PAYMENT_EXPIRED` cho giao dịch VNPAY. Mức tối thiểu 5.000 đồng và lỗi hết hạn khi tạo giao dịch chỉ áp dụng cho VNPAY. Mock giữ quy tắc cũ. Core gửi số nguyên VND. Payment quy đổi sang đơn vị VNPAY bằng cách nhân 100.
3. Merchant Sandbox đăng ký IPN `GET /api/v1/payments/vnpay/ipn` trên địa chỉ HTTPS có thể truy cập từ VNPAY. IPN kiểm tra chữ ký HMAC-SHA512 theo đặc tả, merchant, mã giao dịch, provider và số tiền. Sau khi commit trạng thái, event và hàng đợi, Payment trả JSON `{ RspCode, Message }` theo giao thức VNPAY.
4. Webhook worker sử dụng contract Payment → Core hiện có. Return URL là `WEB_ORIGIN/payment/result?bookingCode=...`. Khi quay lại, UI chỉ đọc Core để hiển thị trạng thái booking, kể cả khi IPN đến sau Return URL.
5. IPN thành công đến sau khi hết giữ ghế vẫn được ghi nhận ở Payment để Core có thể đưa vào xử lý thanh toán muộn. Capture facts dùng thời gian thanh toán có chữ ký từ VNPAY. Giao dịch nghi ngờ hoặc chưa xác định giữ `PENDING` để đối chiếu.

## Ràng buộc của bản thử nghiệm

- Core tạo `bookingCode` bằng `generateBookingCode()` trong `bookings/crypto.js` với tiền tố `CBK` và 10 ký tự Crockford Base32. Checkout truyền nguyên mã này trong `bookingReference`. UUID `bookingId` được dùng riêng cho `Idempotency-Key`. Retry phải giữ nguyên provider và IP.
- Với IPN thành công, Payment kiểm tra ngày lịch hợp lệ theo UTC+7. Thời gian thu phải từ giây tạo giao dịch đến tối đa 60 giây sau đồng hồ DB. Payment vẫn ghi nhận tiền thu sau `expires_at` để Core đối soát. Cần chốt xử lý hoàn tiền muộn trước khi nghiệm thu EXT-01.
- IPN dùng chung giới hạn 120 request mỗi phút theo IP của Payment. Nếu nhận HTTP 429, cần đối soát các giao dịch còn chờ. TV1 và TV5 cần kiểm tra cấu hình proxy và hạn mức trước khi mở ingress.
- Checkout redirect, Return URL trên UI và kiểm thử với merchant Sandbox còn chờ tích hợp. Các bước trên mô tả hợp đồng mục tiêu.

## Cấu hình thử nghiệm

Đăng ký [merchant Sandbox của VNPAY](https://sandbox.vnpayment.vn/devreg/) để nhận mã terminal và khóa ký của nhóm. Dùng biến môi trường riêng của Payment.

| Biến                            | Giá trị                               |
| ------------------------------- | ------------------------------------- |
| `NODE_ENV`                      | `development` hoặc `test`             |
| `ENABLE_PAYMENT_VNPAY`          | `true` khi chạy Sandbox, mặc định tắt |
| `PAYMENT_VNPAY_TMN_CODE`        | Mã terminal Sandbox 8 ký tự           |
| `PAYMENT_VNPAY_HASH_SECRET`     | Khóa ký do Sandbox cấp                |
| `ENABLE_PAYMENT_INTERNAL_API`   | `true`                                |
| `ENABLE_PAYMENT_WEBHOOK_WORKER` | `true`, cùng cấu hình webhook hiện có |

Chạy migration Payment trước khi khởi động. Khi dùng Compose, TV1 truyền ba biến VNPAY vào riêng container Payment qua cấu hình triển khai. Public ingress chỉ chuyển tiếp đường dẫn IPN đến Payment. Kiểm tra access log của proxy sử dụng path và request ID, tránh ghi query chứa chữ ký và metadata giao dịch. Dùng dữ liệu và phương thức thanh toán do Sandbox cung cấp.

## Lỗi và đối soát

- Khởi tạo VNPAY khi chưa bật provider trả `503 SERVICE_UNAVAILABLE`. IP hoặc số tiền không hợp lệ trả `422 VALIDATION_ERROR`.
- IPN trả `00` sau khi xử lý hợp lệ, `02` khi ledger đã có kết quả, `01` khi giao dịch không tồn tại hoặc dùng provider khác và `04` khi sai số tiền. `97` chỉ chữ ký hoặc dữ liệu xác thực không hợp lệ. `99` chỉ trạng thái chưa thể xác nhận hoặc lỗi xử lý.
- Refund API trả `409 REFUND_REJECTED` cho VNPAY. Bản Sandbox này chưa gọi Refund hoặc QueryDr của nhà cung cấp. Đối chiếu giao dịch bất thường và hoàn tiền thử nghiệm từ cổng merchant. Trước khi dùng tiền thật cần hoàn thiện đối soát tự động và chính sách refund của TV1, TV4 và TV5.

Nguồn kỹ thuật [VNPAY Payment API 2.1.0](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html), [VNPAY FAQ](https://sandbox.vnpayment.vn/apis/docs/faqs/), [QueryDr và Refund](https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr%26refund.html).
