# Chạy VNPAY Sandbox trên máy local khác

Dùng nhánh `feat/tv5-payment-vnpay`, Node.js 22 trở lên, npm và Docker Compose v2. Các lệnh dưới đây chạy từ thư mục gốc repo bằng PowerShell. Dùng một máy có các cổng mặc định còn trống. Nếu máy đang chạy stack Cinebook khác, dùng Compose override để đổi cổng host của Web, Core, Payment, Notification, ba PostgreSQL và Mailpit trước khi khởi động.

## Chuẩn bị cấu hình riêng

```powershell
git switch feat/tv5-payment-vnpay
npm.cmd ci
$sandboxDir = Join-Path $env:LOCALAPPDATA 'Cinebook-VNPAY'
New-Item -ItemType Directory -Force -Path $sandboxDir | Out-Null
$runtimeEnv = Join-Path $sandboxDir 'runtime.env'
$merchantEnv = Join-Path $sandboxDir 'merchant.env'
node scripts/generate-local-env.mjs --write $runtimeEnv
```

Tạo `merchant.env` bên ngoài repo ở đường dẫn trên. Điền mã terminal, khóa ký và URL checkout **cùng một email tích hợp** của VNPAY Sandbox. Đặt mật khẩu demo từ 12 đến 72 byte UTF-8 cho lần seed trên DB thử nghiệm. Dùng mật khẩu demo riêng, không dùng mật khẩu Gmail hoặc tài khoản thật.

```dotenv
ENABLE_CORE_VNPAY_CHECKOUT=true
ENABLE_PAYMENT_VNPAY=true
PAYMENT_VNPAY_SANDBOX_URL=https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html
PAYMENT_VNPAY_TMN_CODE=
PAYMENT_VNPAY_HASH_SECRET=
ENABLE_COMPOSE_AUTO_DEMO_SEED=true
CORE_SEED_DEMO_PASSWORD=
```

Nếu email của terminal ghi `sandbox.vnpayment.vn`, điền nguyên URL đó thay cho `sandbox.vnpaytest.vn`. Các file này chỉ dùng local. Giữ lại `runtime.env` trong suốt quá trình kiểm thử để các khóa dịch vụ nhất quán.

## Khởi động stack thử nghiệm

```powershell
$composeArgs = @('-p', 'cinebook-vnpay', '--env-file', '.env.example', '--env-file', $runtimeEnv, '--env-file', $merchantEnv)
docker compose @composeArgs config --quiet
docker compose @composeArgs up --build -d --wait
docker compose @composeArgs ps
```

Job `db-governed-init` chạy migration theo role được phân và tạo dữ liệu demo trên DB của project này. Mở `http://localhost:5173` để thử đặt vé với tư cách Guest hoặc đăng nhập bằng `demo@example.test` và mật khẩu seed vừa đặt. Nếu đổi cổng Core hoặc Web, đặt `VITE_API_BASE_URL` theo cổng Core mới khi build Web, rồi mở đúng origin Web với tiền tố `http://localhost:` để khớp Return URL.

## Đăng ký IPN và xác minh thanh toán

1. Dùng reverse proxy hoặc tunnel HTTPS có địa chỉ công khai. Chỉ chuyển tiếp `GET /api/v1/payments/vnpay/ipn` đến `http://127.0.0.1:3002/api/v1/payments/vnpay/ipn`. Chặn đường dẫn còn lại ở ingress và giữ nguyên query của IPN. Nếu cần website để đăng ký merchant, có thể phục vụ trang giới thiệu tĩnh ở một URL HTTPS. Endpoint `/internal`, database và Mailpit vẫn ở mạng nội bộ.
2. Khai báo URL IPN công khai trên đúng terminal. Khi chuyển sang máy khác, giữ cùng hostname nếu có thể và đổi đích tunnel sang máy mới. Nếu hostname thay đổi, cập nhật IPN phía VNPAY trước khi kiểm thử. Khi gọi thử URL công khai không kèm tham số, phản hồi HTTP 200 kèm `RspCode: "97"` xác nhận đã tới handler.
3. Tạo booking thử từ Cinebook. Thanh toán bằng thẻ mẫu trong email VNPAY. Khi quay lại `/payment/result`, tải lại trang để kiểm tra Core báo `CONFIRMED` và có vé. Kiểm tra webhook worker đã gửi sự kiện thành công. Trạng thái trên Return URL chỉ phục vụ hiển thị.
4. Nếu gặp lỗi 71, kiểm tra terminal đã kích hoạt và dùng đúng URL checkout trong email. Nếu VNPAY báo thành công nhưng đơn vẫn chờ, kiểm tra IPN đã ghi đúng cho terminal, tunnel đang chạy và Payment webhook worker đã bật.

## Lưu ý ingress, proxy, log và rate limit (VN92-F03)

- **Trusted proxy & IPN rate limit:** Payment Service mặc định **không bật `trust proxy`** và dùng bộ giới hạn chung `120 req / 60s` trên toàn app (`services/payment-service/src/app.js`). Khi đặt sau reverse proxy/tunnel, tất cả request IPN dùng chung bucket theo IP kết nối của proxy — phù hợp mức tải Sandbox; trước khi mở rộng tải cao cần cấu hình `trust proxy` theo đúng dải proxy tin cậy và cân nhắc limiter riêng cho `/api/v1/payments/vnpay/ipn`.
- **Access log sanitization:** `createSafeHttpSerializers()` (`@cinebook/contracts/request-context`) chỉ ghi `{ id, method, route }` trong log Pino của Payment Service, **không** ghi query string (`vnp_SecureHash`, `vnp_TxnRef`...) hay header nhạy cảm; handler IPN luôn trả `Cache-Control: no-store`. Ở tầng reverse proxy/tunnel HTTPS, cấu hình tắt hoặc lược bỏ query string khỏi access log để tránh lưu `vnp_SecureHash`.
- **Định dạng `vnp_IpAddr`:** Khi Core đứng sau proxy truyền IPv4-mapped IPv6 (`::ffff:...`), kiểm tra lại cổng VNPAY Sandbox chấp nhận `vnp_IpAddr` tương ứng trong lần chạy thẻ test Customer.
- **Thứ tự tắt tính năng:** Tắt `ENABLE_CORE_VNPAY_CHECKOUT` tại Core trước; giữ `ENABLE_PAYMENT_VNPAY` và cấu hình merchant Sandbox hoạt động cho đến khi xử lý hết retry và IPN đang chờ.

Dừng stack bằng `docker compose @composeArgs down` để giữ dữ liệu thử nghiệm. Các chế độ Sandbox và Mock tiếp tục dùng project và cấu hình phù hợp với mục đích thử nghiệm.
