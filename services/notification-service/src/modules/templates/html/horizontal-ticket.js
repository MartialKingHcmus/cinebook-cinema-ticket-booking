import { BRAND, escapeHtml, formatVietnamDateParts } from './components.js';

function padTwo(num) {
  return String(num).padStart(2, '0');
}

export function renderHorizontalTicketCard({
  movieTitle,
  cinemaName,
  roomName,
  showtimeStartIso,
  seatCode,
  ticketCode,
  ticketIndex,
  totalTickets,
  posterUrl,
  backdropUrl,
  qrImageUrl,
}) {
  const { full } = formatVietnamDateParts(showtimeStartIso);
  const indexLabel = `Vé ${padTwo(ticketIndex)}/${padTwo(totalTickets)}`;

  const bgImageCss = backdropUrl
    ? `background-image:linear-gradient(100deg,rgba(47,27,32,0.92) 0%,rgba(47,27,32,0.80) 56%,rgba(36,19,23,0.94) 100%),url('${escapeHtml(backdropUrl)}');background-size:cover;background-position:center;`
    : `background-image:linear-gradient(135deg,${BRAND.wine} 0%,${BRAND.wineSoft} 55%,${BRAND.wineDeep} 100%);`;

  const posterHtml = posterUrl
    ? `<img src="${escapeHtml(posterUrl)}" alt="${escapeHtml(movieTitle)}" width="84" height="126" class="cb-poster-img" style="display:block;width:84px;max-width:100%;height:auto;border-radius:6px;border:1px solid ${BRAND.gold};background-color:${BRAND.wineSoft};color:${BRAND.gold};font-family:${BRAND.fontFamily};font-size:10px;text-align:center;" />`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="84" height="126" class="cb-poster-img" style="width:84px;height:126px;border-radius:6px;border:1px solid ${BRAND.gold};background-color:${BRAND.wineSoft};">
        <tr>
          <td align="center" valign="middle" style="font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:1px;color:${BRAND.gold};text-align:center;padding:4px;">
            CINE<br/>BOOK
          </td>
        </tr>
      </table>`;

  const qrContentHtml = qrImageUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;background-color:#FFFFFF;border:1px solid #E4D8C4;border-radius:6px;max-width:100%;">
        <tr>
          <td class="cb-qr-box" style="padding:6px;background-color:#FFFFFF;border-radius:6px;">
            <img src="${escapeHtml(qrImageUrl)}" alt="Mã QR vé ${escapeHtml(ticketCode)}" width="112" height="112" class="cb-qr-img" style="display:block;width:112px;max-width:100%;height:auto;border:0;background-color:#FFFFFF;color:${BRAND.wine};font-family:${BRAND.fontFamily};font-size:9px;text-align:center;" />
          </td>
        </tr>
      </table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;background-color:#FFFFFF;border:1px dashed ${BRAND.tearDash};border-radius:6px;width:100%;max-width:116px;">
        <tr>
          <td align="center" valign="middle" style="padding:16px 6px;font-family:${BRAND.fontFamily};font-size:10px;line-height:14px;color:${BRAND.textSecondary};text-align:center;">
            Mở tệp <strong>PDF</strong><br/>đính kèm để quét QR
          </td>
        </tr>
      </table>`;

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;margin:0 0 14px 0;border:1px solid ${BRAND.goldBorder};border-radius:10px;overflow:hidden;background-color:${BRAND.wine};">
  <tr>
    <td width="72%" valign="top" bgcolor="${BRAND.wine}" class="cb-ticket-left cb-ticket-main" style="width:72%;background-color:${BRAND.wine};${bgImageCss}padding:14px 12px 14px 14px;vertical-align:middle;border-right:2px dashed ${BRAND.tearDash};overflow:hidden;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;table-layout:fixed;">
        <tr>
          <td width="94" valign="middle" class="cb-poster-cell" style="width:94px;padding:0 12px 0 0;vertical-align:middle;">
            ${posterHtml}
          </td>
          <td valign="middle" style="vertical-align:middle;min-width:0;overflow:hidden;word-wrap:break-word;overflow-wrap:break-word;">
            <p class="cb-ticket-kicker" style="margin:0 0 4px 0;font-family:${BRAND.fontFamily};font-size:10px;font-weight:bold;letter-spacing:1.6px;color:${BRAND.gold};text-transform:uppercase;">
              CINEBOOK
            </p>
            <p class="cb-movie-title" style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:17px;line-height:21px;font-weight:bold;color:#FFFFFF;word-break:break-word;">
              ${escapeHtml(movieTitle)}
            </p>
            <p class="cb-ticket-meta" style="margin:0 0 3px 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:16px;color:#F6E7D2;word-break:break-word;">
              ${escapeHtml(cinemaName)}
            </p>
            <p class="cb-ticket-meta" style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:16px;color:${BRAND.gold};font-weight:bold;">
              ${escapeHtml(full)}
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;table-layout:fixed;border-top:1px solid rgba(234,196,110,0.35);">
              <tr>
                <td valign="bottom" class="cb-ticket-room" style="padding-top:6px;font-family:${BRAND.fontFamily};font-size:11px;line-height:15px;color:#E6D7C3;word-break:break-word;">
                  ${escapeHtml(roomName)}<br/>
                  <span style="color:#C9B6A0;">${escapeHtml(indexLabel)}</span>
                </td>
                <td align="right" valign="bottom" width="42%" style="width:42%;padding-top:6px;text-align:right;">
                  <span style="display:block;font-family:${BRAND.fontFamily};font-size:9px;letter-spacing:0.6px;color:#E6D7C3;text-transform:uppercase;">GHẾ</span>
                  <span class="cb-ticket-seat" style="font-family:${BRAND.fontFamily};font-size:22px;line-height:24px;font-weight:bold;color:${BRAND.gold};">${escapeHtml(seatCode)}</span>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
    <td width="28%" valign="middle" align="center" bgcolor="${BRAND.stubBg}" class="cb-ticket-stub" style="width:28%;background-color:${BRAND.stubBg};padding:12px 8px;text-align:center;vertical-align:middle;overflow:hidden;">
      ${qrContentHtml}
      <p class="cb-ticket-code-label" style="margin:8px 0 2px 0;font-family:${BRAND.fontFamily};font-size:9px;font-weight:bold;letter-spacing:0.8px;color:${BRAND.textMuted};text-transform:uppercase;">
        MÃ VÉ
      </p>
      <p class="cb-ticket-code" style="margin:0;font-family:${BRAND.monoFamily};font-size:11px;line-height:14px;font-weight:bold;color:${BRAND.wine};word-break:break-all;">
        ${escapeHtml(ticketCode)}
      </p>
    </td>
  </tr>
</table>`;
}
