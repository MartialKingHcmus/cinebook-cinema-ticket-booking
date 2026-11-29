# API contracts cần owner hoàn thiện

OpenAPI nền hiện chỉ mô tả `/health` và `/ready` của ba service. Các endpoint nghiệp vụ, DTO, enum/status, quyền, lỗi, timeout và mock success/error chưa được chốt. Provider viết Zod schema/OpenAPI và ví dụ JSON; consumer review trước khi tích hợp. Xem [giai đoạn 1](../09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) và [quy tắc API](../06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md). Không suy ra field từ mock UI.
