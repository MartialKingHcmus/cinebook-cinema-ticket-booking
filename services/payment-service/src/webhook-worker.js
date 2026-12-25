import { runProcess } from '../../../scripts/tv5-worker.mjs';
import { logger } from './shared/logger.js';
import { createWebhookWorker } from './modules/webhooks/runtime.js';

await runProcess({
  logger,
  connect: async () => (await import('./db/client.js')).db,
  create: createWebhookWorker,
});
