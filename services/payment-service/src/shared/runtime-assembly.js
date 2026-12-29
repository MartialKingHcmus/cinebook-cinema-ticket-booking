import { Router } from 'express';
import { createPollingWorkerLoop } from '@cinebook/contracts/lifecycle';
import { loadPaymentS2sConfig, loadPaymentWorkerConfig } from '../config/s2s-env.js';
import { loadVnpayConfig } from '../config/vnpay-env.js';
import { paymentRoutes } from '../modules/payments/payments.routes.js';
import { assertDemoGrantAllowed } from '../modules/payments/demo-grant.js';
import { createDemoRouter } from '../modules/payments/demo.routes.js';
import { createWebhookWorker } from '../modules/webhooks/runtime.js';
import {
  assertCloudDemoConfig,
  isMockPaymentAllowed,
  isVnpaySandboxAllowed,
  resolveDeploymentProfile,
} from '../../../../infra/postgres/governance/deployment-profile.js';
import { createHttpWebhookDispatcher } from './webhook-dispatcher.js';

function isEnvFlagEnabled(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function collectDisallowedDemoSecretMatches(env = {}, s2s = {}) {
  const candidates = [
    s2s.coreToPaymentApiKey,
    s2s.coreToPaymentApiKeyPrevious,
    env.CORE_TO_PAYMENT_API_KEY?.trim(),
    env.CORE_TO_PAYMENT_API_KEY_PREVIOUS?.trim(),
    env.PAYMENT_WEBHOOK_SECRET,
    env.PAYMENT_WEBHOOK_SECRET?.trim(),
    env.PAYMENT_WEBHOOK_SECRET_PREVIOUS,
    env.PAYMENT_WEBHOOK_SECRET_PREVIOUS?.trim(),
    env.JWT_ACCESS_PRIVATE_KEY,
    env.JWT_ACCESS_PUBLIC_KEY,
    env.S2S_ED25519_PRIVATE_KEY,
    env.S2S_ED25519_PUBLIC_KEYS_JSON,
  ];
  if (typeof env.S2S_ED25519_PUBLIC_KEYS_JSON === 'string') {
    try {
      const parsed = JSON.parse(env.S2S_ED25519_PUBLIC_KEYS_JSON);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        candidates.push(...Object.values(parsed));
      }
    } catch {
      // Validated by loadPaymentS2sConfig when verifier is enabled.
    }
  }
  return new Set(candidates.filter((value) => typeof value === 'string' && value.length > 0));
}

export function assertPaymentEntrypointSecurity(env = process.env) {
  const deploymentProfile = resolveDeploymentProfile(env);
  if (deploymentProfile === 'cloud-demo') {
    assertCloudDemoConfig(env, { service: 'Payment' });
  }
  // Sandbox is permitted only in development/test or explicit cloud-demo; pure production stays blocked.
  if (
    isEnvFlagEnabled(env.ENABLE_PAYMENT_VNPAY) &&
    !isVnpaySandboxAllowed({ nodeEnv: env.NODE_ENV, deploymentProfile })
  ) {
    throw new Error(
      'Payment startup blocked: VNPAY Sandbox is forbidden outside development/test or explicit cloud-demo profile',
    );
  }
  if (isEnvFlagEnabled(env.ENABLE_DEFERRED_PAYMENT_WEBHOOKS)) {
    throw new Error(
      'Payment startup blocked (M065-PAY-01): deferred payment webhook delivery cannot be enabled before TV5/An review',
    );
  }
  if (
    isEnvFlagEnabled(env.ENABLE_PAYMENT_DEMO_MODE) &&
    !isMockPaymentAllowed({ nodeEnv: env.NODE_ENV, deploymentProfile })
  ) {
    throw new Error(
      'Payment startup blocked: ENABLE_PAYMENT_DEMO_MODE is strictly forbidden outside development/test or explicit cloud-demo profile',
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
  const vnpayConfig = loadVnpayConfig(env);
  if (vnpayConfig && (!enableInternalApi || !enableWebhookWorker)) {
    throw new Error('VNPAY requires the Payment internal API and webhook worker');
  }
  const deploymentProfile = resolveDeploymentProfile(env);
  const enableDemoMode = isEnvFlagEnabled(env.ENABLE_PAYMENT_DEMO_MODE);

  let demoConfig;
  if (enableDemoMode) {
    if (!enableInternalApi) {
      throw new Error(
        'Payment startup blocked: ENABLE_PAYMENT_DEMO_MODE requires ENABLE_PAYMENT_INTERNAL_API',
      );
    }
    const grantSecret = env.PAYMENT_DEMO_GRANT_SECRET;
    assertDemoGrantAllowed({ secret: grantSecret, nodeEnv: env.NODE_ENV, deploymentProfile });
    if (collectDisallowedDemoSecretMatches(env).has(grantSecret)) {
      throw new Error(
        'Payment startup blocked: PAYMENT_DEMO_GRANT_SECRET must be distinct from API keys, webhook secrets, and signing keys',
      );
    }
    demoConfig = Object.freeze({
      enabled: true,
      grantSecret,
      nodeEnv: env.NODE_ENV,
      deploymentProfile,
    });
  }

  let internalConfig;
  if (enableInternalApi) {
    const s2s = await loadS2sConfigFn(env, {
      requireApiKey: true,
      requireTokenVerifier: true,
    });
    if (demoConfig) {
      if (collectDisallowedDemoSecretMatches(env, s2s).has(demoConfig.grantSecret)) {
        throw new Error(
          'Payment startup blocked: PAYMENT_DEMO_GRANT_SECRET must be distinct from API keys, webhook secrets, and signing keys',
        );
      }
      internalConfig = Object.freeze({
        ...s2s,
        nodeEnv: demoConfig.nodeEnv,
        demo: demoConfig,
      });
    } else {
      internalConfig = s2s;
    }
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
    ...(vnpayConfig && { vnpayConfig }),
  });
}

export function createPaymentInternalRouter({ database, settings, internalConfig, vnpayConfig }) {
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
      vnpay: vnpayConfig,
    }),
  );
  if (internalConfig.demo?.enabled === true) {
    internalRouter.use(
      '/payments',
      createDemoRouter({
        db: database,
        enabled: true,
        nodeEnv: internalConfig.demo.nodeEnv ?? internalConfig.nodeEnv,
        deploymentProfile: internalConfig.demo.deploymentProfile,
        demoSecret: internalConfig.demo.grantSecret,
        apiKey: internalConfig.coreToPaymentApiKey,
        previousApiKey: internalConfig.coreToPaymentApiKeyPrevious,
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
