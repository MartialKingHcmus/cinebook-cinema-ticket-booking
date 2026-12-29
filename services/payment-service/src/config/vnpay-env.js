import { z } from 'zod';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

const sandboxes = [
  'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
];

const credentials = z.object({
  PAYMENT_VNPAY_SANDBOX_URL: z.enum(sandboxes).optional(),
  PAYMENT_VNPAY_TMN_CODE: z.string().regex(/^[a-zA-Z0-9]{8}$/),
  PAYMENT_VNPAY_HASH_SECRET: z.string().regex(/^\S{32,256}$/),
});

export function loadVnpayConfig(env = process.env) {
  if (!['true', '1'].includes(env.ENABLE_PAYMENT_VNPAY?.trim().toLowerCase())) return undefined;
  if (!['development', 'test'].includes(env.NODE_ENV)) {
    throw new Error('VNPAY Sandbox requires a development or test environment');
  }
  const result = credentials.safeParse({
    ...env,
    PAYMENT_VNPAY_SANDBOX_URL: env.PAYMENT_VNPAY_SANDBOX_URL || undefined,
  });
  if (!result.success) throw new Error(formatSafeEnvValidationError('VNPAY', result.error));
  const { PAYMENT_VNPAY_TMN_CODE: tmnCode, PAYMENT_VNPAY_HASH_SECRET: hashSecret } = result.data;
  const sandboxUrl = result.data.PAYMENT_VNPAY_SANDBOX_URL;
  return Object.freeze({ tmnCode, hashSecret, ...(sandboxUrl ? { sandboxUrl } : {}) });
}
