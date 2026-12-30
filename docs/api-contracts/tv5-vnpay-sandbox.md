# VNPAY Sandbox 2.1.0

Hợp đồng đề xuất của TV5 cho TV1 và TV4. Xem [ADR-0002](../adr/0002-vnpay-sandbox.md), [OpenAPI Payment](tv5-payment-openapi.draft.json) và [JSON mẫu](examples/tv5-vnpay-sandbox.json).

## Luồng thanh toán

1. Core kiểm tra quyền đặt chỗ, tính giá và gọi `POST /internal/payments` với `X-Api-Key`, `X-Request-Id` và `Idempotency-Key` như hiện tại. Khi Core bật `ENABLE_CORE_VNPAY_CHECKOUT=true` trong `development`/`test` hoặc profile tường minh `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo` (không cho phép ở `production` thuần), client có thể chọn `paymentProvider: "MOCK" | "VNPAY"` trên `POST /api/v1/bookings` (mặc định `MOCK` khi bật cả hai; `GET /api/v1/bookings/payment-options` trả danh sách đang bật và fail-closed `[]` nếu tắt hết). Core **chỉ** kiểm tra cờ provider và mức tối thiểu `5.000đ` cho **booking mới** (trước khi ghi booking / tiêu thụ hold); khi chọn `VNPAY`, Core gửi thêm `provider: "VNPAY"` và `customerIp` đã chuẩn hóa IPv4 (bỏ prefix `::ffff:`, lấy từ `req.ip`, không nhận IP từ body). Core cố định provider và IP lúc tạo booking. Retry cùng `Idempotency-Key` + payload ban đầu luôn replay kể cả sau khi Core tắt cờ VNPAY để ngừng booking mới; Payment vẫn cần cấu hình Sandbox hợp lệ để cấp lại URL VNPAY đang chờ. Khi bỏ hai trường, dùng Mock.
2. `201` tạo và `200` replay trả `data.paymentUrl`. Checkout cho phép chuyển trang tới đúng URL checkout Sandbox ghi trong email VNPAY sau khi nhận từ API. Khi hết hạn, trả lỗi `409 PAYMENT_EXPIRED` cho giao dịch VNPAY. Mức tối thiểu `5.000đ` được kiểm tra trước khi commit tại Core (`422 VALIDATION_ERROR`, giữ nguyên hold `ACTIVE`) lẫn tại Payment; lỗi hết hạn khi tạo giao dịch chỉ áp dụng cho VNPAY. Mock giữ quy tắc cũ. Core gửi số nguyên VND. Payment quy đổi sang đơn vị VNPAY bằng cách nhân 100.
3. Merchant Sandbox đăng ký IPN `GET /api/v1/payments/vnpay/ipn` trên địa chỉ HTTPS có thể truy cập từ VNPAY. IPN kiểm tra chữ ký HMAC-SHA512 theo đặc tả, merchant, mã giao dịch, provider và số tiền. Sau khi commit trạng thái, event và hàng đợi, Payment trả JSON `{ RspCode, Message }` theo giao thức VNPAY.
4. Webhook worker sử dụng contract Payment → Core hiện có. Return URL là `WEB_ORIGIN/payment/result?bookingCode=...`. Khi quay lại, UI chỉ đọc Core để hiển thị trạng thái booking, kể cả khi IPN đến sau Return URL.
5. IPN thành công đến sau khi hết giữ ghế vẫn được ghi nhận ở Payment để Core có thể đưa vào xử lý thanh toán muộn. Capture facts dùng thời gian thanh toán có chữ ký từ VNPAY. Giao dịch nghi ngờ hoặc chưa xác định giữ `PENDING` để đối chiếu.

## Ràng buộc của bản thử nghiệm

- Core tạo `bookingCode` bằng `generateBookingCode()` trong `bookings/crypto.js` với tiền tố `CBK` và 10 ký tự Crockford Base32. Checkout truyền nguyên mã này trong `bookingReference`. UUID `bookingId` được dùng riêng cho `Idempotency-Key`. Core lưu riêng IP VNPAY trong `bookings.vnpay_checkout_ip` (C17) cùng transaction tạo booking. NULL khi tạo là MOCK, kể cả đơn cũ. Core xóa IP sau khi ghi paymentId hoặc kết thúc đơn; không đưa cột này vào response hay log. C17 từ chối rollback khi còn dữ liệu retry. Áp dụng C17 và Payment P05 trên DB Extension cô lập.
- Với IPN thành công, Payment kiểm tra ngày lịch hợp lệ theo UTC+7. Thời gian thu phải từ giây tạo giao dịch đến tối đa 60 giây sau đồng hồ DB. Payment vẫn ghi nhận tiền thu sau `expires_at` để Core đối soát. Nếu không thể phát vé, Core giữ đơn hết hạn và đưa khoản hoàn sang `MANUAL_REVIEW` khi Payment trả mã yêu cầu đối soát.
- IPN dùng chung giới hạn 120 request mỗi phút theo IP của Payment. Nếu nhận HTTP 429, cần đối soát các giao dịch còn chờ. TV1 và TV5 cần kiểm tra cấu hình proxy và hạn mức trước khi mở ingress.
- Checkout, trang tra cứu và trang kết quả chỉ tiếp tục sang Sandbox nếu URL trả về khớp origin và mã đơn hiện tại. Route `/payment/result` được app mount cho cả Guest và Customer. Trạng thái lấy từ Core sau Return URL hoặc khi tải lại trang.

## Cấu hình thử nghiệm

Đăng ký [merchant Sandbox của VNPAY](https://sandbox.vnpayment.vn/devreg/) để nhận mã terminal và khóa ký của nhóm. Dùng biến môi trường riêng của Payment.

| Biến                                       | Giá trị                                                                                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV` / `CINEBOOK_DEPLOYMENT_PROFILE` | `development`/`test`, hoặc `NODE_ENV=production` kèm tường minh `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo` (`production` thuần bị chặn cứng)                           |
| `ENABLE_CORE_VNPAY_CHECKOUT`               | `true` để chọn Sandbox cho booking mới ở Core                                                                                                                        |
| `ENABLE_PAYMENT_VNPAY`                     | `true` khi chạy Sandbox, mặc định tắt                                                                                                                                |
| `PAYMENT_VNPAY_SANDBOX_URL`                | Checkout URL theo email VNPAY. Ch? cho ph?p `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html` (m?c ??nh) v? `https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html`. |
| `PAYMENT_VNPAY_TMN_CODE`                   | Mã terminal Sandbox 8 ký tự                                                                                                                                          |
| `PAYMENT_VNPAY_HASH_SECRET`                | Khóa ký do Sandbox cấp                                                                                                                                               |
| `ENABLE_PAYMENT_INTERNAL_API`              | `true`                                                                                                                                                               |
| `ENABLE_PAYMENT_WEBHOOK_WORKER`            | `true`, cùng cấu hình webhook hiện có                                                                                                                                |

Chạy C17 ở Core và P05 ở Payment trước khi khởi động môi trường Sandbox. Compose bật Checkout Sandbox qua `ENABLE_CORE_VNPAY_CHECKOUT` ở Core và bật provider qua `ENABLE_PAYMENT_VNPAY` ở Payment. Chỉ Payment nhận mã terminal và khóa. Để dừng chọn Sandbox cho booking mới, tắt cờ Core trước. Giữ Payment hoạt động đến khi hết các lượt retry và IPN đang chờ. Bật cả `ENABLE_TV4_BOOKINGS`, `ENABLE_PAYMENT_INTERNAL_API` và `ENABLE_PAYMENT_WEBHOOK_WORKER`. Khi qua proxy, TV1 cần kiểm tra IP nguồn Core nhận được và `WEB_ORIGIN` khớp origin của SPA. Public ingress chỉ chuyển tiếp đường dẫn IPN đến Payment. Kiểm tra access log của proxy sử dụng path và request ID, tránh ghi query chứa chữ ký và metadata giao dịch. Dùng dữ liệu và phương thức thanh toán do Sandbox cung cấp.

Xem [hướng dẫn chạy VNPAY Sandbox trên máy khác](../testing/vnpay-sandbox-local.md).

## Lỗi và đối soát

- Khởi tạo VNPAY khi chưa bật provider trả `503 SERVICE_UNAVAILABLE`. IP hoặc số tiền không hợp lệ trả `422 VALIDATION_ERROR`.
- IPN trả `00` sau khi xử lý hợp lệ, `02` khi ledger đã có kết quả, `01` khi giao dịch không tồn tại hoặc dùng provider khác và `04` khi sai số tiền. `97` chỉ chữ ký hoặc dữ liệu xác thực không hợp lệ. `99` chỉ trạng thái chưa thể xác nhận hoặc lỗi xử lý.
- Với IPN đã xác thực, cặp response/status `00/00` có thời gian hợp lệ xác nhận thu tiền. Status `02` với response khác `00` và `07` ghi nhận thất bại. Theo [bảng trạng thái VNPAY](https://sandbox.vnpayment.vn/apis/files/VNPAY%20Payment%20Gateway_Techspec%202.1.0-VN.pdf#page=34), status `01/04/05/06/07/09` cần phân biệt với kết quả thu tiền. Các status này hoặc response `07` ghi mã đối soát và mã giao dịch trong cùng transaction. ACK `00` xác nhận đã lưu. Giao dịch vẫn PENDING, không phát webhook hay vé. IPN kết luận sau đó sẽ xóa mã đối soát.
- TV5 lọc `payment_transactions` có `reconciliation_code IS NOT NULL` ở Payment, đối chiếu `provider_reference`, số tiền và booking với merchant. Với khoản hoàn, đối chiếu thêm danh sách `MANUAL_REVIEW` ở Core theo mã đơn.
- Hoàn toàn phần qua Sandbox mặc định tắt. Sau khi kiểm chứng terminal bằng một giao dịch Sandbox thử nghiệm, chạy migration Payment mới, cấu hình `ENABLE_PAYMENT_VNPAY_REFUND=true` và đặt `PAYMENT_VNPAY_REFUND_SERVER_IP` là IP của máy gọi API. Kiểm tra quyền gọi Refund riêng với quyền gọi QueryDr.
- Khi bật, Payment lưu lần hoàn trước khi gửi. Mã yêu cầu VNPAY là UUID bản ghi hoàn bỏ dấu gạch nối. Retry gọi QueryDr với mã truy vấn riêng. Nếu chưa có kết quả hoàn hợp lệ, API trả `503 REFUND_IN_PROGRESS`. Core vẫn dùng thời hạn đối soát và hợp đồng hiện tại. Khi tắt hoặc thiếu tham chiếu giao dịch gốc, API trả `409 REFUND_MANUAL_REVIEW`.
- Chỉ xác nhận thành công khi phản hồi có chữ ký hợp lệ, đúng merchant, giao dịch, số tiền và loại hoàn toàn phần, với trạng thái hoàn tất. Nếu QueryDr chỉ trả giao dịch thanh toán gốc, giao dịch hoàn chưa được xác nhận. Các đơn đã vào `MANUAL_REVIEW` cần đối chiếu trên cổng merchant.

Nguồn kỹ thuật [VNPAY Payment API 2.1.0](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html), [VNPAY FAQ](https://sandbox.vnpayment.vn/apis/docs/faqs/), [QueryDr và Refund](https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr%26refund.html).

## Đối soát hủy đơn thủ công

`PAYMENT_VNPAY_REFUND_MODE` được cấu hình ở Payment sau khi chạy migration mới của Payment và Core. Khi bỏ trống, hệ thống dùng quy tắc của `ENABLE_PAYMENT_VNPAY_REFUND`.

| Giá trị            | Xử lý đơn hủy đủ điều kiện                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `AUTO`             | Tự gọi Refund API và QueryDr. Cần `PAYMENT_VNPAY_REFUND_SERVER_IP`.                                                              |
| `MANUAL`           | Chuyển thẳng sang đối soát. Admin ghi nhận mã và thời điểm hoàn theo chứng từ VNPAY.                                             |
| `MANUAL_SIMULATED` | Chuyển thẳng sang đối soát. Admin xác nhận mô phỏng trong Cinebook. Chỉ dùng với Sandbox trên development, test hoặc cloud-demo. |

Trong Quản lý đơn, lọc **Chờ đối soát** và mở chi tiết. Hệ thống chỉ xử lý đơn đã xác nhận, chưa soát vé và từng yêu cầu hủy đúng hạn. Yêu cầu chờ đối soát giữ ghế và tạm ngưng soát vé. Lần xác nhận hoặc từ chối được gắn với số lần yêu cầu, người thực hiện và lý do. Nếu giao dịch đã được gửi đi, cần chứng từ xác minh chưa hoàn trước khi từ chối. Chế độ mô phỏng giữ dấu vết lần gửi cũ và gắn nhãn Sandbox trên UI, email, báo cáo.

- `GET /api/v1/admin/bookings/{bookingId}/refund-review` trả trạng thái và khả năng xử lý hiện tại.
- `POST /api/v1/admin/bookings/{bookingId}/refund-review` nhận `decision` và `attempt`. `APPROVE` và `REJECT` cần `note`. Xác nhận theo chứng từ dùng `evidence` và `refundedAt` (UTC). Xác nhận mô phỏng cần `acknowledgeSimulation: true`. `SYNC` đọc kết quả đã lưu.
- Core gọi `GET` hoặc `POST /internal/payments/{paymentId}/refund-review` bằng API key và khóa của lần hoàn gốc. Lỗi mất kết nối được đồng bộ từ Payment bằng truy vấn chỉ đọc.
- Sau khi Payment ghi nhận thành công, Core hủy vé, mở ghế và tạo email outbox. Phản hồi `409 REFUND_STATE_CONFLICT` yêu cầu tải lại trạng thái, `422 VALIDATION_ERROR` yêu cầu kiểm tra dữ liệu đối soát. Xem [ví dụ request/response](examples/vnpay-manual-refund.json).

Để demo, chọn `MANUAL_SIMULATED` ở Payment và dùng đơn thử nghiệm VNPAY đủ điều kiện. Đơn mới chuyển thẳng sang đối soát, bỏ qua Refund API. Hệ thống fail-closed: **không** cho phép `MANUAL_SIMULATED` chốt `APPROVE`/`REJECT` lên attempt `AUTO` đã gửi sang cổng (`provider_requested_at IS NOT NULL`, trả `409`). Khi bật lại `AUTO`, những yêu cầu đang đối soát có thể đồng bộ kết quả đã lưu. Giải quyết hàng đợi thủ công trước khi đổi chế độ. Xem [ADR-0005](../adr/0005-manual-refund.md).
