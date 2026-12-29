import QRCode from 'qrcode';
import { checkActionUrl } from '../../config/web-origin.js';
import { z } from 'zod';
import { isAuthTemplate, qrTokenSchema, renderPlainTextEmail } from './template-renderer.js';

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
  template,
  message,
  clock = Date.now,
  deadlineMs = Infinity,
  signal,
}) {
  const { recipientEmail, recipientName, templateCode, payload } = message;
  if (template.code !== templateCode) throw new Error('Template mismatch');
  const sender = z.email().parse(from);
  const to = z.email().parse(recipientEmail);
  const mail = renderPlainTextEmail({ template, recipientName, payload });
  const attachments = [];
  if (templateCode === 'BOOKING_TICKETS_QR') {
    for (const [index, ticket] of payload.tickets.entries()) {
      const token = qrTokenSchema.parse(ticket.qrToken);
      attachments.push({
        filename: `ticket-${index + 1}-${safeFileLabel(ticket.ticketCode)}-seat-${safeFileLabel(ticket.seatCode)}.png`,
        contentType: 'image/png',
        content: await QRCode.toBuffer(token),
      });
    }
  } else if (isAuthTemplate(templateCode)) {
    checkActionUrl(payload.actionUrl, webOrigin);
    deadlineMs = Math.min(deadlineMs, Date.parse(payload.expiresAt));
  }
  // Recheck after rendering and asynchronous QR generation, immediately before SMTP.
  const now = clock();
  if (!Number.isFinite(now) || !(deadlineMs === Infinity || Number.isFinite(deadlineMs)))
    throw new Error('Invalid clock');
  if (now >= deadlineMs) return { outcome: 'EXPIRED' };
  if (signal?.aborted) return { outcome: 'SMTP_TIMEOUT' };
  try {
    const result = await transport.sendMail({
      ...mail,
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
