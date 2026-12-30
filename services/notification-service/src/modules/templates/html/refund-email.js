import { normalizeEmailArtworkUrl, normalizeSafeOrigin } from '../movie-artwork.js';
import {
  BRAND,
  escapeHtml,
  formatVietnamDateParts,
  renderCtaButton,
  renderDetailRow,
  renderPosterFallbackBox,
  renderStatusBadge,
} from './components.js';
import { renderEmailLayout } from './layout.js';

export function renderRefundEmailHtml({
  templateCode,
  recipientName,
  payload,
  refundedAmountLabel,
  webOrigin,
  logoUrl,
}) {
  const simulated = payload.refundMethod === 'MANUAL_SIMULATED';
  const isCancelled = templateCode === 'BOOKING_CANCELLED';
  const safeWebOrigin = normalizeSafeOrigin(webOrigin);
  const posterUrl = normalizeEmailArtworkUrl(payload.posterUrl, { webOrigin: safeWebOrigin });
  const showtime = formatVietnamDateParts(payload.showtimeStartIso);
  const refundedAt = formatVietnamDateParts(payload.refundedAt);
  const ctaUrl = safeWebOrigin ? `${safeWebOrigin}${isCancelled ? '/movies' : '/showtimes'}` : null;

  const badgeHtml = isCancelled
    ? renderStatusBadge({
        symbol: '✓',
        label: simulated
          ? 'Sandbox · Hủy vé và hoàn tiền mô phỏng'
          : 'Hủy vé và hoàn tiền thành công',
        color: BRAND.success,
        bgColor: BRAND.successBg,
      })
    : renderStatusBadge({
        symbol: '!',
        label: 'Hoàn tiền do đặt vé hết hạn',
        color: BRAND.warning,
        bgColor: BRAND.warningBg,
      });

  const leadText = simulated
    ? 'Cinebook đã hủy vé. Đây là giao dịch mô phỏng trên Sandbox. Không có chuyển tiền thực tế.'
    : isCancelled
      ? 'Cinebook đã hủy đơn và hoàn lại toàn bộ số tiền bạn đã thanh toán.'
      : 'Khi Cinebook nhận được xác nhận thanh toán, ghế của bạn không còn được giữ. Cinebook chưa phát hành vé cho đơn này và đã hoàn lại toàn bộ số tiền bạn đã thanh toán.';

  const noticeText = isCancelled
    ? 'Tất cả vé và mã QR của đơn này đã hết hiệu lực.'
    : 'Đơn này chưa được phát hành vé và không có mã QR hiệu lực.';

  const posterHtml = posterUrl
    ? `<img src="${escapeHtml(posterUrl)}" alt="${escapeHtml(payload.movieTitle)}" width="64" height="96" style="display:block;width:64px;height:96px;object-fit:cover;border-radius:6px;border:1px solid ${BRAND.goldBorder};background-color:${BRAND.wineSoft};color:${BRAND.gold};font-family:${BRAND.fontFamily};font-size:10px;text-align:center;" />`
    : renderPosterFallbackBox({ width: 64, height: 96, fontSize: 13 });

  const bodyHtml = `${badgeHtml}
<p style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textPrimary};">
  Xin chào <strong>${escapeHtml(recipientName)}</strong>,
</p>
<p style="margin:0 0 18px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textSecondary};">
  ${escapeHtml(leadText)}
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${BRAND.creamBg};border:1px solid ${BRAND.border};border-radius:10px;">
  <tr>
    <td width="76" valign="middle" style="width:76px;padding:14px 0 14px 14px;">
      ${posterHtml}
    </td>
    <td valign="middle" style="padding:14px 14px 14px 12px;">
      <p style="margin:0 0 4px 0;font-family:${BRAND.fontFamily};font-size:16px;line-height:21px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(payload.movieTitle)}
      </p>
      <p style="margin:0 0 3px 0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(payload.cinemaName)} &middot; ${escapeHtml(payload.roomName)}
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;font-weight:bold;color:${BRAND.cta};">
        ${escapeHtml(showtime.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${isCancelled ? BRAND.successBg : BRAND.warningBg};border:1px solid ${isCancelled ? BRAND.success : BRAND.warning};border-radius:10px;">
  <tr>
    <td align="center" style="padding:18px 16px;text-align:center;">
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:1px;color:${isCancelled ? BRAND.success : BRAND.warning};text-transform:uppercase;">
        ${simulated ? 'Số tiền mô phỏng' : 'Số tiền đã hoàn'}
      </p>
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:26px;line-height:32px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(refundedAmountLabel)} ₫
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(refundedAt.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;border-collapse:collapse;">
  ${renderDetailRow({ label: 'Mã đặt vé', value: payload.bookingCode, mono: true, bold: true })}
  ${isCancelled && payload.reasonLabel ? renderDetailRow({ label: 'Lý do hủy', value: payload.reasonLabel }) : ''}
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 8px 0;background-color:#FAF6F0;border-left:3px solid ${isCancelled ? BRAND.cta : BRAND.warning};border-radius:4px;">
  <tr>
    <td style="padding:10px 14px;font-family:${BRAND.fontFamily};font-size:13px;line-height:19px;font-weight:bold;color:${BRAND.wine};">
      ${escapeHtml(noticeText)}
    </td>
  </tr>
</table>
${
  ctaUrl
    ? renderCtaButton({
        label: isCancelled ? 'Khám phá phim' : 'Xem lịch chiếu',
        url: ctaUrl,
        bgColor: BRAND.cta,
      })
    : ''
}
<p style="margin:18px 0 0 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textMuted};text-align:center;">
  Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé <strong>${escapeHtml(payload.bookingCode)}</strong> khi liên hệ với rạp.
</p>`;

  return renderEmailLayout({
    title: isCancelled
      ? simulated
        ? 'Sandbox · Hủy vé và hoàn tiền mô phỏng'
        : 'Hủy vé và hoàn tiền thành công'
      : 'Hoàn tiền do đặt vé hết hạn',
    preheader: simulated
      ? 'Hoàn tiền mô phỏng trên Sandbox. Không có chuyển tiền thực tế.'
      : `${isCancelled ? 'Đã hủy vé và hoàn' : 'Đã hoàn tiền'} ${refundedAmountLabel} ₫ — ${payload.bookingCode}`,
    bodyHtml,
    webOrigin: safeWebOrigin,
    logoUrl,
  });
}

export function renderRefundRejectedEmailHtml({
  recipientName,
  payload,
  amountLabel,
  webOrigin,
  logoUrl,
}) {
  const safeWebOrigin = normalizeSafeOrigin(webOrigin);
  const posterUrl = normalizeEmailArtworkUrl(payload.posterUrl, { webOrigin: safeWebOrigin });
  const showtime = formatVietnamDateParts(payload.showtimeStartIso);
  const rejectedAt = formatVietnamDateParts(payload.rejectedAt);
  const ctaUrl = safeWebOrigin
    ? `${safeWebOrigin}/bookings/${encodeURIComponent(payload.bookingCode)}`
    : null;

  const badgeHtml = renderStatusBadge({
    symbol: '!',
    label: 'Yêu cầu hoàn tiền bị từ chối',
    color: BRAND.warning,
    bgColor: BRAND.warningBg,
  });

  const posterHtml = posterUrl
    ? `<img src="${escapeHtml(posterUrl)}" alt="${escapeHtml(payload.movieTitle)}" width="64" height="96" style="display:block;width:64px;height:96px;object-fit:cover;border-radius:6px;border:1px solid ${BRAND.goldBorder};background-color:${BRAND.wineSoft};color:${BRAND.gold};font-family:${BRAND.fontFamily};font-size:10px;text-align:center;" />`
    : renderPosterFallbackBox({ width: 64, height: 96, fontSize: 13 });

  const bodyHtml = `${badgeHtml}
<p style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textPrimary};">
  Xin chào <strong>${escapeHtml(recipientName)}</strong>,
</p>
<p style="margin:0 0 18px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textSecondary};">
  Sau khi đối soát giao dịch, Cinebook chưa thể hoàn tiền cho yêu cầu của bạn.
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${BRAND.creamBg};border:1px solid ${BRAND.border};border-radius:10px;">
  <tr>
    <td width="76" valign="middle" style="width:76px;padding:14px 0 14px 14px;">
      ${posterHtml}
    </td>
    <td valign="middle" style="padding:14px 14px 14px 12px;">
      <p style="margin:0 0 4px 0;font-family:${BRAND.fontFamily};font-size:16px;line-height:21px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(payload.movieTitle)}
      </p>
      <p style="margin:0 0 3px 0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(payload.cinemaName)} &middot; ${escapeHtml(payload.roomName)}
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;font-weight:bold;color:${BRAND.cta};">
        ${escapeHtml(showtime.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${BRAND.warningBg};border:1px solid ${BRAND.warning};border-radius:10px;">
  <tr>
    <td align="center" style="padding:18px 16px;text-align:center;">
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:1px;color:${BRAND.warning};text-transform:uppercase;">
        Số tiền giao dịch
      </p>
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:26px;line-height:32px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(amountLabel)} ₫
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(rejectedAt.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;border-collapse:collapse;">
  ${renderDetailRow({ label: 'Mã đặt vé', value: payload.bookingCode, mono: true, bold: true })}
  ${payload.reasonLabel ? renderDetailRow({ label: 'Lý do từ chối', value: payload.reasonLabel }) : ''}
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 8px 0;background-color:#FAF6F0;border-left:3px solid ${BRAND.warning};border-radius:4px;">
  <tr>
    <td style="padding:10px 14px;font-family:${BRAND.fontFamily};font-size:13px;line-height:19px;font-weight:bold;color:${BRAND.wine};">
      Đơn đặt vé vẫn còn hiệu lực nếu chưa đến giờ chiếu. Bạn có thể sử dụng vé hiện tại hoặc liên hệ rạp để được hỗ trợ.
    </td>
  </tr>
</table>
${
  ctaUrl
    ? renderCtaButton({
        label: 'Tra cứu vé',
        url: ctaUrl,
        bgColor: BRAND.cta,
      })
    : ''
}
<p style="margin:18px 0 0 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textMuted};text-align:center;">
  Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé <strong>${escapeHtml(payload.bookingCode)}</strong> khi liên hệ với rạp.
</p>`;

  return renderEmailLayout({
    title: 'Yêu cầu hoàn tiền bị từ chối',
    preheader: `Yêu cầu hoàn tiền chưa được chấp thuận — ${payload.bookingCode}`,
    bodyHtml,
    webOrigin: safeWebOrigin,
    logoUrl,
  });
}

export function renderCancellationReceivedEmailHtml({
  recipientName,
  payload,
  amountLabel,
  webOrigin,
  logoUrl,
}) {
  const safeWebOrigin = normalizeSafeOrigin(webOrigin);
  const posterUrl = normalizeEmailArtworkUrl(payload.posterUrl, { webOrigin: safeWebOrigin });
  const showtime = formatVietnamDateParts(payload.showtimeStartIso);
  const requestedAt = formatVietnamDateParts(payload.requestedAt);
  const ctaUrl = safeWebOrigin
    ? `${safeWebOrigin}/bookings/${encodeURIComponent(payload.bookingCode)}`
    : null;

  const badgeHtml = renderStatusBadge({
    symbol: '•',
    label: 'Đã tiếp nhận yêu cầu hủy',
    color: BRAND.warning,
    bgColor: BRAND.warningBg,
  });

  const posterHtml = posterUrl
    ? `<img src="${escapeHtml(posterUrl)}" alt="${escapeHtml(payload.movieTitle)}" width="64" height="96" style="display:block;width:64px;height:96px;object-fit:cover;border-radius:6px;border:1px solid ${BRAND.goldBorder};background-color:${BRAND.wineSoft};color:${BRAND.gold};font-family:${BRAND.fontFamily};font-size:10px;text-align:center;" />`
    : renderPosterFallbackBox({ width: 64, height: 96, fontSize: 13 });

  const bodyHtml = `${badgeHtml}
<p style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textPrimary};">
  Xin chào <strong>${escapeHtml(recipientName)}</strong>,
</p>
<p style="margin:0 0 18px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textSecondary};">
  Cinebook đã tiếp nhận yêu cầu hủy vé và hoàn tiền của bạn. Yêu cầu hiện đang chờ quản trị viên đối soát giao dịch.
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${BRAND.creamBg};border:1px solid ${BRAND.border};border-radius:10px;">
  <tr>
    <td width="76" valign="middle" style="width:76px;padding:14px 0 14px 14px;">
      ${posterHtml}
    </td>
    <td valign="middle" style="padding:14px 14px 14px 12px;">
      <p style="margin:0 0 4px 0;font-family:${BRAND.fontFamily};font-size:16px;line-height:21px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(payload.movieTitle)}
      </p>
      <p style="margin:0 0 3px 0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(payload.cinemaName)} &middot; ${escapeHtml(payload.roomName)}
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:13px;line-height:18px;font-weight:bold;color:${BRAND.cta};">
        ${escapeHtml(showtime.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;background-color:${BRAND.warningBg};border:1px solid ${BRAND.warning};border-radius:10px;">
  <tr>
    <td align="center" style="padding:18px 16px;text-align:center;">
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:1px;color:${BRAND.warning};text-transform:uppercase;">
        Số tiền dự kiến hoàn
      </p>
      <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:26px;line-height:32px;font-weight:bold;color:${BRAND.wine};">
        ${escapeHtml(amountLabel)} ₫
      </p>
      <p style="margin:0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};">
        ${escapeHtml(requestedAt.full)}
      </p>
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px 0;border-collapse:collapse;">
  ${renderDetailRow({ label: 'Mã đặt vé', value: payload.bookingCode, mono: true, bold: true })}
  ${payload.reasonLabel ? renderDetailRow({ label: 'Lý do hủy', value: payload.reasonLabel }) : ''}
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 8px 0;background-color:#FAF6F0;border-left:3px solid ${BRAND.warning};border-radius:4px;">
  <tr>
    <td style="padding:10px 14px;font-family:${BRAND.fontFamily};font-size:13px;line-height:19px;font-weight:bold;color:${BRAND.wine};">
      Chúng tôi sẽ gửi email thông báo ngay khi hoàn tất đối soát. Trong thời gian chờ, vé hiện tại vẫn được giữ nguyên.
    </td>
  </tr>
</table>
${
  ctaUrl
    ? renderCtaButton({
        label: 'Theo dõi đơn vé',
        url: ctaUrl,
        bgColor: BRAND.cta,
      })
    : ''
}
<p style="margin:18px 0 0 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textMuted};text-align:center;">
  Nếu cần hỗ trợ, vui lòng cung cấp mã đặt vé <strong>${escapeHtml(payload.bookingCode)}</strong> khi liên hệ với rạp.
</p>`;

  return renderEmailLayout({
    title: 'Đã tiếp nhận yêu cầu hủy vé',
    preheader: `Đang chờ đối soát hoàn tiền — ${payload.bookingCode}`,
    bodyHtml,
    webOrigin: safeWebOrigin,
    logoUrl,
  });
}
