import { z } from 'zod';
import { createDeliveryWorker } from './worker.service.js';

const peerOriginSchema = z.string().transform((value, ctx) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid Core origin' });
    return z.NEVER;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '') ||
    (value !== url.origin && value !== url.origin + '/')
  ) {
    ctx.addIssue({ code: 'custom', message: 'Invalid Core origin' });
    return z.NEVER;
  }
  return url.origin;
});

function buildConfigSchema(nodeEnv) {
  const minSecretLength = nodeEnv === 'production' ? 32 : 16;
  return z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    CORE_SERVICE_URL: peerOriginSchema,
    PAYMENT_WEBHOOK_SECRET: z
      .string()
      .min(minSecretLength)
      .refine((value) => value.trim() === value),
    PAYMENT_WEBHOOK_POLL_MS: z.coerce.number().int().min(50).max(60000).default(1000),
    S2S_HTTP_TIMEOUT_MS: z.coerce.number().int().min(500).max(5000).default(5000),
  });
}

export function createWebhookWorker(db, env, dispatcherFactory) {
  const nodeEnv = env?.NODE_ENV ?? 'development';
  const parsed = buildConfigSchema(nodeEnv).safeParse(env);
  if (!parsed.success) throw new Error('Invalid webhook worker settings');
  const settings = parsed.data;
  const run = createDeliveryWorker({
    db,
    dispatcherFactory,
    coreOrigin: settings.CORE_SERVICE_URL,
    secret: settings.PAYMENT_WEBHOOK_SECRET,
    schedule: {
      timeoutMs: settings.S2S_HTTP_TIMEOUT_MS,
      leaseMs: 15000,
      windowMs: 3600000,
      backoffMs: [1000, 5000, 30000, 120000, 600000],
    },
  });
  return { run, idleMs: settings.PAYMENT_WEBHOOK_POLL_MS };
}
