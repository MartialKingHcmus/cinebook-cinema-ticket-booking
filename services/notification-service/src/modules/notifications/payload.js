import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
function key(ring, version) {
  const bytes = ring.keys.get(version);
  if (!Buffer.isBuffer(bytes) || bytes.length !== 32)
    throw new Error('Notification key unavailable');
  return bytes;
}
export function fingerprint(message, ring, version, format) {
  if (format !== 1) throw new Error('Unknown fingerprint format');
  return createHmac('sha256', key(ring, version))
    .update(JSON.stringify(canonical(message)))
    .digest('hex');
}
function context(row) {
  return Buffer.from(
    JSON.stringify([
      row.id,
      row.template_id,
      row.idempotency_key,
      row.payload_fingerprint,
      row.recipient_email,
      row.recipient_name,
    ]),
  );
}
export function seal(row, payload, ring) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(ring, row.payload_key_version), nonce);
  cipher.setAAD(context(row));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}
export function open(row, ring) {
  const data = row.payload_ciphertext;
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key(ring, row.payload_key_version),
    data.subarray(0, 12),
  );
  decipher.setAAD(context(row));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'),
  );
}
