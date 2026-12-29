import { sendTemplateEmail } from '../templates/mail.js';
import { createEmailWorker } from './worker.service.js';

// The process owns its DB, SMTP transport, rotation policy and polling loop.
export async function createSmtpWorker({
  db,
  keys,
  transport,
  from,
  webOrigin,
  emailQrOrigin,
  schedule,
}) {
  if (typeof transport?.sendMail !== 'function') throw new TypeError('Missing SMTP transport');
  const versions = keys?.payload?.keys;
  if (!(versions instanceof Map) || !versions.size) throw new Error('Missing payload keys');
  for (const [version, key] of versions) {
    if (!Number.isSafeInteger(version) || version < 1 || !Buffer.isBuffer(key) || key.length !== 32)
      throw new Error('Invalid payload key version');
  }
  const missing = await db('notification_messages')
    .where({ status: 'QUEUED' })
    .whereNotIn('payload_key_version', [...versions.keys()])
    .first('id');
  if (missing) throw new Error('Missing queued payload key version');
  return createEmailWorker({
    db,
    keys,
    schedule,
    send: (job) => sendTemplateEmail({ ...job, transport, from, webOrigin, emailQrOrigin }),
  });
}
