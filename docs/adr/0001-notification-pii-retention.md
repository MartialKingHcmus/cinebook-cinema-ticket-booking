# ADR-0001: Chính sách Retention PII và Dọn dữ liệu cho Notification Service

- Status: Accepted
- Date: 2026-12-20
- Owner: TV5 – Huỳnh Vĩnh An
- Reviewers: TV1 – Võ Minh Khoa (DBA / Auth consumer), TV4 – Trương Lê Vũ Hoàng (Booking consumer)
- Source document: `docs/database/tv5-payment-notification-erd.md`, `docs/database/database-governance-and-security.md`, `docs/api-contracts/tv4-tv5-booking-payment-notification.md` (§4.4–4.5), review PR #11, [quyết định MVP](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880105838) và [chấp thuận kiến trúc của TV1](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880324450)

## Context

Migration N01–N03 của Notification Service đã được merge vào `develop` (PR #11, không được sửa migration đã merge):

- `notification_templates` (N01): phiên bản mẫu email bất biến, có FK `ON DELETE RESTRICT` từ `notification_messages`.
- `notification_messages` (N02): đã có ràng buộc `CHECK` bắt buộc `payload_ciphertext` và `payload_key_version` khác `NULL` đúng khi `status = 'QUEUED'`, đồng nghĩa payload mã hóa phải được xóa ngay khi chuyển sang `SENT` hoặc `FAILED`. Tuy nhiên `recipient_email` và `recipient_name` đang là `NOT NULL`, `sent_at` chỉ có giá trị khi `status = 'SENT'`, và chưa có cột lưu mốc kết thúc cho thư `FAILED` hay dấu đã che PII.
- `notification_attempts` (N03): lưu metadata các lần gửi SMTP (không chứa PII/token thô), FK `ON DELETE RESTRICT` về `notification_messages`.
- Theo `docs/database/database-governance-and-security.md` (§3), runtime `cb_notification_app` chỉ có quyền `RIU` trên `notification_messages` và `notification_attempts` (không có `DELETE`).
- Theo contract §4.4, `POST /internal/notifications/email` phải nhận ra yêu cầu gửi lại cùng `idempotency_key` dựa trên `payload_fingerprint` kể cả sau khi thư đã gửi xong (`202 QUEUED` khi khớp payload, `409 IDEMPOTENCY_CONFLICT` khi lệch payload), và `GET /internal/notifications/:id` trả 4 trường trạng thái không chứa PII (`notificationId`, `status`, `attemptCount`, `sentAt`).

## Problem

Trước khi dùng dữ liệu thật, cần chốt các quyết định kỹ thuật để dọn PII đúng hạn mà không phá vỡ khả năng chống gửi trùng và ma trận quyền DB:

1. Thời hạn lưu cho từng loại dữ liệu (`payload_ciphertext`, `recipient_email`/`recipient_name`, `notification_attempts`, `idempotency_key`/`payload_fingerprint`).
2. Mốc thời gian tính 7 ngày và 30 ngày cho cả `SENT` và `FAILED` (bao gồm trường hợp thư Auth hết hạn chuyển `FAILED` với 0 attempt).
3. Có thêm migration tiếp nối `N04` hay dùng cột hiện có.
4. Role PostgreSQL nào được phép chạy tác vụ che và xóa dữ liệu.
5. Cửa sổ chống replay sau khi xóa message, thời hạn hàng đợi và lịch dọn.

## Options

### Chính sách lưu MVP và mốc tính

| Dữ liệu / Bảng                                                                                                 | Ngưỡng đủ điều kiện        | Hành động dọn                                                | Mốc tính                                               |
| -------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| `payload_ciphertext`, `payload_key_version`                                                                    | 0 ngày (ngay khi terminal) | `SET NULL` trong cùng transaction chuyển `SENT`/`FAILED`     | Chuyển `SENT`/`FAILED` (đã enforce bằng `CHECK` ở N02) |
| `recipient_email`, `recipient_name`                                                                            | Đủ 7 ngày kể từ terminal   | Thay thế tại chỗ (`redacted+<id>@invalid.local`, `Redacted`) | `terminal_at <= now() - interval '7 days'`             |
| `notification_attempts` (metadata sạch, không PII/token)                                                       | Đủ 30 ngày kể từ terminal  | `DELETE` toàn bộ attempt thuộc message đủ hạn                | `terminal_at <= now() - interval '30 days'`            |
| `notification_messages` (`id`, `status`, `idempotency_key`, `payload_fingerprint`, `attempt_count`, `sent_at`) | Đủ 30 ngày kể từ terminal  | `DELETE` sau khi đã xóa `notification_attempts` tương ứng    | `terminal_at <= now() - interval '30 days'`            |
| `notification_templates`                                                                                       | Không xóa                  | Giữ lịch sử phiên bản (`ON DELETE RESTRICT`)                 | —                                                      |

Khi job che PII đã thay thế `recipient_email` và `recipient_name`, `idempotency_key` và `payload_fingerprint` vẫn còn đến khi message thực sự bị xóa. Trong thời gian bản ghi còn tồn tại, Core gửi lại có thể nhận ACK `202 QUEUED` với cùng `notificationId` hoặc `409 IDEMPOTENCY_CONFLICT` nếu payload khác. `GET /internal/notifications/:id` vẫn trả được trạng thái.

### Căn cứ cho mốc 7 và 30 ngày

Ngưỡng bảy ngày cho phép hỗ trợ tra soát khi khách báo chưa nhận được thư. Sau khi job che PII, nhóm hỗ trợ dùng trạng thái gửi và mã lỗi đã làm sạch. Mốc ba mươi ngày dành cho việc đối chiếu sự cố SMTP và nhận diện yêu cầu lặp sau khi đã che PII. TV4 đã xác nhận các mốc này phù hợp với Booking. TV1 đã chốt chính sách lưu MVP với các chỉnh sửa được nêu tại mục Decision.

### Bàn giao, gửi lại và đối soát phía Booking

Theo [xác nhận của TV4 trên PR #20](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505) và [contract §4.4–4.5](../api-contracts/tv4-tv5-booking-payment-notification.md), Core xử lý từng tình huống như sau.

- **Bàn giao lần đầu.** Core chỉ phát `BOOKING_TICKETS_QR` khi đơn `CONFIRMED`, với key `notify:booking-confirmed:<bookingId>`. Trước khi nhận `202 QUEUED`, Core có thể thử lại tối đa năm lần cho timeout, mất kết nối, `5xx` hoặc `429`, giữ cùng key và payload, tôn trọng `Retry-After`. Khi nhận ACK, Core ghi nhận bàn giao và dừng retry HTTP. TV5 chịu trách nhiệm thử lại SMTP đến khi gửi thành công hoặc thất bại cuối cùng.
- **Khách yêu cầu gửi lại.** Khi gọi `POST /api/v1/bookings/:bookingCode/resend-email` theo [Booking §2.8](../api-contracts/tv4-booking-api.md), Core kiểm quyền, hạn mức và trạng thái `CONFIRMED`, đọc lại tên, email và vé từ `core_db`. Mỗi lần gửi lại chủ động dùng key mới `notify:booking-resend:<bookingId>:<resendAttempt>`. Nếu mất phản hồi của lượt này, Core thử lại với chính key và payload của lượt đó.
- **Tra cứu sau khi dọn.** Sau khi Notification xóa bản ghi, `GET /internal/notifications/:id` trả `404 NOTIFICATION_NOT_FOUND`. TV4 chấp nhận hành vi này cho MVP vì Core lưu `bookings.notification_status` và `booking_events` độc lập. Core giữ trạng thái đơn và vé. Mã 404 riêng lẻ không chứng minh thư chưa được tiếp nhận và không kích hoạt tự động gửi lại.

### Idempotency và giới hạn replay của MVP

Cửa sổ idempotency của MVP kéo dài theo vòng đời của message, đủ điều kiện dọn khi đủ 30 ngày tính từ `terminal_at`. Trong transaction tiếp nhận, tra key sau xác thực và kiểm schema. Cùng key và payload trả lại ACK `202 QUEUED` với `notificationId` cũ và `requestId` của lần gọi hiện tại. Cùng key nhưng khác payload trả `409 IDEMPOTENCY_CONFLICT`, kể cả sau khi che PII. Việc tra lại yêu cầu đã nhận diễn ra trước kiểm hạn dành cho yêu cầu mới. Worker vẫn kiểm `expiresAt` trước khi gửi email Auth.

Enqueue và purge phải tuần tự hóa việc tra key, quyết định tạo message và xóa message tại ngưỡng ngày 30. Đề xuất dùng chung khóa transaction ổn định theo idempotency key tại Notification DB, lấy trước khóa dòng. Định danh khóa đồng nhất giữa enqueue và purge, độc lập với phiên bản fingerprint và không ghi raw key vào log. Enqueue đọc trạng thái dưới khóa trước khi trả ACK hoặc thử chèn. Purge kiểm lại tuổi và trạng thái terminal dưới khóa, xóa attempts trước message rồi commit. Khi enqueue lấy khóa trước, bản ghi còn đó để đối chiếu. Khi purge đã commit trước, yêu cầu được đánh giá theo guard của lượt mới. Giữ unique constraint cho key đang lưu, giới hạn thời gian chờ khóa và trả lỗi tạm thời nếu chưa thể đối chiếu.

Sau khi dọn, `GET /internal/notifications/:id` trả `404 NOTIFICATION_NOT_FOUND`. Core giữ trạng thái bàn giao, dừng retry sau ACK `202` và không tự resend khi nhận 404. Trước ACK, theo quyết định **GOV-D09 / M065-D09-01 đã được TV1 phê duyệt**:

- **Booking handoff deadline cố định:** `confirmed_at + 15 phút` (**không** tính từ lần gọi HTTP đầu và **không** reset theo retry). Lịch chờ retry: **`30 / 60 / 120 / 240 / 420` giây**, tối đa **5 lần retry** (**6 HTTP attempts** gồm lần gọi ban đầu); deadline luôn ưu tiên hơn số lần thử, không lên lịch hoặc gửi vượt deadline.
- **Auth handoff (`VERIFY_EMAIL`, `PASSWORD_RESET`):** bị chặn bởi `min(expiresAt, deadline gốc tác vụ)` ổn định (không gia hạn theo retry).
- **Xử lý `Retry-After` & Timeout (`M065-D09-01` / `M065-PAY-01`):** `valid` dùng `max(backoff, header delay)` (dừng nếu vượt deadline); `missing`/`invalid` dùng `backoff` hữu hạn; `unrepresentable` dừng retry ngay và chuyển đối soát (`FAILED`). Timeout mỗi HTTP attempt bị giới hạn bởi phần còn lại của lease / window / deadline.
- **Lost ACK & giới hạn replay:** Retry luôn giữ nguyên `Idempotency-Key` và payload snapshot bất biến; cùng key và payload chỉ trả `notificationId` cũ (`202 QUEUED`) khi bản ghi idempotency còn tồn tại, không tự replay tác vụ cũ sau khi bản ghi đã bị purge. Tác vụ đã kết thúc không phát lại key `booking-confirmed`.

MVP chấp nhận rủi ro replay muộn ngoài cửa sổ lưu. Ví dụ một tác vụ cũ được phát lại khi Booking vẫn `CONFIRMED` và caller có service token hợp lệ, Notification có thể nhận như lượt mới vì dấu đối chiếu đã bị xóa. Trạng thái Booking và TTL của JWT giúp giảm rủi ro, không loại bỏ mọi replay. Resend chủ động tiếp tục dùng snapshot hiện tại và key mới.

### Backlog hậu MVP

Chuyển phương án tombstone đến ngày 90 sang backlog hậu MVP theo [quyết định của TV1](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880105838). Chỉ mở lại nếu thời hạn 30 ngày không đủ trong vận hành. Khi đó cần ADR hoặc PR riêng để chốt thời hạn, ACK/409/404, thao tác ghi và xóa đồng thời, khả năng tra cứu sau xoay khóa, cũng như ERD, database inventory và ACL. Không đưa bảng, quyền hoặc runtime tombstone vào phạm vi MVP.

### Fingerprint và quản lý khóa

- Dùng HMAC-SHA-256 có phiên bản qua thư viện chuẩn, với khóa riêng lưu ngoài DB. `fingerprint_key_version` xác định khóa HMAC và độc lập với `payload_key_version` của ciphertext. `fingerprint_format_version` xác định cách chuẩn hóa, độc lập với khóa HMAC. Hai phiên bản fingerprint vẫn tồn tại đến khi dọn message, kể cả khi payload mã hóa đã được xóa.
- Chuẩn hóa xác định theo phiên bản đã ghi. Bao gồm recipient email/name, template và toàn bộ trường payload có ý nghĩa nghiệp vụ. Dùng thứ tự key ổn định, giữ thứ tự mảng, biểu diễn cùng dữ liệu thành cùng chuỗi UTF-8. Chỉ chuẩn hóa địa chỉ theo contract đã duyệt. Không đưa trường truy vết vào dữ liệu tính fingerprint. Fingerprint được ghi một lần khi enqueue và không tính lại từ các cột người nhận sau redaction.
- Khi xoay khóa hoặc đổi format, runtime đọc được phiên bản mới và phiên bản cũ trước khi chuyển phiên bản ghi. Replay tính lại dấu theo phiên bản đã lưu. Giữ khóa và bộ chuẩn hóa cũ đến khi không còn message tham chiếu. Không tự gán phiên bản cho các fingerprint legacy chưa xác minh. Nếu thiếu khóa hoặc format lịch sử cần đối chiếu, trả `503` an toàn và không enqueue mới.
- Không log đầu vào chuẩn hóa, fingerprint, PII, raw idempotency key, token, action URL hay QR.

### Schema N04

Chọn phương án A. Ưu tiên một migration `N04` trên baseline MVP sạch trước Notification Worker, giữ nguyên N01–N03. N04 dự kiến bổ sung bốn trường.

| Trường                       | Mục đích                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `terminal_at`                | Thời điểm chuyển lần đầu sang `SENT` hoặc `FAILED`.                                                |
| `pii_anonymized_at`          | Thời điểm thay thế tên và email người nhận. Tên cột không khẳng định dữ liệu đã ẩn danh tuyệt đối. |
| `fingerprint_key_version`    | Phiên bản khóa HMAC dùng khi ghi fingerprint.                                                      |
| `fingerprint_format_version` | Phiên bản quy tắc chuẩn hóa dùng khi ghi fingerprint.                                              |

- **Precondition và dữ liệu cũ.** Trước khi bật CHECK và bắt buộc metadata mới, kiểm kê dòng terminal thiếu mốc và dòng có fingerprint chưa xác minh. Baseline sạch dùng một migration. Nếu phát hiện bản ghi cũ chưa xác minh, precondition mặc định fail closed và dừng trước khi áp thay đổi schema. Chỉ migration nhiều giai đoạn hoặc trì hoãn CHECK khi có kế hoạch riêng do TV1 duyệt. Với `SENT`, dùng `sent_at` nếu đã xác minh. Với `FAILED`, dùng bằng chứng chuyển terminal đáng tin cậy. Không lấy `updated_at`, thời điểm chạy migration hoặc lỗi SMTP đơn lẻ làm mốc. TV5 kiểm kê và đối soát với TV1 trong **7 ngày từ khi phát hiện**. Giữ dòng chưa đủ bằng chứng ngoài job dọn và giải quyết theo kết quả đối soát. Nếu chưa có kế hoạch ngoại lệ đã duyệt thì precondition tiếp tục chặn migration. Không tự gán key version hay format version cho fingerprint cũ.
- **Bất biến trạng thái.** Lần chuyển từ `QUEUED` sang `SENT` hoặc `FAILED` ghi `terminal_at` và xóa `payload_ciphertext` cùng `payload_key_version` trong một transaction. Sau khi kết thúc, runtime không được ghi đè `terminal_at` hoặc đưa message về `QUEUED`. Sau khi xử lý dữ liệu cũ, `terminal_at` khác NULL đúng khi trạng thái là terminal. `pii_anonymized_at` chỉ được ghi với terminal có mốc hợp lệ. Gửi lại có chủ đích tạo message mới theo contract.
- **Thất bại cuối.** SMTP còn lượt và còn hạn giữ `QUEUED`. Lỗi vĩnh viễn, hết lượt hoặc hết hạn mới chuyển `FAILED`. Link Auth hết hạn trước lần gửi đầu có thể kết thúc với 0 attempt và `sent_at = NULL`. Ghi mốc từ lần chuyển trạng thái cuối.
- **Rollback.** Dừng enqueue, SMTP worker và retention phụ thuộc schema, chờ attempt đang chạy kết thúc hoặc đối soát. Quay về runtime tương thích trước khi rollback DDL theo thứ tự ngược. TV1 quyết định cách bảo toàn khả năng đối chiếu các fingerprint đang còn hạn trước khi bỏ metadata phiên bản. Rollback DDL không phục hồi dữ liệu đã che hoặc xóa. Restore theo quy trình cách ly bên dưới.

### Phương án quyền PostgreSQL

- **Phương án 1 cho MVP.** Login retention chỉ có quyền kết nối Notification DB và gọi các hàm dọn đã duyệt. Role `cb_notification_app` tiếp tục không có `DELETE`. Login retention không đọc PII, ghi/xóa bảng trực tiếp, truy cập Core DB/Payment DB hoặc sửa template.
- Nếu dùng hàm `SECURITY DEFINER`, owner là role riêng `NOLOGIN`, không có superuser, chỉ có quyền trên các đối tượng cần dọn. Job/runtime không được kế thừa hoặc `SET ROLE` sang owner. Dùng tên đầy đủ schema và `search_path` cố định chỉ gồm schema đáng tin cậy, đặt `pg_temp` cuối. Thu hồi `EXECUTE` của `PUBLIC` cùng transaction tạo hàm rồi chỉ cấp `EXECUTE` đúng chữ ký routine cho role được duyệt.
- DB tự tính cutoff và giới hạn batch. Caller không được truyền danh sách ID hay cutoff tùy ý. Hàm kiểm tra lại trạng thái, tuổi và mốc đã che trước khi ghi. Purge xóa attempts và message trong một transaction. Giữ nguyên phạm vi GOV.1. TV1 duyệt owner, role, ACL và quyền gọi ở GOV.4 hoặc PR chuyên trách. `DB-SEC-01` là điều kiện trước khi dùng dữ liệu thật.
- **Phương án 2.** Mở rộng quyền xóa của runtime. Rủi ro của phương án này là request xử lý email và tác vụ xóa dữ liệu cùng dùng quyền ghi rộng. TV1 ưu tiên phương án 1 để tách quyền.

### Vận hành và khôi phục dữ liệu

**Cấu hình vận hành đã chốt theo GOV-D09 (TV1 Final Approved; phối hợp runtime TV4/TV5 khi triển khai):**

| Thông số                                                    | Giá trị chính thức                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| Deadline retry HTTP của Core (Booking)                      | `confirmed_at + 15 phút` (không reset, không vượt deadline)     |
| Chặn hạn Auth handoff (`VERIFY_EMAIL` / `PASSWORD_RESET`)   | `min(expiresAt, deadline gốc tác vụ)` ổn định                   |
| Lịch chờ retry & giới hạn lượt phía Core                    | `30 / 60 / 120 / 240 / 420` giây; tối đa 5 retries (6 attempts) |
| Thời gian tối đa trong hàng đợi SMTP, tính từ lúc enqueue   | 24 giờ (bị chặn bởi `expiresAt` với Auth)                       |
| Số lượt thử gửi SMTP tối đa mỗi message                     | 5 attempts (gồm lần đầu)                                        |
| Ngưỡng retention Notification từ `terminal_at`              | Che PII sau 7 ngày; xóa attempts & message sau 30 ngày          |
| Tần suất chạy job retention                                 | Mỗi giờ                                                         |
| Mục tiêu độ trễ xử lý dữ liệu đã đủ điều kiện (backlog SLA) | Trong 24 giờ kể từ từng ngưỡng                                  |
| Thời hạn đối soát legacy `N04`                              | Trong 7 ngày từ khi phát hiện                                   |

- **Retention scheduler.** Chạy mỗi giờ với batch và thời gian xử lý hữu hạn. Ngưỡng 7 ngày để che PII và ngưỡng 30 ngày để dọn xác định thời điểm dòng terminal đủ điều kiện xử lý (giữ nguyên mốc 0 ngày xóa ciphertext ngay khi chuyển terminal). Độ trễ 24 giờ là SLA cảnh báo vận hành, không gia hạn chính sách retention. Nếu chậm, cảnh báo khi độ trễ vượt mục tiêu hoặc job lỗi liên tiếp; chỉ ghi trạng thái job, số dòng và tuổi backlog theo loại hành động.

- **Hàng đợi SMTP.** Tối đa 5 attempts SMTP (gồm lần đầu) cho một message trong tối đa 24 giờ từ khi enqueue. Với Auth, chặn ở mốc sớm hơn giữa hạn hàng đợi 24 giờ và `expiresAt`. SMTP gọi với timeout hữu hạn bị chặn theo lease/window còn lại. Worker kiểm hạn và lease của attempt khi claim, ghi kết quả theo attempt còn hiệu lực. Trường hợp SMTP đã nhận thư nhưng ACK bị mất có thể gửi lặp khi retry. Idempotency ở API giới hạn việc enqueue lặp. Kết quả SMTP vẫn cần được đối soát theo attempt. Watchdog kiểm tra `QUEUED` hết hạn và attempt có lease hết hạn, khóa dòng trước khi quyết định retry trong ngân sách hoặc ghi `FAILED` cuối cùng. Khi chuyển cuối, đặt `terminal_at`, dọn payload mã hóa và phiên bản khóa cùng transaction. Retention job chỉ dọn dòng terminal đủ điều kiện. Tuổi của dòng `QUEUED` dùng để phát hiện hàng đợi treo, không phải điều kiện purge.
- **Xóa trên runtime và bản sao.** Mốc 7/30 ngày áp dụng cho dữ liệu runtime trong Notification DB. Dữ liệu có thể còn trong backup, WAL và hệ thống nhận/gửi SMTP theo lịch lưu riêng. TV1 rà thời hạn lưu, quyền truy cập, mã hóa và quy trình xóa của từng hệ thống theo [quy tắc backup/restore](../database/database-governance-and-security.md).
- **Khôi phục có kiểm soát.** Restore vào DB cách ly với enqueue/SMTP worker tắt. Giữ mốc terminal và hạn lưu gốc. Xác minh phiên bản schema, ACL và các khóa fingerprint lịch sử. Đối chiếu dấu vết idempotency còn lưu với mốc khôi phục và dữ liệu sau snapshot nếu có, chạy lại các bước redact/purge và xử lý queue treo trước khi nối runtime. TV1 duyệt kết quả và cách xử lý dữ liệu chưa đủ bằng chứng. Không khôi phục thư đã hết hạn thành việc gửi mới.
- **Log.** Không ghi PII, raw key, digest, fingerprint, token, action URL, QR hoặc payload. Log kết quả bằng mã lỗi chuẩn hóa và số lượng.

## Decision

**Accepted.** TV1 chấp thuận thiết kế MVP trong [review cuối PR #20](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880324450). TV4 đã xác nhận luồng Booking trong [review consumer](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505).

- Xóa payload mã hóa và phiên bản khóa payload ngay trong transaction chuyển sang trạng thái cuối. Áp dụng ngưỡng 7 ngày để che PII và 30 ngày để xóa attempts trước message. Giữ lịch sử template và fingerprint còn hiệu lực theo vòng đời message. Tombstone 90 ngày thuộc backlog hậu MVP.
- Chọn N04 tiếp nối với bốn trường ở mục Schema N04. Kiểm tra precondition và dừng khi gặp dữ liệu cũ chưa xác minh. Dùng role retention riêng, giữ quyền runtime hiện tại. Kiểm tra DB-SEC-01 trước khi dùng dữ liệu thật.
- Các thông số vận hành và deadline/retry trong bảng `GOV-D09` đã được TV1 chốt ở mức chính sách quản trị; các PR triển khai runtime phía Core/Notification của TV4/TV5 giữ nguyên deadline `confirmed_at + 15 phút`, lịch `30/60/120/240/420s`, xử lý `unrepresentable` fail-closed và cơ chế lost-ACK/404 hậu-purge trước khi mở luồng S2S thật.

## Consequences

- **Giới hạn tra soát với vé đặt sớm.** Mốc 30 ngày tính từ khi thư chuyển sang `SENT` hoặc `FAILED`, độc lập với ngày chiếu. Ví dụ, nếu thư gửi thành công 45 ngày trước suất chiếu, lịch sử SMTP đủ điều kiện dọn khoảng 15 ngày trước buổi chiếu. Thời điểm thực tế phụ thuộc lượt cleanup. Lúc đó Core vẫn có trạng thái bàn giao và sự kiện booking, nhưng hỗ trợ viên không thể tra từng lần gửi qua `notification_attempts`. Khách còn đủ điều kiện có thể yêu cầu gửi lại bằng dữ liệu hiện tại của Core.
- **Database & Migration:** PR triển khai thêm `N04`, cập nhật ERD tổng, thiết kế Notification, database inventory và ACL matrix nếu thay đổi. Kiểm tra `up → down → up` trên PostgreSQL 17.
- **API contract.** PR triển khai đồng bộ contract và fixture với ACK 202 khi còn dữ liệu, 409 khi lệch payload, 503 khi thiếu metadata/khóa đối chiếu và GET 404 sau khi dọn. Phối hợp TV1/TV4 kiểm deadline retry của Core và đường resend chủ động.
- **Quyền DB.** TV1 duyệt thiết kế theo `DB-GOV-01` / `DB-SEC-01` trước khi triển khai. Runtime và retention job cùng tuân thủ lịch lưu và quy trình restore ở trên.

### Kế hoạch kiểm thử bằng dữ liệu giả

Chạy trên PostgreSQL 17 test DB trong PR triển khai.

1. **Bất biến terminal.** Chuyển `QUEUED → SENT/FAILED` phải ghi mốc và xóa ciphertext cùng phiên bản khóa payload trong một transaction. SMTP còn ngân sách vẫn giữ `QUEUED`. Auth hết hạn trước lượt đầu có thể kết thúc `FAILED` với 0 attempt. Runtime bị từ chối khi sửa mốc terminal hoặc hồi sinh dòng về `QUEUED`.
2. **Mốc che và dọn.** Thử trước, đúng và sau 7/30 ngày với đồng hồ DB cố định. Che tên/email và đặt `pii_anonymized_at` đúng một lần, giữ nguyên fingerprint/version. Khi job chạy từ ngưỡng ngày 30, xóa attempts rồi message. Không xóa template, dòng `QUEUED` hoặc dòng chưa đủ hạn. Kiểm hai job retention chạy đồng thời và rollback khi xóa attempts hoặc message thất bại.
3. **Replay, fingerprint và xoay khóa.** Cùng key/payload trả cùng ACK dù đã che PII. Đổi tên, email hoặc dữ liệu nghiệp vụ phải trả 409. Kiểm replay qua khóa HMAC cũ và format cũ sau khi xoay vòng. Thiếu khóa hoặc bộ chuẩn hóa lịch sử phải trả 503 và không enqueue. Chạy replay đồng thời với purge sát mốc 30 ngày để xác minh kết quả theo thứ tự commit. Sau khi dọn, ghi nhận giới hạn nhận diện key cũ theo đúng guard hiện hành.
4. **Migration và dữ liệu cũ.** Chạy `up → down → up`. Kiểm baseline sạch chạy qua precondition và dòng legacy chưa xác minh khiến migration dừng trước khi áp thay đổi schema. Kiểm nhánh nhiều giai đoạn với kế hoạch đã được TV1 duyệt trước khi bật CHECK và version bắt buộc. Thử dòng quá hạn đối soát 7 ngày, fingerprint chưa xác minh và trình tự dừng worker khi rollback.
5. **Quyền âm tính hiệu dụng.** Kiểm runtime không có DELETE, job gọi được đúng hàm đã cấp nhưng không đọc PII, ghi/xóa bảng trực tiếp, truyền cutoff/ID tùy ý hoặc `SET ROLE` sang owner. Kiểm PUBLIC không gọi được hàm, job không truy cập Core DB/Payment DB hoặc ghi template. Rà quyền của role kế thừa và đúng chữ ký của routine.
6. **Vận hành.** Thử deadline retry trước/sau ACK, `Retry-After` vượt deadline, lease hết hạn, `QUEUED` bị treo và cleanup trễ. Xác minh worker ghi kết quả theo attempt hiện hành, scheduler cảnh báo khi quá độ trễ mục tiêu, và purge không đụng `QUEUED`. Kiểm tra log vắng fingerprint, PII, token, action URL và QR.
7. **Restore và vé đặt sớm.** Restore cách ly snapshot có thư hết hạn, đối chiếu mốc lưu, phiên bản khóa và bằng chứng gửi được phê duyệt trước khi bật worker. Mô phỏng vé đặt trước 45 ngày. Sau khi job dọn bản ghi đã đủ 30 ngày, GET ID cũ trả 404, booking/vé còn nguyên, Core không tự gửi lại. Resend hợp lệ đọc dữ liệu hiện tại của Core với key mới. Từ chối nếu đơn đã hủy.
