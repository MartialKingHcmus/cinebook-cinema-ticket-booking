import { importPKCS8 } from 'jose';
import { z } from 'zod';
import {
  DEFAULT_S2S_TIMEOUT_MS,
  MAX_S2S_TIMEOUT_MS,
  MIN_S2S_TIMEOUT_MS,
  validatePeerOrigin,
} from '@cinebook/contracts/s2s-client';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

export const CORE_DEFAULT_WEBHOOK_MAX_SKEW_SECONDS = 300;
export const CORE_DEFAULT_TOKEN_TTL_SECONDS = 60;
export const CORE_MAX_TOKEN_TTL_SECONDS = 60;
export const CORE_MIN_TOKEN_TTL_SECONDS = 5;

const keyIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,32}$/, 'Key ID must match ^[A-Za-z0-9_-]{1,32}$');

const peerOriginSchema = z.string().transform((val, ctx) => {
  try {
    return validatePeerOrigin(val);
  } catch (err) {
    ctx.addIssue({ code: 'custom', message: err.message });
    return z.NEVER;
  }
});

const baseTimeoutSchema = z.coerce
  .number()
  .int()
  .min(MIN_S2S_TIMEOUT_MS)
  .max(MAX_S2S_TIMEOUT_MS)
  .default(DEFAULT_S2S_TIMEOUT_MS);

export async function loadCoreS2sConfig(
  env = process.env,
  {
    requirePaymentClient = false,
    requireEd25519Signer = false,
    requireNotificationClient = false,
    requireWebhookVerifier = false,
  } = {},
) {
  const nodeEnvRes = z
    .object({ NODE_ENV: z.enum(['development', 'test', 'production']).default('development') })
    .safeParse({ NODE_ENV: env.NODE_ENV });
  if (!nodeEnvRes.success) {
    throw new Error(formatSafeEnvValidationError('Core S2S', nodeEnvRes.error));
  }
  const nodeEnv = nodeEnvRes.data.NODE_ENV;
  const timeoutParsed = z
    .object({ S2S_HTTP_TIMEOUT_MS: baseTimeoutSchema })
    .safeParse({ S2S_HTTP_TIMEOUT_MS: env.S2S_HTTP_TIMEOUT_MS });
  if (!timeoutParsed.success) {
    throw new Error(formatSafeEnvValidationError('Core S2S', timeoutParsed.error));
  }

  const config = {
    nodeEnv,
    timeoutMs: timeoutParsed.data.S2S_HTTP_TIMEOUT_MS,
  };

  if (requirePaymentClient) {
    const res = z
      .object({
        PAYMENT_SERVICE_URL: peerOriginSchema,
        CORE_TO_PAYMENT_API_KEY: z
          .string()
          .trim()
          .min(32, 'API key must be at least 32 characters'),
      })
      .safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Core Payment S2S', res.error));
    }
    config.paymentServiceUrl = res.data.PAYMENT_SERVICE_URL;
    config.coreToPaymentApiKey = res.data.CORE_TO_PAYMENT_API_KEY;
  }

  if (requireNotificationClient) {
    const res = z.object({ NOTIFICATION_SERVICE_URL: peerOriginSchema }).safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Core Notification S2S', res.error));
    }
    config.notificationServiceUrl = res.data.NOTIFICATION_SERVICE_URL;
  }

  if (requireEd25519Signer) {
    if (requirePaymentClient && !config.paymentServiceUrl) {
      // Handled above when requirePaymentClient=true.
    } else if (env.PAYMENT_SERVICE_URL !== undefined) {
      const payRes = z.object({ PAYMENT_SERVICE_URL: peerOriginSchema }).safeParse(env);
      if (!payRes.success) {
        throw new Error(formatSafeEnvValidationError('Core Payment Facts S2S', payRes.error));
      }
      config.paymentServiceUrl = payRes.data.PAYMENT_SERVICE_URL;
    }

    const res = z
      .object({
        S2S_ED25519_PRIVATE_KEY: z.string().min(1, 'PKCS#8 Ed25519 private key is required'),
        S2S_ED25519_KEY_ID: keyIdSchema,
        S2S_TOKEN_TTL_SECONDS: z.coerce
          .number()
          .int()
          .min(CORE_MIN_TOKEN_TTL_SECONDS)
          .max(CORE_MAX_TOKEN_TTL_SECONDS)
          .default(CORE_DEFAULT_TOKEN_TTL_SECONDS),
      })
      .safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Core S2S Signer', res.error));
    }
    let privateKey;
    try {
      privateKey = await importPKCS8(
        res.data.S2S_ED25519_PRIVATE_KEY.replace(/\\n/g, '\n'),
        'EdDSA',
      );
    } catch {
      throw new Error(
        'Core S2S Signer config invalid at S2S_ED25519_PRIVATE_KEY: invalid PKCS#8 PEM',
      );
    }
    if (privateKey?.type !== 'private' || privateKey?.algorithm?.name !== 'Ed25519') {
      throw new Error('Core S2S Signer config invalid at S2S_ED25519_PRIVATE_KEY: must be Ed25519');
    }
    config.ed25519PrivateKey = privateKey;
    config.ed25519PrivateKeyPem = res.data.S2S_ED25519_PRIVATE_KEY;
    config.ed25519KeyId = res.data.S2S_ED25519_KEY_ID;
    config.tokenTtlSeconds = res.data.S2S_TOKEN_TTL_SECONDS;
  }

  if (requireWebhookVerifier) {
    const minSecretLen = nodeEnv === 'production' ? 32 : 16;
    const res = z
      .object({
        PAYMENT_WEBHOOK_SECRET: z
          .string()
          .min(minSecretLen, `Webhook secret must be at least ${minSecretLen} characters`),
        PAYMENT_WEBHOOK_SECRET_PREVIOUS: z
          .string()
          .min(16, 'Previous webhook secret must be at least 16 characters')
          .optional(),
        PAYMENT_WEBHOOK_MAX_SKEW_SECONDS: z.coerce
          .number()
          .int()
          .min(30)
          .max(CORE_DEFAULT_WEBHOOK_MAX_SKEW_SECONDS)
          .default(CORE_DEFAULT_WEBHOOK_MAX_SKEW_SECONDS),
      })
      .safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Core Webhook S2S', res.error));
    }
    config.paymentWebhookSecret = res.data.PAYMENT_WEBHOOK_SECRET;
    config.paymentWebhookSecretPrevious = res.data.PAYMENT_WEBHOOK_SECRET_PREVIOUS;
    config.paymentWebhookMaxSkewSeconds = res.data.PAYMENT_WEBHOOK_MAX_SKEW_SECONDS;
  }

  return Object.freeze(config);
}
