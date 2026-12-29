import { checkActionUrl } from '../../config/web-origin.js';
import { z } from 'zod';
import { loadBookingArtworkBuffers } from './movie-artwork.js';
import { generateBookingTicketsPdfBuffer } from './pdf/booking-ticket-pdf.js';
import {
  isAuthTemplate,
  qrTokenSchema,
  renderHtmlEmail,
  renderPlainTextEmail,
} from './template-renderer.js';

function safeFileLabel(code) {
  return (
    code
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .slice(0, 32) || 'NA'
  );
}

// Persist a category only. SMTP responses can contain addresses and provider text.
export function smtpFailure(error) {
  const code = error?.responseCode ?? error?.rejectedErrors?.[0]?.responseCode;
  if (Number.isInteger(code) && code >= 500 && code < 600) return 'SMTP_PERMANENT';
  return error?.code === 'ETIMEDOUT' ? 'SMTP_TIMEOUT' : 'SMTP_ERROR';
}

// One attempt only. Queue state, retry scheduling and payload disposal belong to the worker.
export async function sendTemplateEmail({
  transport,
  from,
  webOrigin,
  emailQrOrigin,
  logoUrl,
  template,
  message,
  clock = Date.now,
  deadlineMs = Infinity,
  signal,
  artworkLoader = loadBookingArtworkBuffers,
  pdfGenerator = generateBookingTicketsPdfBuffer,
}) {
  const { recipientEmail, recipientName, templateCode, payload } = message;
  if (template.code !== templateCode) throw new Error('Template mismatch');
  const sender = z.email().parse(from);
  const to = z.email().parse(recipientEmail);
  const mail = renderPlainTextEmail({ template, recipientName, payload });
  const attachments = [];
  if (templateCode === 'BOOKING_TICKETS_QR') {
    for (const ticket of payload.tickets) {
      qrTokenSchema.parse(ticket.qrToken);
    }
    if (signal?.aborted) return { outcome: 'SMTP_TIMEOUT' };
    const artwork = await artworkLoader({
      posterUrl: payload.posterUrl,
      backdropUrl: payload.backdropUrl,
      webOrigin,
      signal,
    }).catch(() => ({ posterBuffer: null, backdropBuffer: null }));
    if (signal?.aborted) return { outcome: 'SMTP_TIMEOUT' };
    const pdfBuffer = await pdfGenerator({ payload, artwork });
    attachments.push({
      filename: `Cinebook-${safeFileLabel(payload.bookingCode)}.pdf`,
      contentType: 'application/pdf',
      content: pdfBuffer,
    });
  } else if (isAuthTemplate(templateCode)) {
    checkActionUrl(payload.actionUrl, webOrigin);
    deadlineMs = Math.min(deadlineMs, Date.parse(payload.expiresAt));
  }
  const html = renderHtmlEmail({
    templateCode,
    recipientName,
    payload,
    webOrigin,
    emailQrOrigin,
    logoUrl,
  });
  // Recheck after rendering and asynchronous PDF/artwork preparation, immediately before SMTP.
  const now = clock();
  if (!Number.isFinite(now) || !(deadlineMs === Infinity || Number.isFinite(deadlineMs)))
    throw new Error('Invalid clock');
  if (now >= deadlineMs) return { outcome: 'EXPIRED' };
  if (signal?.aborted) return { outcome: 'SMTP_TIMEOUT' };
  try {
    const result = await transport.sendMail({
      ...mail,
      html,
      from: sender,
      to,
      attachments,
      disableFileAccess: true,
      disableUrlAccess: true,
      ...(signal ? { signal } : {}),
    });
    if (result.accepted?.includes(to)) return { outcome: 'SENT' };
    return { outcome: smtpFailure(result) };
  } catch (error) {
    return { outcome: smtpFailure(error) };
  }
}
