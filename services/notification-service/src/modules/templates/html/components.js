export const BRAND = Object.freeze({
  wine: '#2F1B20',
  wineDeep: '#241317',
  wineSoft: '#3D242A',
  gold: '#EAC46E',
  goldBorder: '#D4AC53',
  creamBg: '#FFF8ED',
  stubBg: '#FAF3E3',
  white: '#FFFFFF',
  cta: '#903125',
  ctaDark: '#75251B',
  success: '#247A52',
  successBg: '#ECF7F1',
  warning: '#B45309',
  warningBg: '#FEF5E7',
  textPrimary: '#24171A',
  textSecondary: '#5D484D',
  textMuted: '#7A6469',
  border: '#E9DFCF',
  tearDash: '#C8B49B',
  fontFamily: "Arial, 'Helvetica Neue', Helvetica, sans-serif",
  monoFamily: "'Courier New', Courier, monospace",
});

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sanitizeEmailHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('\\')) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) return null;
  }
  if (!URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

const vnPartsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function formatVietnamDateParts(isoUtc) {
  const parts = Object.fromEntries(
    vnPartsFormatter.formatToParts(new Date(isoUtc)).map((p) => [p.type, p.value]),
  );
  return {
    time: `${parts.hour}:${parts.minute}`,
    date: `${parts.day}/${parts.month}/${parts.year}`,
    dateShort: `${parts.day}/${parts.month}/${parts.year.slice(-2)}`,
    full: `${parts.hour}:${parts.minute} · ${parts.day}/${parts.month}/${parts.year}`,
  };
}

export function renderStatusBadge({ symbol, label, color, bgColor }) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 18px auto;">
  <tr>
    <td align="center" bgcolor="${escapeHtml(bgColor)}" class="cb-badge-td" style="background-color:${escapeHtml(bgColor)};border-radius:999px;padding:7px 16px;border:1px solid ${escapeHtml(color)};font-family:${BRAND.fontFamily};font-size:12px;font-weight:bold;letter-spacing:0.6px;color:${escapeHtml(color)};text-transform:uppercase;">
      ${symbol ? `${escapeHtml(symbol)}&nbsp;` : ''}${escapeHtml(label)}
    </td>
  </tr>
</table>`;
}

export function renderCtaButton({ label, url, bgColor = BRAND.cta }) {
  const safeUrl = sanitizeEmailHttpUrl(url);
  if (!safeUrl) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:24px auto 8px auto;">
  <tr>
    <td align="center" bgcolor="${escapeHtml(bgColor)}" style="background-color:${escapeHtml(bgColor)};border-radius:8px;">
      <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 28px;font-family:${BRAND.fontFamily};font-size:13px;font-weight:bold;letter-spacing:0.8px;color:#FFFFFF;text-decoration:none;text-transform:uppercase;border-radius:8px;">
        ${escapeHtml(label)}
      </a>
    </td>
  </tr>
</table>`;
}

export function renderDetailRow({ label, value, mono = false, bold = false, valueColor }) {
  const color = valueColor ?? BRAND.textPrimary;
  const family = mono ? BRAND.monoFamily : BRAND.fontFamily;
  const weight = bold ? 'bold' : 'normal';
  return `<tr>
  <td style="padding:7px 0;font-family:${BRAND.fontFamily};font-size:13px;line-height:19px;color:${BRAND.textSecondary};vertical-align:top;">
    ${escapeHtml(label)}
  </td>
  <td align="right" style="padding:7px 0 7px 12px;font-family:${family};font-size:13px;line-height:19px;font-weight:${weight};color:${escapeHtml(color)};vertical-align:top;word-break:break-word;">
    ${escapeHtml(value)}
  </td>
</tr>`;
}

export function renderNotesBlock({ title, items }) {
  const rows = items
    .map(
      (item) => `<tr>
  <td width="14" valign="top" style="padding:3px 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.cta};">&bull;</td>
  <td valign="top" style="padding:3px 0;font-family:${BRAND.fontFamily};font-size:12px;line-height:18px;color:${BRAND.textSecondary};">${escapeHtml(item)}</td>
</tr>`,
    )
    .join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:22px;background-color:${BRAND.creamBg};border:1px solid ${BRAND.border};border-radius:8px;">
  <tr>
    <td style="padding:14px 16px;">
      <p style="margin:0 0 8px 0;font-family:${BRAND.fontFamily};font-size:11px;font-weight:bold;letter-spacing:0.8px;color:${BRAND.wine};text-transform:uppercase;">
        ${escapeHtml(title)}
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
        ${rows}
      </table>
    </td>
  </tr>
</table>`;
}

export function renderPosterFallbackBox({ width, height, fontSize = 11 }) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${width}" height="${height}" style="width:${width}px;height:${height}px;background-color:${BRAND.wineSoft};border:1px solid ${BRAND.gold};border-radius:6px;">
  <tr>
    <td align="center" valign="middle" style="padding:4px;font-family:${BRAND.fontFamily};font-size:${fontSize}px;font-weight:bold;letter-spacing:0.8px;color:${BRAND.gold};text-align:center;">
      CB
    </td>
  </tr>
</table>`;
}
