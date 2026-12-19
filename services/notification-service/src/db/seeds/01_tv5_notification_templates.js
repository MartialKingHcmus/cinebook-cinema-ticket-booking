// Plain-text placeholders follow §4.4. The worker must format lists and dates,
// render only ticket/seat labels for {{tickets}} and attach QR images separately.
const templates = [
  {
    id: '50000000-0000-4000-8000-000000000001',
    code: 'VERIFY_EMAIL',
    version: 1,
    subject_template: 'Xác thực địa chỉ email của bạn trên Cinebook',
    body_template: `Chào {{recipientName}},

Để hoàn tất đăng ký Cinebook, bạn hãy mở liên kết sau trước {{expiresAt}}:
{{actionUrl}}

Nếu bạn không đăng ký tài khoản này, hãy bỏ qua email này.`,
  },
  {
    id: '50000000-0000-4000-8000-000000000002',
    code: 'PASSWORD_RESET',
    version: 1,
    subject_template: 'Đặt lại mật khẩu Cinebook',
    body_template: `Chào {{recipientName}},

Bạn có thể đặt mật khẩu mới cho tài khoản Cinebook bằng liên kết sau trước {{expiresAt}}:
{{actionUrl}}

Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này. Đừng chia sẻ liên kết với người khác.`,
  },
  {
    id: '50000000-0000-4000-8000-000000000003',
    code: 'BOOKING_TICKETS_QR',
    version: 1,
    subject_template: 'Cinebook đã xác nhận đặt vé của bạn',
    body_template: `Chào {{recipientName}},

Cinebook đã xác nhận đơn {{bookingCode}} của bạn.

Phim: {{movieTitle}}
Rạp: {{cinemaName}}
Phòng: {{roomName}}
Suất chiếu: {{showtimeStartIso}}
Ghế: {{seats}}
Combo: {{combos}}
Tổng tiền: {{totalVnd}} VND

Danh sách vé:
{{tickets}}

Khi vào rạp, bạn vui lòng xuất trình mã QR đính kèm của từng vé.`,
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
