# Architecture Decision Records (ADR)

Các quyết định nền đã có hiệu lực trong [tài liệu 09](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md); không tạo ADR mới để chọn lại. Dùng [mẫu ADR](0000-template.md) cho vấn đề mới hoặc thay đổi kiến trúc sau này. ADR mới bắt đầu ở trạng thái `Pending`, cần owner và consumer liên quan review qua PR và chỉ đổi sang `Accepted` sau khi được chấp thuận.

## Danh mục ADR hiện có

| Mã           | Tài liệu                                                                                             | Phạm vi & Tóm tắt                                                                                                             | Trạng thái            |
| ------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| **ADR-0001** | [0001-notification-pii-retention.md](0001-notification-pii-retention.md)                             | Lưu giữ metadata, che PII và dọn dẹp an toàn dữ liệu trên `notification_messages` (`N04`)                                     | Theo tài liệu         |
| **ADR-0002** | [0002-vnpay-sandbox.md](0002-vnpay-sandbox.md)                                                       | Tích hợp cổng thanh toán VNPAY Sandbox opt-in (`EXT-01`, mặc định tắt)                                                        | Theo tài liệu         |
| **ADR-0003** | [0003-google-oidc-customer-signup-and-recovery.md](0003-google-oidc-customer-signup-and-recovery.md) | Opt-in hai lớp cho đăng ký khách hàng Google-only (`GOOGLE_OIDC_SIGNUP_ENABLED`) và chính sách khôi phục tài khoản (`EXT-02`) | `Pending` (review)    |
| **ADR-0004** | [0004-vnpay-sandbox-refund.md](0004-vnpay-sandbox-refund.md)                                         | Hoàn tiền tự động VNPAY Sandbox qua Refund API và QueryDr                                                                     | Theo tài liệu         |
| **ADR-0005** | [0005-manual-refund.md](0005-manual-refund.md)                                                       | Đối soát hủy đơn/hoàn tiền VNPAY thủ công (`AUTO`, `MANUAL`, `MANUAL_SIMULATED`), fail-closed trên attempt `AUTO` đã gửi      | `Pending` (theo file) |
