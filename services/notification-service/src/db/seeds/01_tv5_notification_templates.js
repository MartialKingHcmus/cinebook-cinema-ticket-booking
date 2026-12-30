// Plain-text placeholders follow §4.4. The worker must format lists and dates
// (Asia/Ho_Chi_Minh), render only ticket/seat labels for {{tickets}}, escape
// HTML when rendering rich emails, and attach/inline QR images separately.
const refundDetails = `Mã đặt vé: {{bookingCode}}
Phim: {{movieTitle}}
Rạp: {{cinemaName}} · {{roomName}}
Suất chiếu: {{showtimeStartIso}}

Số tiền đã hoàn: {{refundedAmountVnd}} VND
Thời điểm hoàn tiền: {{refundedAt}}

Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé khi liên hệ với rạp.

Trân trọng,
Đội ngũ Cinebook`;

const templates = [
  {
    id: '50000000-0000-4000-8000-000000000004',
    code: 'BOOKING_CANCELLED',
    version: 1,
    subject_template: '[Cinebook] Hủy vé và hoàn tiền thành công',
    body_template: `Chào {{recipientName}},

Cinebook đã hủy đơn và hoàn lại toàn bộ số tiền bạn đã thanh toán.
Tất cả vé và mã QR của đơn này đã hết hiệu lực.

${refundDetails}`,
  },
  {
    id: '50000000-0000-4000-8000-000000000005',
    code: 'LATE_PAYMENT_REFUNDED',
    version: 1,
    subject_template: '[Cinebook] Hoàn tiền do đặt vé hết hạn',
    body_template: `Chào {{recipientName}},

Khi Cinebook nhận được xác nhận thanh toán, ghế của bạn không còn được giữ.
Cinebook chưa phát hành vé cho đơn này và đã hoàn lại toàn bộ số tiền bạn đã thanh toán.

${refundDetails}`,
  },
  {
    id: '50000000-0000-4000-8000-000000000006',
    code: 'REFUND_REJECTED',
    version: 1,
    subject_template: '[Cinebook] Yêu cầu hoàn tiền bị từ chối',
    body_template: `Chào {{recipientName}},

Sau khi đối soát giao dịch, Cinebook chưa thể hoàn tiền cho yêu cầu của bạn.
Đơn đặt vé vẫn còn hiệu lực nếu chưa đến giờ chiếu. Bạn có thể sử dụng vé hiện tại hoặc liên hệ rạp để được hỗ trợ.

Mã đặt vé: {{bookingCode}}
Phim: {{movieTitle}}
Rạp: {{cinemaName}} · {{roomName}}
Suất chiếu: {{showtimeStartIso}}

Số tiền giao dịch: {{amountVnd}} VND
Thời điểm xử lý: {{rejectedAt}}

Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé khi liên hệ với rạp.

Trân trọng,
Đội ngũ Cinebook`,
  },
  {
    id: '50000000-0000-4000-8000-000000000007',
    code: 'CANCELLATION_RECEIVED',
    version: 1,
    subject_template: '[Cinebook] Đã tiếp nhận yêu cầu hủy vé',
    body_template: `Chào {{recipientName}},

Cinebook đã tiếp nhận yêu cầu hủy vé và hoàn tiền của bạn.
Yêu cầu hiện đang chờ quản trị viên đối soát giao dịch. Chúng tôi sẽ gửi email thông báo ngay khi có kết quả.

Mã đặt vé: {{bookingCode}}
Phim: {{movieTitle}}
Rạp: {{cinemaName}} · {{roomName}}
Suất chiếu: {{showtimeStartIso}}

Số tiền dự kiến hoàn: {{amountVnd}} VND
Thời điểm tiếp nhận: {{requestedAt}}

Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé khi liên hệ với rạp.

Trân trọng,
Đội ngũ Cinebook`,
  },
  {
    id: '50000000-0000-4000-8000-000000000001',
    code: 'VERIFY_EMAIL',
    version: 1,
    subject_template: '[Cinebook] Xác thực địa chỉ email tài khoản của bạn',
    body_template: `Chào {{recipientName}},

Cảm ơn bạn đã đăng ký tài khoản tại Cinebook.
Để hoàn tất đăng ký tài khoản Cinebook, vui lòng truy cập liên kết xác thực bên dưới:

{{actionUrl}}

Lưu ý:
- Liên kết chỉ sử dụng một lần và có hiệu lực đến {{expiresAt}}.
- Không chia sẻ liên kết này cho người khác.
- Nếu bạn không thực hiện đăng ký này, vui lòng bỏ qua email.

Trân trọng,
Đội ngũ Cinebook`,
  },
  {
    id: '50000000-0000-4000-8000-000000000002',
    code: 'PASSWORD_RESET',
    version: 1,
    subject_template: '[Cinebook] Yêu cầu đặt lại mật khẩu',
    body_template: `Chào {{recipientName}},

Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản Cinebook của bạn.
Vui lòng mở liên kết bên dưới để tạo mật khẩu mới:

{{actionUrl}}

Lưu ý bảo mật:
- Liên kết chỉ sử dụng một lần và hết hạn vào {{expiresAt}}.
- Sau khi đặt lại mật khẩu thành công, tất cả phiên đăng nhập hiện tại sẽ bị vô hiệu hóa.
- Không chia sẻ liên kết này cho bất kỳ ai. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.

Trân trọng,
Đội ngũ Cinebook`,
  },
  {
    id: '50000000-0000-4000-8000-000000000003',
    code: 'BOOKING_TICKETS_QR',
    version: 1,
    subject_template: '[Cinebook] Đặt vé thành công – Vé điện tử của bạn',
    body_template: `Chào {{recipientName}},

Đơn đặt vé của bạn tại Cinebook đã được xác nhận thành công.

==============================
MÃ ĐẶT VÉ: {{bookingCode}}
==============================

THÔNG TIN SUẤT CHIẾU
- Phim: {{movieTitle}}
- Rạp: {{cinemaName}}
- Phòng chiếu: {{roomName}}
- Suất chiếu: {{showtimeStartIso}}
- Ghế: {{seats}}
- Combo bắp nước: {{combos}}
- Tổng thanh toán: {{totalVnd}} VND

VÉ ĐIỆN TỬ & MÃ QR
{{tickets}}

HƯỚNG DẪN VÀO RẠP & CHÍNH SÁCH
- Xuất trình mã QR của từng vé (hiển thị/đính kèm trong email này) cho nhân viên tại cửa soát vé; không cần in vé giấy.
- Cinebook khuyến khích bạn có mặt trước giờ chiếu 15 phút để thuận tiện cho việc soát vé.
- Mỗi mã QR chỉ có hiệu lực soát vé một lần — vui lòng không chia sẻ mã QR hoặc mã đặt vé cho người khác.
- Bạn có thể yêu cầu hủy đơn và hoàn tiền trước giờ chiếu ít nhất 2 tiếng, với điều kiện chưa có vé nào trong đơn được sử dụng.

Chúc bạn có trải nghiệm xem phim tuyệt vời!
Đội ngũ Cinebook`,
  },
];

export async function seed(knex) {
  await knex.transaction(async (trx) => {
    // Preserve both historical versions and any newer active version.
    await trx('notification_templates').insert(templates).onConflict().ignore();

    const activeCodes = await trx('notification_templates').where({ active: true }).pluck('code');
    for (const { code } of templates) {
      if (!activeCodes.includes(code)) {
        throw new Error(`No active template for ${code}. Check existing IDs and versions.`);
      }
    }
  });
}
