import { Router } from 'express';
import { createTransport } from 'nodemailer';
import { createPollingWorkerLoop } from '@cinebook/contracts/lifecycle';
import {
  loadNotificationKeyrings,
  loadNotificationS2sConfig,
  loadNotificationWorkerConfig,
} from '../config/s2s-env.js';
import { createBrevoHttpsTransport } from '../modules/notifications/brevo-https-transport.js';
import { notificationRoutes } from '../modules/notifications/notifications.routes.js';
import { createSmtpWorker } from '../modules/notifications/smtp-runtime.js';
import { createEmailWorker } from '../modules/notifications/worker.service.js';
import { sendTemplateEmail } from '../modules/templates/index.js';

function isEnvFlagEnabled(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function assertNotificationEntrypointSecurity(env = process.env) {
  if (isEnvFlagEnabled(env.ENABLE_DEFERRED_NOTIFICATION_DISPATCH)) {
    throw new Error(
      'Notification startup blocked (M065-D09-01): deferred notification dispatch integration cannot be enabled before owner sign-off',
    );
  }
}

export async function loadNotificationRuntimeEntrypointOptions(
  env = process.env,
  {
    loadS2sConfigFn = loadNotificationS2sConfig,
    loadKeyringsFn = loadNotificationKeyrings,
    loadWorkerConfigFn = loadNotificationWorkerConfig,
  } = {},
) {
  assertNotificationEntrypointSecurity(env);

  const enableInternalApi = isEnvFlagEnabled(env.ENABLE_NOTIFICATION_INTERNAL_API);
  const enableEmailWorker = isEnvFlagEnabled(env.ENABLE_NOTIFICATION_EMAIL_WORKER);

  let keys;
  if (enableInternalApi || enableEmailWorker) {
    keys = loadKeyringsFn(env);
  }

  let internalConfig;
  if (enableInternalApi) {
    const s2s = await loadS2sConfigFn(env, { requireTokenVerifier: true });
    internalConfig = Object.freeze({
      ed25519PublicKeys: s2s.ed25519PublicKeys,
      keys,
    });
  }

  let workerConfig;
  if (enableEmailWorker) {
    const worker = loadWorkerConfigFn(env);
    workerConfig = Object.freeze({
      ...worker,
      keys,
    });
  }

  return Object.freeze({
    internalConfig,
    workerConfig,
  });
}

export function createNotificationInternalRouter({ database, settings, internalConfig }) {
  if (!database || !internalConfig) {
    throw new TypeError('createNotificationInternalRouter requires database and internalConfig');
  }
  const internalRouter = Router();
  internalRouter.use(
    '/notifications',
    notificationRoutes({
      db: database,
      keys: internalConfig.keys,
      webOrigin: settings.webOrigin,
      publicKeys: internalConfig.ed25519PublicKeys,
    }),
  );
  return internalRouter;
}

const LOCAL_PLAINTEXT_SMTP_HOSTS = new Set(['mailpit', 'localhost', '127.0.0.1', '::1']);

export function buildSmtpTransportOptions(workerConfig) {
  const { host, secure, auth } = workerConfig.smtp;
  const hasAuth = Boolean(auth);
  const normalizedHost = String(host).trim().toLowerCase();
  const isLocalPlaintextMailpit =
    !secure && !hasAuth && LOCAL_PLAINTEXT_SMTP_HOSTS.has(normalizedHost);

  return {
    ...workerConfig.smtp,
    ...(hasAuth && !secure ? { requireTLS: true } : {}),
    ...(isLocalPlaintextMailpit ? { ignoreTLS: true } : {}),
    connectionTimeout: workerConfig.schedule.timeoutMs,
    socketTimeout: workerConfig.schedule.timeoutMs,
  };
}

export async function attachNotificationEmailWorker({
  database,
  settings,
  lifecycle,
  workerConfig,
  logger,
  createTransportFn = createTransport,
  createBrevoTransportFn = createBrevoHttpsTransport,
  createWorkerFn,
} = {}) {
  if (!database || !settings || !lifecycle || !workerConfig) {
    throw new TypeError(
      'attachNotificationEmailWorker requires database, settings, lifecycle, and workerConfig',
    );
  }

  const transport =
    workerConfig.transport === 'brevo-https'
      ? createBrevoTransportFn({
          apiKey: workerConfig.brevo.apiKey,
          senderName: workerConfig.brevo.senderName,
          timeoutMs: workerConfig.schedule.timeoutMs,
          logger,
        })
      : createTransportFn(buildSmtpTransportOptions(workerConfig));

  let processNext;
  const emailQrOrigin = settings.emailQrOrigin;
  if (typeof createWorkerFn === 'function') {
    processNext = await createWorkerFn({
      db: database,
      keys: workerConfig.keys,
      schedule: workerConfig.schedule,
      transport,
      from: workerConfig.from,
      webOrigin: settings.webOrigin,
      emailQrOrigin,
      send: (job) =>
        sendTemplateEmail({
          ...job,
          webOrigin: settings.webOrigin,
          emailQrOrigin,
          from: workerConfig.from,
          transport,
        }),
    });
  } else if (typeof database === 'function') {
    processNext = await createSmtpWorker({
      db: database,
      keys: workerConfig.keys,
      transport,
      from: workerConfig.from,
      webOrigin: settings.webOrigin,
      emailQrOrigin,
      schedule: workerConfig.schedule,
    });
  } else {
    processNext = createEmailWorker({
      db: database,
      keys: workerConfig.keys,
      schedule: workerConfig.schedule,
      send: (job) =>
        sendTemplateEmail({
          ...job,
          webOrigin: settings.webOrigin,
          emailQrOrigin,
          from: workerConfig.from,
          transport,
        }),
    });
  }

  const loop = createPollingWorkerLoop({
    name: 'notification-email-delivery',
    tick: processNext,
    pollIntervalMs: workerConfig.pollIntervalMs,
    isBusyResult: (result) => result !== 'IDLE',
    logger,
    isShuttingDown: () => lifecycle.isShuttingDown(),
  });

  lifecycle.registerCleanupHook('notification-email-delivery-worker', async () => {
    await loop.stop();
    transport?.close?.();
  });

  return loop;
}
