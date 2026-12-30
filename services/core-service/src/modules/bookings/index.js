import { createPricingRepository } from '../pricing/pricing.repository.js';
import { createPricingService } from '../pricing/pricing.service.js';
import { createCheckoutService } from './checkout-service.js';
import { createDatabasePricingProvider } from './pricing-provider.js';
import { createMockPaymentService } from './mock-payment-service.js';
import { createRefundEmailRepository } from './refund-email.repository.js';
import { createRefundEmailDispatcher } from './refund-email.js';
import { createRefundService } from './refund-service.js';
import { createResendEmailService } from './resend-email-service.js';
import { createPostgresBookingStore } from './repository.js';
import { createBookingsRouter, createPaymentWebhookRouter } from './router.js';
import { createBookingSweeper } from './sweeper.js';
import { createWebhookService } from './webhook-service.js';

export { DomainError, formatZodValidationDetails } from './errors.js';
export { evaluateCheckoutPricing } from './pricing.js';
export { createDatabasePricingProvider } from './pricing-provider.js';
export { createCheckoutService } from './checkout-service.js';
export { createMockPaymentService } from './mock-payment-service.js';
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
  enableVnpay = false,
  enableMockPayment = !enableVnpay,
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
  enableMockPaymentProxy = false,
  nodeEnv = process.env.NODE_ENV,
  deploymentProfile = 'default',
  availabilityBus = null,
}) {
  const store = createPostgresBookingStore(database);
  const resolvedPricingProvider =
    pricingProvider ??
    createDatabasePricingProvider({
      database,
      pricingService:
        pricingService ?? createPricingService({ repository: createPricingRepository(database) }),
    });
  const dispatchRefundEmail = notificationClient?.sendEmail
    ? createRefundEmailDispatcher(createRefundEmailRepository(database), notificationClient)
    : undefined;
  const refundService = createRefundService({
    store,
    paymentClient,
    availabilityBus,
    dispatchRefundEmail,
  });
  const resendEmailService = createResendEmailService({
    store,
    notificationClient,
    qrSecrets,
    qrSecret,
    qrKeyVersion,
  });
  const mockPaymentService =
    enableMockPaymentProxy === true
      ? createMockPaymentService({
          store,
          paymentClient,
          enabled: true,
          nodeEnv,
          deploymentProfile,
        })
      : null;
  const checkoutService = createCheckoutService({
    enableVnpay,
    enableMockPayment,
    store,
    pricingProvider: resolvedPricingProvider,
    paymentClient,
    holdSecret,
    availabilityBus,
  });
  const webhookService = createWebhookService({
    store,
    webhookSecret,
    qrSecrets,
    qrSecret,
    qrKeyVersion,
    notifyPolicy,
    availabilityBus,
    onAsyncRefundNeeded: (job) => refundService.executeRefundAttempt(job),
    onSendBookingTicketsEmail: (emailRequest, { bookingId, idempotencyKey } = {}) =>
      notificationClient?.sendBookingTicketsEmail(emailRequest, {
        idempotencyKey: idempotencyKey ?? `notify:booking-confirmed:${bookingId}`,
      }),
  });
  const sweeper = createBookingSweeper({
    dispatchRefundEmail,
    store,
    refundService,
    notificationClient,
    qrSecrets,
    qrSecret,
    qrKeyVersion,
    notifyPolicy,
    availabilityBus,
  });

  const router = createBookingsRouter({
    checkoutService,
    refundService,
    resendEmailService,
    mockPaymentService,
    mockPaymentEnabled: enableMockPaymentProxy === true,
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
