import { normalizeSafeOrigin } from '../movie-artwork.js';
import { BRAND, escapeHtml, sanitizeEmailHttpUrl } from './components.js';

export function renderEmailLayout({
  title,
  preheader,
  bodyHtml,
  webOrigin,
  logoUrl,
  footerNote = 'Email tự động từ hệ thống đặt vé Cinebook. Vui lòng không trả lời email này.',
}) {
  const safeOrigin = normalizeSafeOrigin(webOrigin);
  const resolvedLogoUrl = sanitizeEmailHttpUrl(
    logoUrl ?? (safeOrigin ? `${safeOrigin}/cinebook-logo.png` : ''),
  );

  const brandHeaderHtml = resolvedLogoUrl
    ? `<img src="${escapeHtml(resolvedLogoUrl)}" alt="CINEBOOK" width="188" height="40" style="display:block;margin:0 auto;border:0;outline:none;text-decoration:none;height:auto;max-height:40px;width:auto;max-width:100%;font-family:${BRAND.fontFamily};font-size:22px;font-weight:bold;letter-spacing:4px;color:${BRAND.gold};" />`
    : `<span style="font-family:${BRAND.fontFamily};font-size:22px;font-weight:bold;letter-spacing:5px;color:${BRAND.gold};text-transform:uppercase;">CINEBOOK</span>`;

  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${escapeHtml(title)}</title>
<style type="text/css">
  html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; max-width: 100% !important; overflow-x: hidden !important; }
  body, table, td, p, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; box-sizing: border-box; }
  table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
  img { -ms-interpolation-mode: bicubic; border: 0; line-height: 100%; outline: none; text-decoration: none; max-width: 100%; }
  .cb-container { width: 100% !important; max-width: 600px !important; table-layout: fixed !important; }
  @media only screen and (max-width: 480px) {
    .cb-outer-pad { padding: 8px 6px !important; }
    .cb-card-pad { padding: 18px 10px !important; }
    .cb-header-pad { padding: 16px 12px !important; }
    .cb-ticket-main { padding: 9px 7px !important; }
    .cb-ticket-stub { padding: 8px 5px !important; width: 35% !important; }
    .cb-ticket-left { width: 65% !important; }
    .cb-poster-cell { width: 44px !important; padding-right: 7px !important; }
    .cb-poster-img { width: 38px !important; height: 57px !important; }
    .cb-movie-title { font-size: 12px !important; line-height: 15px !important; margin-bottom: 3px !important; }
    .cb-ticket-meta { font-size: 10px !important; line-height: 13px !important; margin-bottom: 2px !important; }
    .cb-ticket-seat { font-size: 15px !important; line-height: 17px !important; }
    .cb-ticket-room { font-size: 10px !important; line-height: 13px !important; }
    .cb-qr-img { width: 82px !important; height: 82px !important; max-width: 100% !important; }
    .cb-qr-box { padding: 3px !important; }
    .cb-ticket-code { font-size: 9px !important; letter-spacing: 0 !important; line-height: 12px !important; }
    .cb-ticket-code-label { font-size: 8px !important; margin-top: 5px !important; }
    .cb-ticket-kicker { font-size: 8px !important; letter-spacing: 1px !important; margin-bottom: 2px !important; }
    .cb-booking-code { font-size: 13px !important; letter-spacing: 0.4px !important; }
    .cb-badge-td { font-size: 10px !important; padding: 6px 12px !important; }
  }
  @media only screen and (max-width: 340px) {
    .cb-poster-cell { width: 38px !important; padding-right: 5px !important; }
    .cb-poster-img { width: 33px !important; height: 50px !important; }
    .cb-qr-img { width: 72px !important; height: 72px !important; }
    .cb-ticket-stub { width: 37% !important; }
    .cb-ticket-left { width: 63% !important; }
    .cb-movie-title { font-size: 11px !important; line-height: 14px !important; }
    .cb-ticket-meta { font-size: 9.5px !important; line-height: 12px !important; }
    .cb-ticket-seat { font-size: 13px !important; line-height: 15px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:${BRAND.creamBg};font-family:${BRAND.fontFamily};color:${BRAND.textPrimary};width:100%;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${BRAND.creamBg};">
  ${escapeHtml(preheader ?? title)}
</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${BRAND.creamBg}" style="background-color:${BRAND.creamBg};width:100%;table-layout:fixed;">
  <tr>
    <td align="center" class="cb-outer-pad" style="padding:20px 12px;width:100%;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" align="center" class="cb-container" style="width:100%;max-width:600px;table-layout:fixed;background-color:${BRAND.white};border-radius:14px;overflow:hidden;border:1px solid ${BRAND.border};margin:0 auto;">
        <tr>
          <td align="center" bgcolor="${BRAND.wine}" class="cb-header-pad" style="background-color:${BRAND.wine};padding:22px 24px;border-bottom:3px solid ${BRAND.gold};text-align:center;">
            ${brandHeaderHtml}
          </td>
        </tr>
        <tr>
          <td class="cb-card-pad" style="padding:28px 24px;background-color:${BRAND.white};">
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td align="center" bgcolor="${BRAND.wine}" style="background-color:${BRAND.wine};padding:18px 24px;text-align:center;border-top:2px solid ${BRAND.gold};">
            <p style="margin:0 0 6px 0;font-family:${BRAND.fontFamily};font-size:12px;font-weight:bold;letter-spacing:1.4px;color:${BRAND.gold};text-transform:uppercase;">
              CINEBOOK &middot; HẸN GẶP BẠN TẠI RẠP
            </p>
            <p style="margin:0;font-family:${BRAND.fontFamily};font-size:11px;line-height:16px;color:#E6D7C3;">
              ${escapeHtml(footerNote)}
            </p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}
