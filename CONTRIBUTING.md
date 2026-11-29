# Đóng góp cho Cinebook

1. Đọc `AGENTS.md`, docs/00, 06, 08, 09, 10 và file phân công của owner. Chọn task trong `docs/implementation-backlog.md`; xác nhận contract nếu phụ thuộc module khác.
2. Tạo branch từ `develop` theo `<type>/<owner>-<module>-<short-description>`; type dùng `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `release`, `hotfix`. `main` giữ bản ổn định; `develop` tích hợp. Không force push branch chung.
3. Giữ code trong module mình. Mỗi service: routes → controller HTTP → service nghiệp vụ → repository Knex, schema Zod. Không truy vấn DB trong controller; không FK/đọc DB xuyên service. Front-end: feature export public entry; TV1 ghép route/app shell. State server dùng TanStack Query; filter chia sẻ dùng URL; draft booking dùng Context + `useReducer`; state tương tác riêng dùng local state.
4. Với API/schema/enum/status/shared UI: provider cập nhật Zod, OpenAPI, mock success/error, test và consumer cùng PR/chuỗi PR; owner liên quan review. Migration mới có up/down; migration đã merge bất biến.
5. Chạy `npm run lint`, `npm run format:check`, `npm run test`, `npm run build`, `npm run openapi:check` và kiểm tra Compose nếu thay đổi tích hợp. Không đưa secret/PII thật vào Git, ảnh, log hoặc issue.
6. Commit `<type>(<scope>): <short-description>`; PR `[TVx][MODULE] Description`. Điền mục tiêu, yêu cầu docs/10, ảnh UI phù hợp, test thực chạy, migration/contract, tác động consumer và checklist. Tối thiểu một reviewer khác tác giả; file chung cần TV1 và owner liên quan. CI đỏ thì sửa trước khi merge.

Với vấn đề quyết định mới, mở Architecture Decision issue và ADR Pending theo `docs/adr/0000-template.md`; không thay đổi quyết định docs/09 bằng một đoạn code riêng lẻ.
