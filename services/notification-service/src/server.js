import { createApp } from './app.js';
import { db } from './db/client.js';
import { loadConfig } from './config/env.js';
import { logger } from './shared/logger.js';

const config = loadConfig();
const server = createApp({ database: db, settings: config }).listen(config.port, () =>
  logger.info({ port: config.port }, 'notification listening'),
);
async function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    await db.destroy();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
