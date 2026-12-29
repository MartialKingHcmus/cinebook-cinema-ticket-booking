import {
  BRAND,
  escapeHtml,
  renderCtaButton,
  renderNotesBlock,
  renderStatusBadge,
  sanitizeEmailHttpUrl,
} from './components.js';
import { renderEmailLayout } from './layout.js';

export function renderAuthEmailHtml({
  templateCode,
  recipientName,
  actionUrl,
  expiresAtLabel,
  webOrigin,
  logoUrl,
}) {
  const isVerify = templateCode === 'VERIFY_EMAIL';
  const safeActionUrl = sanitizeEmailHttpUrl(actionUrl);

  const badgeHtml = isVerify
    ? renderStatusBadge({
        symbol: '✉',
        label: 'Xác thực tài khoản',
        color: BRAND.success,
        bgColor: BRAND.successBg,
      })
    : renderStatusBadge({
        symbol: '!',
        label: 'Bảo mật tài khoản',
        color: BRAND.warning,
        bgColor: BRAND.warningBg,
      });

  const heading = isVerify ? 'Xác thực địa chỉ email' : 'Đặt lại mật khẩu';
  const intro = isVerify
    ? 'Cảm ơn bạn đã đăng ký tài khoản tại Cinebook. Vui lòng nhấn nút bên dưới để hoàn tất kích hoạt tài khoản của bạn.'
    : 'Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản Cinebook của bạn. Nhấn nút bên dưới để tạo mật khẩu mới.';
  const ctaLabel = isVerify ? 'Xác thực email' : 'Đặt lại mật khẩu';
  const notes = isVerify
    ? [
        `Liên kết chỉ sử dụng một lần và có hiệu lực đến ${expiresAtLabel}.`,
        'Không chia sẻ liên kết này cho người khác.',
        'Nếu bạn không thực hiện đăng ký tài khoản, vui lòng bỏ qua email này.',
      ]
    : [
        `Liên kết chỉ sử dụng một lần và hết hạn vào ${expiresAtLabel}.`,
        'Sau khi đặt lại mật khẩu thành công, tất cả phiên đăng nhập hiện tại sẽ bị vô hiệu hóa.',
        'Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.',
      ];

  const bodyHtml = `${badgeHtml}
<h1 style="margin:0 0 12px 0;font-family:${BRAND.fontFamily};font-size:22px;line-height:28px;font-weight:bold;color:${BRAND.wine};text-align:center;">
  ${escapeHtml(heading)}
</h1>
<p style="margin:0 0 10px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:22px;color:${BRAND.textPrimary};">
  Xin chào <strong>${escapeHtml(recipientName)}</strong>,
</p>
<p style="margin:0 0 16px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:22px;color:${BRAND.textSecondary};">
  ${escapeHtml(intro)}
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${BRAND.creamBg};border:1px solid ${BRAND.border};border-radius:8px;margin:16px 0 8px 0;">
  <tr>
    <td align="center" style="padding:12px 16px;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};">
      Thời hạn hiệu lực:<br/>
      <strong style="font-size:14px;color:${BRAND.wine};">${escapeHtml(expiresAtLabel)}</strong>
    </td>
  </tr>
</table>
${renderCtaButton({ label: ctaLabel, url: safeActionUrl, bgColor: BRAND.cta })}
${
  safeActionUrl
    ? `<p style="margin:18px 0 6px 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textMuted};text-align:center;">
  Nếu nút trên không hoạt động, sao chép liên kết bên dưới vào trình duyệt:
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#FAF6F0;border:1px solid ${BRAND.border};border-radius:6px;">
  <tr>
    <td align="center" style="padding:10px 14px;text-align:center;font-family:${BRAND.monoFamily};font-size:11px;line-height:16px;color:${BRAND.cta};word-break:break-all;">
      <a href="${escapeHtml(safeActionUrl)}" target="_blank" rel="noopener noreferrer" style="color:${BRAND.cta};text-decoration:underline;word-break:break-all;">${escapeHtml(safeActionUrl)}</a>
    </td>
  </tr>
</table>`
    : ''
}
${renderNotesBlock({ title: isVerify ? 'Lưu ý' : 'Lưu ý bảo mật', items: notes })}`;

  return renderEmailLayout({
    title: heading,
    preheader: `${heading} — có hiệu lực đến ${expiresAtLabel}`,
    bodyHtml,
    webOrigin,
    logoUrl,
  });
}
