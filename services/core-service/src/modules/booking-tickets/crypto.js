import { createHash, createHmac } from 'node:crypto';
import { AppError } from './errors.js';

export const QR_TOKEN_REGEX = /^CBK\.[A-Za-z0-9_-]{32,128}$/;

function assertNonEmptySecret(secret, label) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error(`${label} must be a string with at least 16 characters`);
  }
}

export function resolveQrSecret(qrSecrets, keyVersion = 1) {
  const versionKey = String(keyVersion);
  let secret = null;
  if (typeof qrSecrets === 'string') {
    secret = Number(keyVersion) === 1 ? qrSecrets : null;
  } else if (qrSecrets instanceof Map) {
    secret = qrSecrets.get(keyVersion) ?? qrSecrets.get(versionKey) ?? null;
  } else if (qrSecrets && typeof qrSecrets === 'object') {
    secret = qrSecrets[keyVersion] ?? qrSecrets[versionKey] ?? null;
  }

  if (typeof secret !== 'string' || secret.length < 16) {
    throw new AppError(
      503,
      'QR_SIGNING_UNAVAILABLE',
      `QR secret for version ${versionKey} is unavailable`,
    );
  }
  return secret;
}

export function deriveQrToken(ticketId, keyVersion, secret) {
  assertNonEmptySecret(secret, 'QR secret');
  const digest = createHmac('sha256', secret)
    .update(`ticket:${ticketId}:v${keyVersion}`)
    .digest('base64url');
  return `CBK.${digest}`;
}

export function hashQrToken(qrToken) {
  return createHash('sha256').update(String(qrToken), 'utf8').digest('hex');
}

export function isValidQrTokenFormat(qrToken) {
  return typeof qrToken === 'string' && QR_TOKEN_REGEX.test(qrToken.trim());
}

export function maskName(name) {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return '***';
  }
  const parts = name.trim().normalize('NFC').split(/\s+/);
  const firstChar = Array.from(parts[0])[0] ?? '*';
  if (parts.length === 1) {
    return `${firstChar}***`;
  }
  const lastWord = parts.at(-1);
  return `${firstChar}*** ${lastWord}`;
}

export function maskEmail(email) {
  if (typeof email !== 'string') return '***';
  const trimmed = email.trim().normalize('NFC');
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '***';
  const localChars = Array.from(trimmed.slice(0, atIdx));
  const domain = trimmed.slice(atIdx + 1);
  if (localChars.length <= 2) {
    return `***@${domain}`;
  }
  return `${localChars.slice(0, 2).join('')}***@${domain}`;
}

export function maskPhone(phone) {
  if (typeof phone !== 'string' || phone.trim().length === 0) {
    return null;
  }
  const digits = phone.trim();
  if (digits.length <= 4) {
    return '******';
  }
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

export function escapeLikeLiteral(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}
