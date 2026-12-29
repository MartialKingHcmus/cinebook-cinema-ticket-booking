# ADR-0004: Hoàn tiền toàn phần qua VNPAY Sandbox

- Trạng thái: Pending
- Owner: TV5, phối hợp TV4 và TV1.

Giả định triển khai là chỉ bật hoàn tự động sau khi terminal Sandbox được kiểm chứng. Payment lưu lần hoàn trước khi gọi VNPAY. Sau khi đã ghi nhận lần gửi, retry dùng QueryDr. Kết quả tra cứu chỉ phản ánh thanh toán gốc hoặc không xác định được giao dịch hoàn thì chuyển sang đối soát theo thời hạn hiện tại của Core. Core tiếp tục hoàn tất hủy vé qua hợp đồng Payment hiện có.
