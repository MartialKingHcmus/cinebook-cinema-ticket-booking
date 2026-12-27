import { z } from 'zod';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

const credentials = z.object({
  PAYMENT_VNPAY_TMN_CODE: z.string().regex(/^[a-zA-Z0-9]{8}$/),
  PAYMENT_VNPAY_HASH_SECRET: z.string().regex(/^\S{32,256}$/),
});

export function loadVnpayConfig(env = process.env) {
  if (!['true', '1'].includes(env.ENABLE_PAYMENT_VNPAY?.trim().toLowerCase())) return undefined;
  if (process.env.NODE_ENV === 'production' || !['development', 'test'].includes(env.NODE_ENV)) {
    throw new Error('VNPAY Sandbox requires a development or test environment');
  }
  const result = credentials.safeParse(env);
  if (!result.success) throw new Error(formatSafeEnvValidationError('VNPAY', result.error));
  const { PAYMENT_VNPAY_TMN_CODE: tmnCode, PAYMENT_VNPAY_HASH_SECRET: hashSecret } = result.data;
  return Object.freeze({ tmnCode, hashSecret });
}
