import { createHmac } from 'node:crypto';
import { isValidRequestId } from '@cinebook/contracts/request-context';
import { z } from 'zod';

// Serialize once from the stored event. Never reconstruct the body from a later payment state.
export function signDelivery({ rawBody, requestId, secret, now = Date.now() }) {
  if (typeof secret !== 'string' || !secret.trim()) throw new Error('Missing webhook secret');
  if (!isValidRequestId(requestId, { allowLegacyFormat: false }))
    throw new Error('Invalid request ID');
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid signing time');
  const eventId = z.uuid().parse(JSON.parse(rawBody).eventId);
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', secret)
    .update(timestamp + '.' + eventId + '.' + rawBody, 'utf8')
    .digest('hex');
  return {
    body: rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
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
  retryAfterInfo,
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
  if (
    !Number.isSafeInteger(attemptCount) ||
    attemptCount < 1 ||
    !Number.isSafeInteger(now) ||
    !Array.isArray(backoffMs)
  )
    return { status: 'FAILED' };
  const delay = backoffMs[attemptCount - 1];
  if (!retryable || !Number.isSafeInteger(delay) || delay < 1000 || !Number.isFinite(deadlineMs))
    return { status: 'FAILED' };
  if (status === 429 && retryAfterInfo?.kind === 'unrepresentable') {
    return { status: 'FAILED' };
  }
  const hasRetryAfterHeader = typeof retryAfter === 'string' && retryAfter.trim().length > 0;
  const retryAfterTargetMs =
    status !== 429
      ? now
      : !hasRetryAfterHeader &&
          retryAfterInfo?.kind === 'valid' &&
          Number.isSafeInteger(retryAfterInfo.delayMs) &&
          retryAfterInfo.delayMs >= 0
        ? now + retryAfterInfo.delayMs
        : retryAfterTime(retryAfter, now);
  const next = Math.max(now + delay, retryAfterTargetMs);
  if (!Number.isFinite(next) || !Number.isFinite(new Date(next).getTime()) || next >= deadlineMs)
    return { status: 'FAILED' };
  return { status: 'PENDING', nextRetryAt: new Date(next) };
}
