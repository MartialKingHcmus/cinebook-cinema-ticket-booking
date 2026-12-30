# Kiểm thử runtime UI.8 bằng Chrome CDP

Thư mục này chứa 17 kịch bản route-group và runner **chỉ kiểm tra mức route-smoke** qua Chrome CDP. Mã nguồn tại đây không được import vào bản production, không giả lập Auth và không thay thế contract phía Backend.

## Chuẩn bị nhẹ (không cần Docker)

```powershell
node apps/web/verification/run-ui8-browser.mjs --plan
node --check apps/web/verification/run-ui8-browser.mjs
```

Toàn bộ 17 nhóm readiness đã được Tech Lead chấp thuận tại mốc `240647ceb8168efaf4abe44064d6775727f7e990`. Runner vẫn từ chối các nhóm đang `locked` và giữ nguyên toàn bộ cơ chế bảo vệ Auth, session và phân quyền phía server (kể cả khi chạy Vite `--mode qa`).

## Tệp cấu hình riêng tư (lưu ngoài Git)

Chuẩn bị một file JSON bàn giao riêng chứa:

- `origin`: origin Web loopback; `backendHead`: SHA runtime chính xác.
- `chromeExecutable`: đường dẫn cài đặt Chrome; `qaModeConfirmed: true` chỉ dùng cho bản build QA.
- `groups`: tập con được phép chạy trong 17 nhóm kịch bản.
- `candidateKind: "tv2-candidate"` khi cần chọn 4 kịch bản TV2 trên bản QA có PR #71.
- `accounts`: các tài khoản dùng một lần (`customer`, `admin`, `manager`, `staff`) gồm `email` và `password` lấy từ bàn giao Backend.
- `resources.showtimeId` và `resources.movieTitle`: suất chiếu đã mở bán và tên phim tương ứng trên runtime thử nghiệm.
- `expectedHeadings` (tùy chọn): tiền tố tiêu đề kỳ vọng cho 17 nhóm đã có sẵn trong mã nguồn.

## Chạy kiểm thử sau khi được cấp quyền

```powershell
$env:CINEBOOK_HEAVY_WINDOW = 'agent-b'
$env:CINEBOOK_E2E_CONFIG = '<duong-dan-file-json-rieng-tu>'
$env:CINEBOOK_E2E_OUTPUT = '<thu-muc-luu-minh-chung-ngoai-git>'
node apps/web/verification/run-ui8-browser.mjs --run
```

## Phạm vi và giới hạn kết quả

- Mỗi vai trò đăng nhập qua biểu mẫu thật trên profile Chrome tạm mới. Runner chỉ ghi nhận có tồn tại header `Authorization` hay không (không ghi giá trị token, cookie, QR payload hoặc file cấu hình riêng tư).
- `ROUTE_SMOKE_PASS` chỉ xác nhận vào thẳng route thành công, đúng tiêu đề kỳ vọng, không tràn ngang cơ bản ở `1440px` và chuyển hướng đúng khi chưa đăng nhập/sai vai trò.
- Kết quả này **không thay thế** E2E luồng nghiệp vụ đầy đủ, kiểm thử phân quyền cụm (`clusterScopeAuthorization`), kiểm thử responsive mobile, bàn phím, sáng/tối, phóng to chữ hay thanh toán qua Core proxy.
- Mọi minh chứng phải ghi rõ SHA Frontend, SHA Backend, môi trường, câu lệnh và thời điểm chạy.
