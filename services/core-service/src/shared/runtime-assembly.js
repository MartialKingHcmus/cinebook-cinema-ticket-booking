import { withRouteBase } from '@cinebook/contracts/request-context';
import { resolveRoleScopedClusterIds } from '../middlewares/auth.js';
import { loadCoreAuthConfig } from '../config/auth-env.js';
import { createAdminBookingsModule } from '../modules/admin-bookings/index.js';
import { createBookingTicketsModule, resolveQrSecret } from '../modules/booking-tickets/index.js';
import { createPostgresBookingStore, createRefundService } from '../modules/bookings/index.js';
import { createAdminCinemasRouter } from '../modules/cinemas/cinemas.routes.js';
import { createAdminCombosRouter } from '../modules/combos/combos.routes.js';
import { createAdminGenresRouter } from '../modules/genres/genres.routes.js';
import { createAdminMoviesRouter } from '../modules/movies/movies.routes.js';
import { createPricingRepository } from '../modules/pricing/pricing.repository.js';
import { createAdminPricingRouter } from '../modules/pricing/pricing.routes.js';
import { createPricingService } from '../modules/pricing/pricing.service.js';
import { createAdminRoomsRouter } from '../modules/rooms/rooms.routes.js';
import {
  createSeatReservationsModule,
  createTv2PricingProvider,
} from '../modules/seat-reservations/index.js';
import { createAdminSeatsRouter } from '../modules/seats/seats.routes.js';
import { createManagerShowtimesRouter } from '../modules/showtimes/showtimes.routes.js';
import { createHttpPaymentClient } from './s2s-clients.js';

export const DEFERRED_INTEGRATION_BLOCKERS = Object.freeze({
  'M065-D09-01':
    'Core bookings notification-payload retry scheduling uses 31m backoff fallback and lacks fixed 15m deadline; awaiting TV4/TV5/GOV-D09 resolution.',
  'M065-PAY-01':
    'Payment webhook delivery dispatcher reads string Retry-After directly rather than structured retryAfterInfo; awaiting TV5 resolution.',
  'TV5-PAY-HTTP': 'Payment Service HTTP /internal/payments routers not yet implemented by TV5.',
  'TV5-NOTIF-HTTP':
    'Notification Service HTTP /internal/notifications routers not yet implemented by TV5.',
  'TV5-REPORTS': 'Core Reports module queries and Recharts views not yet implemented by TV5.',
});

function isEnvFlagEnabled(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function validateConfiguredQrSecret(qrSecrets, keyVersion, envVarName) {
  const resolved = resolveQrSecret(qrSecrets, keyVersion);
  if (resolved.length < 32) {
    throw new Error(
      `Core startup blocked: ENABLE_TV4_BOOKING_TICKETS requires ${envVarName} (>= 32 chars)`,
    );
  }
  return resolved;
}

function assertNoDeferredBlockersEnabled({
  enableDeferredNotificationDispatch = false,
  enableDeferredPaymentWebhooks = false,
} = {}) {
  if (enableDeferredNotificationDispatch) {
    throw new Error(
      `Core startup blocked (M065-D09-01): ${DEFERRED_INTEGRATION_BLOCKERS['M065-D09-01']}`,
    );
  }
  if (enableDeferredPaymentWebhooks) {
    throw new Error(
      `Core startup blocked (M065-PAY-01): ${DEFERRED_INTEGRATION_BLOCKERS['M065-PAY-01']}`,
    );
  }
}

export async function loadCoreRuntimeEntrypointOptions(
  env = process.env,
  _config = undefined,
  { loadAuthConfigFn = loadCoreAuthConfig, createPaymentClientFn = createHttpPaymentClient } = {},
) {
  assertNoDeferredBlockersEnabled({
    enableDeferredNotificationDispatch: isEnvFlagEnabled(env.ENABLE_DEFERRED_NOTIFICATION_DISPATCH),
    enableDeferredPaymentWebhooks: isEnvFlagEnabled(env.ENABLE_DEFERRED_PAYMENT_WEBHOOKS),
  });

  const enableSeatReservations = isEnvFlagEnabled(env.ENABLE_TV4_SEAT_RESERVATIONS);
  const enableBookingTickets = isEnvFlagEnabled(env.ENABLE_TV4_BOOKING_TICKETS);
  const enableAdminBookings = isEnvFlagEnabled(env.ENABLE_TV4_ADMIN_BOOKINGS);
  const hasFeatureFlags = enableSeatReservations || enableBookingTickets || enableAdminBookings;
  const hasPartialJwtEnv = Object.entries(env).some(
    ([key, value]) =>
      key.startsWith('JWT_ACCESS_') && typeof value === 'string' && value.trim().length > 0,
  );
  const requireAuth = isEnvFlagEnabled(env.ENABLE_CORE_AUTH) || hasPartialJwtEnv || hasFeatureFlags;

  const authConfig = requireAuth ? await loadAuthConfigFn(env, { requireAuth: true }) : undefined;
  const featureConfig = {};

  if (enableSeatReservations) {
    const holdSecret = typeof env.SEAT_HOLD_SECRET === 'string' ? env.SEAT_HOLD_SECRET.trim() : '';
    if (holdSecret.length < 32) {
      throw new Error(
        'Core startup blocked: ENABLE_TV4_SEAT_RESERVATIONS requires SEAT_HOLD_SECRET (>= 32 chars)',
      );
    }
    featureConfig.seatReservations = {
      holdSecret,
      ...(typeof env.SEAT_GUEST_SESSION_SECRET === 'string' && env.SEAT_GUEST_SESSION_SECRET.trim()
        ? { guestSessionSecret: env.SEAT_GUEST_SESSION_SECRET.trim() }
        : {}),
      ...(typeof env.SEAT_IP_HASH_PEPPER === 'string' && env.SEAT_IP_HASH_PEPPER.trim()
        ? { ipHashPepper: env.SEAT_IP_HASH_PEPPER.trim() }
        : {}),
    };
  }

  if (enableBookingTickets) {
    const secretV1 =
      typeof env.TICKET_QR_SECRET_V1 === 'string' ? env.TICKET_QR_SECRET_V1.trim() : '';
    const qrSecrets = { 1: secretV1 };
    validateConfiguredQrSecret(qrSecrets, 1, 'TICKET_QR_SECRET_V1');

    if (Object.hasOwn(env, 'TICKET_QR_SECRET_V2') && env.TICKET_QR_SECRET_V2 !== undefined) {
      const secretV2 =
        typeof env.TICKET_QR_SECRET_V2 === 'string' ? env.TICKET_QR_SECRET_V2.trim() : '';
      qrSecrets[2] = secretV2;
      validateConfiguredQrSecret(qrSecrets, 2, 'TICKET_QR_SECRET_V2');
    }
    featureConfig.bookingTickets = { qrSecrets };
  }

  if (enableAdminBookings) {
    const baseUrl =
      typeof env.PAYMENT_SERVICE_URL === 'string' ? env.PAYMENT_SERVICE_URL.trim() : '';
    const apiKey =
      typeof env.CORE_TO_PAYMENT_API_KEY === 'string' ? env.CORE_TO_PAYMENT_API_KEY.trim() : '';
    if (!baseUrl || apiKey.length < 32) {
      throw new Error(
        'Core startup blocked: ENABLE_TV4_ADMIN_BOOKINGS requires valid PAYMENT_SERVICE_URL and CORE_TO_PAYMENT_API_KEY (>= 32 chars)',
      );
    }
    featureConfig.adminBookings = {
      paymentClient: createPaymentClientFn({ baseUrl, apiKey }),
    };
  }

  return Object.freeze({
    authConfig,
    featureConfig,
    notificationClient: undefined,
  });
}

/**
 * Provides TV1 RBAC guards and typed Payment Facts client contract for TV5's M08 Reports module
 * without authoring TV5 business aggregations or UI.
 */
export function createReportsIntegrationContext({
  authMiddlewares,
  paymentFactsClient = null,
} = {}) {
  if (!authMiddlewares || typeof authMiddlewares.authenticate !== 'function') {
    throw new TypeError('createReportsIntegrationContext requires M07 authMiddlewares');
  }
  if (
    paymentFactsClient !== null &&
    typeof paymentFactsClient?.getPaymentFactsBatch !== 'function'
  ) {
    throw new TypeError(
      'paymentFactsClient must expose getPaymentFactsBatch() when configured for M08 Reports',
    );
  }

  return Object.freeze({
    paymentFactsClient,
    resolveManagerScope: (actor) => resolveRoleScopedClusterIds(actor, ['manager', 'admin']),
    createReportGuards: (resolveClusterFilter) => [
      authMiddlewares.authenticate(),
      authMiddlewares.authorize('manager', 'admin'),
      authMiddlewares.scopeToCinema(resolveClusterFilter, { outsideScopeStatus: 404 }),
    ],
  });
}

/**
 * Mounts reviewed TV2/TV3/TV4 routers guarded by TV1 M07 authentication, RBAC, and cluster scope.
 * Unready S2S consumer flows (M065-D09-01, M065-PAY-01) remain isolated until their owner PRs land.
 */
export function mountCoreProtectedFeatureRouters({
  app,
  database,
  authModule,
  featureConfig = {},
} = {}) {
  if (!app || !database || !authModule?.middlewares) {
    throw new TypeError('mountCoreProtectedFeatureRouters requires app, database, and authModule');
  }

  assertNoDeferredBlockersEnabled({
    enableDeferredNotificationDispatch: Boolean(featureConfig.enableDeferredNotificationDispatch),
    enableDeferredPaymentWebhooks: Boolean(featureConfig.enableDeferredPaymentWebhooks),
  });

  const { authenticate, optionalAuthenticate, authorize, scopeToCinema } = authModule.middlewares;
  const mounted = [];

  if (featureConfig.enableTv2Admin !== false) {
    const adminBase = '/api/v1/admin';
    app.use(
      adminBase,
      ...withRouteBase(adminBase, createAdminCinemasRouter({ database, authenticate, authorize })),
    );
    app.use(
      adminBase,
      ...withRouteBase(adminBase, createAdminRoomsRouter({ database, authenticate, authorize })),
    );
    app.use(
      adminBase,
      ...withRouteBase(adminBase, createAdminSeatsRouter({ database, authenticate, authorize })),
    );
    app.use(
      adminBase,
      ...withRouteBase(adminBase, createAdminPricingRouter({ database, authenticate, authorize })),
    );
    app.use(
      adminBase,
      ...withRouteBase(adminBase, createAdminCombosRouter({ database, authenticate, authorize })),
    );
    mounted.push('tv2-admin');
  }

  if (featureConfig.enableTv3Protected !== false) {
    app.use(
      '/api/v1/admin/movies',
      ...withRouteBase(
        '/api/v1/admin/movies',
        createAdminMoviesRouter({ database, authenticate, authorize }),
      ),
    );
    app.use(
      '/api/v1/admin/genres',
      ...withRouteBase(
        '/api/v1/admin/genres',
        createAdminGenresRouter({ database, authenticate, authorize }),
      ),
    );
    app.use(
      '/api/v1/manager/showtimes',
      ...withRouteBase(
        '/api/v1/manager/showtimes',
        createManagerShowtimesRouter({ database, authenticate, authorize, scopeToCinema }),
      ),
    );
    mounted.push('tv3-protected');
  }

  if (featureConfig.seatReservations && featureConfig.seatReservations.enabled !== false) {
    const srConfig = featureConfig.seatReservations;
    if (typeof srConfig.holdSecret !== 'string' || srConfig.holdSecret.trim().length < 32) {
      throw new TypeError(
        'seatReservations configuration requires a holdSecret of at least 32 characters',
      );
    }
    const srModule = createSeatReservationsModule({
      database,
      pricingProvider:
        srConfig.pricingProvider ??
        createTv2PricingProvider({
          pricingService: createPricingService({ repository: createPricingRepository(database) }),
        }),
      optionalAuthenticate,
      holdSecret: srConfig.holdSecret,
      guestSessionSecret: srConfig.guestSessionSecret ?? srConfig.holdSecret,
      ipHashPepper: srConfig.ipHashPepper ?? srConfig.holdSecret,
      holdKeyVersion: srConfig.holdKeyVersion ?? 1,
      cookieSecure: srConfig.cookieSecure,
    });
    app.use('/api/v1', ...withRouteBase('/api/v1', srModule.router));
    mounted.push('tv4-seat-reservations');
  }

  if (featureConfig.bookingTickets && featureConfig.bookingTickets.enabled !== false) {
    const btConfig = featureConfig.bookingTickets;
    if (!btConfig.qrSecrets || typeof btConfig.qrSecrets !== 'object') {
      throw new TypeError('bookingTickets configuration requires qrSecrets');
    }
    for (const versionKey of Object.keys(btConfig.qrSecrets)) {
      resolveQrSecret(btConfig.qrSecrets, versionKey);
    }
    const btModule = createBookingTicketsModule({
      database,
      qrSecrets: btConfig.qrSecrets,
      authenticate,
      authorize,
      rateLimitMiddleware: btConfig.rateLimitMiddleware,
      checkInLeadMinutes: btConfig.checkInLeadMinutes,
    });
    app.use('/api/v1', ...withRouteBase('/api/v1', btModule.publicRouter));
    app.use('/api/v1', ...withRouteBase('/api/v1', btModule.customerRouter));
    app.use('/api/v1', ...withRouteBase('/api/v1', btModule.staffRouter));
    mounted.push('tv4-booking-tickets');
  }

  if (featureConfig.adminBookings && featureConfig.adminBookings.enabled !== false) {
    const abConfig = featureConfig.adminBookings;
    const refundService =
      abConfig.refundService ??
      (abConfig.paymentClient
        ? createRefundService({
            store: createPostgresBookingStore(database),
            paymentClient: abConfig.paymentClient,
          })
        : null);
    if (!refundService || typeof refundService.requestCancellation !== 'function') {
      throw new TypeError('adminBookings configuration requires refundService or paymentClient');
    }
    const abModule = createAdminBookingsModule({
      database,
      refundService,
      authenticate,
      authorize,
    });
    app.use('/api/v1', ...withRouteBase('/api/v1', abModule.managerRouter));
    app.use('/api/v1', ...withRouteBase('/api/v1', abModule.adminRouter));
    mounted.push('tv4-admin-bookings');
  }

  return Object.freeze({
    mounted: Object.freeze(mounted),
    deferredBlockers: DEFERRED_INTEGRATION_BLOCKERS,
  });
}
