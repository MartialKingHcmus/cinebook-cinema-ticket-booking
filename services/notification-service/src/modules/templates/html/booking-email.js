import {
  normalizeEmailArtworkUrl,
  normalizeSafeOrigin,
  resolveEmailQrImageUrl,
} from '../movie-artwork.js';
import {
  BRAND,
  escapeHtml,
  renderCtaButton,
  renderDetailRow,
  renderNotesBlock,
  renderStatusBadge,
} from './components.js';
import { renderHorizontalTicketCard } from './horizontal-ticket.js';
import { renderEmailLayout } from './layout.js';

function padTwo(num) {
  return String(num).padStart(2, '0');
}

export function renderBookingEmailHtml({
  recipientName,
  payload,
  seatsLabel,
  combosLabel,
  totalVndLabel,
  webOrigin,
  emailQrOrigin,
  logoUrl,
}) {
  const safeWebOrigin = normalizeSafeOrigin(webOrigin);
  const lookupUrl = safeWebOrigin
    ? `${safeWebOrigin}/booking-lookup?code=${encodeURIComponent(payload.bookingCode)}`
    : null;
  const posterUrl = normalizeEmailArtworkUrl(payload.posterUrl, { webOrigin: safeWebOrigin });
  const backdropUrl = normalizeEmailArtworkUrl(payload.backdropUrl, { webOrigin: safeWebOrigin });
  const totalTickets = payload.tickets.length;
  const hasAnyEmailQr = payload.tickets.some((t) =>
    Boolean(resolveEmailQrImageUrl(t.qrImagePath, emailQrOrigin)),
  );

  const ticketsHtml = payload.tickets
    .map((ticket, index) =>
      renderHorizontalTicketCard({
        movieTitle: payload.movieTitle,
        cinemaName: payload.cinemaName,
        roomName: payload.roomName,
        showtimeStartIso: payload.showtimeStartIso,
        seatCode: ticket.seatCode,
        ticketCode: ticket.ticketCode,
        ticketIndex: index + 1,
        totalTickets,
        posterUrl,
        backdropUrl,
        qrImageUrl: resolveEmailQrImageUrl(ticket.qrImagePath, emailQrOrigin),
      }),
    )
    .join('');

  const qrInstruction = hasAnyEmailQr
    ? 'Xuất trình mã QR của từng vé khi vào rạp. Bạn cũng có thể mở tệp PDF đính kèm khi không có mạng.'
    : 'Vui lòng mở tệp PDF đính kèm để xem và quét mã QR của từng vé khi vào rạp (hỗ trợ quét ngoại tuyến).';

  const bodyHtml = `${renderStatusBadge({
    symbol: '✓',
    label: 'Đặt vé thành công',
    color: BRAND.success,
    bgColor: BRAND.successBg,
  })}
<p style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textPrimary};">
  Xin chào <strong>${escapeHtml(recipientName)}</strong>,
</p>
<p style="margin:0 0 18px 0;font-family:${BRAND.fontFamily};font-size:14px;line-height:21px;color:${BRAND.textSecondary};">
  Cảm ơn bạn đã lựa chọn Cinebook. Vé điện tử của bạn đã sẵn sàng.
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;table-layout:fixed;margin:0 0 22px 0;background-color:${BRAND.creamBg};border:1px solid ${BRAND.goldBorder};border-radius:8px;">
  <tr>
    <td width="40%" style="width:40%;padding:12px 12px;font-family:${BRAND.fontFamily};font-size:12px;font-weight:bold;letter-spacing:0.6px;color:${BRAND.textSecondary};text-transform:uppercase;">
      Mã đặt vé
    </td>
    <td width="60%" align="right" class="cb-booking-code" style="width:60%;padding:12px 12px;font-family:${BRAND.monoFamily};font-size:16px;font-weight:bold;letter-spacing:1px;color:${BRAND.wine};word-break:break-all;">
      ${escapeHtml(payload.bookingCode)}
    </td>
  </tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 12px 0;">
  <tr>
    <td style="font-family:${BRAND.fontFamily};font-size:12px;font-weight:bold;letter-spacing:1px;color:${BRAND.wine};text-transform:uppercase;">
      Vé điện tử của bạn
    </td>
    <td align="right">
      <span style="display:inline-block;padding:3px 10px;background-color:${BRAND.wine};color:${BRAND.gold};border-radius:999px;font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:0.6px;">
        ${escapeHtml(padTwo(totalTickets))} VÉ
      </span>
    </td>
  </tr>
</table>
${ticketsHtml}
<p style="margin:8px 0 0 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};text-align:center;">
  ${escapeHtml(qrInstruction)}
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:22px 0 16px 0;">
  <tr>
    <td style="border-top:2px dashed ${BRAND.tearDash};font-size:1px;line-height:1px;">&nbsp;</td>
  </tr>
</table>
<p style="margin:0 0 10px 0;font-family:${BRAND.fontFamily};font-size:12px;font-weight:bold;letter-spacing:1px;color:${BRAND.wine};text-transform:uppercase;">
  Chi tiết thanh toán
</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
  ${renderDetailRow({ label: 'Ghế', value: seatsLabel, bold: true })}
  ${renderDetailRow({ label: 'Combo bắp nước', value: combosLabel })}
  <tr>
    <td style="padding:10px 0 4px 0;border-top:1px solid ${BRAND.border};font-family:${BRAND.fontFamily};font-size:14px;font-weight:bold;color:${BRAND.wine};">
      Tổng thanh toán
    </td>
    <td align="right" style="padding:10px 0 4px 0;border-top:1px solid ${BRAND.border};font-family:${BRAND.fontFamily};font-size:17px;font-weight:bold;color:${BRAND.cta};">
      ${escapeHtml(totalVndLabel)} ₫
    </td>
  </tr>
</table>
${lookupUrl ? renderCtaButton({ label: 'Tra cứu vé', url: lookupUrl, bgColor: BRAND.cta }) : ''}
${renderNotesBlock({
  title: 'Lưu ý khi đến rạp',
  items: [
    'Có mặt trước giờ chiếu 15 phút để thuận tiện soát vé.',
    'Mỗi mã QR chỉ được sử dụng một lần.',
    'Không chia sẻ vé hoặc mã đặt vé cho người khác.',
    'Bạn có thể yêu cầu hủy đơn và hoàn tiền trước giờ chiếu ít nhất 2 tiếng khi chưa có vé nào được sử dụng.',
  ],
})}`;

  return renderEmailLayout({
    title: `Vé điện tử ${payload.bookingCode} — ${payload.movieTitle}`,
    preheader: `Đặt vé thành công ${payload.bookingCode} · ${payload.movieTitle} (${totalTickets} vé)`,
    bodyHtml,
    webOrigin: safeWebOrigin,
    logoUrl,
  });
}
