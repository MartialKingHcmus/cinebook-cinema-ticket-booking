import { importPKCS8, importSPKI } from 'jose';
import { z } from 'zod';
import { validatePeerOrigin } from '@cinebook/contracts/s2s-client';
import { formatSafeEnvValidationError } from '../../../../infra/postgres/governance/credential-config.js';

export const DEFAULT_ACCESS_TTL_SECONDS = 900;
export const MAX_ACCESS_TTL_SECONDS = 900;
export const MIN_ACCESS_TTL_SECONDS = 60;
export const DEFAULT_REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_EMAIL_VERIFICATION_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_PASSWORD_RESET_TTL_SECONDS = 30 * 60;
export const REFRESH_COOKIE_NAME = 'cb_refresh';

const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

const optionalPublicKeysJsonSchema = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw.trim() === '') return undefined;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        ctx.addIssue({ code: 'custom', message: 'Must be a JSON object mapping kid to SPKI PEM' });
        return z.NEVER;
      }
      return parsed;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid JSON for JWT_ACCESS_PUBLIC_KEYS_JSON' });
      return z.NEVER;
    }
  });

function parseWebOrigin(webOrigin) {
  const res = z
    .string()
    .transform((val, ctx) => {
      try {
        return validatePeerOrigin(val);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: err.message });
        return z.NEVER;
      }
    })
    .safeParse(webOrigin);
  if (!res.success) {
    throw new Error(formatSafeEnvValidationError('Core Auth WEB_ORIGIN', res.error));
  }
  return res.data;
}

export async function loadCoreAuthConfig(env = process.env, { requireAuth = false } = {}) {
  const baseSchema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    WEB_ORIGIN: z.string().default('http://localhost:5173'),
    AUTH_ISSUER: z.string().trim().min(1).default('cinebook-core'),
    AUTH_AUDIENCE: z.string().trim().min(1).default('cinebook-web'),
    JWT_ACCESS_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(MIN_ACCESS_TTL_SECONDS)
      .max(MAX_ACCESS_TTL_SECONDS)
      .default(DEFAULT_ACCESS_TTL_SECONDS),
    REFRESH_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(30 * 24 * 60 * 60)
      .default(DEFAULT_REFRESH_TTL_SECONDS),
    EMAIL_VERIFICATION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(7 * 24 * 60 * 60)
      .default(DEFAULT_EMAIL_VERIFICATION_TTL_SECONDS),
    PASSWORD_RESET_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(24 * 60 * 60)
      .default(DEFAULT_PASSWORD_RESET_TTL_SECONDS),
    BCRYPT_COST: z.coerce.number().int().min(4).max(14).optional(),
  });

  const baseRes = baseSchema.safeParse(env);
  if (!baseRes.success) {
    throw new Error(formatSafeEnvValidationError('Core Auth', baseRes.error));
  }
  const d = baseRes.data;
  const webOrigin = parseWebOrigin(d.WEB_ORIGIN);
  const bcryptCost = d.BCRYPT_COST ?? (d.NODE_ENV === 'test' ? 4 : 12);

  const config = {
    nodeEnv: d.NODE_ENV,
    webOrigin,
    issuer: d.AUTH_ISSUER,
    audience: d.AUTH_AUDIENCE,
    accessTtlSeconds: d.JWT_ACCESS_TTL_SECONDS,
    refreshTtlSeconds: d.REFRESH_TTL_SECONDS,
    emailVerificationTtlSeconds: d.EMAIL_VERIFICATION_TTL_SECONDS,
    passwordResetTtlSeconds: d.PASSWORD_RESET_TTL_SECONDS,
    bcryptCost,
    secureCookie: d.NODE_ENV === 'production',
  };

  if (!requireAuth && !env.JWT_ACCESS_PRIVATE_KEY && !env.JWT_ACCESS_PUBLIC_KEY) {
    return Object.freeze(config);
  }

  const keySchema = z.object({
    JWT_ACCESS_PRIVATE_KEY: z.string().min(1, 'PKCS#8 Ed25519 private key is required'),
    JWT_ACCESS_PUBLIC_KEY: z.string().min(1, 'SPKI Ed25519 public key is required').optional(),
    JWT_ACCESS_PUBLIC_KEYS_JSON: optionalPublicKeysJsonSchema,
    JWT_ACCESS_KEY_ID: z
      .string()
      .regex(KEY_ID_REGEX, 'JWT_ACCESS_KEY_ID must match ^[A-Za-z0-9_-]{1,32}$')
      .default('auth-k1'),
  });

  const keyRes = keySchema.safeParse(env);
  if (!keyRes.success) {
    throw new Error(formatSafeEnvValidationError('Core Auth Keys', keyRes.error));
  }

  let privateKey;
  try {
    privateKey = await importPKCS8(
      keyRes.data.JWT_ACCESS_PRIVATE_KEY.replace(/\\n/g, '\n'),
      'EdDSA',
    );
  } catch {
    throw new Error('Core Auth config invalid at JWT_ACCESS_PRIVATE_KEY: invalid PKCS#8 PEM');
  }
  if (privateKey?.type !== 'private' || privateKey?.algorithm?.name !== 'Ed25519') {
    throw new Error('Core Auth config invalid at JWT_ACCESS_PRIVATE_KEY: must be Ed25519');
  }

  const publicKeys = Object.create(null);
  if (keyRes.data.JWT_ACCESS_PUBLIC_KEYS_JSON) {
    for (const [kid, pem] of Object.entries(keyRes.data.JWT_ACCESS_PUBLIC_KEYS_JSON)) {
      if (!KEY_ID_REGEX.test(kid) || typeof pem !== 'string') {
        throw new Error('Core Auth config invalid at JWT_ACCESS_PUBLIC_KEYS_JSON');
      }
      let pub;
      try {
        pub = await importSPKI(pem.replace(/\\n/g, '\n'), 'EdDSA');
      } catch {
        throw new Error(`Core Auth config invalid at JWT_ACCESS_PUBLIC_KEYS_JSON[${kid}]`);
      }
      if (pub?.type !== 'public' || pub?.algorithm?.name !== 'Ed25519') {
        throw new Error(`Core Auth config invalid at JWT_ACCESS_PUBLIC_KEYS_JSON[${kid}]`);
      }
      publicKeys[kid] = pub;
    }
  } else if (keyRes.data.JWT_ACCESS_PUBLIC_KEY) {
    let pub;
    try {
      pub = await importSPKI(keyRes.data.JWT_ACCESS_PUBLIC_KEY.replace(/\\n/g, '\n'), 'EdDSA');
    } catch {
      throw new Error('Core Auth config invalid at JWT_ACCESS_PUBLIC_KEY: invalid SPKI PEM');
    }
    if (pub?.type !== 'public' || pub?.algorithm?.name !== 'Ed25519') {
      throw new Error('Core Auth config invalid at JWT_ACCESS_PUBLIC_KEY: must be Ed25519');
    }
    publicKeys[keyRes.data.JWT_ACCESS_KEY_ID] = pub;
  } else {
    throw new Error(
      'Core Auth Keys config invalid: requires JWT_ACCESS_PUBLIC_KEY or JWT_ACCESS_PUBLIC_KEYS_JSON',
    );
  }

  if (!Object.hasOwn(publicKeys, keyRes.data.JWT_ACCESS_KEY_ID)) {
    throw new Error(
      'Core Auth Keys config invalid: JWT_ACCESS_KEY_ID must exist in verifying public keys',
    );
  }

  config.keyId = keyRes.data.JWT_ACCESS_KEY_ID;
  config.privateKey = privateKey;
  config.publicKeys = Object.freeze(publicKeys);
  return Object.freeze(config);
}
