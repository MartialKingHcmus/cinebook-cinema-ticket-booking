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

function decodeKeyMaterial32(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${label}: key material must be non-empty`);
  }
  const trimmed = raw.trim();
  const buf = /^[0-9a-f]{64}$/i.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (buf.length !== 32) {
    throw new Error(`${label}: key material must decode to exactly 32 bytes`);
  }
  return buf;
}

export function parseNotificationKeyringJson(jsonString, envName) {
  if (typeof jsonString !== 'string' || !jsonString.trim()) {
    throw new Error(`Notification config invalid at ${envName}: must be non-empty JSON`);
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    throw new Error(`Notification config invalid at ${envName}: invalid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Notification config invalid at ${envName}: must be an object`);
  }
  const current = parsed.current;
  if (!Number.isSafeInteger(current) || current < 1) {
    throw new Error(
      `Notification config invalid at ${envName}: current must be a positive integer`,
    );
  }
  if (!parsed.keys || typeof parsed.keys !== 'object' || Array.isArray(parsed.keys)) {
    throw new Error(`Notification config invalid at ${envName}: keys map is required`);
  }
  const keyMap = new Map();
  for (const [verKey, rawMaterial] of Object.entries(parsed.keys)) {
    if (!/^[1-9]\d*$/.test(verKey)) {
      throw new Error(`Notification config invalid at ${envName}: invalid key version`);
    }
    keyMap.set(
      Number(verKey),
      decodeKeyMaterial32(rawMaterial, `Notification config ${envName}[${verKey}]`),
    );
  }
  if (!keyMap.has(current)) {
    throw new Error(`Notification config invalid at ${envName}: missing current key version`);
  }
  return Object.freeze({ current, keys: keyMap });
}

export function loadNotificationKeyrings(env = process.env) {
  return Object.freeze({
    payload: parseNotificationKeyringJson(
      env.NOTIFICATION_PAYLOAD_KEYS_JSON,
      'NOTIFICATION_PAYLOAD_KEYS_JSON',
    ),
    fingerprint: parseNotificationKeyringJson(
      env.NOTIFICATION_FINGERPRINT_KEYS_JSON,
      'NOTIFICATION_FINGERPRINT_KEYS_JSON',
    ),
  });
}

const DEFAULT_EMAIL_BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000];

export function loadNotificationWorkerConfig(env = process.env) {
  const parsed = z
    .object({
      SMTP_HOST: z.string().trim().min(1),
      SMTP_PORT: z.coerce.number().int().min(1).max(65535),
      SMTP_SECURE: z
        .enum(['true', 'false', '1', '0'])
        .default('false')
        .transform((v) => v === 'true' || v === '1'),
      SMTP_USER: z.string().trim().min(1).optional(),
      SMTP_PASS: z.string().trim().min(1).optional(),
      MAIL_FROM: z.email(),
      NOTIFICATION_WORKER_POLL_INTERVAL_MS: z.coerce
        .number()
        .int()
        .min(100)
        .max(3_600_000)
        .default(5000),
      NOTIFICATION_WORKER_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
      NOTIFICATION_WORKER_LEASE_MS: z.coerce
        .number()
        .int()
        .min(1000)
        .max(2147483647)
        .default(30_000),
      NOTIFICATION_WORKER_MAX_AGE_MS: z.coerce
        .number()
        .int()
        .min(60_000)
        .max(24 * 60 * 60 * 1000)
        .default(24 * 60 * 60 * 1000),
    })
    .safeParse(env);
  if (!parsed.success) {
    throw new Error(formatSafeEnvValidationError('Notification Worker', parsed.error));
  }
  const d = parsed.data;
  if (d.NOTIFICATION_WORKER_LEASE_MS <= d.NOTIFICATION_WORKER_TIMEOUT_MS) {
    throw new Error(
      'Notification Worker config invalid: NOTIFICATION_WORKER_LEASE_MS must exceed timeoutMs',
    );
  }
  if ((d.SMTP_USER && !d.SMTP_PASS) || (!d.SMTP_USER && d.SMTP_PASS)) {
    throw new Error(
      'Notification Worker config invalid: SMTP_USER and SMTP_PASS must both be set when authenticating',
    );
  }
  return Object.freeze({
    smtp: Object.freeze({
      host: d.SMTP_HOST,
      port: d.SMTP_PORT,
      secure: d.SMTP_SECURE,
      ...(d.SMTP_USER ? { auth: { user: d.SMTP_USER, pass: d.SMTP_PASS } } : {}),
    }),
    from: d.MAIL_FROM,
    pollIntervalMs: d.NOTIFICATION_WORKER_POLL_INTERVAL_MS,
    schedule: Object.freeze({
      timeoutMs: d.NOTIFICATION_WORKER_TIMEOUT_MS,
      leaseMs: d.NOTIFICATION_WORKER_LEASE_MS,
      maxAgeMs: d.NOTIFICATION_WORKER_MAX_AGE_MS,
      backoffMs: Object.freeze([...DEFAULT_EMAIL_BACKOFF_MS]),
    }),
  });
}
