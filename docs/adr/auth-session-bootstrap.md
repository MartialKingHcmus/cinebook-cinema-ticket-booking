# Khôi phục phiên trình duyệt khi mở ứng dụng

- Trạng thái đề xuất, chờ TV1 review
- Tham chiếu PR #152 và hợp đồng Auth của Cinebook

SPA cần phân biệt lượt truy cập khách với lượt khôi phục phiên đăng nhập. Điểm xuất phát là API refresh trả 401 khi thiếu cookie và token chỉ được giữ trong bộ nhớ.

Đề xuất dùng POST /api/v1/auth/session cho lần mở ứng dụng hoặc khôi phục sau chuyển hướng. Khi thiếu cookie refresh, endpoint trả 204 Cache-Control no-store. Khi có cookie, dùng cùng logic kiểm tra Origin, chống cookie trùng, giới hạn request và xoay vòng với /auth/refresh. Cookie sai hoặc đã bị thu hồi vẫn đi qua xử lý lỗi hiện có. Refresh định kỳ và phục hồi sau 401 tiếp tục dùng /auth/refresh. Triển khai Core có endpoint trước khi phát hành Web gọi endpoint này.
