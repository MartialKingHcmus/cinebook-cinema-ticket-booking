import { importSPKI } from 'jose';
import { z } from 'zod';
import {
  DEFAULT_S2S_TIMEOUT_MS,
  MAX_S2S_TIMEOUT_MS,
  MIN_S2S_TIMEOUT_MS,
  parseEd25519PublicKeyMap,
  validatePeerOrigin,
} from '@cinebook/contracts/s2s-client';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

const peerOriginSchema = z.string().transform((val, ctx) => {
  try {
    return validatePeerOrigin(val);
  } catch (err) {
    ctx.addIssue({ code: 'custom', message: err.message });
    return z.NEVER;
  }
});

export function parseEd25519PublicKeysJson(jsonString, label = 'Payment S2S') {
  return parseEd25519PublicKeyMap(jsonString, (pem) => importSPKI(pem, 'EdDSA'), label);
}

export async function loadPaymentS2sConfig(
  env = process.env,
  { requireApiKey = false, requireTokenVerifier = false, requireWebhookSender = false } = {},
) {
  const nodeEnvRes = z
    .object({ NODE_ENV: z.enum(['development', 'test', 'production']).default('development') })
    .safeParse({ NODE_ENV: env.NODE_ENV });
  if (!nodeEnvRes.success) {
    throw new Error(formatSafeEnvValidationError('Payment S2S', nodeEnvRes.error));
  }
  const nodeEnv = nodeEnvRes.data.NODE_ENV;

  const timeoutParsed = z
    .object({
      S2S_HTTP_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .min(MIN_S2S_TIMEOUT_MS)
        .max(MAX_S2S_TIMEOUT_MS)
        .default(DEFAULT_S2S_TIMEOUT_MS),
    })
    .safeParse({ S2S_HTTP_TIMEOUT_MS: env.S2S_HTTP_TIMEOUT_MS });
  if (!timeoutParsed.success) {
    throw new Error(formatSafeEnvValidationError('Payment S2S', timeoutParsed.error));
  }

  const config = {
    nodeEnv,
    timeoutMs: timeoutParsed.data.S2S_HTTP_TIMEOUT_MS,
  };

  if (requireApiKey) {
    const res = z
      .object({
        CORE_TO_PAYMENT_API_KEY: z
          .string()
          .trim()
          .min(32, 'API key must be at least 32 characters'),
        CORE_TO_PAYMENT_API_KEY_PREVIOUS: z
          .string()
          .trim()
          .min(32, 'Previous API key must be at least 32 characters')
          .optional(),
      })
      .safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Payment API Key S2S', res.error));
    }
    config.coreToPaymentApiKey = res.data.CORE_TO_PAYMENT_API_KEY;
    config.coreToPaymentApiKeyPrevious = res.data.CORE_TO_PAYMENT_API_KEY_PREVIOUS;
  }

  if (requireTokenVerifier) {
    config.ed25519PublicKeys = await parseEd25519PublicKeysJson(
      env.S2S_ED25519_PUBLIC_KEYS_JSON,
      'Payment Token Verifier',
    );
  }

  if (requireWebhookSender) {
    const minSecretLen = nodeEnv === 'production' ? 32 : 16;
    const res = z
      .object({
        CORE_SERVICE_URL: peerOriginSchema,
        PAYMENT_WEBHOOK_SECRET: z
          .string()
          .min(minSecretLen, `Webhook secret must be at least ${minSecretLen} characters`),
      })
      .safeParse(env);
    if (!res.success) {
      throw new Error(formatSafeEnvValidationError('Payment Webhook S2S', res.error));
    }
    config.coreServiceUrl = res.data.CORE_SERVICE_URL;
    config.paymentWebhookSecret = res.data.PAYMENT_WEBHOOK_SECRET;
  }

  return Object.freeze(config);
}
