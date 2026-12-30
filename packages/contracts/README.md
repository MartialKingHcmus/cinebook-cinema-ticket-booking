# `@cinebook/contracts`

Gói mã nguồn dùng chung giữa các dịch vụ Node.js và ứng dụng Web của Cinebook. Gói này chỉ chứa **hạ tầng envelope, validation, tiện ích S2S, SSR thuần và schema dùng chung đã được owner duyệt** — không đặt DTO riêng lẻ của từng module khi chưa qua review chéo.

## Danh sách module (`src/`)

| Tệp                       | Chức năng chính                                                                                                                                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.js`            | Đăng ký `extendZodWithOpenApi`, export schema envelope chuẩn (`healthResponseSchema`, `readyResponseSchema`, `errorResponseSchema`, `validationErrorResponseSchema`, `createSuccessResponseSchema`, `createPaginatedResponseSchema`, `paginationMetaSchema`) và re-export `refund-review.js`. |
| `src/http-responses.js`   | Helper trả JSON chuẩn `{ data, meta: { requestId, ... } }` cho cả phản hồi đơn và phân trang.                                                                                                                                                                                                 |
| `src/http-errors.js`      | Lớp `AppError` và chuẩn ánh xạ lỗi HTTP `{ error: { code, message, details?, requestId } }`.                                                                                                                                                                                                  |
| `src/http-validation.js`  | Helper kiểm chứng request bằng Zod và chuẩn hóa mảng `details` (`{ path, issue }`).                                                                                                                                                                                                           |
| `src/request-context.js`  | Middleware khởi tạo và lan truyền `X-Request-Id` xuyên suốt các service.                                                                                                                                                                                                                      |
| `src/lifecycle.js`        | Tiện ích quản lý vòng đời khởi động / graceful shutdown cho dịch vụ HTTP.                                                                                                                                                                                                                     |
| `src/s2s-client.js`       | Client gọi nội bộ giữa các dịch vụ (API key, HMAC webhook, Ed25519 service JWT, timeout).                                                                                                                                                                                                     |
| `src/movie-share-html.js` | Renderer ESM thuần tạo HTML **SSR** cho trang chia sẻ phim `/share/movies/:movieId` (escape HTML chống XSS, Open Graph, canonical URL).                                                                                                                                                       |
| `src/refund-review.js`    | Schema và hằng số dùng chung cho luồng đối soát hoàn tiền thủ công ([ADR-0005](../../docs/adr/0005-manual-refund.md)).                                                                                                                                                                        |

## Quy ước thay đổi

- Khi sửa contract hoặc schema dùng chung, cập nhật đồng thời provider, consumer, OpenAPI và test trong cùng một PR.
- Có ít nhất TV1 và owner liên quan review trước khi merge (xem [docs/06](../../docs/06_QUY_TAC_CHUNG_NHOM_GIT_API_DATABASE.md)).
