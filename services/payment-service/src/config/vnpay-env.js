import { z } from 'zod';
import { isIP } from 'node:net';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';
import {
  isVnpaySandboxAllowed,
  resolveDeploymentProfile,
} from '../../../../infra/postgres/governance/deployment-profile.js';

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
  const mode = z
    .enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED'])
    .optional()
    .parse(env.PAYMENT_VNPAY_REFUND_MODE?.trim() || undefined);
  if (mode && !['true', '1'].includes(env.ENABLE_PAYMENT_VNPAY?.trim().toLowerCase()))
    throw new Error('Refund mode requires VNPAY Sandbox');
  if (!['true', '1'].includes(env.ENABLE_PAYMENT_VNPAY?.trim().toLowerCase())) return undefined;
  const deploymentProfile = resolveDeploymentProfile(env);
  if (!isVnpaySandboxAllowed({ nodeEnv: env.NODE_ENV, deploymentProfile })) {
    throw new Error(
      'VNPAY Sandbox requires a development/test environment or explicit cloud-demo profile',
    );
  }
  const result = credentials.safeParse({
    ...env,
    PAYMENT_VNPAY_SANDBOX_URL: env.PAYMENT_VNPAY_SANDBOX_URL || undefined,
  });
  if (!result.success) throw new Error(formatSafeEnvValidationError('VNPAY', result.error));
  const { PAYMENT_VNPAY_TMN_CODE: tmnCode, PAYMENT_VNPAY_HASH_SECRET: hashSecret } = result.data;
  const sandboxUrl = result.data.PAYMENT_VNPAY_SANDBOX_URL;
  const refundEnabled = mode
    ? mode === 'AUTO'
    : ['true', '1'].includes(env.ENABLE_PAYMENT_VNPAY_REFUND?.trim().toLowerCase());
  const refundIp = env.PAYMENT_VNPAY_REFUND_SERVER_IP?.trim();
  if (refundEnabled && (!refundIp || !isIP(refundIp))) {
    throw new Error(
      'PAYMENT_VNPAY_REFUND_SERVER_IP must be an IP address when refunds are enabled',
    );
  }
  return Object.freeze({
    ...(mode && { refundMode: mode }),
    tmnCode,
    hashSecret,
    ...(sandboxUrl ? { sandboxUrl } : {}),
    ...(refundEnabled ? { refundIp } : {}),
  });
}
