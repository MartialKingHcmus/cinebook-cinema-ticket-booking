import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { webOriginSchema } from '../../config/web-origin.js';
import { sendTemplateEmail } from '../templates/mail.js';
import { createEmailWorker } from './worker.service.js';

const optionalCredential = z
  .string()
  .optional()
  .transform((value) => {
    if (value === undefined) return '';
    return value.trim();
  });

const config = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    SMTP_HOST: z.string().regex(/^[a-zA-Z0-9.-]+$/),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535),
    SMTP_FROM: z.email(),
    SMTP_USER: optionalCredential,
    SMTP_PASSWORD: z
      .string()
      .optional()
      .transform((value) => value ?? ''),
    WEB_ORIGIN: webOriginSchema,
    NOTIFICATION_PAYLOAD_KEYS: z.string().min(1),
    NOTIFICATION_POLL_MS: z.coerce.number().int().min(50).max(60000).default(1000),
  })
  .refine(
    (data) => {
      const hasUser = data.SMTP_USER.length > 0;
      const hasPass = data.SMTP_PASSWORD.trim().length > 0;
      return hasUser === hasPass;
    },
    { message: 'SMTP_USER and SMTP_PASSWORD must be provided together' },
  );
const keyMap = z.record(z.string().regex(/^[1-9]\d{0,8}$/), z.base64().length(44));

export function loadPayloadKeys(input) {
  try {
    const entries = Object.entries(keyMap.parse(JSON.parse(input)));
    const keys = new Map(
      entries.map(([version, key]) => [Number(version), Buffer.from(key, 'base64')]),
    );
    if (!keys.size || [...keys.values()].some((bytes) => bytes.length !== 32)) throw new Error();
    return { keys };
  } catch {
    throw new Error('Invalid notification payload keys');
  }
}

export async function createSmtpWorker(db, env) {
  const parsed = config.safeParse(env);
  if (!parsed.success) throw new Error('Invalid SMTP worker settings');
  const settings = parsed.data;
  const payload = loadPayloadKeys(settings.NOTIFICATION_PAYLOAD_KEYS);
  // A missing historical key must not turn queued mail into permanent failures.
  const missing = await db('notification_messages')
    .where({ status: 'QUEUED' })
    .whereNotIn('payload_key_version', [...payload.keys.keys()])
    .first('id');
  if (missing) throw new Error('Missing queued payload key version');
  const local =
    ['mailpit', 'localhost', '127.0.0.1'].includes(settings.SMTP_HOST) &&
    settings.NODE_ENV !== 'production';
  const timeoutMs = 5000;
  const transportOptions = {
    host: settings.SMTP_HOST,
    port: settings.SMTP_PORT,
    secure: settings.SMTP_PORT === 465,
    requireTLS: !local,
    ignoreTLS: local,
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
  if (settings.SMTP_USER.length > 0) {
    transportOptions.auth = { user: settings.SMTP_USER, pass: settings.SMTP_PASSWORD };
  }
  const transport = createTransport(transportOptions);
  const run = createEmailWorker({
    db,
    keys: { payload },
    schedule: {
      timeoutMs,
      leaseMs: 30000,
      maxAgeMs: 86400000,
      backoffMs: [10000, 60000, 300000, 1800000],
    },
    send: (job) =>
      sendTemplateEmail({
        ...job,
        transport,
        from: settings.SMTP_FROM,
        webOrigin: settings.WEB_ORIGIN,
      }),
  });
  return { run, idleMs: settings.NOTIFICATION_POLL_MS, close: () => transport.close() };
}
