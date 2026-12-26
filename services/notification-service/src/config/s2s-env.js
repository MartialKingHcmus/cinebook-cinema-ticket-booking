import { importSPKI } from 'jose';
import { z } from 'zod';
import { parseEd25519PublicKeyMap } from '@cinebook/contracts/s2s-client';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

export function parseEd25519PublicKeysJson(jsonString, label = 'Notification S2S') {
  return parseEd25519PublicKeyMap(jsonString, (pem) => importSPKI(pem, 'EdDSA'), label);
}

export async function loadNotificationS2sConfig(
  env = process.env,
  { requireTokenVerifier = true } = {},
) {
  const nodeEnvRes = z
    .object({ NODE_ENV: z.enum(['development', 'test', 'production']).default('development') })
    .safeParse({ NODE_ENV: env.NODE_ENV });
  if (!nodeEnvRes.success) {
    throw new Error(formatSafeEnvValidationError('Notification S2S', nodeEnvRes.error));
  }

  const config = { nodeEnv: nodeEnvRes.data.NODE_ENV };
  if (requireTokenVerifier) {
    config.ed25519PublicKeys = await parseEd25519PublicKeysJson(
      env.S2S_ED25519_PUBLIC_KEYS_JSON,
      'Notification Token Verifier',
    );
  }

  return Object.freeze(config);
}
