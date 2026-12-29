# Cinebook – bộ dữ liệu demo Manager

Chạy lệnh từ thư mục gốc repo trên máy host, Node 22+, npm và Docker Compose. Dùng riêng cho local development. Không cần file ZIP hay bản sao database của người khác.

## Máy mới

```bash
npm ci
npm run seed:init
docker compose up --build -d
```

Chờ Core (3001) và Payment (3002) trả 200 tại /ready. PostgreSQL phải có đủ migration. Lệnh seed ở root tự nạp fixture của Core theo thứ tự trước khi tạo dữ liệu liên service.

```bash
npm run seed:run
npm run seed:check
```

Mở http://localhost:5173 và đăng nhập manager@example.test, staff@example.test, admin@example.test hoặc demo@example.test bằng CORE_SEED_DEMO_PASSWORD trong .env. Không chia sẻ .env.

## Máy đã có .env

seed:init không thay đổi file đang dùng. Cần NODE_ENV=development, CORE_DB_PASSWORD, PAYMENT_DB_PASSWORD, TICKET_QR_SECRET_V1 giống Core và CORE_SEED_DEMO_PASSWORD (12 ký tự trở lên, tối đa 72 byte, khớp tài khoản nếu đã seed Core). Dùng cấu hình runtime từ scripts/generate-local-env.mjs để bật Auth, TV4, TV5 Reports và Payment trước khi khởi động lần đầu. Không thay khóa QR sau khi tạo vé. Core và Payment DB mặc định nghe tại 127.0.0.1:5433 và 5434. Nếu đã đổi cổng, đặt DEMO_CORE_PORT và DEMO_PAYMENT_PORT tương ứng.

Dừng thao tác đặt vé trong lúc seed. Chỉ dùng DB demo riêng có thể khôi phục. Script sửa phòng, thay thế 12 phim fixture mẫu (`05_tv3_movie_genre.js`, cả URL `example.com` cũ và poster `/images/posters/*.svg` hiện tại theo đúng ID + slug) và điều chỉnh thời lượng suất demo cũ. Không chạy lại seed cơ sở trên DB đã mở rộng.

```sh
node --test scripts/manager-demo-layout.test.mjs
npm run seed:run -- --dry-run
npm run seed:run
npm run seed:check
```

Dry run ghi thử rồi rollback cả hai DB. Chế độ check chỉ đọc. Mỗi DB có transaction riêng, không bảo đảm commit nguyên tử giữa hai DB khi mất kết nối. Nếu commit bị gián đoạn hãy kiểm tra cả hai DB trước khi chạy lại.

## Dữ liệu và kiểm tra

- Sáu rạp, 15 phòng. Ba phòng cũ có 96, 108 và 160 vị trí. A02 phòng IMAX bị khóa. Mười hai phòng còn lại có 56 vị trí. Ghế đôi hàng cuối bán theo cặp, mỗi ghế một vé, giá cộng lại bằng giá cặp.
- Mốc thời gian theo Asia/Ho_Chi_Minh. Lịch cơ sở từ ngày -90 đến +14. Phòng mở rộng từ -4 đến +14. Ba phòng cũ bổ sung từ hôm nay đến +14, bỏ qua giờ bị trùng. Cần catalogue UI có phim đã phát hành và đủ phim cho 3D, IMAX. Thời gian và UUID thay đổi theo lần cài. Chạy lại cùng ngày bỏ qua lịch đã có. Giới hạn 5.000 đơn để bảo vệ báo cáo.
- Các thương hiệu và tên phim dùng làm ngữ cảnh demo. Suất chiếu, định dạng, sơ đồ, khách hàng, thông báo và giao dịch MOCK là dữ liệu mô phỏng. Script không gửi email hay gọi cổng thanh toán. Không dùng để kiểm thử việc giao thư.
- Đối chiếu service báo cáo theo cụm manager@example.test trong các khoảng tối đa 30 ngày. Vé VALID và CHECKED_IN tính theo ngày chiếu, doanh thu tính theo ngày thu trừ hoàn tiền, tỷ lệ lấp đầy tính theo sức chứa bán được. Dashboard dòng tiền toàn cụm cần bản UI phân trang đủ các đơn.
