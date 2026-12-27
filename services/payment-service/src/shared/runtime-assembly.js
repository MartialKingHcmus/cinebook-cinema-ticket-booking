import { Router } from 'express';
import { createPollingWorkerLoop } from '@cinebook/contracts/lifecycle';
import { loadPaymentS2sConfig, loadPaymentWorkerConfig } from '../config/s2s-env.js';
import { paymentRoutes } from '../modules/payments/payments.routes.js';
import { assertDemoGrantAllowed, createDemoGrantVerifier } from '../modules/payments/demo-grant.js';
import { createDemoRouter } from '../modules/payments/demo.routes.js';
import { createWebhookWorker } from '../modules/webhooks/runtime.js';
import { createRequireApiKeyMiddleware } from './service-auth.js';
import { createHttpWebhookDispatcher } from './webhook-dispatcher.js';

function isEnvFlagEnabled(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function assertPaymentEntrypointSecurity(env = process.env) {
  if (isEnvFlagEnabled(env.ENABLE_DEFERRED_PAYMENT_WEBHOOKS)) {
    throw new Error(
      'Payment startup blocked (M065-PAY-01): deferred payment webhook delivery cannot be enabled before TV5/An review',
    );
  }
  if (
    isEnvFlagEnabled(env.ENABLE_PAYMENT_DEMO_MODE) &&
    (process.env.NODE_ENV === 'production' ||
      !['development', 'test'].includes(env.NODE_ENV ?? 'development'))
  ) {
    throw new Error(
      'Payment startup blocked: ENABLE_PAYMENT_DEMO_MODE is strictly forbidden outside development and test environments',
    );
  }
}

export async function loadPaymentRuntimeEntrypointOptions(
  env = process.env,
  { loadS2sConfigFn = loadPaymentS2sConfig, loadWorkerConfigFn = loadPaymentWorkerConfig } = {},
) {
  assertPaymentEntrypointSecurity(env);

  const enableInternalApi = isEnvFlagEnabled(env.ENABLE_PAYMENT_INTERNAL_API);
  const enableWebhookWorker = isEnvFlagEnabled(env.ENABLE_PAYMENT_WEBHOOK_WORKER);
  const enableDemoMode = isEnvFlagEnabled(env.ENABLE_PAYMENT_DEMO_MODE);

  let demoConfig;
  if (enableDemoMode) {
    if (!enableInternalApi) {
      throw new Error(
        'Payment startup blocked: ENABLE_PAYMENT_DEMO_MODE requires ENABLE_PAYMENT_INTERNAL_API',
      );
    }
    const grantSecret = env.PAYMENT_DEMO_GRANT_SECRET;
    assertDemoGrantAllowed({ secret: grantSecret, nodeEnv: env.NODE_ENV ?? 'development' });
    demoConfig = Object.freeze({ enabled: true, grantSecret });
  }

  let internalConfig;
  if (enableInternalApi) {
    const s2s = await loadS2sConfigFn(env, {
      requireApiKey: true,
      requireTokenVerifier: true,
    });
    internalConfig = demoConfig ? Object.freeze({ ...s2s, demo: demoConfig }) : s2s;
  }

  let workerConfig;
  if (enableWebhookWorker) {
    const sender = await loadS2sConfigFn(env, { requireWebhookSender: true });
    const worker = loadWorkerConfigFn(env);
    workerConfig = Object.freeze({
      coreServiceUrl: sender.coreServiceUrl,
      paymentWebhookSecret: sender.paymentWebhookSecret,
      timeoutMs: sender.timeoutMs,
      pollIntervalMs: worker.pollIntervalMs,
      schedule: worker.schedule,
    });
  }

  return Object.freeze({
    internalConfig,
    workerConfig,
  });
}

export function createPaymentInternalRouter({ database, settings, internalConfig }) {
  if (!database || !internalConfig) {
    throw new TypeError('createPaymentInternalRouter requires database and internalConfig');
  }
  const internalRouter = Router();
  internalRouter.use(
    '/payments',
    paymentRoutes({
      db: database,
      apiKey: internalConfig.coreToPaymentApiKey,
      previousApiKey: internalConfig.coreToPaymentApiKeyPrevious,
      publicKeys: internalConfig.ed25519PublicKeys,
      webOrigin: settings.webOrigin,
    }),
  );
  if (internalConfig.demo?.enabled === true) {
    const verifyGrant = createDemoGrantVerifier({
      secret: internalConfig.demo.grantSecret,
      nodeEnv: internalConfig.nodeEnv,
    });
    const requireCoreForDemo = createRequireApiKeyMiddleware({
      apiKey: internalConfig.coreToPaymentApiKey,
      previousApiKey: internalConfig.coreToPaymentApiKeyPrevious,
      unauthorizedCode: 'INVALID_API_KEY',
      allowedEndpoints: [
        { method: 'POST', pattern: /^\/(?:internal\/)?payments\/[^/]+\/mock-result\/?$/ },
      ],
    });
    internalRouter.use(
      '/payments',
      createDemoRouter({
        db: database,
        enabled: true,
        nodeEnv: internalConfig.nodeEnv,
        verifyGrant,
        requireCore: requireCoreForDemo,
      }),
    );
  }
  return internalRouter;
}

export function attachPaymentWebhookWorker({
  database,
  lifecycle,
  workerConfig,
  logger,
  createDispatcherFn = createHttpWebhookDispatcher,
  createWorkerFn = createWebhookWorker,
} = {}) {
  if (!database || !lifecycle || !workerConfig) {
    throw new TypeError(
      'attachPaymentWebhookWorker requires database, lifecycle, and workerConfig',
    );
  }

  let deliverNext;
  if (createWorkerFn === createWebhookWorker) {
    deliverNext = createWebhookWorker({
      db: database,
      s2s: {
        coreServiceUrl: workerConfig.coreServiceUrl,
        paymentWebhookSecret: workerConfig.paymentWebhookSecret,
        timeoutMs: workerConfig.timeoutMs,
      },
      schedule: workerConfig.schedule,
    });
  } else {
    const dispatcher = createDispatcherFn({
      coreBaseUrl: workerConfig.coreServiceUrl,
      webhookSecret: workerConfig.paymentWebhookSecret,
      timeoutMs: workerConfig.timeoutMs,
    });
    deliverNext = createWorkerFn({
      db: database,
      coreOrigin: workerConfig.coreServiceUrl,
      secret: workerConfig.paymentWebhookSecret,
      schedule: workerConfig.schedule,
      dispatcher,
      dispatcherFactory: createDispatcherFn,
    });
  }

  const loop = createPollingWorkerLoop({
    name: 'payment-webhook-delivery',
    tick: deliverNext,
    pollIntervalMs: workerConfig.pollIntervalMs,
    isBusyResult: (result) => result !== 'IDLE',
    logger,
    isShuttingDown: () => lifecycle.isShuttingDown(),
  });

  lifecycle.registerCleanupHook('payment-webhook-delivery-worker', () => loop.stop());
  return loop;
}
