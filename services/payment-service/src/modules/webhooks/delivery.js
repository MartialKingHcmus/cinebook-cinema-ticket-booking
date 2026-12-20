import { createHmac } from 'node:crypto';
import { z } from 'zod';

// Serialize once from the stored event. Never reconstruct the body from a later payment state.
export function signDelivery({ rawBody, requestId, secret, now = Date.now() }) {
  if (typeof secret !== 'string' || !secret.trim()) throw new Error('Missing webhook secret');
  const eventId = z.uuid().parse(JSON.parse(rawBody).eventId);
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', secret)
    .update(timestamp + '.' + eventId + '.' + rawBody, 'utf8')
    .digest('hex');
  return {
    body: rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': z.uuid().parse(requestId),
      'X-Webhook-Event-Id': eventId,
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Signature': 'v1=' + signature,
    },
  };
}

function retryAfterTime(header, now) {
  const value = header?.trim();
  if (!value) return now;
  if (/^\d+$/.test(value)) return now + Number(value) * 1000;
  // Do not let Date.parse interpret malformed delays (e.g. "1.5") as dates.
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toUTCString() === value ? date.getTime() : now;
}

// Caller provides the bounded attempt schedule and absolute deadline.
// attemptCount includes this attempt. No network calls or sleeps inside a transaction.
export function planDelivery({
  status,
  code,
  retryAfter,
  attemptCount,
  backoffMs,
  deadlineMs,
  now = Date.now(),
}) {
  if (status === 200) return { status: 'DELIVERED' };
  const retryable =
    status === 429 ||
    status === 500 ||
    status === 503 ||
    (code === 'TIMEOUT' && status == null) ||
    (status === 401 && code === 'STALE_TIMESTAMP');
  const delay = backoffMs[attemptCount - 1];
  if (!retryable || !Number.isSafeInteger(delay) || delay < 1000 || !Number.isFinite(deadlineMs))
    return { status: 'FAILED' };
  const next = Math.max(now + delay, status === 429 ? retryAfterTime(retryAfter, now) : now);
  if (next > deadlineMs) return { status: 'FAILED' };
  return { status: 'PENDING', nextRetryAt: new Date(next) };
}
