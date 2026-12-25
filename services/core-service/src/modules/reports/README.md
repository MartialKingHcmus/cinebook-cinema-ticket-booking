# Core Reports · phạm vi T5-04

Module tính báo cáo nội bộ, chưa có HTTP route. Chưa công bố DTO hay thay đổi hợp đồng Payment. Các điều kiện tích hợp nằm ở [M08](../../../../../docs/implementation-backlog.md).

## Nguồn quyền

Caller phải xác thực và phân quyền trước, rồi truyền nguyên `req.user` do middleware TV1 tạo theo [hợp đồng Auth](../../../../../docs/api-contracts/tv1-auth-api.md). Danh sách role và cụm được đọc lại từ DB trong request. Zod chỉ kiểm tra cấu trúc, không xác thực nguồn gốc của object. Không ghép body, query hoặc claim cũ vào principal. Admin phải có role admin rõ ràng. Manager không có phân công nhận tập rỗng. Filter chỉ thu hẹp scope. Cả hai truy vấn đều giới hạn cụm trước khi đọc kết quả hay gọi Payment.

## Mốc dữ liệu

Core đọc danh sách booking và suất chiếu trong cùng transaction PostgreSQL REPEATABLE READ, READ ONLY. `metadata.coreReadAt` là thời điểm lấy mẫu trong transaction Core. Sau khi transaction đóng, mỗi batch Payment có thể thấy thay đổi mới hơn. Báo cáo có tính nhất quán sau cùng. Refund phát sinh giữa hai batch có thể chỉ hiện đầy đủ khi chạy lại. Không dùng kết quả này làm sổ chốt tài chính. Muốn chốt đồng thời cần thống nhất watermark với Payment ở M08.

- Ngày theo Asia/Ho_Chi_Minh, từ 00:00 ngày đầu đến trước 00:00 ngày sau ngày cuối. `revenueVnd` theo occurredAt, CAPTURE trừ REFUND. Thu trước kỳ nhưng hoàn trong kỳ cho doanh thu âm. Không lọc bỏ booking cũ. Thiếu facts hoặc dữ liệu xung đột thì dừng toàn báo cáo.
- Vé và tỷ lệ lấp đầy theo ngày chiếu startAt, căn cứ trạng thái vé lúc Core đọc. Đếm VALID và CHECKED_IN, loại CANCELLED. Mẫu số là tổng sức chứa lịch sử của suất đã công bố. Không chia cho 0, thiếu sức chứa hay số bán vượt sức chứa thì tỷ lệ là null. Schema hiện tại có draft, on_sale, started, completed. Không có trạng thái hủy suất. Nếu TV3 bổ sung, phải thống nhất lại cách tính trước khi tích hợp.
- `daily` trả những ngày có suất hoặc biến động tiền. Ngày chỉ có doanh thu có sold bằng 0 và occupancyPercent bằng null. Phim và rạp sắp xếp theo ID, ngày tăng dần.

## Giới hạn và bước nghiệm thu còn lại

Caller phải cấp `limits` từ cấu hình tin cậy gồm maxDays, maxBookings, maxBatches và timeoutMs. Không có giá trị production mặc định. Các số trong test chỉ phục vụ fixture. Truy vấn lấy tối đa min(maxBookings, maxBatches × 100) + 1 dòng để phát hiện vượt giới hạn trước HTTP. Không trả một phần. Có giới hạn thời gian câu lệnh SQL và ngân sách chung cho đọc facts. Adapter phải truyền AbortSignal xuống HTTP, đồng thời tuân thủ timeout liên service. Cần cấu hình timeout lấy connection ở tầng pool khi tích hợp.

LIMIT chặn số reference đưa vào bộ nhớ và số lượt gọi Payment, không chặn tuyệt đối số dòng PostgreSQL phải quét hoặc sắp xếp. Lượng booking lịch sử vẫn có thể tăng dù chỉ xem một ngày. Trước khi mount API, TV1 và owner cần chốt ngưỡng theo bộ dữ liệu đại diện, đo EXPLAIN (ANALYZE, BUFFERS) cho hai truy vấn với admin và manager, so số dòng lọc, sort, buffer, độ trễ và số batch. Fixture hai cụm chỉ kiểm tra tính đúng. Không thêm index hoặc migration ở đây. M08 còn phải kiểm tra middleware thật, service token, ánh xạ lỗi đối soát sang 503 và công bố contract trước khi nối dashboard.
