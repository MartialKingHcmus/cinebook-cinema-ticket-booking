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
| `recipient_email`, `recipient_name`                                                                            | 7 ngày kể từ terminal                     | Ẩn danh tại chỗ (`redacted+<id>@invalid.local`, `Redacted`) | `terminal_at` >= 7 ngày                                |
| `notification_attempts` (metadata sạch, không PII/token)                                                       | Tối đa 30 ngày kể từ terminal             | `DELETE` toàn bộ attempt thuộc message đủ hạn               | `notification_messages.terminal_at` >= 30 ngày         |
| `notification_messages` (`id`, `status`, `idempotency_key`, `payload_fingerprint`, `attempt_count`, `sent_at`) | 30 ngày (khớp idempotency window đề xuất) | `DELETE` sau khi đã xóa `notification_attempts` tương ứng   | `terminal_at` >= 30 ngày                               |
| `notification_templates`                                                                                       | Không xóa                                 | Giữ lịch sử phiên bản (`ON DELETE RESTRICT`)                | —                                                      |

Trong khoảng ngày 7 đến ngày 30 sau terminal, `recipient_email`/`recipient_name` đã được ẩn danh nhưng `idempotency_key` và `payload_fingerprint` vẫn còn, nên Core gửi lại trong cửa sổ 30 ngày vẫn nhận đúng `202 QUEUED` (cùng `notificationId`) hoặc `409 IDEMPOTENCY_CONFLICT`, và `GET /internal/notifications/:id` vẫn đối soát được trạng thái.

### Phương án schema

- **Phương án A (Khuyến nghị) — Thêm migration tiếp nối `N04` (không sửa N01–N03):**
  - Thêm vào `notification_messages`:
    - `terminal_at timestamptz` với `CHECK ((terminal_at IS NOT NULL) = (status IN ('SENT', 'FAILED')))`.
    - `pii_anonymized_at timestamptz` với `CHECK (pii_anonymized_at IS NULL OR terminal_at IS NOT NULL)`.
  - Ưu điểm: có mốc terminal chính xác cho cả `SENT` lẫn `FAILED` (kể cả `FAILED` 0 attempt), job ẩn danh chạy idempotent mà không bị lệch khi `updated_at` thay đổi, bảo vệ invariant ở mức DB.
  - Chi phí: thêm 1 migration nhỏ trước khi triển khai worker và retention job; cần cập nhật worker đặt `terminal_at` khi chuyển trạng thái cuối.
- **Phương án B — Không thêm migration:**
  - Tính mốc terminal bằng `COALESCE(sent_at, updated_at)` và kiểm dòng chưa ẩn danh bằng mẫu chuỗi `recipient_email NOT LIKE 'redacted+%'`, đồng thời job ẩn danh không được chạm `updated_at`.
  - Nhược điểm: phụ thuộc quy ước ứng dụng, dễ sai lệch mốc 30 ngày nếu có thao tác cập nhật khác chạm `updated_at`, không có `CHECK` ở DB.

### Phương án quyền PostgreSQL

- **Phương án 1 (Khuyến nghị) — Tách role kỹ thuật `cb_notification_retention`:**
  - Chạy qua scheduled job/worker retention riêng, chỉ cấp quyền tối thiểu:
    - `notification_messages`: `SELECT (id, status, terminal_at, pii_anonymized_at)`, `UPDATE (recipient_email, recipient_name, pii_anonymized_at)`, `DELETE`.
    - `notification_attempts`: `SELECT (notification_id)`, `DELETE`.
  - Không cấp quyền ghi trên `notification_templates`, không truy cập `core_db` hay `payment_db`.
  - Giữ nguyên `cb_notification_app` không có quyền `DELETE`.
- **Phương án 2 — Mở rộng quyền cho `cb_notification_app` ở MVP:**
  - Cập nhật ma trận quyền cho phép runtime `UPDATE` 2 cột PII và `DELETE` có kiểm soát.
  - Nhược điểm: tăng bề mặt rủi ro nếu API runtime bị khai thác.

## Decision

Pending — chờ TV1 (Võ Minh Khoa) duyệt các mốc thời gian (7 ngày ẩn danh PII, 30 ngày giữ attempts và idempotency window), lựa chọn migration `N04` và role DB `cb_notification_retention` trước khi triển khai migration/job.

## Consequences

- **Database & Migration:** Nếu chốt Phương án A, TV5 tạo migration `N04` mới (không sửa N01–N03), cập nhật ERD Notification và bổ sung kiểm thử `up -> down -> up` trên PostgreSQL 17.
- **API Contract:** Không thay đổi request/response của `POST /internal/notifications/email` và `GET /internal/notifications/:id` (§4.4–4.5).
- **Bảo mật & Vận hành:** Job retention chạy theo lô nhỏ trong transaction ngắn (`FOR UPDATE SKIP LOCKED`), tuyệt đối không log `recipient_email`, `recipient_name`, token hay `qrToken`. Thay đổi quyền DB thực hiện qua quy trình `DB-GOV-01` / `DB-SEC-01` của TV1.
- **Kế hoạch kiểm thử bằng dữ liệu giả (PostgreSQL 17 test DB):**
  1. **Terminal payload cleanup:** `QUEUED -> SENT` và `QUEUED -> FAILED` phải xóa `payload_ciphertext`, `payload_key_version` và gán `terminal_at`.
  2. **Ẩn danh mốc 7 ngày:** bản ghi `SENT` và `FAILED` (gồm cả `FAILED` 0 attempt do Auth hết hạn) có `terminal_at <= now() - interval '7 days'` được ẩn danh `recipient_email`/`recipient_name` và gán `pii_anonymized_at`; bản ghi `QUEUED` hoặc terminal dưới 7 ngày giữ nguyên.
  3. **Tính idempotent của job ẩn danh:** chạy job 2 lần liên tiếp không sửa lại `pii_anonymized_at` hay `terminal_at`.
  4. **Replay & tra cứu sau ẩn danh (ngày 8–30):** dòng đã ẩn danh vẫn giữ `idempotency_key` và `payload_fingerprint`; gửi lại cùng payload nhận `202 QUEUED` cùng `notificationId`, khác payload nhận `409 IDEMPOTENCY_CONFLICT`; `GET /internal/notifications/:id` vẫn trả đúng 4 trường trạng thái.
  5. **Purge mốc 30 ngày đúng thứ tự FK `ON DELETE RESTRICT`:** xóa `notification_attempts` trước rồi xóa `notification_messages` đủ 30 ngày; bản ghi dưới 30 ngày và `notification_templates` giữ nguyên.
  6. **Kiểm thử quyền âm tính (`DB-SEC-01`):** `cb_notification_app` bị từ chối khi `DELETE`; `cb_notification_retention` bị từ chối khi ghi `notification_templates` hoặc kết nối `core_db`/`payment_db`.
