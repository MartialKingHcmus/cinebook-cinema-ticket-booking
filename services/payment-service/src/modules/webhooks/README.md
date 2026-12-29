# Giao webhook thanh toán

Worker gửi `POST /internal/payment-events` đến Core. Đây là lời gọi đi từ Payment. Module không đăng ký endpoint công khai.

## Một lượt xử lý

1. Runtime gọi `createWebhookWorker({ db, s2s, schedule })` để nhận hàm thực hiện một lượt. Runtime quản lý vòng lặp và đóng pool. Cấu hình S2S gồm `coreServiceUrl`, `paymentWebhookSecret` và `timeoutMs` từ 500 đến 5.000 ms.
2. `claimDelivery` lấy một dòng `PENDING` đến hạn trong `webhook_deliveries` theo `next_retry_at` bằng `FOR UPDATE SKIP LOCKED`. Dùng đồng hồ PostgreSQL, tăng số lần thử và đặt thời hạn giữ việc. Đọc payload từ `payment_events`. Không giữ transaction qua HTTP.
3. Worker ký HMAC và gửi raw body. Giữ nguyên `eventId` khi retry để Core chống xử lý trùng. Phản hồi 200 đưa công việc sang `DELIVERED`.
4. Lỗi timeout, 429, 500, 503 hoặc 401 với `STALE_TIMESTAMP` có thể thử lại trong ngân sách. `delivery.js` xét backoff, `Retry-After` và hạn cuối. Khi hết lượt, quá hạn hoặc gặp lỗi vĩnh viễn, công việc chuyển `FAILED`.
5. `finishDelivery` kiểm tra số lần thử và thời hạn giữ trước khi ghi. Kết quả đến muộn từ worker đã mất quyền xử lý không ghi đè lượt mới.

Khi chẩn đoán, đối chiếu `X-Request-Id`, trạng thái, `attempt_count`, `next_retry_at` và `last_error_code`. Không chép chữ ký, secret hoặc raw payload vào báo cáo.

## Kiểm thử

Chuẩn bị DB theo [Payment Service](../../../README.md). Từ gốc repo chạy `npm test -w @cinebook/payment-service -- tests/delivery.test.js tests/worker.test.js tests/runtime.test.js tests/concurrency.test.js`. Kiểm tra nhận việc đồng thời, hết hạn, timeout, retry và phản hồi đến muộn. Dùng [quy tắc thanh toán](../payments/README.md) khi đối chiếu event và giao dịch.
