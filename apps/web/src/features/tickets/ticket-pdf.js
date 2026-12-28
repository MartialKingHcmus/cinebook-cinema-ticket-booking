const QR_QUIET_ZONE = 4;

/**
 * Wraps raw JPEG bytes into a spec-compliant single-page PDF 1.4 document
 * without external dependencies.
 */
export function buildSinglePageJpegPdf({ jpegBytes, widthPx, heightPx, pageWidthPt = 648 }) {
  if (!(jpegBytes instanceof Uint8Array) || jpegBytes.byteLength === 0) {
    throw new TypeError('jpegBytes must be a non-empty Uint8Array');
  }
  if (!Number.isFinite(widthPx) || widthPx <= 0 || !Number.isFinite(heightPx) || heightPx <= 0) {
    throw new TypeError('widthPx and heightPx must be positive numbers');
  }

  const pageHeightPt = Number(((pageWidthPt * heightPx) / widthPx).toFixed(2));
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let cursor = 0;

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    cursor += bytes.byteLength;
  };
  const pushText = (str) => pushBytes(encoder.encode(str));

  const startObject = (objNum) => {
    offsets[objNum] = cursor;
    pushText(`${objNum} 0 obj\n`);
  };
  const endObject = () => {
    pushText('\nendobj\n');
  };

  pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  startObject(1);
  pushText('<< /Type /Catalog /Pages 2 0 R >>');
  endObject();

  startObject(2);
  pushText('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  endObject();

  startObject(3);
  pushText(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt} ${pageHeightPt}] ` +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',
  );
  endObject();

  startObject(4);
  pushText(
    `<< /Type /XObject /Subtype /Image /Width ${Math.round(widthPx)} /Height ${Math.round(heightPx)} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushText('\nendstream');
  endObject();

  const contentStream = `q\n${pageWidthPt} 0 0 ${pageHeightPt} 0 0 cm\n/Im0 Do\nQ\n`;
  const contentBytes = encoder.encode(contentStream);
  startObject(5);
  pushText(`<< /Length ${contentBytes.byteLength} >>\nstream\n`);
  pushBytes(contentBytes);
  pushText('endstream');
  endObject();

  const xrefOffset = cursor;
  pushText(`xref\n0 ${offsets.length}\n`);
  pushText('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    pushText(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  pushText(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const output = new Uint8Array(cursor);
  let pos = 0;
  for (const chunk of chunks) {
    output.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return output;
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length === maxLines - 1) break;
    }
  }
  const usedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(usedWords).join(' ');
  if (remaining) {
    let last = remaining;
    while (last.length > 1 && ctx.measureText(last).width > maxWidth) {
      last = `${last.slice(0, -2)}…`;
    }
    lines.push(last);
  }
  return lines.slice(0, maxLines);
}

function renderTicketCanvas({
  ticket,
  qrMatrix,
  statusLabel,
  seatTypeLabel,
  dateLabel,
  clockLabel,
  checkInWindowText,
  metaLine,
}) {
  const width = 1800;
  const height = 740;
  const dividerX = 1230;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Outer dark backdrop margin for clean rounded silhouette
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const cardX = 24;
  const cardY = 24;
  const cardW = width - 48;
  const cardH = height - 48;

  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.clip();

  // Left stub gradient
  const leftGrad = ctx.createLinearGradient(cardX, cardY, dividerX, cardY + cardH);
  leftGrad.addColorStop(0, '#2a1019');
  leftGrad.addColorStop(0.55, '#1b0e15');
  leftGrad.addColorStop(1, '#140910');
  ctx.fillStyle = leftGrad;
  ctx.fillRect(cardX, cardY, dividerX - cardX, cardH);

  // Subtle decorative warm glow at top-right of left stub
  const glow = ctx.createRadialGradient(
    dividerX - 180,
    cardY + 120,
    20,
    dividerX - 180,
    cardY + 120,
    460,
  );
  glow.addColorStop(0, 'rgba(234, 196, 110, 0.16)');
  glow.addColorStop(1, 'rgba(234, 196, 110, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(cardX, cardY, dividerX - cardX, cardH);

  // Right QR stub background
  ctx.fillStyle = '#140a10';
  ctx.fillRect(dividerX, cardY, cardX + cardW - dividerX, cardH);

  // Brand header & status pill
  const padX = 76;
  ctx.font = '800 26px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#eac46e';
  ctx.fillText('CINEBOOK · VÉ ĐIỆN TỬ', padX, 92);

  if (statusLabel) {
    ctx.font = '700 22px system-ui, -apple-system, "Segoe UI", sans-serif';
    const badgeTextW = ctx.measureText(statusLabel).width;
    const badgeW = badgeTextW + 44;
    const badgeX = dividerX - padX - badgeW;
    const badgeY = 58;
    drawRoundedRect(ctx, badgeX, badgeY, badgeW, 44, 12);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(234, 196, 110, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff8ee';
    ctx.fillText(statusLabel, badgeX + 22, badgeY + 29);
  }

  // Movie Title
  ctx.fillStyle = '#fff8ee';
  ctx.font = '800 54px system-ui, -apple-system, "Segoe UI", sans-serif';
  const titleLines = wrapTextLines(ctx, ticket.showtime.movieTitle, dividerX - padX * 2, 2);
  let y = 176;
  for (const line of titleLines) {
    ctx.fillText(line, padX, y);
    y += 64;
  }

  // Sub-meta line
  ctx.fillStyle = 'rgba(246, 231, 210, 0.78)';
  ctx.font = '500 23px system-ui, -apple-system, "Segoe UI", sans-serif';
  const subLines = wrapTextLines(ctx, metaLine, dividerX - padX * 2, 1);
  if (subLines[0]) {
    ctx.fillText(subLines[0], padX, y - 6);
  }

  // Hairline divider
  const gridTop = 304;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX, gridTop);
  ctx.lineTo(dividerX - padX, gridTop);
  ctx.stroke();

  // 2x2 metadata grid
  const col2X = 690;
  ctx.font = '600 21px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(246, 231, 210, 0.6)';
  ctx.fillText('Ngày chiếu', padX, gridTop + 48);
  ctx.fillText('Giờ chiếu', col2X, gridTop + 48);

  ctx.font = '700 30px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#fff8ee';
  ctx.fillText(dateLabel, padX, gridTop + 92);

  ctx.font = '800 46px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#f5cf55';
  ctx.fillText(clockLabel, col2X, gridTop + 96);

  const row2Y = gridTop + 150;
  ctx.font = '600 21px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(246, 231, 210, 0.6)';
  ctx.fillText('Rạp & Phòng', padX, row2Y);
  ctx.fillText('Ghế', col2X, row2Y);

  ctx.font = '700 28px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#fff8ee';
  const venueLines = wrapTextLines(
    ctx,
    `${ticket.showtime.cinemaName} · ${ticket.showtime.roomName}`,
    col2X - padX - 40,
    1,
  );
  if (venueLines[0]) {
    ctx.fillText(venueLines[0], padX, row2Y + 42);
  }

  // Seat pill
  const seatText = ticket.seatCode;
  ctx.font = '800 28px ui-monospace, SFMono-Regular, Menlo, monospace';
  const seatW = Math.max(94, ctx.measureText(seatText).width + 34);
  drawRoundedRect(ctx, col2X, row2Y + 14, seatW, 46, 10);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(234, 196, 110, 0.5)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#fff8ee';
  ctx.fillText(seatText, col2X + 17, row2Y + 47);

  ctx.font = '600 22px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(246, 231, 210, 0.78)';
  ctx.fillText(seatTypeLabel, col2X + seatW + 18, row2Y + 45);

  // Check-in note strip
  if (checkInWindowText) {
    const stripY = 556;
    drawRoundedRect(ctx, padX, stripY, dividerX - padX * 2, 64, 16);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.fill();
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    ctx.font = '600 22px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#f6e7d2';
    ctx.fillText(
      `Giờ nhận khách: ${checkInWindowText} · Vui lòng đến trước giờ chiếu để soát vé.`,
      padX + 24,
      stripY + 40,
    );
  }

  // Footer warning + codes
  ctx.font = '500 20px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(246, 231, 210, 0.6)';
  ctx.fillText('Vui lòng không chia sẻ mã QR này cho người khác.', padX, 666);

  // Dashed perforation line
  ctx.save();
  ctx.setLineDash([12, 10]);
  ctx.strokeStyle = 'rgba(234, 196, 110, 0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(dividerX, cardY + 24);
  ctx.lineTo(dividerX, cardY + cardH - 24);
  ctx.stroke();
  ctx.restore();

  // Right QR white card
  const rightCenterX = dividerX + (cardX + cardW - dividerX) / 2;
  const qrCardSize = 376;
  const qrCardX = rightCenterX - qrCardSize / 2;
  const qrCardY = 128;
  drawRoundedRect(ctx, qrCardX, qrCardY, qrCardSize, qrCardSize, 26);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const totalModules = qrMatrix.size + QR_QUIET_ZONE * 2;
  const modulePx = Math.floor((qrCardSize - 32) / totalModules);
  const drawSize = modulePx * totalModules;
  const qrStartX = rightCenterX - drawSize / 2;
  const qrStartY = qrCardY + (qrCardSize - drawSize) / 2;

  ctx.fillStyle = '#090e17';
  for (let r = 0; r < qrMatrix.size; r += 1) {
    for (let c = 0; c < qrMatrix.size; c += 1) {
      if (!qrMatrix.modules[r][c]) continue;
      ctx.fillRect(
        qrStartX + (c + QR_QUIET_ZONE) * modulePx,
        qrStartY + (r + QR_QUIET_ZONE) * modulePx,
        modulePx,
        modulePx,
      );
    }
  }

  // Right stub captions
  ctx.textAlign = 'center';
  ctx.font = '700 26px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#fff8ee';
  ctx.fillText(ticket.ticketCode, rightCenterX, 558);

  ctx.font = '600 22px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#eac46e';
  ctx.fillText(`1 vé · Ghế ${ticket.seatCode}`, rightCenterX, 598);

  ctx.font = '500 20px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(246, 231, 210, 0.72)';
  ctx.fillText('Đưa mã QR này tại cửa soát vé', rightCenterX, 640);
  ctx.textAlign = 'left';

  ctx.restore();

  // Outer card border
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.strokeStyle = 'rgba(234, 196, 110, 0.52)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Perforation notch cutouts
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(dividerX, cardY, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(dividerX, cardY + cardH, 20, 0, Math.PI * 2);
  ctx.fill();

  return canvas;
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function downloadTicketPdf(options) {
  const canvas = renderTicketCanvas(options);
  if (!canvas || typeof URL?.createObjectURL !== 'function') {
    return false;
  }

  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.94);
  const jpegBytes = dataUrlToBytes(jpegDataUrl);
  const pdfBytes = buildSinglePageJpegPdf({
    jpegBytes,
    widthPx: canvas.width,
    heightPx: canvas.height,
  });

  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = `cinebook-ve-${options.ticket.ticketCode}.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  return true;
}
