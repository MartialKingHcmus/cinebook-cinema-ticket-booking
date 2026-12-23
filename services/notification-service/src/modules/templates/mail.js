import QRCode from 'qrcode';
import { z } from 'zod';
import { qrTokenSchema, renderPlainTextEmail } from './template-renderer.js';

function safeFileLabel(code) {
  return (
    code
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .slice(0, 32) || 'NA'
  );
}

// Validate the raw configuration before URL normalization removes paths or credentials.
const webOriginSchema = z
  .string()
  .regex(/^https?:\/\/[^\s\p{Cc}\\/@?#]+\/?$/iu)
  .url();

function checkActionUrl(value, webOrigin) {
  const configured = webOriginSchema.safeParse(webOrigin);
  if (!configured.success) throw new Error('Invalid WEB_ORIGIN');
  const url = new URL(value);
  if (
    url.origin !== new URL(configured.data).origin ||
    url.username ||
    url.password ||
    value.includes('\\') ||
    /[\s\p{Cc}]/u.test(value)
  ) {
    throw new Error('Invalid action URL');
  }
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
  } else {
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
    });
    if (result.accepted?.includes(to)) return { outcome: 'SENT' };
    return { outcome: smtpFailure(result) };
  } catch (error) {
    return { outcome: smtpFailure(error) };
  }
}
