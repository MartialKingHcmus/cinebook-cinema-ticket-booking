# API contracts cần owner hoàn thiện

OpenAPI nền hiện chỉ mô tả `/health` và `/ready` của ba service. Các endpoint nghiệp vụ, DTO, enum/status, quyền, lỗi, timeout và mock success/error chưa được chốt. Provider viết Zod schema/OpenAPI và ví dụ JSON; consumer review trước khi tích hợp. Xem [giai đoạn 1](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [quy tắc API](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). Không suy ra field từ mock UI.

## Gói contract để review

- [API contract TV3](tv3-api-contract.md): Draft `0.1.0-draft`, 21 operation cho phim/thể loại/suất/tìm kiếm; quyền, request/response, mã lỗi, ví dụ và P-01–P-10 cần owner/consumer review.
- OpenAPI 3.1 TV3 Draft tại `docs/api-contracts/tv3-openapi.draft.json`: đặc tả review độc lập, chưa được mount vào Core hoặc sinh từ Zod runtime; sau approval triển khai schema và sinh OpenAPI theo pipeline chung.
- JSON examples TV3 tại `docs/api-contracts/examples/tv3-examples.json`: success/error từng operation, scenario độc lập với clock cố định; không phải dữ liệu thật hoặc kết quả test API đã chạy.

TV1/TV2/TV4 review phần tích hợp TV3; TV5 xác nhận điểm giao reports/EXT khi liên quan. Chưa có approval được ghi nhận; gói Draft không thay thế điều kiện duyệt contract trước code tích hợp.
