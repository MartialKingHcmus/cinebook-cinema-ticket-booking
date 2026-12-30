# Architecture Decision Records (ADR)

Thư mục này lưu trữ các hồ sơ quyết định kiến trúc (ADR) của dự án **Cinebook**. Dùng [mẫu ADR](0000-template.md) khi ghi nhận quyết định kiến trúc mới.

## Danh mục ADR

| Mã           | Tài liệu                                                                                             | Phạm vi & Tóm tắt                                                                                                             | Phạm vi áp dụng                                           |
| ------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **ADR-0001** | [0001-notification-pii-retention.md](0001-notification-pii-retention.md)                             | Lưu giữ metadata, che PII và dọn dẹp an toàn dữ liệu trên `notification_messages` (`N04`)                                     | Notification Service                                      |
| **ADR-0002** | [0002-vnpay-sandbox.md](0002-vnpay-sandbox.md)                                                       | Tích hợp cổng thanh toán VNPAY Sandbox opt-in (`EXT-01`, mặc định tắt)                                                        | Payment & Core (opt-in)                                   |
| **ADR-0003** | [0003-google-oidc-customer-signup-and-recovery.md](0003-google-oidc-customer-signup-and-recovery.md) | Opt-in hai lớp cho đăng ký khách hàng Google-only (`GOOGLE_OIDC_SIGNUP_ENABLED`) và chính sách khôi phục tài khoản (`EXT-02`) | Core Auth (opt-in 2 lớp)                                  |
| **ADR-0004** | [0004-vnpay-sandbox-refund.md](0004-vnpay-sandbox-refund.md)                                         | Hoàn tiền tự động VNPAY Sandbox qua Refund API và QueryDr                                                                     | Payment & Core                                            |
| **ADR-0005** | [0005-manual-refund.md](0005-manual-refund.md)                                                       | Đối soát hủy đơn/hoàn tiền VNPAY thủ công (`AUTO`, `MANUAL`, `MANUAL_SIMULATED`), fail-closed trên attempt `AUTO` đã gửi      | Payment & Core (`AUTO` \| `MANUAL` \| `MANUAL_SIMULATED`) |
