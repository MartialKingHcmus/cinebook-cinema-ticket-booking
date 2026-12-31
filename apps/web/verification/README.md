# Kiểm thử runtime UI bằng Chrome CDP

Thư mục này chứa 17 kịch bản route-group và runner kiểm tra mức route-smoke qua Chrome CDP. Mã nguồn tại đây không được đóng gói vào bản build production và không giả lập xác thực.

## Xem kế hoạch kiểm thử (không cần Docker)

```powershell
node apps/web/verification/run-ui8-browser.mjs --plan
node --check apps/web/verification/run-ui8-browser.mjs
```

Runner giữ nguyên toàn bộ cơ chế bảo vệ Auth, session và phân quyền phía server trên mọi chế độ chạy (kể cả Vite `--mode qa`).

## Tệp cấu hình riêng tư (lưu ngoài Git)

Chuẩn bị một file JSON riêng chứa:

- `origin`: origin Web loopback; `backendHead`: SHA runtime tương ứng.
- `chromeExecutable`: đường dẫn cài đặt Chrome; `qaModeConfirmed: true` dùng cho bản build QA.
- `groups`: danh sách nhóm cần chạy trong 17 nhóm kịch bản.
- `candidateKind`: tùy chọn lọc kịch bản theo nhóm kiểm tra (ví dụ `"tv2-candidate"`).
- `accounts`: các tài khoản dùng cho kiểm thử (`customer`, `admin`, `manager`, `staff`) gồm `email` và `password`.
- `resources.showtimeId` và `resources.movieTitle`: suất chiếu đang mở bán và tên phim tương ứng trên môi trường thử nghiệm.
- `expectedHeadings` (tùy chọn): tiền tố tiêu đề kỳ vọng cho 17 nhóm kịch bản.

## Chạy kiểm thử

```powershell
$env:CINEBOOK_E2E_CONFIG = '<duong-dan-file-json-rieng-tu>'
$env:CINEBOOK_E2E_OUTPUT = '<thu-muc-luu-minh-chung-ngoai-git>'
node apps/web/verification/run-ui8-browser.mjs --run
```

## Phạm vi và giới hạn kết quả

- Mỗi vai trò đăng nhập qua biểu mẫu thật trên profile Chrome tạm mới. Runner chỉ ghi nhận có tồn tại header `Authorization` hay không (không ghi giá trị token, cookie, QR payload hoặc file cấu hình riêng tư).
- `ROUTE_SMOKE_PASS` xác nhận vào thẳng route thành công, đúng tiêu đề kỳ vọng, không tràn ngang cơ bản ở `1440px` và chuyển hướng đúng khi chưa đăng nhập/sai vai trò.
- Kết quả này chỉ ở mức route-smoke; kiểm thử end-to-end 5 luồng nghiệp vụ đầy đủ nằm trong `scripts/verification/playwright-mvp-e2e.mjs` và thư mục `e2e/`.
