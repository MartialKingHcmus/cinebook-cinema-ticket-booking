# Hướng dẫn cho agent/AI trong dự án Cinebook

Áp dụng cho toàn bộ repository. Trước khi sửa code, đọc `docs/README.md`, `docs/00_YEU_CAU_DO_AN_GOC_DAY_DU.md`, `docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`, `docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md`, `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`, `docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md` và file phân công của module liên quan. Tài liệu yêu cầu gốc là nguồn yêu cầu; file `09` là quyết định kỹ thuật đã chốt, các endpoint/DTO cụ thể còn phải theo API contract được owner duyệt. Không sửa tài liệu gốc chỉ để hợp thức hóa code.

## Quy tắc làm việc

1. Xác định owner theo bảng trong `docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md`. Chỉ sửa phạm vi task và module được giao. Với file dùng chung hoặc module của người khác, chuẩn bị thay đổi nhỏ, nêu tác động và yêu cầu owner review trước khi merge. Không tự viết lại cấu trúc hoặc định dạng hàng loạt file ngoài task.
2. Đọc code hiện có, contract, schema và test trước khi tạo file. Giữ convention đang dùng; không tạo bản sao của component, hook, API client, enum, kiểu dữ liệu hoặc middleware đã có. Dependency/lockfile, route root, `app.js`, Compose hoặc CI là file chung: thay đổi qua PR có TV1 và owner liên quan review. Migration đã merge không được sửa.
3. Khi cần đổi API, database, trạng thái nghiệp vụ, route hoặc shared UI: cập nhật contract/OpenAPI và các consumer liên quan trong cùng PR; báo owner liên quan. Không suy ra response field, permission hay schema từ mock. Nếu quyết định còn mở, ghi rõ giả định/ADR trước khi triển khai phần phụ thuộc.
4. Front-end theo `docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md`: dùng design token, shared component, React Router Data Router, TanStack Query cho server state, URL cho filter có thể chia sẻ, Context + `useReducer` cho state nhiều component cần phối hợp, local state cho tương tác riêng. Không lưu access token trong persistent storage.
5. Mỗi API được bảo vệ phải xác minh auth, role, phạm vi rạp và quyền sở hữu ở server. Dữ liệu nhập kiểm tra bằng Zod; truy vấn tham số hóa; giá và trạng thái ghế do server quyết định. Không commit secret hoặc dữ liệu cá nhân thật.
6. Chạy lint, build và test phù hợp với phần đã sửa; cập nhật OpenAPI/README/test khi đổi hành vi. Báo cáo chính xác lệnh đã chạy, kết quả và việc chưa kiểm chứng. Không tuyên bố đã hoàn thành khi chỉ mới có tài liệu, mock hoặc UI.
7. Không chạy lệnh xóa/reset dữ liệu, force push, sửa lịch sử nhánh dùng chung, triển khai hoặc ghi vào dịch vụ ngoài nếu task không cho phép. Không đè thay đổi chưa commit của người khác.

Nếu repo hiện chỉ có tài liệu, không tự tạo skeleton hoặc code khi task chỉ yêu cầu rà soát tài liệu. Những đầu ra Giai đoạn 1 chưa hoàn thành được liệt kê ở `docs/09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md`; quyết định nền ở file đó đã có hiệu lực, không tự chọn lại.
