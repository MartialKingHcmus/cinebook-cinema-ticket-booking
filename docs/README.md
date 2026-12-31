# Tài liệu dự án Cinebook

Mục lục tài liệu kỹ thuật và đặc tả của hệ thống đặt vé xem phim **Cinebook**.

## Thành viên và phân công

| Mã  | Thành viên         | Phần đảm nhận                                                           |
| --- | ------------------ | ----------------------------------------------------------------------- |
| TV1 | Võ Minh Khoa       | Trưởng nhóm; Core foundation, Auth, User, RBAC, Google OIDC, tích hợp   |
| TV2 | Bùi Nhật Bảo       | Cụm rạp, Rạp, Phòng, Sơ đồ ghế vật lý, Bảng giá, Combo                  |
| TV3 | Lê Hoàng Nam       | Phim, Thể loại, Suất chiếu, Tìm kiếm & lọc                              |
| TV4 | Trương Lê Vũ Hoàng | Giữ ghế, Đặt vé, Vé điện tử QR, Tra cứu, Hủy vé, Soát vé                |
| TV5 | Huỳnh Vĩnh An      | Payment Service, Notification Service, Báo cáo, VNPAY Sandbox & hoàn tiền |

| Tài liệu                                                                               | Nội dung                                                                                           |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [00_YEU_CAU_DO_AN_GOC_DAY_DU.md](00_YEU_CAU_DO_AN_GOC_DAY_DU.md)                       | Yêu cầu gốc của đồ án: mục tiêu, vai trò, luồng nghiệp vụ, công nghệ, bảo mật, kiểm thử và rubric |
| [01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md](01_THANH_VIEN_1_ARCHITECTURE_AUTH_USER.md) | Phân công TV1: nền tảng Core Service, Authentication, Authorization, User Management               |
| [02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md](02_THANH_VIEN_2_CINEMA_ROOM_SEAT_PRICING.md) | Phân công TV2: cụm rạp, rạp, phòng, sơ đồ ghế vật lý, bảng giá, combo                           |
| [03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md](03_THANH_VIEN_3_MOVIE_GENRE_SHOWTIME.md)     | Phân công TV3: phim, thể loại, suất chiếu, tìm kiếm, autocomplete và lọc                           |
| [04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md](04_THANH_VIEN_4_BOOKING_SEAT_RESERVATION_TICKET.md) | Phân công TV4: trạng thái ghế theo suất, giữ ghế, booking, vé QR, tra cứu, hủy, check-in |
| [05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md](05_THANH_VIEN_5_PAYMENT_NOTIFICATION_REPORTS.md) | Phân công TV5: Payment Service, Notification Service, báo cáo và tích hợp                  |
| [07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md](07_DANH_GIA_PHAN_CONG_VA_DO_PHU_YEU_CAU.md) | Đối chiếu yêu cầu với owner và phạm vi bao phủ                                                   |
| [10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md](10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md) | Ma trận yêu cầu, minh chứng và câu hỏi bảo vệ                                              |

## Kiến trúc, quyết định kỹ thuật và ADR

| Tài liệu                                                               | Nội dung                                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md](09_QUYET_DINH_KY_THUAT_GIAI_DOAN_1.md) | Các quyết định kỹ thuật nền cho ID, API, scope, booking/payment, UI và CI                  |
| [adr/README.md](adr/README.md)                                         | Mục lục các Architecture Decision Records (`ADR-0001`–`ADR-0005`)                                  |
| [architecture/tv1-readiness.md](architecture/tv1-readiness.md)         | Kiến trúc tích hợp Core, bảo mật nền và đặc tả thiết kế TV1                                        |

## Hợp đồng API và cơ sở dữ liệu

| Tài liệu                                                                               | Nội dung                                                                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [api-contracts/README.md](api-contracts/README.md)                                     | Tổng mục hợp đồng API, đặc tả OpenAPI tham chiếu và ví dụ JSON                             |
| [api-contracts/endpoint-registry.md](api-contracts/endpoint-registry.md)               | Danh mục endpoint và ma trận quyền TV1–TV5                                                 |
| [api-contracts/tv1-auth-api.md](api-contracts/tv1-auth-api.md)                         | Hợp đồng Auth, User, RBAC và Google OIDC (`/auth/google/*`)                                |
| [api-contracts/tv2-api-contract.md](api-contracts/tv2-api-contract.md)                 | Hợp đồng cụm rạp, rạp, phòng, sơ đồ ghế, quy tắc giá và combo                              |
| [api-contracts/tv3-api-contract.md](api-contracts/tv3-api-contract.md)                 | Hợp đồng phim, thể loại, suất chiếu và tìm kiếm                                            |
| [api-contracts/tv4-booking-api.md](api-contracts/tv4-booking-api.md)                   | Hợp đồng giữ ghế, đặt vé, vé QR và soát vé                                                 |
| [api-contracts/tv4-tv5-booking-payment-notification.md](api-contracts/tv4-tv5-booking-payment-notification.md) | Hợp đồng phối hợp Booking, Payment, Notification và Reports                     |
| [database/README.md](database/README.md)                                               | Hướng dẫn thiết kế, migration, seed và kiểm thử 3 cơ sở dữ liệu PostgreSQL 17              |
| [database/system-erd-and-order.md](database/system-erd-and-order.md)                 | ERD tổng thể ba database, khóa ngoại và thứ tự migration/seed                              |
| [database/database-governance-and-security.md](database/database-governance-and-security.md) | Ma trận quyền bảng, role PostgreSQL, phân tách credential và kiểm thử `GOV.1`/`GOV.2` |

## Thiết kế giao diện

| Tài liệu                                                               | Nội dung                                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md) | Nguyên tắc frontend, phân lớp state, routing và accessibility                              |
| [UI_CONTEXT_V2_PROPOSED.md](UI_CONTEXT_V2_PROPOSED.md)                 | Nghiên cứu giao diện, design tokens và bảng tương phản WCAG AA                                     |
| [ui7b-shared-ui-handoff.md](ui7b-shared-ui-handoff.md)                 | Đặc tả API của các component UI dùng chung trong `apps/web/src/components/`                        |

## Triển khai và kiểm chứng

| Tài liệu                                                               | Nội dung                                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [deploy/cloud-cd-runbook.md](deploy/cloud-cd-runbook.md)               | Kiến trúc triển khai Cloud (Cloudflare Worker + Render + Neon PostgreSQL 17) và biến môi trường    |
| [reports/testing-security-lighthouse-evidence.md](reports/testing-security-lighthouse-evidence.md) | Báo cáo Lighthouse, kiểm tra bảo mật, quét bí mật và độ bao phủ kiểm thử               |
| [testing/vnpay-sandbox-local.md](testing/vnpay-sandbox-local.md)       | Hướng dẫn cấu hình và kiểm thử VNPAY Sandbox trên máy local                                        |
