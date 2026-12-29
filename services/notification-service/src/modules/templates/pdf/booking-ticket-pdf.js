import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { drawHorizontalTicketPage } from './horizontal-ticket.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '../assets');
const FONT_REGULAR_PATH = path.join(ASSETS_DIR, 'fonts/BeVietnamPro-Regular.ttf');
const FONT_BOLD_PATH = path.join(ASSETS_DIR, 'fonts/BeVietnamPro-Bold.ttf');
const LOGO_PNG_PATH = path.join(ASSETS_DIR, 'cinebook-logo.png');
const ICON_PNG_PATH = path.join(ASSETS_DIR, 'cinebook-icon.png');

let cachedStaticAssetsPromise = null;

function loadStaticPdfAssets() {
  if (!cachedStaticAssetsPromise) {
    cachedStaticAssetsPromise = Promise.all([
      readFile(FONT_REGULAR_PATH),
      readFile(FONT_BOLD_PATH),
      readFile(LOGO_PNG_PATH).catch(() => null),
      readFile(ICON_PNG_PATH).catch(() => null),
    ]).then(([regularFont, boldFont, logoBuffer, iconBuffer]) => ({
      regularFont,
      boldFont,
      logoBuffer,
      iconBuffer,
    }));
  }
  return cachedStaticAssetsPromise;
}

export async function generateBookingTicketsPdfBuffer({ payload, artwork = {} }) {
  const { regularFont, boldFont, logoBuffer, iconBuffer } = await loadStaticPdfAssets();

  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = new PDFDocument({
      autoFirstPage: false,
      compress: true,
      info: {
        Title: `Cinebook Vé điện tử - ${payload.bookingCode}`,
        Author: 'Cinebook',
        Subject: payload.movieTitle,
      },
    });

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    try {
      doc.registerFont('BeRegular', regularFont);
      doc.registerFont('BeBold', boldFont);

      const totalTickets = payload.tickets.length;
      for (const [index, ticket] of payload.tickets.entries()) {
        drawHorizontalTicketPage(doc, {
          bookingCode: payload.bookingCode,
          movieTitle: payload.movieTitle,
          cinemaName: payload.cinemaName,
          roomName: payload.roomName,
          showtimeStartIso: payload.showtimeStartIso,
          ticketCode: ticket.ticketCode,
          seatCode: ticket.seatCode,
          qrToken: ticket.qrToken,
          ticketIndex: index + 1,
          totalTickets,
          posterBuffer: artwork.posterBuffer ?? null,
          backdropBuffer: artwork.backdropBuffer ?? null,
          logoBuffer,
          iconBuffer,
        });
      }

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
