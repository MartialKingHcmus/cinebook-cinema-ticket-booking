# ADR-0004 — Đối soát hủy đơn VNPAY

Pending · TV5, TV4 và TV1

Payment quyết định phương thức theo cấu hình máy chủ. Chế độ thủ công ghi nhận chứng từ. Chế độ mô phỏng chỉ áp dụng cho Sandbox trên development, test hoặc cloud-demo. Quyết định mô phỏng là bút toán demo, không xác nhận VNPAY đã chuyển tiền. Không gửi lại lệnh hoàn trong đối soát. Giữ lịch sử lần gửi cũ.

Core chỉ kết thúc yêu cầu đúng lần sau khi đọc kết quả Payment. Worker đồng bộ chỉ đọc nếu mất phản hồi. Không giữ khóa DB qua mạng và không xử lý thanh toán muộn bằng thao tác hủy vé này.
