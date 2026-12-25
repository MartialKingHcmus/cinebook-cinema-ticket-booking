import { runProcess } from '../../../scripts/tv5-worker.mjs';
import { logger } from './shared/logger.js';
import { createSmtpWorker } from './modules/notifications/smtp-runtime.js';

await runProcess({
  logger,
  connect: async () => (await import('./db/client.js')).db,
  create: createSmtpWorker,
});
