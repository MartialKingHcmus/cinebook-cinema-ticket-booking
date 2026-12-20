# ADR-0001: Chính sách Retention PII và Dọn dữ liệu cho Notification Service

- Status: Pending
- Date: 2026-12-20
- Owner: TV5 – Huỳnh Vĩnh An
- Reviewers: TV1 – Võ Minh Khoa (DBA / Auth consumer), TV4 – Trương Lê Vũ Hoàng (Booking consumer)
- Source document: `docs/database/tv5-payment-notification-erd.md`, `docs/database/database-governance-and-security.md`, `docs/api-contracts/tv4-tv5-booking-payment-notification.md` (§4.4–4.5), review PR #11 và [TV1 Final Architecture Review](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880028978)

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

### Đề xuất chính sách thời hạn lưu và mốc tính

| Dữ liệu / Bảng                                                                                                 | Thời hạn lưu                         | Hành động dọn                                                  | Mốc tính                                               |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------ |
| `payload_ciphertext`, `payload_key_version`                                                                    | 0 ngày (ngay khi terminal)           | `SET NULL` trong cùng transaction chuyển `SENT`/`FAILED`       | Chuyển `SENT`/`FAILED` (đã enforce bằng `CHECK` ở N02) |
| `recipient_email`, `recipient_name`                                                                            | 7 ngày kể từ terminal                | Thay thế tại chỗ (`redacted+<id>@invalid.local`, `Redacted`)   | `terminal_at <= now() - interval '7 days'`             |
| `notification_attempts` (metadata sạch, không PII/token)                                                       | Tối đa 30 ngày kể từ terminal        | `DELETE` toàn bộ attempt thuộc message đủ hạn                  | `terminal_at <= now() - interval '30 days'`            |
| `notification_messages` (`id`, `status`, `idempotency_key`, `payload_fingerprint`, `attempt_count`, `sent_at`) | 30 ngày kể từ terminal               | `DELETE` sau khi đã xóa `notification_attempts` tương ứng      | `terminal_at <= now() - interval '30 days'`            |
| `notification_templates`                                                                                       | Không xóa                            | Giữ lịch sử phiên bản (`ON DELETE RESTRICT`)                   | —                                                      |
| Idempotency tombstone                                                                                          | Đến ngày 90 kể từ terminal (Pending) | Giữ metadata tối thiểu sau khi purge, hết hiệu lực khi tới hạn | `expires_at = terminal_at + interval '90 days'`        |

Từ khi che PII ở mốc 7 ngày đến trước khi xóa ở mốc 30 ngày, `recipient_email`/`recipient_name` đã được thay thế nhưng `idempotency_key` và `payload_fingerprint` vẫn còn, nên Core gửi lại trong cửa sổ 30 ngày vẫn nhận đúng `202 QUEUED` (cùng `notificationId`) hoặc `409 IDEMPOTENCY_CONFLICT`, và `GET /internal/notifications/:id` vẫn đối soát được trạng thái.

### Căn cứ cho mốc 7 và 30 ngày

Đề xuất giữ tên và địa chỉ nhận thư tối đa bảy ngày sau khi việc gửi kết thúc để hỗ trợ tra soát khi khách báo chưa nhận được thư. Sau thời gian đó, nhóm hỗ trợ dùng trạng thái gửi và mã lỗi đã làm sạch. Mốc ba mươi ngày dành cho việc đối chiếu sự cố SMTP và nhận diện yêu cầu lặp sau khi đã che PII. TV4 đã xác nhận các mốc này phù hợp với Booking. TV1 còn xem xét nhu cầu giữ PII trong bảy ngày và các quyền cần cấp.

### Bàn giao, gửi lại và đối soát phía Booking

Theo [xác nhận của TV4 trên PR #20](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505) và [contract §4.4–4.5](../api-contracts/tv4-tv5-booking-payment-notification.md), Core xử lý từng tình huống như sau.

- **Bàn giao lần đầu.** Core chỉ phát `BOOKING_TICKETS_QR` khi đơn `CONFIRMED`, với key `notify:booking-confirmed:<bookingId>`. Trước khi nhận `202 QUEUED`, Core có thể thử lại tối đa năm lần cho timeout, mất kết nối, `5xx` hoặc `429`, giữ cùng key và payload, tôn trọng `Retry-After`. Khi nhận ACK, Core ghi nhận bàn giao và dừng retry HTTP. TV5 chịu trách nhiệm thử lại SMTP đến khi gửi thành công hoặc thất bại cuối cùng.
- **Khách yêu cầu gửi lại.** Khi gọi `POST /api/v1/bookings/:bookingCode/resend-email` theo [Booking §2.8](../api-contracts/tv4-booking-api.md), Core kiểm quyền, hạn mức và trạng thái `CONFIRMED`, đọc lại tên, email và vé từ `core_db`. Mỗi lần gửi lại chủ động dùng key mới `notify:booking-resend:<bookingId>:<resendAttempt>`. Nếu mất phản hồi của lượt này, Core thử lại với chính key và payload của lượt đó.
- **Tra cứu sau khi dọn.** Sau khi Notification xóa bản ghi, `GET /internal/notifications/:id` trả `404 NOTIFICATION_NOT_FOUND`. TV4 chấp nhận hành vi này cho MVP vì Core lưu `bookings.notification_status` và `booking_events` độc lập. Core giữ trạng thái đơn và vé. Mã 404 riêng lẻ không chứng minh thư chưa được tiếp nhận và không kích hoạt tự động gửi lại.

### Rủi ro replay sau khi xóa key

Core kiểm `CONFIRMED` trước khi gửi vé và dừng retry khi nhận ACK. Nếu tác vụ cũ chạy lại trong lúc đơn vẫn `CONFIRMED`, kiểm trạng thái đơn riêng lẻ chưa đủ để ngăn gửi lặp. Với yêu cầu Auth mới, Notification kiểm `expiresAt` lúc tiếp nhận và kiểm lại ngay trước khi gửi.

### Đề xuất giữ tombstone đến ngày 90

[TV1 đề xuất](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880028978) tiếp tục nhận diện cùng yêu cầu trong 60 ngày sau mốc dọn message, đến đúng 90 ngày tính từ `terminal_at`. Đây là mốc **Pending**. TV1 (Auth) và TV4 (Booking) cần xác nhận phản hồi khi replay và rủi ro sau ngày 90 trước khi áp dụng.

Tombstone chỉ lưu các trường tối thiểu sau.

| Trường đề xuất                                                               | Mục đích                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `producer_scope`, `key_digest`, `digest_key_version`                         | Nhận diện key bằng HMAC với phạm vi bên gọi và thao tác ổn định. Scope lấy từ danh tính ổn định đã xác thực và thao tác mà server khai báo. Auth và Booking dùng cùng scope nếu cùng được xác thực là Core. Scope không dựa trên template, payload hoặc phiên bản credential. Unique trên bộ scope, phiên bản khóa digest và digest. |
| `payload_fingerprint`, `fingerprint_key_version`, `canonicalization_version` | So sánh payload theo quy tắc và khóa lúc tiếp nhận ban đầu.                                                                                                                                                                                                                                                                          |
| `notification_id`, `expires_at`                                              | Giữ ID trong ACK ban đầu. `expires_at` là hạn giữ tombstone, tính từ `terminal_at + 90 ngày`. Trường này độc lập với `expiresAt` của liên kết Auth. ID không có FK tới message vì message sẽ bị xóa.                                                                                                                                 |

Tombstone loại trừ raw idempotency key, recipient, payload, URL và token. Trước khi dọn, message có đủ scope, digest, fingerprint và phiên bản đã ghi khi enqueue. Retention function sao chép metadata này từ các dòng đủ điều kiện nên không cần khóa HMAC. Nếu dữ liệu cũ thiếu metadata, đưa vào đợt đối soát có thời hạn. TV1 chốt cách backfill đáng tin cậy và cách xử lý trường hợp không thể tái tạo fingerprint, gồm phương án ngừng dọn tự động cho dòng đó hoặc chấp nhận giới hạn chống replay được ghi nhận riêng. Tránh âm thầm xóa dấu vết của các yêu cầu còn trong cửa sổ đã cam kết.

| Kết quả sau khi xác thực và kiểm schema                                      | Phản hồi từ POST enqueue                                                                                                                                               | GET notification ID                                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Message còn lưu, cùng key và payload                                         | ACK `202 QUEUED` với ID cũ.                                                                                                                                            | Trả trạng thái hiện tại theo §4.5.                         |
| Message đã dọn, tombstone còn hạn, cùng key và payload                       | ACK `202 QUEUED` với ID cũ. Không tạo message, attempt hoặc gửi lại email. Trả `idempotencyKey` từ request đã đối chiếu và `requestId` của lần gọi hiện tại theo §4.4. | `404 NOTIFICATION_NOT_FOUND`. Core không tự resend vì 404. |
| Cùng key nhưng payload khác trong thời hạn bảo vệ của message hoặc tombstone | `409 IDEMPOTENCY_CONFLICT`.                                                                                                                                            | Theo bản ghi còn tồn tại hoặc đã dọn.                      |
| Đã dọn và đã tới `expires_at` của tombstone                                  | Xử lý như yêu cầu mới nếu vượt qua mọi guard hiện hành. Auth hết hạn vẫn bị chặn. Với email vé, replay cũ có thể enqueue lại nếu thỏa các điều kiện hiện hành.         | ID cũ vẫn trả 404.                                         |

Xác thực và kiểm schema luôn diễn ra trước khi tra replay. ACK cũ phản ánh lần bàn giao ban đầu, kể cả khi link Auth hiện đã hết hạn. Kiểm thời hạn Auth áp dụng trước khi enqueue mới hoặc gửi. Nếu key cũ không thể đối chiếu do thiếu khóa hoặc thiếu phiên bản, trả lỗi tạm thời phù hợp với contract đã duyệt, không tạo việc gửi mới.

#### Phối hợp transaction và xoay khóa

- Enqueue và purge dùng chung khóa transaction theo phạm vi bên gọi và thao tác. Đề xuất PostgreSQL advisory lock với định danh cố định do hệ thống quản lý cho từng scope. Khóa độc lập với phiên bản HMAC. Cả hai đường xử lý lấy khóa scope trước khóa dòng, thực thi truy vấn kiểm tra sau khi lấy khóa, rồi ghi dữ liệu trong transaction ngắn. Nếu đã hết ngân sách chờ khóa, enqueue trả lỗi tạm thời để Core thử lại cùng key. Kiểm tải trước khi chọn cấu hình triển khai vì khóa theo scope tuần tự hóa các lượt enqueue trong cùng phạm vi.
- Enqueue tra cả message và tombstone còn hạn dưới khóa. Chỉ tạo message mới nếu không tìm thấy khóa. Purge kiểm lại từng dòng đã kết thúc, đủ tuổi và còn nguyên metadata dưới khóa. Ghi tombstone còn hạn, xóa attempts rồi xóa message cùng transaction. Nếu một bước lỗi, rollback toàn bộ. Nếu phát hiện tombstone có metadata khác, giữ message để đối soát. Đường dọn tombstone hết hạn dùng khóa scope cùng thứ tự.
- Dùng HMAC tách miền cho digest của key và fingerprint của payload, giữ khóa bên ngoài DB và tách khỏi khóa mã hóa payload cũng như khóa ký service token. Mỗi lần đọc tính digest cho mọi phiên bản lookup còn hiệu lực trong scope. Sau khi khớp digest, tính fingerprint theo phiên bản đã lưu. Trước khi phát hành phiên bản ghi mới, mọi bản runtime phải đọc được cả phiên bản mới và cũ. Giữ các khóa, quy tắc chuẩn hóa cũ đến khi không còn message hoặc tombstone dùng chúng, kể cả khi job dọn chậm. Runtime thiếu phiên bản cần thiết dừng nhận enqueue mới trong scope ảnh hưởng cho đến khi khôi phục lookup.

### Dấu vân tay và replay sau khi che PII

- Sau xác thực và kiểm schema, chuẩn hóa thông điệp theo một phiên bản cố định. Dùng thứ tự key ổn định cho object, giữ thứ tự mảng và giữ nguyên các giá trị có ý nghĩa như token, mã ghế và URL. Chỉ chuẩn hóa email theo quy tắc liên service đã duyệt. Loại header truy vết và metadata giao nhận khỏi đầu vào. Không dựa trên PII ở cột người nhận sau khi che PII.
- Đề xuất dùng HMAC-SHA-256 qua thư viện chuẩn với khóa riêng cho fingerprint, tách khỏi khóa mã hóa payload và khóa ký liên service. Đối chiếu bằng cùng phiên bản chuẩn hóa/khóa ban đầu. TV1 chốt cách ghi nhận phiên bản và xoay khóa. Giữ khóa cũ đến hết thời hạn đối soát của các bản ghi còn dùng khóa đó. Nếu không đối chiếu được vì lỗi cấu hình, trả lỗi tạm thời an toàn và giữ dữ liệu cũ. Không xem là key mới.
- Không log đầu vào đã chuẩn hóa, fingerprint, token, URL hành động, QR hay dữ liệu người nhận.

### Phương án schema

- **Phương án A (TV1 ưu tiên, Pending).** Thêm migration tiếp nối `N04` để bổ sung `terminal_at timestamptz` và `pii_anonymized_at timestamptz`. Giữ N01–N03. Khi mọi dòng cũ đã xử lý, yêu cầu `terminal_at` khác NULL đúng khi trạng thái là `SENT` hoặc `FAILED`. `pii_anonymized_at` chỉ có giá trị khi có mốc kết thúc. Cột này ghi thời điểm che PII, không khẳng định dữ liệu đã ẩn danh tuyệt đối. Nếu quyết định thêm tombstone, PR triển khai cập nhật ERD tổng, database inventory và ACL matrix.
- **Bất biến trạng thái.** Lần chuyển từ `QUEUED` sang `SENT` hoặc `FAILED` ghi `terminal_at` và xóa `payload_ciphertext` cùng `payload_key_version` trong một transaction. Sau khi kết thúc, runtime không được ghi đè `terminal_at` hoặc chuyển message về `QUEUED`. Đề xuất xác thực chuyển trạng thái tại DB theo quy tắc trên, kết hợp kiểm tra attempt hiện hành ở worker. Gửi lại có chủ đích tạo message mới theo contract.
- **Dòng cũ.** Thêm cột cho phép NULL trước, dùng `sent_at` cho `SENT` khi đáng tin cậy. Backfill `FAILED` chỉ từ bằng chứng chuyển cuối xác minh được. `updated_at`, ngày migration và ngày của một lỗi SMTP đơn lẻ không đủ bằng chứng. TV5 lập danh sách các dòng chưa rõ mốc, đối soát với TV1 trong **7 ngày kể từ lúc phát hiện** theo đề xuất. TV1 xác nhận xử lý hoặc gia hạn có lý do. Giữ các dòng này ngoài job tự động cho đến khi đối soát xong. Chỉ xác thực CHECK bắt buộc mốc khi dữ liệu cũ đã xử lý và writer mới ghi đúng.
- **FAILED cuối.** Lỗi SMTP còn lượt và còn hạn vẫn là `QUEUED`. Lỗi vĩnh viễn, hết lượt hoặc hết hạn mới đi vào `FAILED`. Link Auth hết hạn trước lượt gửi đầu tiên có thể kết thúc với 0 attempt và `sent_at = NULL`. Lấy mốc từ lần thực sự chuyển trạng thái cuối.
- **Rollback.** Dừng retention, enqueue và worker phụ thuộc schema, chờ attempt đang chạy kết thúc hoặc đối soát, rồi quay về bản runtime tương thích trước khi rollback DDL theo thứ tự ngược. Chỉ bỏ bảng/cột khi TV1 đã quyết định xử lý dữ liệu và hiệu lực chống replay còn lại. Rollback DDL không phục hồi PII đã che, nội dung đã xóa hoặc tombstone đã purge. Restore dữ liệu tuân theo quy trình cách ly bên dưới.
- **Phương án B.** Dùng `COALESCE(sent_at, updated_at)` và nhận diện dữ liệu đã che theo chuỗi. Cách này khó xác định mốc cuối chính xác khi `updated_at` đổi và không dùng được bất biến DB như phương án A.

### Phương án quyền PostgreSQL

- **Phương án 1 (TV1 ưu tiên, Pending).** Login retention chỉ có quyền kết nối Notification DB và gọi các hàm dọn đã duyệt. Role `cb_notification_app` tiếp tục không có `DELETE`. Login retention không đọc PII, ghi/xóa bảng trực tiếp, truy cập Core DB/Payment DB hoặc sửa template.
- Nếu dùng hàm `SECURITY DEFINER`, owner là role riêng `NOLOGIN`, không có superuser, chỉ có quyền trên các đối tượng cần dọn. Job/runtime không được kế thừa hoặc `SET ROLE` sang owner. Dùng tên đầy đủ schema và `search_path` cố định chỉ gồm schema đáng tin cậy, đặt `pg_temp` cuối. Thu hồi `EXECUTE` của `PUBLIC` cùng transaction tạo hàm rồi chỉ cấp quyền gọi cho role được duyệt.
- DB tự tính cutoff và giới hạn batch. Caller không được truyền danh sách ID hay cutoff tùy ý. Hàm kiểm tra lại trạng thái, tuổi và mốc đã che trước khi ghi. Purge xử lý attempts, message và tombstone theo cùng ranh giới transaction đã nêu. TV1/GOV duyệt owner, role, ACL và quyền gọi trước khi triển khai.
- **Phương án 2.** Mở rộng quyền xóa của runtime. Rủi ro của phương án này là request xử lý email và tác vụ xóa dữ liệu cùng dùng quyền ghi rộng. TV1 ưu tiên phương án 1 để tách quyền.

### Vận hành và khôi phục dữ liệu

- **Lịch chạy đề xuất.** Chạy dọn mỗi giờ với batch và thời gian xử lý hữu hạn. Mục tiêu xử lý trong vòng 24 giờ kể từ từng mốc. Cảnh báo khi bản ghi đủ điều kiện còn tồn tại vượt ngưỡng 24 giờ hoặc job lỗi liên tiếp. Chỉ ghi trạng thái job, số dòng và tuổi backlog theo loại hành động. TV1 chốt lịch và ngưỡng triển khai.
- **Hàng đợi SMTP.** Đề xuất tối đa 5 lượt SMTP cho một message và tối đa 24 giờ kể từ khi enqueue. Với Auth, chặn ở mốc sớm hơn giữa hạn hàng đợi và `expiresAt`. SMTP gọi với timeout hữu hạn. Worker kiểm hạn và lease của attempt khi claim, ghi kết quả theo attempt còn hiệu lực. Trường hợp SMTP đã nhận thư nhưng ACK bị mất có thể gửi lặp khi retry. Tombstone bảo vệ việc enqueue, không xác nhận kết quả SMTP. Watchdog kiểm tra `QUEUED` hết hạn và attempt có lease hết hạn, khóa dòng trước khi quyết định retry trong ngân sách hoặc ghi `FAILED` cuối cùng. Khi chuyển cuối, đặt `terminal_at`, dọn payload mã hóa và phiên bản khóa cùng transaction. Retention job chỉ dọn dòng terminal đủ điều kiện. Tuổi của dòng `QUEUED` dùng để phát hiện hàng đợi treo, không phải điều kiện purge. Mốc queue và số lượt trên là đề xuất để TV1/TV4 duyệt.
- **Xóa trên runtime và bản sao.** Mốc 7/30/90 ngày áp dụng cho dữ liệu runtime trong Notification DB. Dữ liệu có thể còn trong backup, WAL và hệ thống nhận/gửi SMTP theo lịch lưu riêng. TV1 rà thời hạn lưu, quyền truy cập, mã hóa và quy trình xóa của từng hệ thống theo [quy tắc backup/restore](../database/database-governance-and-security.md).
- **Khôi phục có kiểm soát.** Restore vào DB cách ly với enqueue/SMTP worker tắt. Giữ mốc terminal và hạn lưu gốc. Xác minh phiên bản schema, ACL và khóa lookup. Đối chiếu replay/tombstone với mốc khôi phục và dữ liệu sau snapshot nếu có, chạy lại các bước redact/purge và xử lý queue treo trước khi nối runtime. TV1 duyệt kết quả và cách xử lý dữ liệu chưa đủ bằng chứng. Không khôi phục thư đã hết hạn thành việc gửi mới.
- **Log.** Không ghi PII, raw key, digest, fingerprint, token, action URL, QR hoặc payload. Log kết quả bằng mã lỗi chuẩn hóa và số lượng.

## Decision

**Pending.** [TV4 đã duyệt phía Booking](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505) các mốc 0/7/30 ngày, việc gửi lại và tra cứu 404 sau khi dọn. [TV1 ưu tiên phương án A, role riêng và tombstone đến ngày 90](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#issuecomment-7880028978). TV1 và TV4 cần xác nhận ACK/409/404 đối với tombstone và rủi ro sau khi hết hạn. TV1 chốt quyền, backfill, lịch vận hành và giới hạn queue trước khi triển khai. PR #20 ghi lại thiết kế. N04, bảng tombstone, worker, hàm retention và DB grants thuộc PR triển khai sau.

## Consequences

- **Giới hạn tra soát với vé đặt sớm.** Mốc 30 ngày tính từ khi thư chuyển sang `SENT` hoặc `FAILED`, độc lập với ngày chiếu. Ví dụ, nếu thư gửi thành công 45 ngày trước suất chiếu, lịch sử SMTP có thể đã bị xóa 15 ngày trước buổi chiếu. Lúc đó Core vẫn có trạng thái bàn giao và sự kiện booking, nhưng hỗ trợ viên không thể tra từng lần gửi qua `notification_attempts`. Khách còn đủ điều kiện có thể yêu cầu gửi lại bằng dữ liệu hiện tại của Core.
- **Database & Migration:** Nếu chốt Phương án A, TV5 tạo migration `N04` mới (không sửa N01–N03), cập nhật ERD Notification và bổ sung kiểm thử `up -> down -> up` trên PostgreSQL 17.
- **API contract.** Đề xuất giữ cấu trúc request/response hiện có và ghi rõ ACK 202, conflict 409 và GET 404 khi chỉ còn tombstone trong contract/fixture của PR triển khai, sau khi TV1 và TV4 xác nhận.
- **Quyền DB.** TV1 duyệt thiết kế theo `DB-GOV-01` / `DB-SEC-01` trước khi triển khai. Runtime và retention job cùng tuân thủ lịch lưu và quy trình restore ở trên.

### Kế hoạch kiểm thử bằng dữ liệu giả

Chạy trên PostgreSQL 17 test DB trong PR triển khai.

1. **Bất biến terminal.** Kiểm tra chuyển `QUEUED → SENT/FAILED` đặt mốc và xóa cả ciphertext lẫn phiên bản khóa cùng transaction. SMTP còn ngân sách vẫn giữ `QUEUED`. Auth đã hết hạn có thể kết thúc `FAILED` với 0 attempt. Thử cập nhật mốc terminal và đưa bản ghi terminal về `QUEUED`, cả hai phải bị từ chối cho runtime.
2. **Ngưỡng 7/30/90 ngày.** Kiểm tra ngay trước, đúng và sau từng mốc với đồng hồ DB cố định. Ngày 7 thay thế tên/email và đặt `pii_anonymized_at` một lần. Ngày 30 xóa attempts trước message, đồng thời chuyển dấu vết vào tombstone. Ngày 90 tombstone hết hiệu lực cả khi chưa có lượt dọn vật lý. Thư `QUEUED`, dòng chưa đủ tuổi và template giữ nguyên.
3. **Replay và cạnh tranh.** Kiểm tra cùng payload trả cùng ID và ACK 202 trong cả giai đoạn chỉ còn tombstone. Payload khác trả 409. GET ID cũ trả 404, Core giữ trạng thái bàn giao. Chạy enqueue đồng thời với purge và hai lượt purge cạnh tranh. Xác minh không enqueue lại, không có khoảng trống giữa message và tombstone, và xử lý đúng theo guard khi hết ngày 90. Thử lỗi sau khi ghi tombstone hoặc xóa attempts để xác minh rollback tất cả thay đổi.
4. **Xoay khóa và chuẩn hóa.** Replay qua phiên bản khóa cũ sau khi phiên bản mới đã phát hành, kể cả với message đã che hoặc đã thành tombstone. Kiểm tra người gọi ngoài scope không tra được dấu vết, thời điểm xoay khóa khi purge đang chạy, và thao tác thất bại an toàn nếu thiếu phiên bản còn cần. Dùng request ID mới để kiểm ID thư được giữ và request ID bám theo lần gọi.
5. **Legacy và rollback.** Chạy `up → down → up`, kiểm backfill có bằng chứng và dòng chưa biết mốc nằm ngoài dọn tự động. Xác minh báo quá hạn đối soát 7 ngày, worker đã dừng khi hạ schema và dữ liệu xóa có chủ ý được xử lý theo quy trình restore.
6. **Quyền âm tính.** Kiểm runtime không có DELETE, job gọi được đúng hàm nhưng không đọc PII, ghi/xóa trực tiếp, truyền cutoff/ID tùy ý, `SET ROLE` sang owner hoặc gọi từ PUBLIC. Kiểm tra job không truy cập Core DB, Payment DB hoặc ghi template. Diễn tập dọn với quyền tối thiểu đã duyệt.
7. **Vận hành và Booking.** Mô phỏng `QUEUED` mắc kẹt, lease hết hạn và cleanup trễ để kiểm watchdog, cảnh báo và trạng thái cuối. Restore cách ly snapshot có thư hết hạn, kiểm các thư đó không được gửi khi mở worker lại. Mô phỏng vé đặt trước 45 ngày, kiểm đã mất lịch sử SMTP sau ngày 30, dữ liệu booking/vé còn nguyên, resend có quyền dùng snapshot hiện tại và key mới, từ chối resend khi đơn đã hủy. Kiểm log vắng PII, digest, fingerprint, token và URL.
