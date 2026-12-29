# TV5 · Thanh toán, thông báo và báo cáo

Bản nháp để TV1–TV4 review. Các tình huống dưới đây là tiêu chí nghiệm thu, chưa xác nhận API đã hoạt động. Đối chiếu [phân công TV5](../05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md), [contract §4](../api-contracts/tv4-tv5-booking-payment-notification.md), [fixture M02–M04](../api-contracts/examples/merge-readiness-examples.json) và [backlog M08](../implementation-backlog.md).

## Thanh toán và hoàn tiền · T5-01, T5-02, IN-01

Là khách đặt vé, tôi muốn biết chính xác mình đã trả tiền hay được hoàn tiền, kể cả khi mất kết nối.

| Ca  | Điều kiện và thao tác                                                           | Kết quả cần kiểm tra                                                                                                                              |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | Core đã commit booking chờ thanh toán, gửi lại yêu cầu tạo cùng key sau timeout | Chỉ có một giao dịch. TV5 nhận tổng VND nguyên từ 1 đến 2.147.483.647. Đổi payload với key cũ gây conflict.                                       |
| 02  | Khách chọn kết quả giả lập trước hạn                                            | Ghi trạng thái, event và delivery trong một transaction. Thất bại không có mốc thu. Lần bấm thứ hai không sinh event thứ hai.                     |
| 03  | Đã tới hạn trước lúc xác nhận                                                   | Gateway từ chối. Trang kết quả đọc booking từ Core. Query string không xác nhận trả tiền.                                                         |
| 04  | Core trả 429 rồi nhận lại webhook                                               | Giữ nguyên raw body và eventId, ký lại với timestamp mới. Tôn trọng cả backoff và Retry-After. TV4 xác minh rồi ghi dedup và cấp vé đúng một lần. |
| 05  | Payment đã thu nhưng Core nhận event sau khi mất hold                           | Core không cấp vé, không chiếm lại ghế. TV4 khởi tạo hoàn tiền do hết hold. Đối soát khoản thu và khoản hoàn bằng hai mốc riêng.                  |
| 06  | Khách hủy khi còn ít nhất hai giờ và vé chưa sử dụng                            | TV4 áp dụng chính sách. Khi Payment đã commit mà mất response, retry cùng key phải trả cùng refundId. Chỉ mở ghế sau xác nhận hoàn thành công.    |
| 07  | Refund timeout hoặc trả lỗi                                                     | Chỉ REFUND_REJECTED đúng attempt chứng minh chưa hoàn. Conflict, mismatch hoặc kết quả chưa rõ cần đối soát. Chưa trừ khoản hoàn khỏi doanh thu.  |

## Email · T5-03

Là khách, tôi muốn nhận đúng liên kết còn hiệu lực hoặc đúng vé của tôi. Email lỗi không làm mất booking đã thanh toán.

1. TV1 gửi VERIFY_EMAIL hoặc PASSWORD_RESET với key theo bản ghi token. TV4 gửi BOOKING_TICKETS_QR sau CONFIRMED với key theo booking. Gửi lại chủ động dùng key mới theo lần resend.
2. Xác thực service và schema trước khi xét replay. Cùng key, cùng payload trả ACK ban đầu kể cả sau khi gửi hoặc hết hạn. Khác payload trả 409. Yêu cầu Auth mới sai origin hoặc hết hạn trả 422. Chỉ trả 202 sau commit.
3. Worker kiểm hạn lại trước SMTP, tạo một ảnh QR mỗi vé, retry hữu hạn với lỗi tạm thời. Kiểm tra Mailpit, tắt SMTP thử lỗi và kiểm tra trạng thái cuối. Payload lưu mã hóa khi chờ và dọn ở trạng thái cuối. Không log email, tên, URL, token, QR.
4. Dùng quyền đọc để tra trạng thái thực QUEUED, SENT hoặc FAILED. GET không trả payload. So sánh với ACK luôn là QUEUED. Theo [ADR-0001](../adr/0001-notification-pii-retention.md), dòng terminal đủ điều kiện che PII sau 7 ngày, dọn attempts và message sau 30 ngày. Không lấy thời điểm tạo hoặc tuổi hàng đợi làm mốc.

5. Vé đặt trước 45 ngày vẫn còn hiệu lực dù message cũ đã được dọn. Khi GET theo ID cũ trả 404, Core kiểm tra lại booking và vé hiện tại. Resend dùng key mới, không gửi vé của đơn đã hủy.

## Báo cáo · T5-04, M08

Là manager, tôi muốn xem số liệu của cụm được giao. Admin xem toàn hệ thống. Core áp dụng quyền và lọc phim, rạp, thời gian trước khi gửi batch bookingReference sang Payment.

- Khoản thu 295.000 VND và hoàn đủ ở kỳ sau cho kết quả +295.000 ở kỳ thu, -295.000 ở kỳ hoàn và 0 ở cả hai kỳ. Replay cùng ID không được cộng hoặc trừ thêm. Không bỏ qua giao dịch cũ được hoàn trong kỳ.
- Suất có 10 ghế bán được tại lúc publish, 2 vé VALID, 1 CHECKED_IN và 1 CANCELLED cho tỷ lệ 30%. Thay layout sau đó không đổi mẫu số. Không chia cho 0, không suy diễn sức chứa khi thiếu snapshot.
- Khi thiếu dữ liệu hoặc Payment tạm lỗi, hiển thị tình trạng chưa đối soát. Phân biệt với tập dữ liệu rỗng. Kiểm tra manager đổi bộ lọc sang cụm khác và xác minh Core không gửi reference ngoài quyền.

## Các điểm chờ xác nhận

- TV1 và TV4 duyệt §4.4–4.5, hai scope send/read, TTL tối đa 60 giây, đề xuất bắt buộc iat để kiểm TTL, thời điểm kiểm replay và tích hợp resend theo ADR-0001. TV1 xác nhận khóa riêng, quyền dọn PII và cơ chế bảo vệ demo trước khi mount mock-result.
- TV4 xác nhận tham chiếu booking, callback trễ và refund. TV2 và TV3 xác nhận bộ lọc rạp, phim và snapshot. TV1 duyệt quyền Reports.
- Đề xuất M08 để review cùng fixture TV5 gồm tối đa 100 reference khác nhau mỗi batch, mỗi reference có một dòng. Mảng facts rỗng nghĩa là chưa phát sinh thu, null nghĩa là không tìm thấy reference. Khoản thu dùng paymentId, khoản hoàn dùng refundId. Phân biệt theo loại và ID. Khi service tạm lỗi trả 503. Chưa chốt các trường này cho runtime.
