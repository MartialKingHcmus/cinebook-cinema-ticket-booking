# ADR-0001: Chính sách Retention PII và Dọn dữ liệu cho Notification Service

- Status: Pending
- Date: 2026-12-20
- Owner: TV5 – Huỳnh Vĩnh An
- Reviewers: TV1 – Võ Minh Khoa (DBA / Auth consumer), TV4 – Trương Lê Vũ Hoàng (Booking consumer)
- Source document: `docs/database/tv5-payment-notification-erd.md`, `docs/database/database-governance-and-security.md`, `docs/api-contracts/tv4-tv5-booking-payment-notification.md` (§4.4–4.5), review PR #11

## Context

Migration N01–N03 của Notification Service đã được merge vào `develop` (PR #11, không được sửa migration đã merge):

- `notification_templates` (N01): phiên bản mẫu email bất biến, có FK `ON DELETE RESTRICT` từ `notification_messages`.
- `notification_messages` (N02): đã có ràng buộc `CHECK` bắt buộc `payload_ciphertext` và `payload_key_version` khác `NULL` đúng khi `status = 'QUEUED'`, đồng nghĩa payload mã hóa phải được xóa ngay khi chuyển sang `SENT` hoặc `FAILED`. Tuy nhiên `recipient_email` và `recipient_name` đang là `NOT NULL`, `sent_at` chỉ có giá trị khi `status = 'SENT'`, và chưa có cột lưu mốc kết thúc cho thư `FAILED` hay dấu đã ẩn danh PII.
- `notification_attempts` (N03): lưu metadata các lần gửi SMTP (không chứa PII/token thô), FK `ON DELETE RESTRICT` về `notification_messages`.
- Theo `docs/database/database-governance-and-security.md` (§3), runtime `cb_notification_app` chỉ có quyền `RIU` trên `notification_messages` và `notification_attempts` (không có `DELETE`).
- Theo contract §4.4, `POST /internal/notifications/email` phải nhận ra yêu cầu gửi lại cùng `idempotency_key` dựa trên `payload_fingerprint` kể cả sau khi thư đã gửi xong (`202 QUEUED` khi khớp payload, `409 IDEMPOTENCY_CONFLICT` khi lệch payload), và `GET /internal/notifications/:id` trả 4 trường trạng thái không chứa PII (`notificationId`, `status`, `attemptCount`, `sentAt`).

## Problem

Trước khi dùng dữ liệu thật, cần chốt bốn quyết định kỹ thuật để dọn PII đúng hạn mà không phá vỡ khả năng chống gửi trùng và ma trận quyền DB:

1. Thời hạn lưu cho từng loại dữ liệu (`payload_ciphertext`, `recipient_email`/`recipient_name`, `notification_attempts`, `idempotency_key`/`payload_fingerprint`).
2. Mốc thời gian tính 7 ngày và 30 ngày cho cả `SENT` và `FAILED` (bao gồm trường hợp thư Auth hết hạn chuyển `FAILED` với 0 attempt).
3. Có thêm migration tiếp nối `N04` hay dùng cột hiện có.
4. Role PostgreSQL nào được phép chạy tác vụ ẩn danh và xóa dữ liệu.

## Options

### Đề xuất chính sách thời hạn lưu và mốc tính

| Dữ liệu / Bảng                                                                                                 | Thời hạn lưu                              | Hành động dọn                                               | Mốc tính                                               |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| `payload_ciphertext`, `payload_key_version`                                                                    | 0 ngày (ngay khi terminal)                | `SET NULL` trong cùng transaction chuyển `SENT`/`FAILED`    | Chuyển `SENT`/`FAILED` (đã enforce bằng `CHECK` ở N02) |
| `recipient_email`, `recipient_name`                                                                            | 7 ngày kể từ terminal                     | Ẩn danh tại chỗ (`redacted+<id>@invalid.local`, `Redacted`) | `terminal_at <= now() - interval '7 days'`             |
| `notification_attempts` (metadata sạch, không PII/token)                                                       | Tối đa 30 ngày kể từ terminal             | `DELETE` toàn bộ attempt thuộc message đủ hạn               | `terminal_at <= now() - interval '30 days'`            |
| `notification_messages` (`id`, `status`, `idempotency_key`, `payload_fingerprint`, `attempt_count`, `sent_at`) | 30 ngày (khớp idempotency window đề xuất) | `DELETE` sau khi đã xóa `notification_attempts` tương ứng   | `terminal_at <= now() - interval '30 days'`            |
| `notification_templates`                                                                                       | Không xóa                                 | Giữ lịch sử phiên bản (`ON DELETE RESTRICT`)                | —                                                      |

Từ khi ẩn danh ở mốc 7 ngày đến trước khi xóa ở mốc 30 ngày, `recipient_email`/`recipient_name` đã được ẩn danh nhưng `idempotency_key` và `payload_fingerprint` vẫn còn, nên Core gửi lại trong cửa sổ 30 ngày vẫn nhận đúng `202 QUEUED` (cùng `notificationId`) hoặc `409 IDEMPOTENCY_CONFLICT`, và `GET /internal/notifications/:id` vẫn đối soát được trạng thái.

### Căn cứ cho mốc 7 và 30 ngày

Đề xuất giữ tên và địa chỉ nhận thư tối đa bảy ngày sau khi việc gửi kết thúc để hỗ trợ tra soát khi khách báo chưa nhận được thư. Sau thời gian đó, nhóm hỗ trợ dùng trạng thái gửi và mã lỗi đã làm sạch. Mốc ba mươi ngày dành cho việc đối chiếu sự cố SMTP và nhận diện yêu cầu lặp sau khi đã ẩn danh. TV4 đã xác nhận các mốc này phù hợp với Booking. TV1 còn xem xét nhu cầu giữ PII trong bảy ngày và các quyền cần cấp.

### Bàn giao, gửi lại và đối soát phía Booking

Theo [xác nhận của TV4 trên PR #20](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505) và [contract §4.4–4.5](../api-contracts/tv4-tv5-booking-payment-notification.md), Core xử lý từng tình huống như sau.

- **Bàn giao lần đầu.** Core chỉ phát `BOOKING_TICKETS_QR` khi đơn `CONFIRMED`, với key `notify:booking-confirmed:<bookingId>`. Trước khi nhận `202 QUEUED`, Core có thể thử lại tối đa năm lần cho timeout, mất kết nối, `5xx` hoặc `429`, giữ cùng key và payload, tôn trọng `Retry-After`. Khi nhận ACK, Core ghi nhận bàn giao và dừng retry HTTP. TV5 chịu trách nhiệm thử lại SMTP đến khi gửi thành công hoặc thất bại cuối cùng.
- **Khách yêu cầu gửi lại.** Khi gọi `POST /api/v1/bookings/:bookingCode/resend-email` theo [Booking §2.8](../api-contracts/tv4-booking-api.md), Core kiểm quyền, hạn mức và trạng thái `CONFIRMED`, đọc lại tên, email và vé từ `core_db`. Mỗi lần gửi lại chủ động dùng key mới `notify:booking-resend:<bookingId>:<resendAttempt>`. Nếu mất phản hồi của lượt này, Core thử lại với chính key và payload của lượt đó.
- **Tra cứu sau khi dọn.** Sau khi Notification xóa bản ghi, `GET /internal/notifications/:id` trả `404 NOTIFICATION_NOT_FOUND`. TV4 chấp nhận hành vi này cho MVP vì Core lưu `bookings.notification_status` và `booking_events` độc lập. Core giữ trạng thái đơn và vé. Mã 404 riêng lẻ không chứng minh thư chưa được tiếp nhận và không kích hoạt tự động gửi lại.

### Rủi ro replay sau khi xóa key

Khi còn bản ghi, Notification xác thực và kiểm schema trước khi so key cùng fingerprint. Nếu khớp, trả ACK ban đầu kể cả khi email Auth đã hết hạn. Với yêu cầu mới, kiểm `expiresAt` khi tiếp nhận và kiểm lại ngay trước khi gửi.

Sau khi xóa cả key và fingerprint, một request cũ có thể được nhận như yêu cầu mới. Với email Auth, `expiresAt` ngăn gửi liên kết đã hết hạn. Với vé, Core kiểm `CONFIRMED` trước khi phát và dừng retry sau ACK. Nếu một tác vụ cũ bị chạy lại ngoài lịch retry trong lúc đơn vẫn `CONFIRMED`, riêng điều kiện trạng thái chưa đủ để ngăn gửi trùng.

Nếu cần bảo vệ lâu hơn 30 ngày, một phương án là lưu dấu nhận diện key đã xóa (tombstone) trong cùng transaction dọn message. Chỉ lưu dấu vân tay có khóa của key theo phạm vi và mốc hết hạn, loại bỏ nội dung thư, người nhận và token. TV1 và TV4 cần duyệt thời hạn bổ sung, phản hồi khi gặp tombstone, quyền DB và tác động schema trước khi chọn phương án này.

### Dấu vân tay và replay sau ẩn danh

- Sau xác thực và kiểm schema, chuẩn hóa thông điệp theo một phiên bản cố định. Dùng thứ tự key ổn định cho object, giữ thứ tự mảng và giữ nguyên các giá trị có ý nghĩa như token, mã ghế và URL. Chỉ chuẩn hóa email theo quy tắc liên service đã duyệt. Loại header truy vết và metadata giao nhận khỏi đầu vào. Không dựa trên PII ở cột người nhận sau khi ẩn danh.
- Đề xuất dùng HMAC-SHA-256 qua thư viện chuẩn với khóa riêng cho fingerprint, tách khỏi khóa mã hóa payload và khóa ký liên service. Đối chiếu bằng cùng phiên bản chuẩn hóa/khóa ban đầu. TV1 chốt cách ghi nhận phiên bản và xoay khóa. Giữ khóa cũ đến hết thời hạn đối soát của các bản ghi còn dùng khóa đó. Nếu không đối chiếu được vì lỗi cấu hình, trả lỗi tạm thời an toàn và giữ dữ liệu cũ. Không xem là key mới.
- Không log đầu vào đã chuẩn hóa, fingerprint, token, URL hành động, QR hay dữ liệu người nhận.

### Phương án schema

- **Phương án A (Khuyến nghị) — Thêm migration tiếp nối `N04` (không sửa N01–N03):**
  - Thêm vào `notification_messages`:
    - `terminal_at timestamptz` với `CHECK ((terminal_at IS NOT NULL) = (status IN ('SENT', 'FAILED')))`.
    - `pii_anonymized_at timestamptz` với `CHECK (pii_anonymized_at IS NULL OR terminal_at IS NOT NULL)`.
  - Triển khai theo pha nếu có dữ liệu cũ. Ban đầu cho phép mốc terminal chưa biết. Backfill `SENT` từ `sent_at` khi đó là mốc gửi thành công đáng tin cậy. Với `FAILED`, chỉ backfill từ bằng chứng chuyển trạng thái cuối được xác minh. Không lấy `updated_at`, thời điểm chạy migration hoặc mốc một lần SMTP thất bại làm mốc terminal. Các dòng chưa biết mốc bị loại khỏi job tự động và đưa vào đối soát thủ công có thời hạn do TV1 chốt. Chỉ bật CHECK bắt buộc mốc terminal cho toàn bảng sau khi xử lý hết dòng cũ và writer đã ghi mốc cho chuyển trạng thái mới. Rollback schema đi theo thứ tự ngược và cần phối hợp với worker.
  - SMTP lỗi còn lượt và còn hạn giữ `QUEUED`, ghi attempt phù hợp và cập nhật lịch. Chỉ ghi `FAILED` khi hết lượt, lỗi không thể retry hoặc email Auth hết hạn. Auth hết hạn trước lần gửi đầu tiên có thể có 0 attempt, giữ `sent_at = NULL` và dùng thời điểm thực sự chuyển trạng thái làm `terminal_at`.
  - Ưu điểm: có mốc terminal chính xác cho cả `SENT` lẫn `FAILED` (kể cả `FAILED` 0 attempt), job ẩn danh chạy idempotent mà không bị lệch khi `updated_at` thay đổi, bảo vệ invariant ở mức DB.
  - Chi phí: thêm 1 migration nhỏ trước khi triển khai worker và retention job; cần cập nhật worker đặt `terminal_at` khi chuyển trạng thái cuối.
- **Phương án B — Không thêm migration:**
  - Tính mốc terminal bằng `COALESCE(sent_at, updated_at)` và kiểm dòng chưa ẩn danh bằng mẫu chuỗi `recipient_email NOT LIKE 'redacted+%'`, đồng thời job ẩn danh không được chạm `updated_at`.
  - Nhược điểm: phụ thuộc quy ước ứng dụng, dễ sai lệch mốc 30 ngày nếu có thao tác cập nhật khác chạm `updated_at`, không có `CHECK` ở DB.

### Phương án quyền PostgreSQL

- **Phương án 1 (Khuyến nghị) — Tách role kỹ thuật `cb_notification_retention`:**
  - Đề xuất chỉ cấp quyền gọi thủ tục ẩn danh/purge cho tài khoản job, không cấp quyền ghi/xóa tùy ý trên bảng. TV1 review thiết kế quyền và owner trước khi triển khai. Nếu dùng hàm `SECURITY DEFINER`, dùng owner riêng với quyền tối thiểu, tên đối tượng đầy đủ schema, search path cố định, không cấp EXECUTE cho PUBLIC.
  - Thủ tục tự tính mốc cắt từ đồng hồ DB, đặt cỡ lô hữu hạn. Chọn và khóa các dòng `SENT`/`FAILED` có mốc terminal hợp lệ và đủ tuổi ngay trong transaction. Bước ẩn danh chỉ chọn dòng chưa ẩn danh. Bước purge chỉ xóa attempts của các message đã khóa rồi xóa chính các message đó. Kiểm tra lại điều kiện trong câu lệnh ghi. Không để job truyền danh sách ID, điều kiện hoặc mốc cắt tùy ý.
  - Giữ nguyên quyền của `cb_notification_app` và không cấp DELETE. Job không được đọc PII trực tiếp, ghi trên templates, truy cập Core DB hoặc Payment DB. Nếu dùng tombstone, TV1 review quyền trên bảng đó riêng.
- **Phương án 2 — Mở rộng quyền cho `cb_notification_app` ở MVP:**
  - Cập nhật ma trận quyền cho phép runtime `UPDATE` 2 cột PII và `DELETE` có kiểm soát.
  - Nhược điểm: tăng bề mặt rủi ro nếu API runtime bị khai thác.

## Decision

**Pending.** [TV4 đã duyệt từ phía Booking](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427893505) các mốc 0/7/30 ngày, cách gửi lại và kết quả 404 sau khi dọn. [TV1 ưu tiên phương án A và role riêng](https://github.com/MartialKingHcmus/cinebook-cinema-ticket-booking/pull/20#pullrequestreview-6427820337). Cần TV1 chốt chính sách lưu, cách xử lý dữ liệu cũ, nhu cầu giữ tombstone, quản lý khóa và quyền DB trước khi triển khai N04 hoặc job.

## Consequences

- **Giới hạn tra soát với vé đặt sớm.** Mốc 30 ngày tính từ khi thư chuyển sang `SENT` hoặc `FAILED`, độc lập với ngày chiếu. Ví dụ, nếu thư gửi thành công 45 ngày trước suất chiếu, lịch sử SMTP có thể đã bị xóa 15 ngày trước buổi chiếu. Lúc đó Core vẫn có trạng thái bàn giao và sự kiện booking, nhưng hỗ trợ viên không thể tra từng lần gửi qua `notification_attempts`. Khách còn đủ điều kiện có thể yêu cầu gửi lại bằng dữ liệu hiện tại của Core.
- **Database & Migration:** Nếu chốt Phương án A, TV5 tạo migration `N04` mới (không sửa N01–N03), cập nhật ERD Notification và bổ sung kiểm thử `up -> down -> up` trên PostgreSQL 17.
- **API Contract:** Không thay đổi request/response của `POST /internal/notifications/email` và `GET /internal/notifications/:id` (§4.4–4.5).
- **Bảo mật & Vận hành:** Job retention chạy theo lô nhỏ trong transaction ngắn (`FOR UPDATE SKIP LOCKED`), tuyệt đối không log `recipient_email`, `recipient_name`, token hay `qrToken`. Thay đổi quyền DB thực hiện qua quy trình `DB-GOV-01` / `DB-SEC-01` của TV1.
- **Kế hoạch kiểm thử bằng dữ liệu giả (PostgreSQL 17 test DB):**
  1. **Terminal payload cleanup:** `QUEUED -> SENT` và `QUEUED -> FAILED` phải xóa `payload_ciphertext`, `payload_key_version` và gán `terminal_at`.
  2. **Ẩn danh mốc 7 ngày:** bản ghi `SENT` và `FAILED` (gồm cả `FAILED` 0 attempt do Auth hết hạn) có `terminal_at <= now() - interval '7 days'` được ẩn danh `recipient_email`/`recipient_name` và gán `pii_anonymized_at`; bản ghi `QUEUED` hoặc terminal dưới 7 ngày giữ nguyên.
  3. **Tính idempotent của job ẩn danh:** chạy job 2 lần liên tiếp không sửa lại `pii_anonymized_at` hay `terminal_at`.
  4. **Replay & tra cứu sau ẩn danh (từ đủ 7 đến dưới 30 ngày):** dòng đã ẩn danh vẫn giữ `idempotency_key` và `payload_fingerprint`; gửi lại cùng payload nhận `202 QUEUED` cùng `notificationId`, khác payload nhận `409 IDEMPOTENCY_CONFLICT`; `GET /internal/notifications/:id` vẫn trả đúng 4 trường trạng thái.
  5. **Purge mốc 30 ngày đúng thứ tự FK `ON DELETE RESTRICT`:** xóa `notification_attempts` trước rồi xóa `notification_messages` đủ 30 ngày; bản ghi dưới 30 ngày và `notification_templates` giữ nguyên.
  6. **Boundary và cạnh tranh:** thử ngay trước, đúng và ngay sau hai ngưỡng với thời gian DB cố định. Thử worker đang xử lý QUEUED, worker đang chuyển terminal và hai retention job chạy cùng lúc. Dòng đang khóa hoặc chưa đủ tuổi không được dọn. Dòng FAILED legacy chưa rõ mốc phải xuất hiện trong danh sách đối soát, không tự ẩn danh/purge.
  7. **Replay sau purge:** GET trả 404 và Core không tự resend trong kịch bản đã thống nhất. Thử retry cũ cùng key, resend chủ động hợp lệ và phương án tombstone nếu được chọn. Trong thời hạn giữ, ẩn danh và xoay khóa không làm mất khả năng phân biệt replay/conflict.
  8. **Rollback:** giả lập lỗi sau khi xóa attempts và trước khi xóa messages. Cả hai bảng phải giữ nguyên sau rollback. Kiểm chứng job chạy lại chỉ tác động đúng dòng đủ hạn.
  9. **Kiểm thử quyền âm tính (`DB-SEC-01`).** Xác minh `cb_notification_app` bị từ chối khi `DELETE`. Với phương án thủ tục, `cb_notification_retention` chỉ được gọi thủ tục đã cấp quyền. Kiểm tra role này bị từ chối khi xóa trực tiếp, đọc PII, ghi `notification_templates` hoặc kết nối `core_db`/`payment_db`.
  10. **Vé đặt sớm.** Mô phỏng đơn đặt trước 45 ngày. Sau khi dọn ở mốc 30 ngày, kiểm tra ID cũ trả 404, booking và vé còn nguyên, Core không phát lại key xác nhận. Yêu cầu gửi lại hợp lệ dùng snapshot hiện tại và key mới. Từ chối gửi nếu đơn đã hủy.
