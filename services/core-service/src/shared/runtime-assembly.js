import { createPollingWorkerLoop } from '@cinebook/contracts/lifecycle';
import { withRouteBase } from '@cinebook/contracts/request-context';
import { Router } from 'express';
import { z } from 'zod';
import { loadCoreAuthConfig, loadGoogleOidcConfig } from '../config/auth-env.js';
import { loadCoreS2sConfig } from '../config/s2s-env.js';
import { resolveRoleScopedClusterIds } from '../middlewares/auth.js';
import { createAdminBookingsModule } from '../modules/admin-bookings/index.js';
import { createBookingTicketsModule, resolveQrSecret } from '../modules/booking-tickets/index.js';
import {
  createBookingsModule,
  createPostgresBookingStore,
  createRefundService,
} from '../modules/bookings/index.js';
import { createCinemasController } from '../modules/cinemas/cinemas.controller.js';
import { createCinemasRepository } from '../modules/cinemas/cinemas.repository.js';
import { createAdminCinemasRouter } from '../modules/cinemas/cinemas.routes.js';
import { listCinemasQuerySchema } from '../modules/cinemas/cinemas.schema.js';
import { createCinemasService } from '../modules/cinemas/cinemas.service.js';
import {
  AppError as Tv2AppError,
  asyncHandler as tv2AsyncHandler,
  parseQuery as tv2ParseQuery,
  resolveActor as tv2ResolveActor,
  sendPage as tv2SendPage,
} from '../modules/cinemas/tv2-http.js';
import { createCombosController } from '../modules/combos/combos.controller.js';
import { createCombosRepository } from '../modules/combos/combos.repository.js';
import { createAdminCombosRouter } from '../modules/combos/combos.routes.js';
import { createCombosService } from '../modules/combos/combos.service.js';
import { createAdminGenresRouter } from '../modules/genres/genres.routes.js';
import { createAdminMoviesRouter } from '../modules/movies/movies.routes.js';
import { asyncHandler as pricingAsyncHandler } from '../modules/pricing/pricing-http.js';
import { createPricingRepository } from '../modules/pricing/pricing.repository.js';
import { createAdminPricingRouter } from '../modules/pricing/pricing.routes.js';
import { createPricingService } from '../modules/pricing/pricing.service.js';
import { createRoomsController } from '../modules/rooms/rooms.controller.js';
import { createRoomsRepository } from '../modules/rooms/rooms.repository.js';
import { createAdminRoomsRouter } from '../modules/rooms/rooms.routes.js';
import { createRoomsService } from '../modules/rooms/rooms.service.js';
import {
  createSeatAvailabilityBus,
  createSeatAvailabilityWsServer,
  createSeatReservationsModule,
  createTv2PricingProvider,
} from '../modules/seat-reservations/index.js';
import { createAdminSeatsRouter } from '../modules/seats/seats.routes.js';
import { createManagerShowtimesRouter } from '../modules/showtimes/showtimes.routes.js';
import { createShowtimesService } from '../modules/showtimes/showtimes.service.js';
import { createM065PaymentFactsReader } from '../modules/reports/payment-facts.client.js';
import { reportRepository } from '../modules/reports/reports.repository.js';
import { createReportsRouter } from '../modules/reports/reports.routes.js';
import {
  createHttpNotificationClient,
  createHttpPaymentClient,
  createHttpPaymentFactsClient,
} from './s2s-clients.js';
import {
  assertCloudDemoConfig,
  isMockPaymentAllowed,
  isVnpaySandboxAllowed,
  resolveDeploymentProfile,
} from '../../../../infra/postgres/governance/deployment-profile.js';
import { createEd25519ServiceTokenSigner } from './service-auth.js';

export const DEFERRED_INTEGRATION_BLOCKERS = Object.freeze({
  'M065-D09-01':
    'Core bookings notification-payload GOV-D09 schedule & overflow fix enabled in Core runtime; guarded legacy deferred dispatch stays fail-closed.',
  'M065-PAY-01':
    'Payment webhook delivery structured retryAfterInfo remediation active via Payment webhook worker; guarded legacy deferred flag stays fail-closed.',
  'TV5-PAY-HTTP':
    'Payment HTTP /internal/payments routers & demo-grant/mock-result mounted with M06.5 rotation middleware & canonical sendSuccess.',
  'TV5-NOTIF-HTTP':
    'Notification HTTP /internal/notifications routers mounted with M06.5 Ed25519 verification & canonical sendSuccess.',
  'TV5-REPORTS':
    'Core Reports HTTP /api/v1/reports/* mounted with role-scoped Manager/Admin resolver & Payment Facts S2S client.',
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
      `Core startup blocked: booking ticket QR assembly requires ${envVarName} (>= 32 chars)`,
    );
  }
  return resolved;
}

function resolveQrSecretsFromEnv(env) {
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
  return qrSecrets;
}

function resolveHoldSecretFromEnv(env, flagLabel) {
  const holdSecret = typeof env.SEAT_HOLD_SECRET === 'string' ? env.SEAT_HOLD_SECRET.trim() : '';
  if (holdSecret.length < 32) {
    throw new Error(`Core startup blocked: ${flagLabel} requires SEAT_HOLD_SECRET (>= 32 chars)`);
  }
  return holdSecret;
}

function assertNoDeferredBlockersEnabled({
  enableDeferredNotificationDispatch = false,
  enableDeferredPaymentWebhooks = false,
  enableGovD06PiiRedaction = false,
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
  if (enableGovD06PiiRedaction) {
    throw new Error(
      'Core startup blocked (GOV-D06): Core PII redaction remains disabled until explicit retention maintenance rollout',
    );
  }
}

export async function loadCoreRuntimeEntrypointOptions(
  env = process.env,
  _config = undefined,
  {
    loadAuthConfigFn = loadCoreAuthConfig,
    loadS2sConfigFn = loadCoreS2sConfig,
    createTokenSignerFn = createEd25519ServiceTokenSigner,
    createPaymentClientFn = createHttpPaymentClient,
    createPaymentFactsClientFn = createHttpPaymentFactsClient,
    createNotificationClientFn = createHttpNotificationClient,
  } = {},
) {
  assertNoDeferredBlockersEnabled({
    enableDeferredNotificationDispatch: isEnvFlagEnabled(env.ENABLE_DEFERRED_NOTIFICATION_DISPATCH),
    enableDeferredPaymentWebhooks: isEnvFlagEnabled(env.ENABLE_DEFERRED_PAYMENT_WEBHOOKS),
    enableGovD06PiiRedaction: isEnvFlagEnabled(env.ENABLE_GOV_D06_PII_REDACTION),
  });

  const deploymentProfile = resolveDeploymentProfile(env);
  if (deploymentProfile === 'cloud-demo') {
    assertCloudDemoConfig(env, { service: 'Core' });
  }

  const enableSeatReservations = isEnvFlagEnabled(env.ENABLE_TV4_SEAT_RESERVATIONS);
  const enableBookingTickets = isEnvFlagEnabled(env.ENABLE_TV4_BOOKING_TICKETS);
  const enableAdminBookings = isEnvFlagEnabled(env.ENABLE_TV4_ADMIN_BOOKINGS);
  const enableBookings = isEnvFlagEnabled(env.ENABLE_TV4_BOOKINGS);
  const enableVnpay = isEnvFlagEnabled(env.ENABLE_CORE_VNPAY_CHECKOUT);
  if (
    enableVnpay &&
    (!enableBookings || !isVnpaySandboxAllowed({ nodeEnv: env.NODE_ENV, deploymentProfile }))
  ) {
    throw new Error(
      'VNPAY Sandbox requires bookings in development/test or explicit cloud-demo profile',
    );
  }
  const enableAuthEmail = isEnvFlagEnabled(env.ENABLE_CORE_AUTH_EMAIL);
  const enableReportsClient = isEnvFlagEnabled(env.ENABLE_TV5_REPORTS_CLIENT);
  const enableBookingSweeper = isEnvFlagEnabled(env.ENABLE_CORE_BOOKING_SWEEPER);
  const enableShowtimeLifecycleWorker = isEnvFlagEnabled(env.ENABLE_CORE_SHOWTIME_LIFECYCLE_WORKER);
  const enableMockPaymentProxy = isEnvFlagEnabled(env.ENABLE_CORE_MOCK_PAYMENT_PROXY);
  const enableSeatAvailabilityWs = isEnvFlagEnabled(env.ENABLE_TV4_SEAT_AVAILABILITY_WS);

  if (enableSeatAvailabilityWs && !enableSeatReservations) {
    throw new Error(
      'Core startup blocked: ENABLE_TV4_SEAT_AVAILABILITY_WS requires ENABLE_TV4_SEAT_RESERVATIONS',
    );
  }

  if (enableBookingSweeper && !enableBookings) {
    throw new Error(
      'Core startup blocked: ENABLE_CORE_BOOKING_SWEEPER requires ENABLE_TV4_BOOKINGS',
    );
  }
  if (enableMockPaymentProxy) {
    if (!enableBookings) {
      throw new Error(
        'Core startup blocked: ENABLE_CORE_MOCK_PAYMENT_PROXY requires ENABLE_TV4_BOOKINGS',
      );
    }
    if (!isMockPaymentAllowed({ nodeEnv: env.NODE_ENV, deploymentProfile })) {
      throw new Error(
        'Core startup blocked: ENABLE_CORE_MOCK_PAYMENT_PROXY is strictly forbidden outside development/test or explicit cloud-demo profile',
      );
    }
  }

  const hasFeatureFlags =
    enableSeatReservations ||
    enableBookingTickets ||
    enableAdminBookings ||
    enableBookings ||
    enableReportsClient;
  const hasPartialJwtEnv = Object.entries(env).some(
    ([key, value]) =>
      key.startsWith('JWT_ACCESS_') && typeof value === 'string' && value.trim().length > 0,
  );
  const requireAuth =
    isEnvFlagEnabled(env.ENABLE_CORE_AUTH) ||
    enableAuthEmail ||
    hasPartialJwtEnv ||
    hasFeatureFlags;

  const loadedAuthConfig = requireAuth
    ? await loadAuthConfigFn(env, { requireAuth: true })
    : undefined;
  const oidcConfig = loadGoogleOidcConfig(env, {
    webOrigin: loadedAuthConfig?.webOrigin,
    requireAuthEnabled: requireAuth,
  });
  const authConfig = loadedAuthConfig
    ? Object.freeze({
        ...loadedAuthConfig,
        ...(oidcConfig.enabled ? { oidcConfig } : {}),
      })
    : undefined;
  const featureConfig = {};

  const needPaymentClient = enableAdminBookings || enableBookings;
  const needNotificationClient = enableAuthEmail || enableBookings;
  const needEd25519Signer = needNotificationClient || enableReportsClient;
  const needS2s = needPaymentClient || needEd25519Signer || enableBookings;

  const s2s = needS2s
    ? await loadS2sConfigFn(env, {
        requirePaymentClient: needPaymentClient,
        requireEd25519Signer: needEd25519Signer,
        requireNotificationClient: needNotificationClient,
        requireWebhookVerifier: enableBookings,
      })
    : null;

  let sharedSigner = null;
  if (needEd25519Signer && s2s) {
    sharedSigner = await createTokenSignerFn({
      privateKey: s2s.ed25519PrivateKey,
      keyId: s2s.ed25519KeyId,
      ttlSeconds: s2s.tokenTtlSeconds,
    });
  }

  let notificationClient;
  if (needNotificationClient && s2s && sharedSigner) {
    notificationClient = createNotificationClientFn({
      baseUrl: s2s.notificationServiceUrl,
      signer: sharedSigner,
      timeoutMs: s2s.timeoutMs,
    });
  }

  let sharedPaymentClient;
  if (needPaymentClient && s2s) {
    sharedPaymentClient = createPaymentClientFn({
      baseUrl: s2s.paymentServiceUrl,
      apiKey: s2s.coreToPaymentApiKey,
      timeoutMs: s2s.timeoutMs,
    });
  }

  if (enableSeatReservations) {
    const holdSecret = resolveHoldSecretFromEnv(env, 'ENABLE_TV4_SEAT_RESERVATIONS');
    const guestSessionSecret =
      typeof env.SEAT_GUEST_SESSION_SECRET === 'string' ? env.SEAT_GUEST_SESSION_SECRET.trim() : '';
    const ipHashPepper =
      typeof env.SEAT_IP_HASH_PEPPER === 'string' ? env.SEAT_IP_HASH_PEPPER.trim() : '';
    const isProd = env.NODE_ENV === 'production';
    if (isProd) {
      if (guestSessionSecret.length < 32 || guestSessionSecret === holdSecret) {
        throw new Error(
          'Core startup blocked: production SEAT_GUEST_SESSION_SECRET must be >= 32 chars and distinct from SEAT_HOLD_SECRET',
        );
      }
      if (ipHashPepper.length < 32 || ipHashPepper === holdSecret) {
        throw new Error(
          'Core startup blocked: production SEAT_IP_HASH_PEPPER must be >= 32 chars and distinct from SEAT_HOLD_SECRET',
        );
      }
    }
    featureConfig.seatReservations = {
      holdSecret,
      requireDistinctSecrets: isProd,
      ...(guestSessionSecret ? { guestSessionSecret } : {}),
      ...(ipHashPepper ? { ipHashPepper } : {}),
    };
  }

  const qrSecrets =
    enableBookingTickets || enableBookings ? resolveQrSecretsFromEnv(env) : undefined;
  if (enableBookingTickets) {
    featureConfig.bookingTickets = { qrSecrets };
  }

  if (enableBookings && s2s) {
    if (!notificationClient) {
      throw new Error(
        'Core startup blocked: ENABLE_TV4_BOOKINGS requires Notification S2S client configuration',
      );
    }
    const holdSecret =
      featureConfig.seatReservations?.holdSecret ??
      resolveHoldSecretFromEnv(env, 'ENABLE_TV4_BOOKINGS');
    const enableMockPayment =
      deploymentProfile === 'cloud-demo'
        ? enableMockPaymentProxy
        : enableMockPaymentProxy || !enableVnpay;
    featureConfig.bookings = {
      enableVnpay,
      enableMockPayment,
      holdSecret,
      webhookSecret: s2s.paymentWebhookSecret,
      qrSecrets,
      paymentClient: sharedPaymentClient,
      notificationClient,
      notifyPolicy: 'gov-d09',
      enableMockPaymentProxy,
      nodeEnv: env.NODE_ENV,
      deploymentProfile,
    };
  }

  if (enableAdminBookings && sharedPaymentClient) {
    featureConfig.adminBookings = {
      paymentClient: sharedPaymentClient,
    };
  }

  if (enableReportsClient && s2s && sharedSigner) {
    if (!s2s.paymentServiceUrl) {
      throw new Error(
        'Core startup blocked: ENABLE_TV5_REPORTS_CLIENT requires PAYMENT_SERVICE_URL',
      );
    }
    featureConfig.reportsPaymentFactsClient = createPaymentFactsClientFn({
      baseUrl: s2s.paymentServiceUrl,
      signer: sharedSigner,
      timeoutMs: s2s.timeoutMs,
    });
    featureConfig.reports = {
      timeoutMs: s2s.timeoutMs,
    };
  }

  let workerConfig;
  if (enableBookingSweeper) {
    const parsedSweeper = z
      .object({
        CORE_SWEEPER_POLL_INTERVAL_MS: z.coerce
          .number()
          .int()
          .min(100)
          .max(3_600_000)
          .default(5000),
      })
      .safeParse(env);
    if (!parsedSweeper.success) {
      throw new Error('Core Sweeper config invalid at CORE_SWEEPER_POLL_INTERVAL_MS');
    }
    workerConfig = Object.freeze({
      enableBookingSweeper: true,
      pollIntervalMs: parsedSweeper.data.CORE_SWEEPER_POLL_INTERVAL_MS,
    });
  }

  let showtimeLifecycleWorkerConfig;
  if (enableShowtimeLifecycleWorker) {
    const parsedShowtimeLifecycle = z
      .object({
        CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS: z.coerce
          .number()
          .int()
          .min(100)
          .max(3_600_000)
          .default(15_000),
      })
      .safeParse(env);
    if (!parsedShowtimeLifecycle.success) {
      throw new Error(
        'Core Showtime Lifecycle Worker config invalid at CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS',
      );
    }
    showtimeLifecycleWorkerConfig = Object.freeze({
      enableShowtimeLifecycleWorker: true,
      pollIntervalMs: parsedShowtimeLifecycle.data.CORE_SHOWTIME_LIFECYCLE_POLL_INTERVAL_MS,
    });
  }

  const rawTrustedProxyIps =
    typeof env.WS_TRUSTED_PROXY_IPS === 'string' ? env.WS_TRUSTED_PROXY_IPS.trim() : '';
  const trustedProxyIps = rawTrustedProxyIps
    ? rawTrustedProxyIps
        .split(',')
        .map((ip) => ip.trim())
        .filter(Boolean)
    : [];

  const wsConfig = enableSeatAvailabilityWs
    ? Object.freeze({
        enableSeatAvailabilityWs: true,
        trustedProxyIps: Object.freeze(trustedProxyIps),
      })
    : undefined;

  return Object.freeze({
    authConfig,
    featureConfig,
    notificationClient,
    workerConfig,
    showtimeLifecycleWorkerConfig,
    ...(wsConfig ? { wsConfig } : {}),
  });
}

export function attachShowtimeLifecycleWorker({
  lifecycle,
  syncLifecycle,
  database,
  pollIntervalMs = 15_000,
  logger,
} = {}) {
  const runSync =
    typeof syncLifecycle === 'function'
      ? syncLifecycle
      : database
        ? (() => {
            const showtimesService = createShowtimesService({ database });
            return () => showtimesService.syncLifecycle();
          })()
        : null;
  if (!lifecycle || !runSync) {
    throw new TypeError(
      'attachShowtimeLifecycleWorker requires lifecycle and either syncLifecycle or database',
    );
  }
  const loop = createPollingWorkerLoop({
    name: 'core-showtime-lifecycle-worker',
    tick: async () => {
      const result = await runSync();
      if (result && (result.startedCount > 0 || result.completedCount > 0)) {
        logger?.info?.(
          {
            worker: 'core-showtime-lifecycle-worker',
            startedCount: result.startedCount,
            completedCount: result.completedCount,
            at: result.at,
          },
          'showtime lifecycle synchronized',
        );
      }
      return result;
    },
    pollIntervalMs,
    // Run exactly one idempotent DB sync per interval rather than bursting.
    isBusyResult: () => false,
    logger,
    isShuttingDown: () => lifecycle.isShuttingDown(),
  });
  lifecycle.registerCleanupHook('core-showtime-lifecycle-worker', () => loop.stop());
  return loop;
}

export function attachCoreSeatAvailabilityWs({
  server,
  lifecycle,
  app,
  settings,
  logger,
  trustedProxyIps,
} = {}) {
  if (!server || !lifecycle || !app) {
    throw new TypeError('attachCoreSeatAvailabilityWs requires server, lifecycle, and app');
  }
  const assembly = app.locals?.coreFeatureAssembly;
  const srService = assembly?.seatReservationsModule?.service;
  const availabilityBus = assembly?.availabilityBus;
  if (!srService || !availabilityBus) {
    throw new Error(
      'Core startup blocked: ENABLE_TV4_SEAT_AVAILABILITY_WS requires mounted seatReservations module',
    );
  }
  const resolvedTrustedProxyIps =
    trustedProxyIps !== undefined
      ? trustedProxyIps
      : typeof process.env.WS_TRUSTED_PROXY_IPS === 'string'
        ? process.env.WS_TRUSTED_PROXY_IPS
        : [];
  const wsServer = createSeatAvailabilityWsServer({
    bus: availabilityBus,
    checkShowtimeAccess: (showtimeId, options) =>
      srService.checkShowtimeAccessForWs(showtimeId, options),
    allowedOrigins: [settings?.webOrigin].filter(Boolean),
    trustedProxyIps: resolvedTrustedProxyIps,
    logger,
  });
  wsServer.attachToServer(server, { lifecycle });
  return wsServer;
}

export function attachCoreBookingSweeper({
  lifecycle,
  sweeper,
  pollIntervalMs = 5_000,
  logger,
} = {}) {
  if (!lifecycle || !sweeper || typeof sweeper.runCycle !== 'function') {
    throw new TypeError('attachCoreBookingSweeper requires lifecycle and bookings.sweeper');
  }
  const loop = createPollingWorkerLoop({
    name: 'core-booking-sweeper',
    tick: () => sweeper.runCycle(),
    pollIntervalMs,
    isBusyResult: (res) =>
      Boolean(
        res &&
        (res.expiredBookings > 0 ||
          res.expiredHolds > 0 ||
          res.refundRetries > 0 ||
          res.notifyRetries > 0),
      ),
    logger,
    isShuttingDown: () => lifecycle.isShuttingDown(),
  });
  lifecycle.registerCleanupHook('core-booking-sweeper-worker', () => loop.stop());
  return loop;
}

/**
 * Role-scoped cinema and room options for Manager/Admin dashboards.
 * Reuses TV2 services/repositories without modifying TV2-owned modules.
 * Includes cinemas with zero showtimes; rejects client-supplied clusterIds lists.
 */
export function createManagerCinemasRouter({ database, authenticate, authorize } = {}) {
  const cinemasService = createCinemasService({ repository: createCinemasRepository(database) });
  const roomsService = createRoomsService({ repository: createRoomsRepository(database) });
  const roomsController = createRoomsController({ service: roomsService });
  const router = Router();
  const guards = [authenticate, authorize('manager', 'admin')];

  router.get(
    '/cinemas',
    ...guards,
    tv2AsyncHandler(async (req, res) => {
      if (
        Object.hasOwn(req.query ?? {}, 'clusterIds') ||
        Object.hasOwn(req.query ?? {}, 'allowedClusterIds')
      ) {
        throw new Tv2AppError(
          400,
          'INVALID_REQUEST',
          'Client-supplied clusterIds are not allowed',
          [{ path: 'clusterIds', issue: 'Cluster scope is derived strictly from server auth' }],
        );
      }
      const query = tv2ParseQuery(listCinemasQuerySchema, req.query);
      const actor = tv2ResolveActor(req);
      if (actor.isManager && query.clusterId && !actor.clusterIds.includes(query.clusterId)) {
        throw new Tv2AppError(404, 'RESOURCE_NOT_FOUND', 'Cinema cluster not found');
      }
      const pageData = await cinemasService.listCinemas(query, {
        ...actor,
        clusterIdsByRole: actor.isManager ? { manager: actor.clusterIds } : {},
      });
      return tv2SendPage(res, req, pageData, { noStore: true });
    }),
  );

  router.get(
    '/cinemas/:cinemaId/rooms',
    ...guards,
    tv2AsyncHandler(roomsController.listCinemaRooms),
  );
  return router;
}

/**
 * Protected Admin list endpoints for cinemas and combos (reuses TV2 controllers/services/repositories).
 * Always requires admin role, sets Cache-Control: no-store, supports pagination and ACTIVE/INACTIVE filter.
 */
export function createAdminCatalogReadRouter({ database, authenticate, authorize } = {}) {
  const cinemasService = createCinemasService({ repository: createCinemasRepository(database) });
  const cinemasController = createCinemasController({ service: cinemasService });
  const combosService = createCombosService({ repository: createCombosRepository(database) });
  const combosController = createCombosController({ service: combosService });
  const router = Router();
  const guards = [authenticate, authorize('admin')];

  router.get('/cinemas', ...guards, tv2AsyncHandler(cinemasController.listCinemas));
  router.get('/combos', ...guards, pricingAsyncHandler(combosController.listCombos));
  return router;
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
  logger,
} = {}) {
  if (!app || !database || !authModule?.middlewares) {
    throw new TypeError('mountCoreProtectedFeatureRouters requires app, database, and authModule');
  }

  assertNoDeferredBlockersEnabled({
    enableDeferredNotificationDispatch: Boolean(featureConfig.enableDeferredNotificationDispatch),
    enableDeferredPaymentWebhooks: Boolean(featureConfig.enableDeferredPaymentWebhooks),
    enableGovD06PiiRedaction: Boolean(featureConfig.enableGovD06PiiRedaction),
  });

  const { authenticate, optionalAuthenticate, authorize, scopeToCinema } = authModule.middlewares;
  const mounted = [];
  let bookingsModule = null;
  let srModule = null;
  const hasSeatReservations =
    Boolean(featureConfig.seatReservations) && featureConfig.seatReservations.enabled !== false;
  const availabilityBus =
    featureConfig.availabilityBus ??
    (hasSeatReservations ? createSeatAvailabilityBus({ logger }) : null);

  if (hasSeatReservations) {
    const srConfig = featureConfig.seatReservations;
    if (typeof srConfig.holdSecret !== 'string' || srConfig.holdSecret.trim().length < 32) {
      throw new TypeError(
        'seatReservations configuration requires a holdSecret of at least 32 characters',
      );
    }
    if (srConfig.requireDistinctSecrets) {
      if (
        typeof srConfig.guestSessionSecret !== 'string' ||
        srConfig.guestSessionSecret.trim().length < 32 ||
        srConfig.guestSessionSecret.trim() === srConfig.holdSecret.trim()
      ) {
        throw new TypeError(
          'seatReservations production configuration requires distinct guestSessionSecret (>= 32 chars)',
        );
      }
      if (
        typeof srConfig.ipHashPepper !== 'string' ||
        srConfig.ipHashPepper.trim().length < 32 ||
        srConfig.ipHashPepper.trim() === srConfig.holdSecret.trim()
      ) {
        throw new TypeError(
          'seatReservations production configuration requires distinct ipHashPepper (>= 32 chars)',
        );
      }
    }
    srModule = createSeatReservationsModule({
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
      availabilityBus,
    });
  }

  if (featureConfig.enableTv2Admin !== false) {
    const adminBase = '/api/v1/admin';
    app.use(
      adminBase,
      ...withRouteBase(
        adminBase,
        createAdminCatalogReadRouter({ database, authenticate, authorize }),
      ),
    );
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

  if (featureConfig.enableTv2Manager !== false) {
    app.use(
      '/api/v1/manager',
      ...withRouteBase(
        '/api/v1/manager',
        createManagerCinemasRouter({ database, authenticate, authorize }),
      ),
    );
    mounted.push('tv2-manager');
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
    const showtimesService = srModule
      ? createShowtimesService({
          database,
          seatSetAdapter: srModule.service,
          bookingReferenceAdapter: {
            async hasShowtimeReferences(trx, showtimeId) {
              const [bookingRef, holdRef] = await Promise.all([
                trx('bookings').where({ showtime_id: showtimeId }).first('id'),
                trx('seat_holds').where({ showtime_id: showtimeId }).first('id'),
              ]);
              return Boolean(bookingRef || holdRef);
            },
          },
        })
      : undefined;
    app.use(
      '/api/v1/manager/showtimes',
      ...withRouteBase(
        '/api/v1/manager/showtimes',
        createManagerShowtimesRouter({
          database,
          service: showtimesService,
          authenticate,
          authorize,
          scopeToCinema,
        }),
      ),
    );
    mounted.push('tv3-protected');
  }

  if (srModule) {
    app.use('/api/v1', ...withRouteBase('/api/v1', srModule.router));
    mounted.push('tv4-seat-reservations');
  }

  if (featureConfig.bookings && featureConfig.bookings.enabled !== false) {
    const bConfig = featureConfig.bookings;
    if (typeof bConfig.holdSecret !== 'string' || bConfig.holdSecret.trim().length < 32) {
      throw new TypeError('bookings configuration requires a holdSecret of at least 32 characters');
    }
    if (typeof bConfig.webhookSecret !== 'string' || bConfig.webhookSecret.length < 16) {
      throw new TypeError('bookings configuration requires webhookSecret');
    }
    if (!bConfig.paymentClient) {
      throw new TypeError('bookings configuration requires paymentClient');
    }
    if (bConfig.notifyPolicy !== undefined && bConfig.notifyPolicy !== 'gov-d09') {
      throw new Error(
        `Core startup blocked (M065-D09-01): bookings runtime requires notifyPolicy 'gov-d09', received '${bConfig.notifyPolicy}'`,
      );
    }
    if (
      !bConfig.notificationClient ||
      typeof bConfig.notificationClient.sendBookingTicketsEmail !== 'function'
    ) {
      throw new TypeError('bookings configuration requires notificationClient');
    }
    bookingsModule = createBookingsModule({
      database,
      pricingProvider: bConfig.pricingProvider,
      paymentClient: bConfig.paymentClient,
      enableVnpay: bConfig.enableVnpay === true,
      enableMockPayment: bConfig.enableMockPayment,
      notificationClient: bConfig.notificationClient,
      optionalAuthenticate,
      rateLimitMiddleware: bConfig.rateLimitMiddleware,
      holdSecret: bConfig.holdSecret,
      webhookSecret: bConfig.webhookSecret,
      qrSecrets: bConfig.qrSecrets,
      qrSecret: bConfig.qrSecret,
      qrKeyVersion: bConfig.qrKeyVersion ?? 1,
      notifyPolicy: 'gov-d09',
      enableMockPaymentProxy: bConfig.enableMockPaymentProxy === true,
      nodeEnv: bConfig.nodeEnv,
      deploymentProfile: bConfig.deploymentProfile,
      availabilityBus,
    });
    // Mount before bookingTickets so static GET /bookings/payment-options is not shadowed by GET /bookings/:bookingCode.
    app.use('/api/v1', ...withRouteBase('/api/v1', bookingsModule.router));
    app.use('/internal', ...withRouteBase('/internal', bookingsModule.webhookRouter));
    mounted.push('tv4-bookings');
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
      bookingsModule?.refundService ??
      (abConfig.paymentClient
        ? createRefundService({
            store: createPostgresBookingStore(database),
            paymentClient: abConfig.paymentClient,
            availabilityBus,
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

  let reportsContext = null;
  if (featureConfig.reportsPaymentFactsClient && featureConfig.reports?.enabled !== false) {
    reportsContext = createReportsIntegrationContext({
      authMiddlewares: authModule.middlewares,
      paymentFactsClient: featureConfig.reportsPaymentFactsClient,
    });
    const reportsLimits = Object.freeze({
      maxDays: featureConfig.reports?.maxDays ?? 31,
      maxBookings: featureConfig.reports?.maxBookings ?? 5000,
      maxBatches: featureConfig.reports?.maxBatches ?? 50,
      timeoutMs: featureConfig.reports?.timeoutMs ?? 5000,
    });
    const reportsRouter = createReportsRouter({
      authenticate,
      authorize,
      resolveManagerScope: reportsContext.resolveManagerScope,
      repository: reportRepository(database),
      limits: reportsLimits,
      createReader: ({ requestId }) =>
        createM065PaymentFactsReader({
          client: reportsContext.paymentFactsClient,
          requestId,
          timeoutMs: reportsLimits.timeoutMs,
        }),
    });
    app.use('/api/v1/reports', ...withRouteBase('/api/v1/reports', reportsRouter));
    mounted.push('tv5-reports');
  }

  return Object.freeze({
    mounted: Object.freeze(mounted),
    bookingsModule,
    seatReservationsModule: srModule,
    availabilityBus,
    reportsContext,
    deferredBlockers: DEFERRED_INTEGRATION_BLOCKERS,
  });
}
