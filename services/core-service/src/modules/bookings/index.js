import { createPricingRepository } from '../pricing/pricing.repository.js';
import { createPricingService } from '../pricing/pricing.service.js';
import { createCheckoutService } from './checkout-service.js';
import { createDatabasePricingProvider } from './pricing-provider.js';
import { createRefundService } from './refund-service.js';
import { createPostgresBookingStore } from './repository.js';
import { createBookingsRouter, createPaymentWebhookRouter } from './router.js';
import { createBookingSweeper } from './sweeper.js';
import { createWebhookService } from './webhook-service.js';

export { DomainError, formatZodValidationDetails } from './errors.js';
export { evaluateCheckoutPricing } from './pricing.js';
export { createDatabasePricingProvider } from './pricing-provider.js';
export { createCheckoutService } from './checkout-service.js';
export { createRefundService } from './refund-service.js';
export { createWebhookService } from './webhook-service.js';
export { createBookingSweeper } from './sweeper.js';
export { createPostgresBookingStore } from './repository.js';
export { createBookingsRouter, createPaymentWebhookRouter } from './router.js';
export { registerBookingsOpenApi } from './schemas.js';
export {
  deriveHoldToken,
  deriveQrToken,
  generateBookingCode,
  generateTicketCode,
  hashQrToken,
  verifyHoldToken,
  verifyWebhookSignature,
} from './crypto.js';

export function createBookingsModule({
  database,
  pricingProvider,
  pricingService,
  paymentClient,
  notificationClient,
  optionalAuthenticate,
  rateLimitMiddleware,
  holdSecret,
  webhookSecret,
  qrSecrets,
  qrSecret,
  qrKeyVersion = 1,
  notifyPolicy = 'legacy',
}) {
  const store = createPostgresBookingStore(database);
  const resolvedPricingProvider =
    pricingProvider ??
    createDatabasePricingProvider({
      database,
      pricingService:
        pricingService ?? createPricingService({ repository: createPricingRepository(database) }),
    });
  const refundService = createRefundService({ store, paymentClient });
  const checkoutService = createCheckoutService({
    store,
    pricingProvider: resolvedPricingProvider,
    paymentClient,
    holdSecret,
  });
  const webhookService = createWebhookService({
    store,
    webhookSecret,
    qrSecrets,
    qrSecret,
    qrKeyVersion,
    notifyPolicy,
    onAsyncRefundNeeded: (job) => refundService.executeRefundAttempt(job),
    onSendBookingTicketsEmail: (emailRequest, { bookingId, idempotencyKey } = {}) =>
      notificationClient?.sendBookingTicketsEmail(emailRequest, {
        idempotencyKey: idempotencyKey ?? `notify:booking-confirmed:${bookingId}`,
      }),
  });
  const sweeper = createBookingSweeper({
    store,
    refundService,
    notificationClient,
    qrSecrets,
    qrSecret,
    qrKeyVersion,
    notifyPolicy,
  });

  const router = createBookingsRouter({
    checkoutService,
    refundService,
    optionalAuthenticate,
    rateLimitMiddleware,
  });
  const webhookRouter = createPaymentWebhookRouter({ webhookService });

  return {
    store,
    checkoutService,
    webhookService,
    refundService,
    sweeper,
    router,
    webhookRouter,
  };
}
