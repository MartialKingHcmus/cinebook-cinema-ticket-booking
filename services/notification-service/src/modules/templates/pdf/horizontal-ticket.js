import QRCode from 'qrcode';
import { formatVietnamDateParts } from '../html/components.js';

export const TICKET_PDF_WIDTH = 600;
export const TICKET_PDF_HEIGHT = 250;
const STUB_X = 432; // Exact 72% left / 28% right stub split
const STUB_W = TICKET_PDF_WIDTH - STUB_X; // 168 pt
const CORNER_R = 12;
const NOTCH_R = 10;

const WINE = '#2F1B20';
const WINE_SOFT = '#3D242A';
const WINE_DEEP = '#1F1014';
const GOLD = '#EAC46E';
const CREAM = '#FAF3E3';
const CREAM_TEXT = '#F6E7D2';
const MUTED_LIGHT = '#D5C3AE';
const MUTED_DARK = '#7A6469';
const DASH_COLOR = '#C6B196';

function padTwo(num) {
  return String(num).padStart(2, '0');
}

function drawVectorQr(doc, qrToken, { x, y, boxSize }) {
  const qr = QRCode.create(qrToken, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const quietZone = 4; // Minimum 4-module quiet zone required by spec
  const totalModules = moduleCount + quietZone * 2;
  const cell = boxSize / totalModules;

  // Crisp pure-white quiet zone background
  doc.save();
  doc.roundedRect(x, y, boxSize, boxSize, 6).fill('#FFFFFF');
  doc.roundedRect(x, y, boxSize, boxSize, 6).lineWidth(0.75).strokeColor('#E3D7C3').stroke();

  const data = qr.modules.data;
  const overlap = 0.08;
  doc.fillColor('#000000');
  for (let row = 0; row < moduleCount; row += 1) {
    for (let col = 0; col < moduleCount; col += 1) {
      if (data[row * moduleCount + col]) {
        doc.rect(
          x + (col + quietZone) * cell,
          y + (row + quietZone) * cell,
          cell + overlap,
          cell + overlap,
        );
      }
    }
  }
  doc.fill();
  doc.restore();
}

export function drawHorizontalTicketPage(
  doc,
  {
    bookingCode,
    movieTitle,
    cinemaName,
    roomName,
    showtimeStartIso,
    ticketCode,
    seatCode,
    qrToken,
    ticketIndex,
    totalTickets,
    posterBuffer,
    backdropBuffer,
    logoBuffer,
    iconBuffer,
  },
) {
  doc.addPage({ size: [TICKET_PDF_WIDTH, TICKET_PDF_HEIGHT], margin: 0 });
  const { date, time } = formatVietnamDateParts(showtimeStartIso);

  // Outer card background
  doc.save();
  doc.roundedRect(0, 0, TICKET_PDF_WIDTH, TICKET_PDF_HEIGHT, CORNER_R).clip();

  // Left 72% body base
  doc.rect(0, 0, STUB_X, TICKET_PDF_HEIGHT).fill(WINE);

  // Embedded backdrop (reused Buffer across all pages)
  if (backdropBuffer) {
    try {
      doc.image(backdropBuffer, 0, 0, {
        cover: [STUB_X, TICKET_PDF_HEIGHT],
        align: 'center',
        valign: 'center',
      });
    } catch {
      // Leave solid wine fill if image decode fails
    }
  }

  // Dark burgundy horizontal gradient overlay for guaranteed text readability
  const overlay = doc.linearGradient(0, 0, STUB_X, 0);
  overlay.stop(0, WINE_DEEP, 0.85);
  overlay.stop(0.45, WINE, 0.7);
  overlay.stop(1, WINE_DEEP, 0.88);
  doc.rect(0, 0, STUB_X, TICKET_PDF_HEIGHT).fill(overlay);

  // Right 28% cream stub
  doc.rect(STUB_X, 0, STUB_W, TICKET_PDF_HEIGHT).fill(CREAM);

  // Subtle top/bottom gold accent strip across left body
  doc.rect(0, 0, STUB_X, 3).fill(GOLD);
  doc.rect(0, TICKET_PDF_HEIGHT - 3, STUB_X, 3).fill(GOLD);

  // 20% Poster zone (x: 20, w: 96, h: 144 — exact 2:3 ratio)
  const posterX = 20;
  const posterY = 44;
  const posterW = 96;
  const posterH = 144;

  doc.save();
  doc.roundedRect(posterX, posterY, posterW, posterH, 6).clip();
  let drewPoster = false;
  if (posterBuffer) {
    try {
      doc.image(posterBuffer, posterX, posterY, {
        cover: [posterW, posterH],
        align: 'center',
        valign: 'center',
      });
      drewPoster = true;
    } catch {
      drewPoster = false;
    }
  }
  if (!drewPoster) {
    doc.rect(posterX, posterY, posterW, posterH).fill(WINE_SOFT);
    if (iconBuffer) {
      try {
        doc.image(iconBuffer, posterX + 24, posterY + 38, { width: 48, height: 48 });
      } catch {
        // Ignore icon fallback error
      }
    }
    doc
      .font('BeBold')
      .fontSize(9)
      .fillColor(GOLD)
      .text('CINEBOOK', posterX, posterY + 96, { width: posterW, align: 'center' });
  }
  doc.restore();
  doc.roundedRect(posterX, posterY, posterW, posterH, 6).lineWidth(1.2).strokeColor(GOLD).stroke();

  // 52% Info zone (x: 132..414)
  const infoX = 132;
  const infoW = 282;

  // Brand mark header inside ticket body
  let drewLogo = false;
  if (logoBuffer) {
    try {
      doc.image(logoBuffer, infoX, 18, { height: 18 });
      drewLogo = true;
    } catch {
      drewLogo = false;
    }
  }
  if (!drewLogo) {
    doc
      .font('BeBold')
      .fontSize(10)
      .fillColor(GOLD)
      .text('CINEBOOK', infoX, 22, { width: infoW, characterSpacing: 2.2 });
  }

  // Movie title (selectable Be Vietnam Pro Bold, max 2 lines)
  doc.font('BeBold').fontSize(16);
  const titleHeight = Math.min(44, doc.heightOfString(movieTitle, { width: infoW, lineGap: 1 }));
  doc.font('BeBold').fontSize(16).fillColor('#FFFFFF').text(movieTitle, infoX, 48, {
    width: infoW,
    height: 44,
    lineGap: 1,
    ellipsis: true,
  });

  // Cinema name sits snugly beneath 1-line or 2-line titles
  const cinemaY = Math.min(96, 48 + titleHeight + 6);
  doc
    .font('BeRegular')
    .fontSize(10)
    .fillColor(CREAM_TEXT)
    .text(cinemaName, infoX, cinemaY, { width: infoW, ellipsis: true });

  // Thin gold divider
  doc
    .moveTo(infoX, 114)
    .lineTo(infoX + infoW, 114)
    .lineWidth(0.6)
    .strokeColor(GOLD)
    .strokeOpacity(0.45)
    .stroke();
  doc.strokeOpacity(1);

  // Two-column metadata grid
  const col2X = infoX + 148;
  const colW = 134;

  // Row 1: NGÀY CHIẾU / GIỜ CHIẾU
  doc
    .font('BeBold')
    .fontSize(7)
    .fillColor(MUTED_LIGHT)
    .text('NGÀY CHIẾU', infoX, 124, { width: colW, characterSpacing: 0.8 });
  doc.font('BeBold').fontSize(12).fillColor('#FFFFFF').text(date, infoX, 134, { width: colW });

  doc
    .font('BeBold')
    .fontSize(7)
    .fillColor(MUTED_LIGHT)
    .text('GIỜ CHIẾU', col2X, 124, { width: colW, characterSpacing: 0.8 });
  doc.font('BeBold').fontSize(12).fillColor(GOLD).text(time, col2X, 134, { width: colW });

  // Row 2: PHÒNG / GHẾ
  doc
    .font('BeBold')
    .fontSize(7)
    .fillColor(MUTED_LIGHT)
    .text('PHÒNG', infoX, 160, { width: colW, characterSpacing: 0.8 });
  doc
    .font('BeBold')
    .fontSize(12)
    .fillColor('#FFFFFF')
    .text(roomName, infoX, 170, { width: colW, ellipsis: true });

  doc
    .font('BeBold')
    .fontSize(7)
    .fillColor(MUTED_LIGHT)
    .text('GHẾ', col2X, 160, { width: colW, characterSpacing: 0.8 });
  doc.font('BeBold').fontSize(22).fillColor(GOLD).text(seatCode, col2X, 168, { width: colW });

  // Bottom bar inside body: bookingCode | VÉ 01/02
  doc
    .moveTo(posterX, 208)
    .lineTo(infoX + infoW, 208)
    .lineWidth(0.6)
    .strokeColor(GOLD)
    .strokeOpacity(0.35)
    .stroke();
  doc.strokeOpacity(1);

  doc
    .font('BeBold')
    .fontSize(9.5)
    .fillColor(CREAM_TEXT)
    .text(bookingCode, posterX, 218, { width: 200, characterSpacing: 0.9 });

  doc
    .font('BeBold')
    .fontSize(9.5)
    .fillColor(GOLD)
    .text(`VÉ ${padTwo(ticketIndex)}/${padTwo(totalTickets)}`, infoX + infoW - 100, 218, {
      width: 100,
      align: 'right',
      characterSpacing: 0.8,
    });

  // Right stub content
  doc
    .font('BeBold')
    .fontSize(8)
    .fillColor(MUTED_DARK)
    .text('VÉ ĐIỆN TỬ', STUB_X + 10, 20, {
      width: STUB_W - 20,
      align: 'center',
      characterSpacing: 1.2,
    });

  const qrBoxSize = 128;
  const qrX = STUB_X + (STUB_W - qrBoxSize) / 2;
  const qrY = 40;
  drawVectorQr(doc, qrToken, { x: qrX, y: qrY, boxSize: qrBoxSize });

  doc
    .font('BeBold')
    .fontSize(11)
    .fillColor(WINE)
    .text(ticketCode, STUB_X + 10, 179, {
      width: STUB_W - 20,
      align: 'center',
      characterSpacing: 0.8,
    });

  doc
    .font('BeRegular')
    .fontSize(8)
    .fillColor(MUTED_DARK)
    .text('Quét mã QR để vào rạp', STUB_X + 10, 201, {
      width: STUB_W - 20,
      align: 'center',
    });

  doc
    .font('BeRegular')
    .fontSize(7)
    .fillColor(MUTED_DARK)
    .text('Có mặt trước giờ chiếu 15 phút', STUB_X + 10, 216, {
      width: STUB_W - 20,
      align: 'center',
    });

  // Dashed tear line separating body and stub
  doc
    .moveTo(STUB_X, NOTCH_R + 4)
    .lineTo(STUB_X, TICKET_PDF_HEIGHT - NOTCH_R - 4)
    .lineWidth(1.5)
    .dash(5, { space: 4 })
    .strokeColor(DASH_COLOR)
    .stroke()
    .undash();

  doc.restore();

  // Subtle card border + semicircular tear notches
  doc
    .roundedRect(0.5, 0.5, TICKET_PDF_WIDTH - 1, TICKET_PDF_HEIGHT - 1, CORNER_R)
    .lineWidth(1)
    .strokeColor(DASH_COLOR)
    .stroke();

  doc.save();
  doc.circle(STUB_X, 0, NOTCH_R).fill('#FFFFFF');
  doc.circle(STUB_X, TICKET_PDF_HEIGHT, NOTCH_R).fill('#FFFFFF');
  doc.circle(STUB_X, 0, NOTCH_R).lineWidth(1).strokeColor(DASH_COLOR).stroke();
  doc.circle(STUB_X, TICKET_PDF_HEIGHT, NOTCH_R).lineWidth(1).strokeColor(DASH_COLOR).stroke();
  doc.restore();
}
