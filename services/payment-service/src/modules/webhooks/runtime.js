import { z } from 'zod';
import { createDeliveryWorker } from './worker.service.js';

const config = z.object({
  CORE_SERVICE_URL: z.url(),
  PAYMENT_WEBHOOK_SECRET: z
    .string()
    .min(32)
    .refine((value) => value.trim() === value),
  PAYMENT_WEBHOOK_POLL_MS: z.coerce.number().int().min(50).max(60000).default(1000),
  S2S_HTTP_TIMEOUT_MS: z.coerce.number().int().min(500).max(5000).default(5000),
});
export function createWebhookWorker(db, env, dispatcherFactory) {
  const parsed = config.safeParse(env);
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
