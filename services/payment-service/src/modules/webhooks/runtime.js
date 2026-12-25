import { createDeliveryWorker } from './worker.service.js';

// TV1 supplies its createDbClient() instance, M06.5 settings and dispatcher.
// No timers, signal handlers, or database ownership in this module.
export function createWebhookWorker({ db, s2s, schedule, createHttpWebhookDispatcher }) {
  if (!db || typeof createHttpWebhookDispatcher !== 'function')
    throw new TypeError('Missing webhook worker dependencies');
  const { coreServiceUrl, paymentWebhookSecret, timeoutMs } = s2s;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 5000)
    throw new RangeError('Invalid S2S timeout');
  return createDeliveryWorker({
    db,
    coreOrigin: coreServiceUrl,
    secret: paymentWebhookSecret,
    dispatcherFactory: createHttpWebhookDispatcher,
    schedule: { ...schedule, timeoutMs },
  });
}
