# ADR-0002 — Tích hợp VNPAY Sandbox

- Status: Pending
- Date: 2026-12-27
- Owner: TV5 – Huỳnh Vĩnh An
- Source document: `docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md`, PR #92 (EXT-01)

## Context

Đề đồ án xếp tích hợp cổng thanh toán thành hạng mục mở rộng. Cinebook dùng Payment Service riêng, bảng giao dịch và hàng đợi webhook gửi Core. Booking và ghế do Core quản lý.

## Problem

Làm thế nào để thử thanh toán qua Sandbox mà vẫn giữ luồng Mock mặc định và quyền quyết định trạng thái booking tại Core?

## Options

### Đề xuất

Thêm VNPAY 2.1.0 Sandbox vào Payment. Core chọn provider khi tạo giao dịch qua API nội bộ. Dùng số tiền VND do Core tính, mã giao dịch của Payment, thời điểm tạo và hết hạn của giao dịch để tạo URL. Đối chiếu IPN theo chữ ký, merchant, mã giao dịch, provider của giao dịch và số tiền trước khi ghi nhận. Return URL trỏ trang kết quả của SPA. SPA tiếp tục đọc trạng thái đơn qua Core.

IPN được xác nhận sau khi dữ liệu giao dịch, sự kiện và hàng đợi webhook đã commit cùng transaction. Payment worker chuyển sự kiện hiện có sang Core bằng contract HMAC hiện hành. Giao dịch xác nhận muộn vẫn được ghi nhận ở Payment để Core xử lý theo chính sách hết hạn ghế.

### Phạm vi thử nghiệm

Dùng terminal sandbox và điều kiện môi trường `development`/`test` **hoặc profile tường minh `CINEBOOK_DEPLOYMENT_PROFILE=cloud-demo`** (vẫn chặn cứng khi `profile=production` hoặc `NODE_ENV=production` không có `cloud-demo`).

- **Chế độ song song (dual-provider) trên `cloud-demo`:** khi bật đồng thời `ENABLE_CORE_MOCK_PAYMENT_PROXY=true` và `ENABLE_CORE_VNPAY_CHECKOUT=true` ở Core (kèm `ENABLE_PAYMENT_DEMO_MODE=true` và `ENABLE_PAYMENT_VNPAY=true` ở Payment), API `GET /api/v1/bookings/payment-options` trả `providers: ['MOCK', 'VNPAY']` với **`defaultProvider: 'MOCK'`**. Checkout cho phép gửi trường tùy chọn `paymentProvider: 'MOCK' | 'VNPAY'` (giữ nguyên mặc định `MOCK` để demo nhanh & auto-refund 1-click; đơn `VNPAY` yêu cầu ≥ 5.000đ và lưu `vnpay_checkout_ip` đã chuẩn hóa IPv4, bỏ prefix `::ffff:`). Đổi `paymentProvider` với cùng `Idempotency-Key` trả `409 IDEMPOTENCY_CONFLICT`.
- **An toàn hoàn tiền & đối soát:** IPN nghi ngờ được lưu chờ đối soát. Khoản hoàn VNPAY chuyển sang `MANUAL_REVIEW` tại Core và dừng retry. Giao dịch cũ mang mặc định `MOCK`. Chỉ hỗ trợ cùng thông tin merchant và khóa cho các giao dịch sandbox còn chờ xử lý.
- **Không cần migration mới:** tái dùng cột `bookings.vnpay_checkout_ip` (`C17`, `NULL` cho `MOCK`) và `payment_transactions.provider` (`P05`).

Checkout, router, Compose và ingress công khai cần TV1/TV4 gắn theo hợp đồng tích hợp. Hoàn tiền VNPAY và chủ động đối soát qua QueryDr là việc tiếp theo trước khi dùng thanh toán tiền thật. Refund endpoint từ chối dùng cơ chế hoàn tiền giả lập cho giao dịch VNPAY. Trường hợp đã thu tiền nhưng chưa xử lý xong được đối chiếu trên cổng merchant Sandbox.

### Phương án khác

- Tích hợp trực tiếp trong Core sẽ đưa chi tiết provider ra ngoài ranh giới Payment.
- Tạo dịch vụ riêng cho provider làm tăng số kết nối và tác vụ vận hành trong khi Payment đã sở hữu ledger và worker.

## Decision

Chờ TV1 và TV4 duyệt luồng Checkout, đối soát và hoàn tiền trong EXT-01.

## Consequences

Nếu được duyệt, áp dụng C17 sau C16 ở Core và P05 sau P04 ở Payment. Để dừng chọn Sandbox cho booking mới, tắt cờ Core trước. Giữ cờ Payment và cấu hình merchant đến khi các giao dịch dở dang hết khả năng retry và các IPN được đối soát. P05 từ chối rollback khi ledger còn giao dịch VNPAY để tránh gán nhầm thành Mock.
