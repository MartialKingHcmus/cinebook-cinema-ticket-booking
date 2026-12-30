# ADR-0005 — Đối soát hủy đơn VNPAY

Pending · TV5, TV4 và TV1

Payment quyết định phương thức theo cấu hình máy chủ. Chế độ thủ công ghi nhận chứng từ. Chế độ mô phỏng chỉ áp dụng cho Sandbox trên development, test hoặc cloud-demo. Quyết định mô phỏng là bút toán demo, không xác nhận VNPAY đã chuyển tiền. Không gửi lại lệnh hoàn trong đối soát. Không cho phép quyết định `MANUAL_SIMULATED` trên attempt `AUTO` đã gửi sang cổng thanh toán (`provider_requested_at IS NOT NULL`) — trả `409` fail-closed để không ghi đè phản hồi thật đến muộn. Giữ lịch sử lần gửi cũ.

Core chỉ kết thúc yêu cầu đúng lần sau khi đọc kết quả Payment. Worker đồng bộ chỉ đọc nếu mất phản hồi. Không giữ khóa DB qua mạng và không xử lý thanh toán muộn bằng thao tác hủy vé này.

## Tác động rollout & migration

- Migrations hiện tại trên nhánh này: **Core 25 / Payment 7 / Notification 8** (bổ sung `202612300001_refund_rejected_template.js` và `202612300002_cancellation_received_template.js`).
- Triển khai Notification hỗ trợ `REFUND_REJECTED` và `CANCELLATION_RECEIVED` + chạy migration/seed trước khi bật Core & Payment mới.
- Tham chiếu ADR liên quan: [ADR-0004](0004-vnpay-sandbox-refund.md) (hoàn tiền tự động qua Refund API / QueryDr).
