import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DomainError } from './errors.js';

const BASE32_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function assertSecret(secret, label) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error(`${label} must be a string with at least 16 characters`);
  }
}

export function generateRandomBase32Code(prefix, randomLength) {
  const bytes = randomBytes(randomLength);
  let suffix = '';
  for (let i = 0; i < randomLength; i += 1) {
    suffix += BASE32_CROCKFORD[bytes[i] % BASE32_CROCKFORD.length];
  }
  return `${prefix}${suffix}`;
}

export function generateBookingCode() {
  // CBK + 10 Base32 chars = 50 bits of entropy, fits varchar(16).
  return generateRandomBase32Code('CBK', 10);
}

export function generateTicketCode() {
  return generateRandomBase32Code('TK', 8);
}

export function deriveHoldToken(holdId, keyVersion, secret) {
  assertSecret(secret, 'Hold secret');
  const digest = createHmac('sha256', secret).update(`${holdId}:${keyVersion}`).digest('base64url');
  return `hld_v${keyVersion}.${digest}`;
}

export function verifyHoldToken(token, holdId, keyVersion, secret) {
  if (typeof token !== 'string' || !holdId) return false;
  let expected;
  try {
    expected = deriveHoldToken(holdId, keyVersion, secret);
  } catch {
    return false;
  }
  const actualBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function deriveQrToken(ticketId, keyVersion, secret) {
  assertSecret(secret, 'QR secret');
  const digest = createHmac('sha256', secret)
    .update(`ticket:${ticketId}:v${keyVersion}`)
    .digest('base64url');
  return `CBK.${digest}`;
}

function normalizeIsoTimestamp(value) {
  const parsed = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(parsed)) {
    throw new Error('Invalid showtimeEndIso timestamp');
  }
  return new Date(parsed).toISOString();
}

function deriveEmailQrKey(secret) {
  return createHmac('sha256', secret).update('cinebook-email-qr-key-v1').digest();
}

export function deriveEmailQrSignature(ticketId, showtimeEndIso, keyVersion, secret) {
  assertSecret(secret, 'QR secret');
  const normalizedEnd = normalizeIsoTimestamp(showtimeEndIso);
  const key = deriveEmailQrKey(secret);
  return createHmac('sha256', key)
    .update(`email-qr:${ticketId}:${normalizedEnd}:v${keyVersion}`)
    .digest('base64url');
}

export function buildEmailQrImagePath(ticketId, showtimeEndIso, keyVersion, secret) {
  const signature = deriveEmailQrSignature(ticketId, showtimeEndIso, keyVersion, secret);
  return `/api/v1/tickets/email-qr/${ticketId}/${signature}`;
}

export function hashQrToken(qrToken) {
  return createHash('sha256').update(qrToken, 'utf8').digest('hex');
}

export function hashCreateBookingRequest({
  holdId,
  acceptedTotalVnd,
  comboItems,
  contact,
  paymentProvider,
}) {
  const canonicalCombos = [...(comboItems ?? [])]
    .map((item) => ({ comboId: item.comboId, quantity: item.quantity }))
    .sort((a, b) => a.comboId.localeCompare(b.comboId));
  const normalizedContact = contact
    ? {
        guestName: contact.guestName.trim(),
        guestEmail: contact.guestEmail.trim().toLowerCase(),
        guestPhone: contact.guestPhone.trim(),
      }
    : null;

  const payload = {
    holdId,
    acceptedTotalVnd,
    comboItems: canonicalCombos,
    contact: normalizedContact,
    ...(paymentProvider !== undefined ? { paymentProvider } : {}),
  };

  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function verifyWebhookSignature({
  rawBody,
  timestampHeader,
  eventIdHeader,
  signatureHeader,
  webhookSecret,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxSkewSeconds = 300,
}) {
  assertSecret(webhookSecret, 'Webhook secret');

  if (!timestampHeader || !eventIdHeader || !signatureHeader) {
    throw new DomainError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Missing webhook signature headers');
  }

  if (!/^\d+$/.test(String(timestampHeader).trim())) {
    throw new DomainError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid webhook timestamp');
  }

  const timestamp = Number(timestampHeader);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > maxSkewSeconds) {
    throw new DomainError(
      401,
      'STALE_TIMESTAMP',
      'Webhook timestamp is outside the 5-minute window; re-sign with a fresh timestamp',
      { maxSkewSeconds },
    );
  }

  const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const expected = `v1=${createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${eventIdHeader}.${rawText}`, 'utf8')
    .digest('hex')}`;

  const actualBuf = Buffer.from(String(signatureHeader), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new DomainError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook signature is invalid');
  }
}
