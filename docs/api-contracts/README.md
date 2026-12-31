# API contracts cần owner hoàn thiện

OpenAPI nền hiện chỉ mô tả `/health` và `/ready` của ba service. Các endpoint nghiệp vụ, DTO, enum/status, quyền, lỗi, timeout và mock success/error chưa được chốt. Provider viết Zod schema/OpenAPI và ví dụ JSON; consumer review trước khi tích hợp. Xem [giai đoạn 1](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [quy tắc API](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). Không suy ra field từ mock UI.

## Gói contract để review

- [VNPAY Sandbox TV5](tv5-vnpay-sandbox.md) và [ví dụ JSON](examples/tv5-vnpay-sandbox.json). Contract chọn provider và IPN, chờ TV1 và TV4 review.

- [TV1 Auth/User/RBAC contract](tv1-auth-api.md), [OpenAPI Draft](tv1-openapi.draft.json), [mock success/error](examples/tv1-examples.json): 18 operation, gồm đề xuất khôi phục phiên trình duyệt, middleware interface, cookie/refresh/role/cluster scope; **Proposed**, chưa có Auth runtime. TV1 chọn self-register → verify → admin gán role/cluster cho nhân sự; TV5 còn review email.
- [Endpoint registry và permission matrix](endpoint-registry.md): 87 dòng phương thức/path TV1–TV5 (gồm một route demo-only đang BLOCKED), role theo từng route, credential/service boundary, owner/consumer và trạng thái review. Các DTO TV4/TV5 còn chờ duyệt.
- [TV2 contract](tv2-api-contract.md), [OpenAPI Draft](tv2-openapi.draft.json), [mock](examples/tv2-examples.json): rạp, phòng, ghế, giá, combo; TV1/TV3/TV4/TV5 review điểm giao.
- [TV4 booking](tv4-booking-api.md) và [TV4–TV5 payment/notification](tv4-tv5-booking-payment-notification.md): Draft Markdown và ví dụ. [OpenAPI bổ sung](tv4-tv5-openapi.draft.json) mô tả M02/M04, [fixture review](examples/merge-readiness-examples.json) bao phủ M02–M04. Owner sinh OpenAPI từ Zod khi có runtime.

- [API contract TV3](tv3-api-contract.md): Draft `0.1.0-draft`, 21 operation cho phim/thể loại/suất/tìm kiếm; quyền, request/response, mã lỗi, ví dụ và P-01–P-10 cần owner/consumer review.
- OpenAPI 3.1 TV3 Draft tại `docs/api-contracts/tv3-openapi.draft.json`: đặc tả review độc lập, chưa được mount vào Core hoặc sinh từ Zod runtime; sau approval triển khai schema và sinh OpenAPI theo pipeline chung.
- JSON examples TV3 tại `docs/api-contracts/examples/tv3-examples.json`: success/error từng operation, scenario độc lập với clock cố định; không phải dữ liệu thật hoặc kết quả test API đã chạy.

TV1/TV2/TV4 review phần tích hợp TV3; TV5 xác nhận điểm giao reports/EXT khi liên quan. Chưa có approval được ghi nhận; gói Draft không thay thế điều kiện duyệt contract trước code tích hợp.
