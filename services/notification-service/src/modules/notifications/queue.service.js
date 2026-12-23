import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isValidRequestId } from '@cinebook/contracts/request-context';
import { renderPlainTextEmail } from '../templates/template-renderer.js';
import { fingerprint, seal } from './payload.js';
import { enqueueOnce, readStatus } from './queue.repository.js';

const body = z.strictObject({
  templateCode: z.enum(['VERIFY_EMAIL', 'PASSWORD_RESET', 'BOOKING_TICKETS_QR']),
  recipientEmail: z.email(),
  recipientName: z.string().trim().min(1),
  payload: z.record(z.string(), z.unknown()),
});
const invalid = { status: 422, code: 'VALIDATION_ERROR' };
function matchesKey(code, key) {
  if (typeof key !== 'string') return false;
  const [ns, type, id, ...tail] = key.split(':');
  if (ns !== 'notify' || !z.uuid().safeParse(id).success) return false;
  if (type === 'booking-resend')
    return code === 'BOOKING_TICKETS_QR' && tail.length === 1 && /^[1-9]\d*$/.test(tail[0]);
  return (
    !tail.length &&
    type ===
      {
        VERIFY_EMAIL: 'verify-email',
        PASSWORD_RESET: 'password-reset',
        BOOKING_TICKETS_QR: 'booking-confirmed',
      }[code]
  );
}
export async function enqueueEmail({ db, keys, webOrigin }, { message, key, requestId }) {
  const parsed = body.safeParse(message);
  if (!parsed.success) return invalid;
  const data = parsed.data;
  if (
    !matchesKey(data.templateCode, key) ||
    !isValidRequestId(requestId, { allowLegacyFormat: false })
  )
    return { status: 400, code: 'INVALID_REQUEST' };
  const ack = (id) => ({
    status: 202,
    data: { notificationId: id, status: 'QUEUED', idempotencyKey: key },
  });
  try {
    const replay = (row) =>
      fingerprint(
        data,
        keys.fingerprint,
        row.fingerprint_key_version,
        row.fingerprint_format_version,
      ) === row.payload_fingerprint
        ? ack(row.id)
        : { status: 409, code: 'IDEMPOTENCY_CONFLICT' };
    return await enqueueOnce(db, key, data.templateCode, replay, (template, now) => {
      const { payload } = data;
      try {
        renderPlainTextEmail({ template, ...data });
        if (data.templateCode === 'BOOKING_TICKETS_QR') {
          if (payload.tickets.some((ticket) => !/^CBK\.[A-Za-z0-9_-]+$/.test(ticket.qrToken)))
            return invalid;
        } else {
          const link = new URL(payload.actionUrl);
          if (
            link.origin !== webOrigin ||
            !['https:', 'http:'].includes(link.protocol) ||
            link.username ||
            link.password ||
            payload.actionUrl.includes('\\') ||
            Date.parse(payload.expiresAt) <= now.getTime()
          )
            return invalid;
        }
      } catch {
        return invalid;
      }
      const row = {
        id: randomUUID(),
        template_id: template.id,
        recipient_email: data.recipientEmail,
        recipient_name: data.recipientName,
        request_id: requestId,
        idempotency_key: key,
        payload_key_version: keys.payload.current,
        fingerprint_key_version: keys.fingerprint.current,
        fingerprint_format_version: 1,
        payload_fingerprint: fingerprint(data, keys.fingerprint, keys.fingerprint.current, 1),
        expires_at: payload.expiresAt ?? null,
        created_at: now,
        next_retry_at: now,
        updated_at: now,
      };
      row.payload_ciphertext = seal(row, payload, keys.payload);
      return { row, ack: ack(row.id) };
    });
  } catch {
    return { status: 503, code: 'QUEUE_UNAVAILABLE' };
  }
}
export async function notificationStatus(db, id) {
  const row = await readStatus(db, z.uuid().parse(id));
  return row
    ? {
        status: 200,
        data: {
          notificationId: row.id,
          status: row.status,
          attemptCount: row.attempt_count,
          sentAt: row.sent_at?.toISOString() ?? null,
        },
      }
    : { status: 404, code: 'NOTIFICATION_NOT_FOUND' };
}
