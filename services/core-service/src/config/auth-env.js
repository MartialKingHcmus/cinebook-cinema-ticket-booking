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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const CANONICAL_GOOGLE_CALLBACK_PATH = '/api/v1/auth/google/callback';

function parseStrictBoolFlag(raw, name) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return false;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Core Google OIDC config invalid at ${name}: must be "true" or "false"`);
}

export function loadGoogleOidcConfig(
  env = process.env,
  { webOrigin = undefined, requireAuthEnabled = false } = {},
) {
  const nodeEnv = String(env.NODE_ENV ?? 'development')
    .trim()
    .toLowerCase();
  const enabled = parseStrictBoolFlag(env.GOOGLE_OIDC_ENABLED, 'GOOGLE_OIDC_ENABLED');
  const linkingEnabled = parseStrictBoolFlag(
    env.GOOGLE_OIDC_LINK_ENABLED,
    'GOOGLE_OIDC_LINK_ENABLED',
  );
  const signupEnabled = parseStrictBoolFlag(
    env.GOOGLE_OIDC_SIGNUP_ENABLED,
    'GOOGLE_OIDC_SIGNUP_ENABLED',
  );
  const allowLocalhostHttpCallback = parseStrictBoolFlag(
    env.GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK,
    'GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK',
  );

  if (signupEnabled) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_SIGNUP_ENABLED: Google-only signup is blocked pending recovery policy approval',
    );
  }
  if (allowLocalhostHttpCallback && nodeEnv === 'production') {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK: forbidden when NODE_ENV=production',
    );
  }

  if (!enabled) {
    return Object.freeze({
      enabled: false,
      linkingEnabled: false,
      signupEnabled: false,
      allowLocalhostHttpCallbackForDevOnly: false,
    });
  }

  if (!requireAuthEnabled) {
    throw new Error(
      'Core Google OIDC config invalid: GOOGLE_OIDC_ENABLED=true requires ENABLE_CORE_AUTH=true',
    );
  }

  const resolvedWebOrigin = webOrigin
    ? parseWebOrigin(webOrigin)
    : parseWebOrigin(env.WEB_ORIGIN ?? 'http://localhost:5173');
  const parsedWebOrigin = new URL(resolvedWebOrigin);
  if (nodeEnv === 'production' && parsedWebOrigin.protocol !== 'https:') {
    throw new Error(
      'Core Google OIDC config invalid at WEB_ORIGIN: https:// is required when NODE_ENV=production',
    );
  }

  const clientId =
    typeof env.GOOGLE_OIDC_CLIENT_ID === 'string' ? env.GOOGLE_OIDC_CLIENT_ID.trim() : '';
  if (!clientId) {
    throw new Error('Core Google OIDC config invalid at GOOGLE_OIDC_CLIENT_ID: required');
  }

  const clientSecret =
    typeof env.GOOGLE_OIDC_CLIENT_SECRET === 'string' ? env.GOOGLE_OIDC_CLIENT_SECRET : '';
  if (clientSecret.trim().length === 0) {
    throw new Error('Core Google OIDC config invalid at GOOGLE_OIDC_CLIENT_SECRET: required');
  }

  const rawRedirect =
    typeof env.GOOGLE_OIDC_REDIRECT_URI === 'string' ? env.GOOGLE_OIDC_REDIRECT_URI.trim() : '';
  let parsedRedirect;
  try {
    parsedRedirect = new URL(rawRedirect);
  } catch {
    throw new Error('Core Google OIDC config invalid at GOOGLE_OIDC_REDIRECT_URI: invalid URL');
  }
  if (
    parsedRedirect.username !== '' ||
    parsedRedirect.password !== '' ||
    parsedRedirect.hash !== '' ||
    parsedRedirect.search !== ''
  ) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_REDIRECT_URI: credentials, query, and fragment are forbidden',
    );
  }

  // Three strictly separated callback modes:
  //   1) test: isolated loopback HTTP allowed for synthetic fixtures (127.0.0.1 / localhost / [::1]).
  //   2) development: HTTPS default; HTTP http://localhost:<port>/api/v1/auth/google/callback allowed
  //      ONLY with explicit GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK=true and matching localhost WEB_ORIGIN
  //      (issuerUrl stays strictly https://accounts.google.com).
  //   3) production: HTTPS strictly required for issuer, redirect URI, and WEB_ORIGIN.
  const isTestLoopback = nodeEnv === 'test' && LOOPBACK_HOSTS.has(parsedRedirect.hostname);
  const isApprovedDevLocalhost =
    nodeEnv === 'development' &&
    allowLocalhostHttpCallback &&
    parsedRedirect.protocol === 'http:' &&
    parsedRedirect.hostname === 'localhost' &&
    parsedRedirect.pathname === CANONICAL_GOOGLE_CALLBACK_PATH &&
    parsedWebOrigin.protocol === 'http:' &&
    parsedWebOrigin.hostname === 'localhost';
  if (parsedRedirect.protocol !== 'https:' && !isTestLoopback && !isApprovedDevLocalhost) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_REDIRECT_URI: https:// is required (or approved localhost dev callback with GOOGLE_OIDC_ALLOW_LOCALHOST_HTTP_CALLBACK=true matching http://localhost WEB_ORIGIN)',
    );
  }

  const txKeyRaw = typeof env.GOOGLE_OIDC_TX_KEY === 'string' ? env.GOOGLE_OIDC_TX_KEY.trim() : '';
  if (!txKeyRaw) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_TX_KEY: required (32-byte base64)',
    );
  }
  if (!/^[A-Za-z0-9+/]{43}=$/.test(txKeyRaw)) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_TX_KEY: must be valid 32-byte base64',
    );
  }
  const txKeyBuf = Buffer.from(txKeyRaw, 'base64');
  if (txKeyBuf.length !== 32) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_TX_KEY: must decode to exact 32 bytes',
    );
  }

  const txKeyVersion =
    typeof env.GOOGLE_OIDC_TX_KEY_VERSION === 'string' && env.GOOGLE_OIDC_TX_KEY_VERSION.trim()
      ? env.GOOGLE_OIDC_TX_KEY_VERSION.trim()
      : 'k1';
  if (!KEY_ID_REGEX.test(txKeyVersion)) {
    throw new Error(
      'Core Google OIDC config invalid at GOOGLE_OIDC_TX_KEY_VERSION: must match ^[A-Za-z0-9_-]{1,32}$',
    );
  }

  return Object.freeze({
    enabled: true,
    linkingEnabled,
    signupEnabled: false,
    allowLocalhostHttpCallbackForDevOnly: isApprovedDevLocalhost,
    clientId,
    clientSecret,
    redirectUri: parsedRedirect.toString(),
    txKeyBase64: txKeyRaw,
    txKeyVersion,
    issuerUrl: 'https://accounts.google.com',
    webOrigin: resolvedWebOrigin,
  });
}
